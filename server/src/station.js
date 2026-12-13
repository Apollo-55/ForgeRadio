// Sender: Jeder Account hat einen eigenen Sender mit zwei Kanälen (Musik + Ambience) und eigener
// Playlist-Steuerung. Mehrere Accounts können so gleichzeitig zu verschiedenen Foundry-Welten streamen.
// Sender werden bei Bedarf angelegt und leben nur im Speicher (wie bisher der Kanal-Zustand).
import { Channels, CHANNEL_IDS } from "./channels.js";
import { PlaylistPlayer } from "./playlists.js";

export class Station {
  /** deps: { ownerId, library, playlists, sources } */
  constructor({ ownerId, library, playlists, sources }) {
    this.ownerId = ownerId;
    this.library = library;
    this.sources = sources;
    this.channels = new Channels();
    this.player = new PlaylistPlayer({
      channels: this.channels, library, store: playlists,
      playable: (t) => sources.playable(t),
      canRestore: (t) => sources.canRestore(t),
      prepare: (t) => sources.restore(t),
    });
    // Zuletzt gespielt merken (für das Aufräumen) – bei jedem neuen Play auf einem Kanal.
    this.lastPlayIds = {};
    this.channels.onChange(({ channels: chs }) => {
      for (const [id, c] of Object.entries(chs)) {
        if (!c.playId || this.lastPlayIds[id] === c.playId) continue;
        this.lastPlayIds[id] = c.playId;
        const t = library.get(c.track?.id);
        if (t) library.update(t.id, { lastPlayedAt: Date.now(), playCount: (t.playCount ?? 0) + 1 });
      }
    });
  }

  /** Einzelnen Track starten (beendet Playlist-Modus, lädt Aufgeräumtes neu). */
  playTrack(ch, t, { fade, position } = {}) {
    if (t.status === "error") throw Object.assign(new Error(`Track failed: ${t.error}`), { status: 409 });
    t = this.sources.restore(t);
    const loop = this.player.release(ch);
    this.channels.play(ch, this.sources.playable(t), { fade, position, loop });
  }

  stop(ch, { fade } = {}) {
    const loop = this.player.release(ch);
    this.channels.stop(ch, { fade });
    if (loop != null) this.channels.set(ch, { loop });
  }

  playingTrackIds() {
    return CHANNEL_IDS.map((id) => this.channels.state[id].track?.id).filter(Boolean);
  }

  dispose() {
    for (const id of CHANNEL_IDS) this.player.release(id);
    this.player.dispose();
  }
}

export class Stations {
  /** deps: { library, playlists, sources } */
  constructor(deps) {
    this.deps = deps;
    this.map = new Map(); // ownerId → Station
    this.listeners = new Set();
  }

  /** Bei jeder Zustandsänderung irgendeines Senders: fn(ownerId, snapshot). */
  onState(fn) { this.listeners.add(fn); }

  /** Sender eines Accounts (wird bei Bedarf angelegt). */
  get(ownerId) {
    let s = this.map.get(ownerId);
    if (!s) {
      s = new Station({ ownerId, ...this.deps });
      s.channels.onChange((snap) => { for (const fn of this.listeners) fn(ownerId, snap); });
      this.map.set(ownerId, s);
    }
    return s;
  }

  /** Sender nur, wenn er schon existiert. */
  peek(ownerId) { return this.map.get(ownerId); }

  all() { return [...this.map.values()]; }

  remove(ownerId) {
    this.map.get(ownerId)?.dispose();
    this.map.delete(ownerId);
  }

  playingTrackIds() { return new Set(this.all().flatMap((s) => s.playingTrackIds())); }
}
