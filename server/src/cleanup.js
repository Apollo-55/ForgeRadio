// Aufräumen: Importe, die lange nicht gespielt wurden, markieren, archivieren oder löschen.
//
//   markieren   → Track bekommt in der Web-App ein Kennzeichen, sonst passiert nichts
//   archivieren → Audiodatei wird gelöscht, der Eintrag bleibt. Beim nächsten Abspielen lädt
//                 die Quelle ihn neu (nur Quellen mit restore(), z. B. YouTube)
//   löschen     → Datei und Eintrag werden entfernt
//
// Nie betroffen: eigene Uploads, angepinnte Tracks, Tracks in Playlists, laufende Tracks.
// Das Aufräumen ist eine Admin-Aufgabe und gilt für den ganzen Server.
import fs from "node:fs";
import path from "node:path";

const DAY = 24 * 60 * 60 * 1000;
export const MODES = ["off", "mark", "archive", "delete"];
const DEFAULTS = { days: 60, mode: "mark" };
const PROTECTED_SOURCES = new Set(["upload"]);

export class Cleanup {
  /** deps: { dataDir, library, playlists, sources, playing() → Set<trackId>, onDelete(trackId) } */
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

  // Aufgeräumt wird pro Audioquelle (media), denn eine Datei kann von mehreren Accounts
  // verknüpft sein. Sie gilt erst als ungenutzt, wenn sie bei keinem gespielt wurde, und ist
  // geschützt, sobald sie bei irgendeinem Account angepinnt, in einer Playlist oder auf Sendung ist.

  /** Letzte Nutzung über alle verknüpften Tracks. */
  lastUsed(m, linked = this.library.tracksOfMedia(m.id)) {
    return Math.max(m.createdAt ?? 0, ...linked.map((t) => t.lastPlayedAt ?? t.createdAt));
  }

  /** Warum ist eine Audioquelle geschützt? (null = darf aufgeräumt werden) */
  protection(m, linked = this.library.tracksOfMedia(m.id), inPlaylist = this.#inPlaylists(), playing = this.playing()) {
    if (PROTECTED_SOURCES.has(m.source)) return "eigener Upload";
    if (linked.some((t) => t.pinned)) return "angepinnt";
    if (linked.some((t) => inPlaylist.has(t.id))) return "in einer Playlist";
    if (linked.some((t) => playing.has(t.id))) return "läuft gerade";
    return null;
  }

  /** Lange ungenutzte, lokal gespeicherte Importe (media-Objekte, mit Infos für die Anzeige). */
  candidates() {
    if (this.settings.mode === "off") return [];
    const limit = Date.now() - this.settings.days * DAY;
    const inPl = this.#inPlaylists();
    const playing = this.playing();
    const out = [];
    for (const m of this.library.mediaList()) {
      if (!m.file || m.status !== "ready") continue;
      const linked = this.library.tracksOfMedia(m.id);
      const used = this.lastUsed(m, linked);
      if (used >= limit || this.protection(m, linked, inPl, playing)) continue;
      out.push({ media: m, linked, lastUsed: used });
    }
    return out;
  }

  /** IDs der Tracks, deren Datei als ungenutzt markiert ist. */
  staleTrackIds() {
    return new Set(this.candidates().flatMap((c) => c.linked.map((t) => t.id)));
  }

  #inPlaylists() { return new Set(this.playlists.list().flatMap((p) => p.trackIds)); }

  fileSize(m) { return this.library.fileSize(m); }

  stats() {
    const media = this.library.mediaList();
    const cands = this.candidates();
    let total = 0, files = 0, archived = 0;
    for (const m of media) {
      if (m.file) { files++; total += this.fileSize(m); }
      if (m.status === "archived") archived++;
    }
    const reclaimable = cands.reduce((s, c) => s + this.fileSize(c.media), 0);
    let disk = null;
    try {
      const s = fs.statfsSync(this.library.mediaDir);
      disk = { free: s.bavail * s.bsize, size: s.blocks * s.bsize };
    } catch { /* nicht verfügbar */ }
    return { total, files, reclaimable, candidates: cands.length, archived, disk, lastRun: this.lastRun };
  }

  canArchive(m) { return this.sources.canRestore(m); }

  /**
   * Aufräumen ausführen. action: "archive" | "delete"; ids (media-IDs) optional, sonst alle Kandidaten.
   * Archivieren löscht nur die Datei (alle verknüpften Einträge bleiben); Löschen entfernt die
   * Einträge bei allen Accounts. Quellen, die nicht neu laden können, werden beim Archivieren
   * übersprungen, damit nichts unbeabsichtigt verloren geht.
   */
  run(action, ids) {
    const cands = this.candidates();
    const pick = ids ? cands.filter((c) => ids.includes(c.media.id)) : cands;
    const result = { archived: 0, deleted: 0, skipped: 0, freed: 0 };
    for (const { media: m, linked } of pick) {
      const size = this.fileSize(m);
      if (action === "archive") {
        if (!this.canArchive(m)) { result.skipped++; continue; }
        const f = this.library.filePath(m);
        if (f) fs.rmSync(f, { force: true });
        this.library.updateMedia(m.id, { file: null, status: "archived" });
        result.archived++;
      } else if (action === "delete") {
        for (const t of linked) this.onDelete(t.id);
        result.deleted++;
      } else continue;
      result.freed += size;
    }
    this.lastRun = { at: Date.now(), action, ...result };
    if (result.archived || result.deleted) {
      console.log(`[cleanup] ${action}: ${result.archived + result.deleted} Datei(en), ${(result.freed / 1e6).toFixed(1)} MB frei`);
    }
    return result;
  }

  /** Automatischer Lauf je nach Modus. */
  auto() {
    const { mode } = this.settings;
    if (mode === "archive" || mode === "delete") this.run(mode);
  }
}
