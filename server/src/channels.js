// Wiedergabezustand der Kanäle. Der Server ist die einzige Quelle der Wahrheit,
// die Foundry-Clients rechnen die Abspielposition aus startedAt selbst aus.
import crypto from "node:crypto";

export const CHANNEL_IDS = ["music", "ambience"];

function blank(id) {
  return {
    id,
    track: null,       // { id, title, url, live, duration }
    playId: null,      // ändert sich bei jedem Play → Clients starten neu
    playing: false,
    startedAt: null,   // Server-ms, zu dem Position 0 gewesen wäre
    pausedAt: null,    // Position (s) während Pause
    volume: id === "music" ? 0.8 : 0.6,
    loop: true,
    fade: 2000,        // Crossfade-Dauer in ms
    playlist: null,    // { id, name, index, count, next, shuffle, repeat } während eine Playlist läuft
  };
}

export class Channels {
  constructor() {
    this.state = Object.fromEntries(CHANNEL_IDS.map((id) => [id, blank(id)]));
    this.listeners = new Set();
  }

  onChange(fn) { this.listeners.add(fn); }
  #emit() { for (const fn of this.listeners) fn(this.snapshot()); }

  snapshot() { return { serverTime: Date.now(), channels: structuredClone(this.state) }; }

  get(id) {
    const ch = this.state[id];
    if (!ch) throw Object.assign(new Error(`Unbekannter Kanal: ${id}`), { status: 404 });
    return ch;
  }

  position(ch) {
    if (!ch.track) return 0;
    if (!ch.playing) return ch.pausedAt ?? 0;
    return (Date.now() - ch.startedAt) / 1000;
  }

  play(id, track, { fade, position = 0, playlist = null, loop } = {}) {
    const ch = this.get(id);
    ch.track = track;
    ch.playlist = playlist;
    if (loop != null) ch.loop = !!loop;
    ch.playId = crypto.randomBytes(6).toString("base64url");
    ch.playing = true;
    ch.startedAt = Date.now() - position * 1000;
    ch.pausedAt = null;
    if (fade != null) ch.fade = clamp(+fade, 0, 15000);
    this.#emit();
  }

  stop(id, { fade } = {}) {
    const ch = this.get(id);
    ch.track = null;
    ch.playlist = null;
    ch.playId = null;
    ch.playing = false;
    ch.startedAt = null;
    ch.pausedAt = null;
    if (fade != null) ch.fade = clamp(+fade, 0, 15000);
    this.#emit();
  }

  pause(id) {
    const ch = this.get(id);
    if (!ch.track || !ch.playing) return;
    if (ch.track.live) return this.stop(id);
    ch.pausedAt = this.position(ch);
    ch.playing = false;
    this.#emit();
  }

  resume(id) {
    const ch = this.get(id);
    if (!ch.track || ch.playing) return;
    ch.startedAt = Date.now() - (ch.pausedAt ?? 0) * 1000;
    ch.pausedAt = null;
    ch.playing = true;
    this.#emit();
  }

  seek(id, position) {
    const ch = this.get(id);
    if (!ch.track || ch.track.live) return;
    position = Math.max(0, +position || 0);
    if (ch.playing) ch.startedAt = Date.now() - position * 1000;
    else ch.pausedAt = position;
    this.#emit();
  }

  set(id, { volume, loop, fade }) {
    const ch = this.get(id);
    if (volume != null) ch.volume = clamp(+volume, 0, 1);
    if (loop != null) ch.loop = !!loop;
    if (fade != null) ch.fade = clamp(+fade, 0, 15000);
    this.#emit();
  }

  /** Playlist-Anzeige aktualisieren (z. B. „nächster Titel“), ohne die Wiedergabe zu ändern. */
  setPlaylistInfo(id, info) {
    const ch = this.get(id);
    if (JSON.stringify(ch.playlist) === JSON.stringify(info)) return;
    ch.playlist = info;
    this.#emit();
  }

  // Wird ein Track gelöscht, darf er nicht weiterlaufen.
  dropTrack(trackId) {
    for (const id of CHANNEL_IDS) if (this.state[id].track?.id === trackId) this.stop(id);
  }

  // Titel/Dauer eines laufenden Tracks nachziehen (z. B. wenn der Import Infos liefert).
  // Die playId bleibt gleich → die Clients spielen ohne Unterbrechung weiter.
  // Ein laufender Import bleibt für diesen Play „live“; erst beim nächsten Play kann gespult werden.
  refreshTrack(track) {
    let changed = false;
    for (const id of CHANNEL_IDS) {
      const t = this.state[id].track;
      if (t?.id !== track.id) continue;
      if (t.title !== track.title) { t.title = track.title; changed = true; }
      if (!t.live && track.duration && t.duration !== track.duration) { t.duration = track.duration; changed = true; }
    }
    if (changed) this.#emit();
  }
}

function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo)); }
