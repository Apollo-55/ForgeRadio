// Aufräumen: Importe, die lange nicht gespielt wurden, markieren, archivieren oder löschen.
//
//   markieren   → Track bekommt in der Web-App ein Kennzeichen, sonst passiert nichts
//   archivieren → Audiodatei wird gelöscht, der Eintrag bleibt. Beim nächsten Abspielen lädt
//                 die Quelle ihn neu (nur Quellen mit restore(), z. B. YouTube)
//   löschen     → Datei und Eintrag werden entfernt
//
// Nie betroffen: eigene Uploads, angepinnte Tracks, Tracks in Playlists, laufende Tracks.
import fs from "node:fs";
import path from "node:path";

const DAY = 24 * 60 * 60 * 1000;
export const MODES = ["off", "mark", "archive", "delete"];
const DEFAULTS = { days: 60, mode: "mark" };
const PROTECTED_SOURCES = new Set(["upload"]);

export class Cleanup {
  /** deps: { dataDir, library, playlists, channels, sources, onDelete(trackId) } */
  constructor(deps) {
    Object.assign(this, deps);
    this.file = path.join(deps.dataDir, "settings.json");
    this.settings = { ...DEFAULTS };
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, "utf8")).cleanup ?? {};
      this.settings = this.#validate({ ...DEFAULTS, ...saved });
    } catch { /* Standardwerte */ }
    this.lastRun = null;
    this.timer = setInterval(() => this.auto(), 6 * 60 * 60 * 1000);
    this.timer.unref();
    setTimeout(() => this.auto(), 30_000).unref();
  }

  #validate(s) {
    const days = Math.round(+s.days);
    return {
      days: Number.isFinite(days) ? Math.min(3650, Math.max(1, days)) : DEFAULTS.days,
      mode: MODES.includes(s.mode) ? s.mode : DEFAULTS.mode,
    };
  }

  updateSettings(patch) {
    this.settings = this.#validate({ ...this.settings, ...patch });
    let all = {};
    try { all = JSON.parse(fs.readFileSync(this.file, "utf8")); } catch {}
    fs.writeFileSync(this.file, JSON.stringify({ ...all, cleanup: this.settings }, null, 2));
    return this.settings;
  }

  lastUsed(t) { return t.lastPlayedAt ?? t.createdAt; }

  /** Warum ist ein Track geschützt? (null = darf aufgeräumt werden) */
  protection(t, inPlaylist = this.#inPlaylists(), playing = this.#playing()) {
    if (PROTECTED_SOURCES.has(t.source)) return "eigener Upload";
    if (t.pinned) return "angepinnt";
    if (inPlaylist.has(t.id)) return "in einer Playlist";
    if (playing.has(t.id)) return "läuft gerade";
    return null;
  }

  /** Lange ungenutzte, lokal gespeicherte Importe. */
  candidates() {
    if (this.settings.mode === "off") return [];
    const limit = Date.now() - this.settings.days * DAY;
    const inPl = this.#inPlaylists();
    const playing = this.#playing();
    return this.library.list().filter((t) =>
      t.file && t.status === "ready" && this.lastUsed(t) < limit && !this.protection(t, inPl, playing));
  }

  isStale(t) { return this.#staleIds().has(t.id); }

  #staleIds() { return new Set(this.candidates().map((t) => t.id)); }
  #inPlaylists() { return new Set(this.playlists.list().flatMap((p) => p.trackIds)); }
  #playing() {
    return new Set(Object.values(this.channels.state).map((c) => c.track?.id).filter(Boolean));
  }

  fileSize(t) {
    const f = this.library.filePath(t);
    try { return f ? fs.statSync(f).size : 0; } catch { return 0; }
  }

  stats() {
    const tracks = this.library.list();
    const cands = new Set(this.candidates().map((t) => t.id));
    let total = 0, files = 0, reclaimable = 0, archived = 0;
    for (const t of tracks) {
      const size = this.fileSize(t);
      if (t.file) { files++; total += size; }
      if (cands.has(t.id)) reclaimable += size;
      if (t.status === "archived") archived++;
    }
    let disk = null;
    try {
      const s = fs.statfsSync(this.library.mediaDir);
      disk = { free: s.bavail * s.bsize, size: s.blocks * s.bsize };
    } catch { /* nicht verfügbar */ }
    return { total, files, reclaimable, candidates: cands.size, archived, disk, lastRun: this.lastRun };
  }

  canArchive(t) { return this.sources.canRestore(t); }

  /**
   * Aufräumen ausführen. action: "archive" | "delete"; ids optional (sonst alle Kandidaten).
   * Tracks, deren Quelle sie nicht wiederherstellen kann, werden beim Archivieren übersprungen,
   * damit nichts unbeabsichtigt verloren geht.
   */
  run(action, ids) {
    const cands = this.candidates();
    const pick = ids ? cands.filter((t) => ids.includes(t.id)) : cands;
    const result = { archived: 0, deleted: 0, skipped: 0, freed: 0 };
    for (const t of pick) {
      const size = this.fileSize(t);
      if (action === "archive") {
        if (!this.canArchive(t)) { result.skipped++; continue; }
        const f = this.library.filePath(t);
        if (f) fs.rmSync(f, { force: true });
        this.library.update(t.id, { file: null, status: "archived" });
        result.archived++;
      } else if (action === "delete") {
        this.onDelete(t.id);
        result.deleted++;
      } else continue;
      result.freed += size;
    }
    this.lastRun = { at: Date.now(), action, ...result };
    if (result.archived || result.deleted) {
      console.log(`[cleanup] ${action}: ${result.archived + result.deleted} Track(s), ${(result.freed / 1e6).toFixed(1)} MB frei`);
    }
    return result;
  }

  /** Automatischer Lauf je nach Modus. */
  auto() {
    const { mode } = this.settings;
    if (mode === "archive" || mode === "delete") this.run(mode);
  }
}
