// Quellen-Registry: lädt alle Quell-Module und gibt ihnen eine einheitliche Schnittstelle (ctx).
// Eingebaute Quellen liegen in diesem Ordner, eigene können zusätzlich in SOURCES_DIR
// (Standard: /data/sources) abgelegt werden – ohne Neubau des Containers.
// Wie man eine Quelle schreibt: siehe SOURCES.md im Projekt-Hauptordner.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const BUILTIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const FIELD_TYPES = new Set(["text", "url", "file", "select", "textarea"]);

export class SourceRegistry {
  /** core: { library, transcode, probeDuration, onTrackFailed, onTrackUpdated, httpError } */
  constructor(core) {
    this.core = core;
    this.sources = new Map();
  }

  async loadAll(extraDir) {
    await this.#loadDir(BUILTIN_DIR, true);
    if (extraDir && fs.existsSync(extraDir)) await this.#loadDir(extraDir, false);
    console.log(`[sources] geladen: ${[...this.sources.keys()].join(", ")}`);
  }

  async #loadDir(dir, builtin) {
    const files = fs.readdirSync(dir)
      .filter((f) => /\.m?js$/.test(f) && f !== "index.js" && !f.startsWith("_"))
      .sort();
    for (const f of files) {
      try {
        const mod = await import(pathToFileURL(path.join(dir, f)).href);
        this.register(mod.default, { builtin, file: f });
      } catch (err) {
        console.error(`[sources] ${f} nicht geladen: ${err.message}`);
      }
    }
  }

  register(src, meta = {}) {
    if (!src || typeof src !== "object") throw new Error("kein Default-Export");
    if (!/^[a-z0-9-]{2,32}$/.test(src.id ?? "")) throw new Error(`ungültige id „${src.id}“`);
    if (typeof src.add !== "function") throw new Error(`${src.id}: add() fehlt`);
    for (const f of src.fields ?? []) {
      if (!f.name || !FIELD_TYPES.has(f.type)) throw new Error(`${src.id}: ungültiges Feld ${JSON.stringify(f)}`);
    }
    if (this.sources.has(src.id)) {
      // Eigene Quellen dürfen eingebaute bewusst ersetzen.
      if (meta.builtin) throw new Error(`doppelte id „${src.id}“`);
      console.log(`[sources] ${meta.file} ersetzt eingebaute Quelle „${src.id}“`);
    }
    this.sources.set(src.id, { src, ctx: this.#context(src), meta });
  }

  get(id) {
    const s = this.sources.get(id);
    if (!s) throw this.core.httpError(404, `Unbekannte Quelle: ${id}`);
    return s;
  }

  /** Beschreibung für die Web-UI (ohne Funktionen). */
  describe() {
    return [...this.sources.values()]
      .map(({ src }) => ({
        id: src.id,
        label: src.label ?? src.id,
        description: src.description ?? "",
        order: src.order ?? 100,
        fields: src.fields ?? [],
        actions: src.actions ?? [{ id: "add", label: "Hinzufügen", primary: true }],
        browsable: typeof src.browse === "function",
        restorable: typeof src.restore === "function",
        credit: src.credit ?? null,
      }))
      .sort((a, b) => a.order - b.order || a.label.localeCompare(b.label));
  }

  async add(id, { input, files, kind, action }) {
    const { src, ctx } = this.get(id);
    const actions = src.actions ?? [{ id: "add" }];
    const act = actions.find((a) => a.id === action) ?? actions[0];
    for (const f of src.fields ?? []) {
      if (f.required && f.type !== "file" && !String(input[f.name] ?? "").trim()) {
        throw this.core.httpError(400, `${f.label ?? f.name} fehlt`);
      }
    }
    const result = await src.add({ input, files: files ?? [], kind, action: act.id }, ctx);
    const tracks = [].concat(result ?? []).filter(Boolean);
    return { tracks, play: !!act.play };
  }

  async browse(id, query) {
    const { src, ctx } = this.get(id);
    if (typeof src.browse !== "function") throw this.core.httpError(404, "Diese Quelle hat keinen Katalog");
    const items = await src.browse({ query: String(query ?? "") }, ctx);
    return (items ?? []).slice(0, 200);
  }

  /** Kann die Quelle einen archivierten Track (Datei aufgeräumt) neu laden? */
  canRestore(track) {
    return typeof this.sources.get(track.source)?.src.restore === "function";
  }

  /** Archivierten Track neu laden; er ist danach sofort (während des Imports) abspielbar. */
  restore(track) {
    if (track.status !== "archived") return track;
    const s = this.sources.get(track.source);
    if (typeof s?.src.restore !== "function") {
      throw this.core.httpError(409, `„${track.title}“ wurde aufgeräumt und kann nicht neu geladen werden`);
    }
    s.src.restore(track, s.ctx);
    return this.core.library.get(track.id);
  }

  /** Abspiel-Infos für einen Track (lokal, extern oder von der Quelle aufgelöst). */
  playable(track) {
    const base = {
      id: track.id,
      title: track.title,
      source: track.source,
      duration: track.duration,
      live: !!track.live || track.status === "importing",
    };
    if (track.file || track.status === "importing") return { ...base, url: `/media/${track.id}` };
    const s = this.sources.get(track.source);
    const resolved = s?.src.resolve?.(track, s.ctx);
    return { ...base, url: resolved?.url ?? track.url, live: resolved?.live ?? base.live };
  }

  #context(src) {
    const { library, transcode, probeDuration, onTrackFailed, onTrackUpdated, httpError } = this.core;
    const envPrefix = `SOURCE_${src.id.toUpperCase().replace(/-/g, "_")}_`;
    const ctx = {
      sourceId: src.id,
      mediaDir: library.mediaDir,
      log: (...a) => console.log(`[${src.id}]`, ...a),
      error: (status, message) => httpError(status, message),
      config: (name, fallback) => process.env[envPrefix + name] ?? fallback,

      createTrack: (data) => library.add({ ...data, source: src.id }),
      updateTrack: (id, patch) => {
        const t = library.update(id, patch);
        if (t) onTrackUpdated(t);
        return t;
      },
      findTrack: (pred) => library.list().find((t) => t.source === src.id && pred(t)),
      probeDuration,

      /**
       * Track im Hintergrund in eine lokale MP3 umwandeln.
       * input: { command, args } | { url }
       */
      import: (track, input, { errorHint } = {}) => {
        library.update(track.id, { status: "importing", error: null });
        return transcode({ id: track.id, mediaDir: library.mediaDir, input, errorHint })
          .then(async ({ file }) => {
            if (!library.get(track.id)) return; // inzwischen gelöscht
            const duration = await probeDuration(path.join(library.mediaDir, file));
            const t = library.update(track.id, {
              status: "ready", file, ...(duration ? { duration } : {}),
            });
            onTrackUpdated(t);
          })
          .catch((err) => {
            if (!library.get(track.id)) return;
            console.warn(`[${src.id}] Import ${track.id}: ${err.message}`);
            library.update(track.id, { status: "error", error: err.message });
            onTrackFailed(track.id);
          });
      },
    };
    return Object.freeze(ctx);
  }
}
