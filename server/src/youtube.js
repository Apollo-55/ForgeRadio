// YouTube-Import: yt-dlp (nur Audio) → ffmpeg (MP3) → Datei + Live-Weitergabe.
// Solange der Import läuft, streamt /media/:id die bereits geladenen Daten
// und hängt neue Daten an, sobald sie eintreffen ("Play während Import").
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";

const YTDLP = process.env.YTDLP_BIN || "yt-dlp";
const FFMPEG = process.env.FFMPEG_BIN || "ffmpeg";
const COOKIES = process.env.YTDLP_COOKIES; // optional: Netscape-cookies.txt gegen Bot-Sperren

export function isYoutubeUrl(url) {
  try {
    const h = new URL(url).hostname.replace(/^www\.|^m\.|^music\./, "");
    return h === "youtube.com" || h === "youtu.be";
  } catch { return false; }
}

function baseArgs() {
  const a = ["--no-playlist", "--no-warnings", "--quiet"];
  if (COOKIES) a.push("--cookies", COOKIES);
  return a;
}

/** Titel & Dauer holen (läuft parallel zum Download). */
export function fetchInfo(url) {
  return new Promise((resolve) => {
    const p = spawn(YTDLP, [...baseArgs(), "--skip-download", "--print", "%(title)s\n%(duration)s", url]);
    let out = "";
    p.stdout.on("data", (d) => (out += d));
    p.on("error", () => resolve(null));
    p.on("close", (code) => {
      if (code !== 0) return resolve(null);
      const [title, dur] = out.trim().split("\n");
      resolve({ title, duration: Number(dur) || null });
    });
  });
}

/** Laufende Imports: trackId → ActiveImport */
export const activeImports = new Map();

class ActiveImport extends EventEmitter {
  constructor(id) {
    super();
    this.id = id;
    this.chunks = [];
    this.done = false;
    this.setMaxListeners(100);
  }
  push(chunk) { this.chunks.push(chunk); this.emit("data", chunk); }
  finish(err) { this.done = true; this.error = err ?? null; this.emit("end", err); }

  /** Pipe in eine HTTP-Antwort: erst alles Bisherige, dann live weiter. */
  pipeTo(res) {
    for (const c of this.chunks) res.write(c);
    if (this.done) return res.end();
    const onData = (c) => res.write(c);
    const onEnd = () => { cleanup(); res.end(); };
    const cleanup = () => { this.off("data", onData); this.off("end", onEnd); };
    this.on("data", onData);
    this.on("end", onEnd);
    res.on("close", cleanup);
  }
}

/**
 * Startet den Import. Gibt sofort zurück; onDone(err, {duration}) wird am Ende aufgerufen.
 */
export function startImport({ id, url, mediaDir, onDone }) {
  const file = `${id}.mp3`;
  const target = path.join(mediaDir, file);
  const partial = target + ".part";
  const imp = new ActiveImport(id);
  activeImports.set(id, imp);

  const out = fs.createWriteStream(partial);
  const ytdlp = spawn(YTDLP, [...baseArgs(), "-f", "bestaudio/best", "-o", "-", url]);
  const ff = spawn(FFMPEG, [
    "-hide_banner", "-loglevel", "error",
    "-i", "pipe:0", "-vn", "-c:a", "libmp3lame", "-b:a", "160k", "-f", "mp3", "pipe:1",
  ]);

  let stderr = "";
  ytdlp.stderr.on("data", (d) => (stderr += d));
  ff.stderr.on("data", (d) => (stderr += d));
  ytdlp.stdout.pipe(ff.stdin);
  ff.stdin.on("error", () => {}); // EPIPE, wenn ffmpeg vorher abbricht

  ff.stdout.on("data", (chunk) => { out.write(chunk); imp.push(chunk); });

  let ytCode = null;
  let failed = false;
  const fail = (msg) => {
    if (failed) return;
    failed = true;
    out.destroy();
    fs.rm(partial, { force: true }, () => {});
    imp.finish(new Error(msg));
    activeImports.delete(id);
    onDone(new Error(msg));
  };
  ytdlp.on("error", (e) => fail(`yt-dlp nicht startbar: ${e.message}`));
  ff.on("error", (e) => fail(`ffmpeg nicht startbar: ${e.message}`));
  ytdlp.on("close", (code) => { ytCode = code; });

  ff.on("close", (code) => {
    if (failed) return;
    if (code !== 0 || ytCode !== 0 || imp.chunks.length === 0) {
      return fail(cleanError(stderr) || `Import fehlgeschlagen (yt-dlp ${ytCode}, ffmpeg ${code})`);
    }
    out.end(() => {
      fs.renameSync(partial, target);
      imp.finish();
      // Kurz halten, damit gerade verbundene Hörer noch ihren Stream zu Ende bekommen.
      setTimeout(() => activeImports.delete(id), 30_000);
      onDone(null, { file });
    });
  });

  return { file };
}

function cleanError(s) {
  const line = s.split("\n").map((l) => l.trim()).filter(Boolean).find((l) => /error/i.test(l));
  if (!line) return s.trim().slice(0, 300);
  if (/confirm you.?re not a bot|Sign in to confirm/i.test(line)) {
    return "YouTube blockiert diesen Server (Bot-Erkennung). Siehe README: YTDLP_COOKIES.";
  }
  return line.slice(0, 300);
}
