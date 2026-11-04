// Persistente Track-Bibliothek (eine JSON-Datei im Datenverzeichnis).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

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
        if (t.status === "importing") t.status = "error", t.error = "Import unterbrochen";
        this.tracks.set(t.id, t);
      }
    } catch (err) {
      console.error("[library] library.json nicht lesbar:", err.message);
    }
  }

  #save() {
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, tracks: [...this.tracks.values()] }, null, 2));
    fs.renameSync(tmp, this.file);
    for (const fn of this.listeners) fn();
  }

  onChange(fn) { this.listeners.add(fn); }

  static newId() { return crypto.randomBytes(9).toString("base64url"); }

  list() {
    return [...this.tracks.values()].sort((a, b) => b.createdAt - a.createdAt);
  }

  get(id) { return this.tracks.get(id); }

  add(data) {
    const track = {
      id: data.id ?? Library.newId(),
      title: data.title || "Unbenannt",
      source: data.source,              // upload | stream | youtube | tabletopaudio
      kind: data.kind ?? "music",       // music | ambience (Vorschlag für den Kanal)
      file: data.file ?? null,          // Dateiname in /data/media (lokal)
      url: data.url ?? null,            // externe URL (stream / tabletopaudio)
      origin: data.origin ?? null,      // z. B. YouTube-URL
      duration: data.duration ?? null,  // Sekunden
      tags: data.tags ?? [],
      status: data.status ?? "ready",   // ready | importing | error
      error: null,
      createdAt: Date.now(),
    };
    this.tracks.set(track.id, track);
    this.#save();
    return track;
  }

  update(id, patch) {
    const t = this.tracks.get(id);
    if (!t) return null;
    for (const k of ["title", "kind", "tags", "duration", "status", "error", "file"]) {
      if (k in patch) t[k] = patch[k];
    }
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
