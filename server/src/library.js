// Persistente Track-Bibliothek (eine JSON-Datei im Datenverzeichnis).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const EDITABLE = ["title", "kind", "tags", "duration", "status", "error", "file", "url", "live", "data", "pinned", "lastPlayedAt", "playCount"];

export class Library {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.mediaDir = path.join(dataDir, "media");
    this.file = path.join(dataDir, "library.json");
    fs.mkdirSync(this.mediaDir, { recursive: true });
    this.tracks = new Map();
    this.listeners = new Set();
    this.#load();
  }

  #load() {
    if (!fs.existsSync(this.file)) return;
    try {
      const data = JSON.parse(fs.readFileSync(this.file, "utf8"));
      for (const t of data.tracks ?? []) {
        // Ein beim letzten Stopp unterbrochener Import ist kaputt.
        if (t.status === "importing") { t.status = "error"; t.error = "Import unterbrochen"; }
        // v0.1: "origin" → data.origin
        if (t.origin && !t.data) { t.data = { origin: t.origin }; delete t.origin; }
        t.data ??= {};
        this.tracks.set(t.id, t);
      }
    } catch (err) {
      console.error("[library] library.json nicht lesbar:", err.message);
    }
  }

  #save() {
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify({ version: 2, tracks: [...this.tracks.values()] }, null, 2));
    fs.renameSync(tmp, this.file);
    for (const fn of this.listeners) fn();
  }

  onChange(fn) { this.listeners.add(fn); }

  static newId() { return crypto.randomBytes(9).toString("base64url"); }

  list() { return [...this.tracks.values()].sort((a, b) => b.createdAt - a.createdAt); }

  get(id) { return this.tracks.get(id); }

  add(data) {
    const track = {
      id: data.id ?? Library.newId(),
      title: String(data.title || "Unbenannt").slice(0, 200),
      source: data.source,              // ID des Quell-Moduls
      kind: data.kind === "ambience" ? "ambience" : "music",
      file: data.file ?? null,          // Dateiname in /data/media (lokal)
      url: data.url ?? null,            // externe URL (ohne lokale Datei)
      live: !!data.live,                // nicht spulbar (Streams)
      duration: data.duration ?? null,  // Sekunden
      tags: data.tags ?? [],
      status: data.status ?? "ready",   // ready | importing | error | archived (Datei aufgeräumt)
      error: null,
      data: data.data ?? {},            // quellspezifische Zusatzinfos
      pinned: false,                    // vom Aufräumen ausgenommen
      lastPlayedAt: null,
      playCount: 0,
      createdAt: Date.now(),
    };
    this.tracks.set(track.id, track);
    this.#save();
    return track;
  }

  update(id, patch) {
    const t = this.tracks.get(id);
    if (!t) return null;
    for (const k of EDITABLE) if (k in patch) t[k] = patch[k];
    this.#save();
    return t;
  }

  remove(id) {
    const t = this.tracks.get(id);
    if (!t) return false;
    if (t.file) fs.rm(path.join(this.mediaDir, t.file), { force: true }, () => {});
    this.tracks.delete(id);
    this.#save();
    return true;
  }

  filePath(track) { return track.file ? path.join(this.mediaDir, track.file) : null; }
}
