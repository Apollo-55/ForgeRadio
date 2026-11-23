// Persistente Bibliothek (library.json im Datenverzeichnis).
//
// Zwei Ebenen:
//   media  – die eigentliche Audioquelle (Datei oder URL), von allen Accounts geteilt.
//            Dieselbe Quelle (gleicher Schlüssel, z. B. YouTube-Link oder Datei-Hash) wird nur
//            einmal gespeichert.
//   tracks – der Eintrag in der Bibliothek eines Accounts (Titel, Tags, Kanal, Anpinnen …),
//            verweist auf ein media-Objekt.
// Eine Audiodatei wird erst gelöscht, wenn kein Track mehr auf sie verweist.
//
// Nach außen (API, Quellen, Kanäle) gibt es nur „Track-Ansichten“: Track + Media zusammengeführt.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const MEDIA_FIELDS = ["file", "url", "live", "duration", "status", "error", "data"];
const TRACK_FIELDS = ["title", "kind", "tags", "pinned", "lastPlayedAt", "playCount"];

export class Library {
  constructor(dataDir) {
    this.dataDir = dataDir;
    this.mediaDir = path.join(dataDir, "media");
    this.file = path.join(dataDir, "library.json");
    fs.mkdirSync(this.mediaDir, { recursive: true });
    this.media = new Map();  // mediaId → media
    this.tracks = new Map(); // trackId → track
    this.listeners = new Set();
    this.#load();
  }

  #load() {
    if (!fs.existsSync(this.file)) return;
    let data;
    try {
      data = JSON.parse(fs.readFileSync(this.file, "utf8"));
    } catch (err) {
      console.error("[library] library.json nicht lesbar:", err.message);
      return;
    }
    if ((data.version ?? 1) >= 3) {
      for (const m of data.media ?? []) this.media.set(m.id, m);
      for (const t of data.tracks ?? []) if (this.media.has(t.mediaId)) this.tracks.set(t.id, t);
    } else {
      // Alte Bibliothek (ein Account): jeder Track bekommt ein eigenes media-Objekt mit derselben ID,
      // damit Dateinamen und /media/-Adressen gleich bleiben. Besitzer: noch keiner (Admin weist zu).
      for (const t of data.tracks ?? []) {
        if (t.origin && !t.data) { t.data = { origin: t.origin }; delete t.origin; } // v0.1
        t.data ??= {};
        this.media.set(t.id, {
          id: t.id, source: t.source, key: legacyKey(t), title: t.title,
          file: t.file ?? null, url: t.url ?? null, live: !!t.live, duration: t.duration ?? null,
          status: t.status ?? "ready", error: t.error ?? null, data: t.data, createdAt: t.createdAt ?? Date.now(),
        });
        this.tracks.set(t.id, {
          id: t.id, ownerId: null, mediaId: t.id, title: t.title, kind: t.kind, tags: t.tags ?? [],
          pinned: !!t.pinned, lastPlayedAt: t.lastPlayedAt ?? null, playCount: t.playCount ?? 0,
          createdAt: t.createdAt ?? Date.now(),
        });
      }
      if (this.tracks.size) console.log(`[library] ${this.tracks.size} Track(s) aus der alten Bibliothek übernommen (noch keinem Account zugewiesen).`);
    }
    for (const m of this.media.values()) {
      // Ein beim letzten Stopp unterbrochener Import ist kaputt.
      if (m.status === "importing") { m.status = "error"; m.error = "Import unterbrochen"; }
      m.data ??= {};
    }
    if ((data.version ?? 1) < 3) this.#save(null);
  }

  /** Speichern und Listener informieren. owners: Set der betroffenen Accounts (null = alle). */
  #save(owners) {
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify({
      version: 3, media: [...this.media.values()], tracks: [...this.tracks.values()],
    }, null, 2));
    fs.renameSync(tmp, this.file);
    for (const fn of this.listeners) fn(owners);
  }

  onChange(fn) { this.listeners.add(fn); }

  static newId() { return crypto.randomBytes(9).toString("base64url"); }

  // ---------- Ansichten ----------

  #view(t) {
    const m = this.media.get(t.mediaId);
    if (!m) return undefined;
    return {
      id: t.id, mediaId: m.id, ownerId: t.ownerId, source: m.source,
      title: t.title, kind: t.kind, tags: t.tags,
      file: m.file, url: m.url, live: m.live, duration: m.duration,
      status: m.status, error: m.error, data: m.data,
      pinned: t.pinned, lastPlayedAt: t.lastPlayedAt, playCount: t.playCount, createdAt: t.createdAt,
    };
  }

  /** Tracks eines Accounts (ownerId) oder – ohne Angabe – alle. */
  list(ownerId) {
    const out = [];
    for (const t of this.tracks.values()) {
      if (ownerId !== undefined && t.ownerId !== ownerId) continue;
      const v = this.#view(t);
      if (v) out.push(v);
    }
    return out.sort((a, b) => b.createdAt - a.createdAt);
  }

  get(id) { const t = this.tracks.get(id); return t ? this.#view(t) : undefined; }

  /** Track nur, wenn er diesem Account gehört. */
  getOwned(id, ownerId) {
    const t = this.tracks.get(id);
    return t && t.ownerId === ownerId ? this.#view(t) : undefined;
  }

  getMedia(id) { return this.media.get(id); }
  mediaList() { return [...this.media.values()]; }
  tracksOfMedia(mediaId) { return this.list().filter((t) => t.mediaId === mediaId); }
  owners() { return new Set([...this.tracks.values()].map((t) => t.ownerId)); }

  // ---------- Ändern ----------

  /**
   * Track für einen Account anlegen. Gibt es schon ein media-Objekt mit gleicher Quelle und
   * gleichem Schlüssel (data.key), wird es verknüpft statt neu angelegt → Ergebnis hat linked: true.
   * Hat der Account diese Quelle schon, kommt sein vorhandener Track zurück (existing: true).
   * data.ownTitle: Titel stammt vom Account (Dateiname, Eingabe), nicht von der Quelle.
   */
  add(data, ownerId) {
    const key = data.key ? String(data.key).slice(0, 2000) : null;
    let media = key
      ? [...this.media.values()].find((m) => m.source === data.source && m.key === key && m.status !== "error")
      : null;
    if (media) {
      const own = [...this.tracks.values()].find((t) => t.ownerId === ownerId && t.mediaId === media.id);
      if (own) return { ...this.#view(own), existing: true };
    }
    const linked = !!media;
    if (!media) {
      media = {
        id: Library.newId(),
        source: data.source,              // ID des Quell-Moduls
        key,                              // Wiedererkennung derselben Quelle (Duplikate)
        title: String(data.title || "Unbenannt").slice(0, 200), // Titel laut Quelle
        file: data.file ?? null,          // Dateiname in /data/media (lokal)
        url: data.url ?? null,            // externe URL (ohne lokale Datei)
        live: !!data.live,                // nicht spulbar (Streams)
        duration: data.duration ?? null,  // Sekunden
        status: data.status ?? "ready",   // ready | importing | error | archived (Datei aufgeräumt)
        error: null,
        data: data.data ?? {},            // quellspezifische Zusatzinfos
        createdAt: Date.now(),
      };
      this.media.set(media.id, media);
    }
    const track = {
      id: Library.newId(),
      ownerId,
      mediaId: media.id,
      // Verknüpft: Titel laut Quelle übernehmen – außer der Account hat ihn selbst vergeben (ownTitle).
      title: linked && !data.ownTitle ? media.title : String(data.title || "Unbenannt").slice(0, 200),
      kind: data.kind === "ambience" ? "ambience" : "music",
      tags: data.tags ?? [],
      pinned: false,                      // vom Aufräumen ausgenommen
      lastPlayedAt: null,
      playCount: 0,
      createdAt: Date.now(),
    };
    this.tracks.set(track.id, track);
    this.#save(new Set([ownerId]));
    return { ...this.#view(track), linked };
  }

  /**
   * Änderung durch eine Quelle (Import fertig, Titel/Länge ermittelt …): Media-Felder gelten für
   * alle verknüpften Tracks. Ein neuer Titel ersetzt ihn bei allen, die ihn nicht selbst geändert haben.
   * Gibt alle betroffenen Track-Ansichten zurück.
   */
  updateFromSource(trackId, patch) {
    const t = this.tracks.get(trackId);
    if (!t) return [];
    return this.updateMedia(t.mediaId, patch, { trackId });
  }

  updateMedia(mediaId, patch, { trackId } = {}) {
    const m = this.media.get(mediaId);
    if (!m) return [];
    const linked = [...this.tracks.values()].filter((t) => t.mediaId === mediaId);
    for (const k of MEDIA_FIELDS) if (k in patch) m[k] = patch[k];
    if (typeof patch.title === "string" && patch.title.trim()) {
      const title = patch.title.trim().slice(0, 200);
      for (const t of linked) if (t.title === m.title || t.id === trackId) t.title = title;
      m.title = title;
    }
    for (const t of linked) for (const k of ["kind", "tags"]) if (t.id === trackId && k in patch) t[k] = patch[k];
    this.#save(new Set(linked.map((t) => t.ownerId)));
    return linked.map((t) => this.#view(t));
  }

  /** Änderung am Eintrag eines Accounts (Titel, Tags, Anpinnen, Statistik). */
  update(id, patch) {
    const t = this.tracks.get(id);
    if (!t) return null;
    for (const k of TRACK_FIELDS) if (k in patch) t[k] = patch[k];
    this.#save(new Set([t.ownerId]));
    return this.#view(t);
  }

  /** Track entfernen; die Datei nur, wenn kein anderer Track mehr darauf verweist. */
  remove(id) {
    const t = this.tracks.get(id);
    if (!t) return false;
    this.tracks.delete(id);
    this.#dropMediaIfUnused(t.mediaId);
    this.#save(new Set([t.ownerId]));
    return true;
  }

  #dropMediaIfUnused(mediaId) {
    for (const t of this.tracks.values()) if (t.mediaId === mediaId) return;
    const m = this.media.get(mediaId);
    if (!m) return;
    if (m.file) fs.rm(path.join(this.mediaDir, m.file), { force: true }, () => {});
    this.media.delete(mediaId);
  }

  /** Track einem anderen Account geben (Altbestand zuweisen). */
  setOwner(id, ownerId) {
    const t = this.tracks.get(id);
    if (!t) return;
    const from = t.ownerId;
    t.ownerId = ownerId;
    this.#save(new Set([from, ownerId]));
  }

  /** Track des Accounts, der auf dieses media-Objekt verweist. */
  ownTrackOfMedia(ownerId, mediaId) {
    for (const t of this.tracks.values()) if (t.ownerId === ownerId && t.mediaId === mediaId) return t.id;
    return null;
  }

  /** Schlüssel nachtragen (z. B. Datei-Hash alter Uploads), damit Duplikate erkannt werden. */
  setKey(mediaId, key) {
    const m = this.media.get(mediaId);
    if (!m || m.key) return;
    m.key = key;
    this.#save(new Set());
  }

  filePath(trackOrMedia) { return trackOrMedia.file ? path.join(this.mediaDir, trackOrMedia.file) : null; }

  /** Dateigröße (0, wenn nicht lokal). */
  fileSize(trackOrMedia) {
    const f = this.filePath(trackOrMedia);
    try { return f ? fs.statSync(f).size : 0; } catch { return 0; }
  }

  /** Speicherbelegung eines Accounts (geteilte Dateien zählen bei jedem mit). */
  usage(ownerId) {
    let bytes = 0, tracks = 0;
    for (const t of this.tracks.values()) {
      if (t.ownerId !== ownerId) continue;
      tracks++;
      const m = this.media.get(t.mediaId);
      if (m) bytes += this.fileSize(m);
    }
    return { tracks, bytes };
  }
}

/** Schlüssel für Einträge aus einer alten Bibliothek. */
function legacyKey(t) {
  if (t.source === "youtube" && t.data?.origin) return t.data.origin;
  if ((t.source === "tabletopaudio" || t.source === "stream") && t.url) return t.url;
  return null; // Uploads: Hash wird beim Start im Hintergrund nachgetragen
}

/** SHA-256 einer Datei (für die Duplikat-Erkennung von Uploads). */
export function hashFile(file) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash("sha256");
    fs.createReadStream(file).on("data", (d) => h.update(d)).on("error", reject)
      .on("end", () => resolve("sha256:" + h.digest("hex")));
  });
}
