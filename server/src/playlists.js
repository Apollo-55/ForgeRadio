// Playlists: Speicher (playlists.json) und Abspiel-Steuerung.
// Der Server schaltet selbst weiter: kurz vor Track-Ende (minus Fade) startet der nächste
// Track mit Crossfade. Dadurch sind alle Clients synchron und es läuft auch ohne offene Web-App.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { CHANNEL_IDS } from "./channels.js";

const MAX_TRACKS = 500;

export class PlaylistStore {
  constructor(dataDir) {
    this.file = path.join(dataDir, "playlists.json");
    this.items = new Map();
    this.listeners = new Set();
    try {
      // Playlists von vor den Accounts haben noch keinen Besitzer (ownerId null) – der Admin weist sie zu.
      for (const p of JSON.parse(fs.readFileSync(this.file, "utf8")).playlists ?? []) {
        p.ownerId ??= null;
        this.items.set(p.id, p);
      }
    } catch { /* noch keine Playlists */ }
  }

  #save() {
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify({ version: 2, playlists: [...this.items.values()] }, null, 2));
    fs.renameSync(tmp, this.file);
    for (const fn of this.listeners) fn();
  }

  onChange(fn) { this.listeners.add(fn); }
  offChange(fn) { this.listeners.delete(fn); }

  /** Playlists eines Accounts (ownerId) oder – ohne Angabe – alle. */
  list(ownerId) {
    return [...this.items.values()]
      .filter((p) => ownerId === undefined || p.ownerId === ownerId)
      .sort((a, b) => a.name.localeCompare(b.name, "de"));
  }
  get(id) { return this.items.get(id); }
  getOwned(id, ownerId) { const p = this.items.get(id); return p && p.ownerId === ownerId ? p : undefined; }

  create({ name, kind, ownerId }) {
    const p = {
      id: crypto.randomBytes(6).toString("base64url"),
      ownerId,
      name: cleanName(name) || "Neue Playlist",
      kind: kind === "ambience" ? "ambience" : "music",
      trackIds: [],
      shuffle: false,
      repeat: true,
      createdAt: Date.now(),
    };
    this.items.set(p.id, p);
    this.#save();
    return p;
  }

  update(id, patch) {
    const p = this.items.get(id);
    if (!p) return null;
    if (typeof patch.name === "string" && cleanName(patch.name)) p.name = cleanName(patch.name);
    if (patch.kind) p.kind = patch.kind === "ambience" ? "ambience" : "music";
    if (patch.shuffle != null) p.shuffle = !!patch.shuffle;
    if (patch.repeat != null) p.repeat = !!patch.repeat;
    if (Array.isArray(patch.trackIds)) p.trackIds = patch.trackIds.map(String).slice(0, MAX_TRACKS);
    this.#save();
    return p;
  }

  remove(id) {
    const ok = this.items.delete(id);
    if (ok) this.#save();
    return ok;
  }

  /** Track aus allen Playlists entfernen (z. B. wenn er gelöscht wurde). */
  removeTrack(trackId) {
    let changed = false;
    for (const p of this.items.values()) {
      const before = p.trackIds.length;
      p.trackIds = p.trackIds.filter((t) => t !== trackId);
      changed ||= p.trackIds.length !== before;
    }
    if (changed) this.#save();
  }

  /** In allen Playlists eine Track-ID durch eine andere ersetzen (Doppelte entfallen). */
  replaceTrack(oldId, newId) {
    for (const p of this.items.values()) {
      if (!p.trackIds.includes(oldId)) continue;
      p.trackIds = [...new Set(p.trackIds.map((t) => (t === oldId ? newId : t)))];
    }
    this.#save();
  }

  setOwner(id, ownerId) {
    const p = this.items.get(id);
    if (p) { p.ownerId = ownerId; this.#save(); }
  }

  removeOwner(ownerId) {
    for (const p of [...this.items.values()]) if (p.ownerId === ownerId) this.items.delete(p.id);
    this.#save();
  }
}

const cleanName = (s) => String(s ?? "").trim().slice(0, 80);

function shuffled(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = crypto.randomInt(i + 1);
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

/** Spielt Playlists auf den Kanälen ab. */
export class PlaylistPlayer {
  /** deps: { channels, library, store, playable(track), canRestore(track), prepare(track) } */
  constructor({ channels, library, store, playable, canRestore, prepare }) {
    this.channels = channels;
    this.library = library;
    this.store = store;
    this.playable = playable;
    this.canRestore = canRestore;
    this.prepare = prepare; // archivierte Tracks vor dem Abspielen neu laden
    this.queues = Object.fromEntries(CHANNEL_IDS.map((id) => [id, null])); // { playlistId, order, index, savedLoop }
    this.timers = {};
    this.disposed = false;
    channels.onChange(() => this.#reschedule());
    this.refresh = () => { if (!this.disposed) this.#refreshAll(); };
    store.onChange(this.refresh);
    library.onChange(this.refresh);
  }

  /** Sender wird entfernt (Account gelöscht): Timer stoppen, nicht mehr reagieren. */
  dispose() {
    this.disposed = true;
    for (const id of CHANNEL_IDS) clearTimeout(this.timers[id]);
    this.store.offChange(this.refresh);
    this.library.listeners.delete(this.refresh);
  }

  /** Kann der Track in einer Playlist laufen? (braucht ein Ende → keine Live-Streams) */
  isPlayable(track) {
    if (!track || track.status === "error" || track.live) return false;
    return track.status !== "archived" || this.canRestore(track);
  }

  /** Playlist auf einem Kanal starten; startTrackId optional („ab hier spielen“). */
  start(channelId, playlistId, { startTrackId, fade } = {}) {
    const pl = this.store.get(playlistId);
    if (!pl) throw Object.assign(new Error("Playlist nicht gefunden"), { status: 404 });
    const ids = pl.trackIds.filter((id) => this.isPlayable(this.library.get(id)));
    if (!ids.length) throw Object.assign(new Error("Die Playlist enthält keine abspielbaren Tracks"), { status: 409 });

    let order;
    if (pl.shuffle) {
      order = shuffled(ids);
      if (startTrackId && order.includes(startTrackId)) order = [startTrackId, ...order.filter((x) => x !== startTrackId)];
    } else order = ids;
    const index = Math.max(0, startTrackId ? order.indexOf(startTrackId) : 0);

    const prev = this.queues[channelId];
    const savedLoop = prev ? prev.savedLoop : this.channels.get(channelId).loop;
    this.queues[channelId] = { playlistId, order, index, savedLoop };
    this.#playIndex(channelId, { fade });
  }

  /** Weiter (+1) oder zurück (-1). Zurück nach > 5 s Laufzeit startet den aktuellen Track neu. */
  step(channelId, dir = 1, { auto = false } = {}) {
    const q = this.queues[channelId];
    if (!q) throw Object.assign(new Error("Auf diesem Kanal läuft keine Playlist"), { status: 409 });
    const ch = this.channels.get(channelId);
    if (dir < 0 && this.channels.position(ch) > 5) return this.#playIndex(channelId);

    const pl = this.store.get(q.playlistId);
    for (let tries = 0; tries < q.order.length; tries++) {
      q.index += dir < 0 ? -1 : 1;
      if (q.index >= q.order.length) {
        if (!pl?.repeat) return this.#finish(channelId);
        q.order = pl.shuffle ? shuffled(q.order) : q.order;
        q.index = 0;
      }
      if (q.index < 0) q.index = pl?.repeat ? q.order.length - 1 : 0;
      if (this.isPlayable(this.library.get(q.order[q.index]))) return this.#playIndex(channelId);
    }
    if (auto) this.#finish(channelId);
  }

  /** Manuelle Einzel-Wiedergabe/Stopp beendet den Playlist-Modus; liefert die vorherige Loop-Einstellung. */
  release(channelId) {
    const q = this.queues[channelId];
    this.queues[channelId] = null;
    clearTimeout(this.timers[channelId]);
    return q ? q.savedLoop : undefined;
  }

  /** Track gelöscht oder Import fehlgeschlagen. */
  onTrackGone(trackId) {
    for (const id of CHANNEL_IDS) {
      const ch = this.channels.state[id];
      const q = this.queues[id];
      if (ch.track?.id !== trackId) continue;
      if (q) {
        q.order = q.order.filter((x) => x !== trackId);
        q.index -= 1; // step() geht wieder auf dieselbe Position
        if (q.order.length) { this.step(id, 1, { auto: true }); continue; }
      }
      this.release(id);
      this.channels.stop(id);
    }
  }

  #finish(channelId) {
    const loop = this.release(channelId);
    this.channels.stop(channelId);
    if (loop != null) this.channels.set(channelId, { loop });
  }

  #playIndex(channelId, { fade } = {}) {
    const q = this.queues[channelId];
    const track = this.prepare(this.library.get(q.order[q.index]));
    // In der Playlist wird ein einzelner Track nicht wiederholt – Loop aus.
    this.channels.play(channelId, this.playable(track), { fade, loop: false, playlist: this.#info(channelId) });
  }

  #info(channelId) {
    const q = this.queues[channelId];
    const pl = q && this.store.get(q.playlistId);
    if (!q || !pl) return null;
    let next = null;
    for (let i = 1; i <= q.order.length; i++) {
      let j = q.index + i;
      if (j >= q.order.length) { if (!pl.repeat) break; j %= q.order.length; }
      const t = this.library.get(q.order[j]);
      if (this.isPlayable(t)) { next = t.title; break; }
    }
    return {
      id: pl.id, name: pl.name, index: q.index, count: q.order.length,
      next, shuffle: pl.shuffle, repeat: pl.repeat,
    };
  }

  /** Playlist bearbeitet, während sie läuft: Reihenfolge übernehmen, aktuellen Track behalten. */
  #refreshAll() {
    for (const id of CHANNEL_IDS) {
      const q = this.queues[id];
      if (!q) continue;
      const pl = this.store.get(q.playlistId);
      const current = this.channels.state[id].track?.id;
      if (!pl) { this.release(id); this.channels.setPlaylistInfo(id, null); continue; }
      const ids = pl.trackIds.filter((t) => this.isPlayable(this.library.get(t)) || t === current);
      if (pl.shuffle) {
        // Bisher gespielte bleiben vorne, neue Tracks werden zufällig hinten einsortiert.
        const played = q.order.slice(0, q.index + 1).filter((t) => ids.includes(t));
        const rest = q.order.slice(q.index + 1).filter((t) => ids.includes(t));
        const added = ids.filter((t) => !q.order.includes(t));
        q.order = [...played, ...shuffled([...rest, ...added])];
      } else {
        q.order = ids;
      }
      const at = q.order.indexOf(current);
      // Aktueller Track wurde entfernt → Position davor, damit „weiter“ den Nachfolger spielt.
      q.index = at >= 0 ? at : Math.min(q.index, q.order.length) - 1;
      this.channels.setPlaylistInfo(id, this.#info(id));
    }
  }

  /** Timer für automatisches Weiterschalten neu setzen (nach jeder Zustandsänderung). */
  #reschedule() {
    for (const id of CHANNEL_IDS) {
      clearTimeout(this.timers[id]);
      const q = this.queues[id];
      const ch = this.channels.state[id];
      if (!q || this.disposed) continue;
      // Der Playlist-Modus wurde von außen beendet (z. B. Stopp) → Warteschlange verwerfen.
      if (ch.playlist?.id !== q.playlistId) { this.queues[id] = null; continue; }
      if (!ch.track || !ch.playing || ch.loop) continue;
      const t = this.library.get(ch.track.id);
      if (!t?.duration) continue; // Länge unbekannt → kein automatisches Weiter
      const overlap = Math.min(ch.fade, t.duration * 500);
      const due = ch.startedAt + t.duration * 1000 - overlap - Date.now();
      const playId = ch.playId;
      this.timers[id] = setTimeout(() => {
        if (this.channels.state[id].playId === playId) this.step(id, 1, { auto: true });
      }, Math.max(0, due));
    }
  }
}
