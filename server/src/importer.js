// Allgemeine Import-Pipeline: beliebige Quelle → ffmpeg (MP3) → Datei in /data/media.
// Während des Imports streamt /media/:id die bereits umgewandelten Daten live an alle
// Hörer weiter ("spielen während Import"). Jede Quelle kann das nutzen.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { EventEmitter } from "node:events";

const FFMPEG = process.env.FFMPEG_BIN || "ffmpeg";

/** Laufende Imports: trackId → LiveBuffer */
export const activeImports = new Map();

class LiveBuffer extends EventEmitter {
  constructor() {
    super();
    this.chunks = [];
    this.done = false;
    this.setMaxListeners(200);
  }
  push(chunk) { this.chunks.push(chunk); this.emit("data", chunk); }
  finish() { this.done = true; this.emit("end"); }

  /** In eine HTTP-Antwort: erst alles Bisherige, dann live weiter. */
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
 * Wandelt eine Eingabe in MP3 um.
 * input: { command, args }  → stdout des Prozesses wird umgewandelt (z. B. yt-dlp)
 *        { url }            → ffmpeg liest die URL direkt
 * errorHint(stderr)        → optional: lesbare Fehlermeldung aus der Ausgabe machen
 * Gibt ein Promise<{ file }> zurück.
 */
export function transcode({ id, mediaDir, input, errorHint }) {
  return new Promise((resolve, reject) => {
    const file = `${id}.mp3`;
    const target = path.join(mediaDir, file);
    const partial = target + ".part";
    const live = new LiveBuffer();
    activeImports.set(id, live);

    const out = fs.createWriteStream(partial);
    const ffArgs = ["-hide_banner", "-loglevel", "error"];
    let producer = null;
    if (input.command) ffArgs.push("-i", "pipe:0");
    else ffArgs.push("-i", input.url);
    ffArgs.push("-vn", "-c:a", "libmp3lame", "-b:a", "160k", "-f", "mp3", "pipe:1");

    const ff = spawn(FFMPEG, ffArgs);
    let stderr = "";
    ff.stderr.on("data", (d) => (stderr += d));

    let producerCode = 0;
    if (input.command) {
      producer = spawn(input.command, input.args ?? []);
      producer.stderr.on("data", (d) => (stderr += d));
      producer.stdout.pipe(ff.stdin);
      ff.stdin.on("error", () => {}); // EPIPE, wenn ffmpeg vorher abbricht
      producer.on("close", (code) => (producerCode = code));
    }

    ff.stdout.on("data", (chunk) => { out.write(chunk); live.push(chunk); });

    let settled = false;
    const fail = (msg) => {
      if (settled) return;
      settled = true;
      producer?.kill();
      ff.kill();
      out.destroy();
      fs.rm(partial, { force: true }, () => {});
      live.finish();
      activeImports.delete(id);
      reject(new Error(msg));
    };

    producer?.on("error", (e) => fail(`${input.command} nicht startbar: ${e.message}`));
    ff.on("error", (e) => fail(`ffmpeg nicht startbar: ${e.message}`));

    ff.on("close", (code) => {
      if (settled) return;
      if (code !== 0 || producerCode !== 0 || live.chunks.length === 0) {
        const hint = errorHint?.(stderr) || firstErrorLine(stderr);
        return fail(hint || `Import fehlgeschlagen (Exit ${producerCode}/${code})`);
      }
      out.end(() => {
        settled = true;
        fs.renameSync(partial, target);
        live.finish();
        // Kurz halten, damit verbundene Hörer ihren Stream noch zu Ende bekommen.
        setTimeout(() => activeImports.delete(id), 30_000).unref();
        resolve({ file });
      });
    });
  });
}

function firstErrorLine(s) {
  const lines = s.split("\n").map((l) => l.trim()).filter(Boolean);
  return (lines.find((l) => /error/i.test(l)) ?? lines.at(-1) ?? "").slice(0, 300);
}
