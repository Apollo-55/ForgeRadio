// Quelle: YouTube-Import über yt-dlp. Der Track spielt schon während des Imports
// und liegt danach dauerhaft als MP3 in der Bibliothek.
import { spawn } from "node:child_process";

const YTDLP = process.env.YTDLP_BIN || "yt-dlp";

function isYoutubeUrl(url) {
  try {
    const h = new URL(url).hostname.replace(/^(www|m|music)\./, "");
    return h === "youtube.com" || h === "youtu.be";
  } catch { return false; }
}

function baseArgs() {
  const a = ["--no-playlist", "--no-warnings", "--quiet"];
  if (process.env.YTDLP_COOKIES) a.push("--cookies", process.env.YTDLP_COOKIES);
  return a;
}

function fetchInfo(url) {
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

function errorHint(stderr) {
  if (/confirm you.?re not a bot|Sign in to confirm/i.test(stderr)) {
    return "YouTube blockiert diesen Server (Bot-Erkennung). Siehe README: YTDLP_COOKIES.";
  }
  if (/Video unavailable|Private video/i.test(stderr)) return "Video nicht verfügbar oder privat.";
  return null;
}

function importAudio(track, url, ctx) {
  ctx.import(track, { command: YTDLP, args: [...baseArgs(), "-f", "bestaudio/best", "-o", "-", url] }, { errorHint });
}

export default {
  id: "youtube",
  label: "YouTube",
  description: "Der Track wird einmal auf den Server geladen und liegt danach in deiner Bibliothek. Er spielt schon während des Imports.",
  order: 10,
  fields: [{ name: "url", type: "url", label: "YouTube-Link", placeholder: "https://www.youtube.com/watch?v=…", required: true }],
  actions: [
    { id: "play", label: "Importieren & sofort spielen", primary: true, play: true },
    { id: "add", label: "Nur importieren" },
  ],

  async add({ input, kind }, ctx) {
    const url = input.url.trim();
    if (!isYoutubeUrl(url)) throw ctx.error(400, "Kein YouTube-Link");

    const existing = ctx.findTrack((t) => t.data.origin === url && t.status !== "error");
    if (existing) return existing;

    // Hat ein anderer Account dasselbe Video schon, wird die Datei mitbenutzt (kein zweiter Download).
    const track = ctx.createTrack({ title: "YouTube-Import …", kind, status: "importing", data: { origin: url }, key: url });
    if (track.linked || track.existing) return track;

    fetchInfo(url).then((info) => {
      if (info) ctx.updateTrack(track.id, { title: info.title, duration: info.duration });
    });
    importAudio(track, url, ctx);
    return track;
  },

  // Aufgeräumte (archivierte) Tracks beim nächsten Abspielen neu laden.
  restore(track, ctx) {
    importAudio(track, track.data.origin, ctx);
  },
};
