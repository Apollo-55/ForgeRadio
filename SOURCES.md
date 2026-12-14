# Writing Custom Source Plugins

Each source is **a single JavaScript file**. The server loads it automatically on startup, and the web UI builds a dedicated tab for it with form fields, action buttons, and an optional searchable catalog. You do not need to modify the core server or frontend.

There are two locations for source plugins:

| Location | Purpose |
|---|---|
| `server/src/sources/` | Built-in sources; changes require `docker compose up -d --build` |
| `./data/sources/` (volume) | **Custom sources without rebuilding:** drop a file in and run `docker compose restart` |

Files starting with `_` are ignored. A custom source with the same `id` as a built-in source replaces it.

> Sources run with full server privileges. Only place code in `./data/sources/` that you trust.

## Skeleton

```js
// data/sources/my-source.js
export default {
  id: "my-source",               // a-z, 0-9, "-"; stored in the library
  label: "My Source",            // Tab label
  description: "Short help text shown below the form.",
  order: 50,                     // Tab order (smaller = further left)

  // Form fields. Types: text, url, textarea, select (options: [{value,label}]), file (multiple, accept)
  fields: [
    { name: "url", type: "url", label: "Link", placeholder: "https://…", required: true },
  ],

  // Buttons. play: true → the first returned track starts playing immediately on its channel.
  actions: [
    { id: "play", label: "Add & play", primary: true, play: true },
    { id: "add",  label: "Add only" },
  ],

  // Required: creates one or more tracks.
  async add({ input, files, kind, action }, ctx) {
    return ctx.createTrack({ title: "…", kind, url: input.url });
  },

  // Optional: searchable catalog → list with "+ Add" and "▶".
  // Each item's `input` object is passed to add() when clicked.
  async browse({ query }, ctx) {
    // preview (optional): audio URL for the 🎧 local preview button in the GM's browser
    return [{ title: "…", subtitle: "…", image: null, kind: "ambience", preview: "https://…", input: { url: "…" } }];
  },

  // Optional: re-download an archived track. Without restore(), tracks from this source
  // can only be deleted during cleanup, not archived.
  restore(track, ctx) {
    ctx.import(track, { url: track.data.origin });
  },

  // Optional: resolve the playback URL just-in-time when playing (e.g. expiring signed URLs).
  resolve(track, ctx) {
    return { url: track.url, live: false };
  },
};
```

## What `add()` receives

| Parameter | Contents |
|---|---|
| `input` | Form field values as strings, e.g. `input.url` |
| `files` | Uploaded files (only for a `file` field): `{ path, filename, originalname, size }`. Already stored in `/data/media`. |
| `kind` | `"music"` or `"ambience"` (selected in the form) |
| `action` | `id` of the clicked button |

## What `ctx` provides

| Helper | Purpose |
|---|---|
| `ctx.createTrack({ title, kind, url?, file?, live?, duration?, tags?, data?, status?, key?, ownTitle? })` | Create a track in the signed-in account's library. `url` = stream externally. `file` = file in `/data/media`. `live: true` = not seekable. `data` = arbitrary plugin metadata. **`key`** = source identifier (e.g. URL or file hash): if any account already has it, it is linked instead of duplicated and the result has `linked: true` (or `existing: true` if this account already has it) — skip downloading in that case. `ownTitle: true` = title came from the user, not the source. |
| `ctx.updateTrack(id, patch)` | Update title, duration, etc. later (applies to all accounts linked to the source); updates a currently playing track live |
| `ctx.findTrack(t => …)` | Find an existing track from this source in the current account's library |
| `ctx.import(track, input, { errorHint })` | **Transcode in the background to a local MP3.** The track plays while importing. The resulting file is shared across linked tracks. `input` = `{ url }` (ffmpeg reads directly) or `{ command, args }` (stdout of a process, e.g. `yt-dlp`). Core handles status and errors. |
| `ctx.probeDuration(path)` | Measure duration of a file or URL in seconds (`ffprobe`) |
| `ctx.config(name, fallback)` | Read environment variable `SOURCE_<ID>_<NAME>`, e.g. `SOURCE_MY_SOURCE_API_KEY` |
| `ctx.error(status, text)` | Throw a user-facing error shown in the UI: `throw ctx.error(400, "…")` |
| `ctx.log(...)` | Log output prefixed with the source ID |
| `ctx.mediaDir` | Path to `/data/media` |

## Example: SoundCloud, Bandcamp & more via yt-dlp

`yt-dlp` supports [over 1,000 sites](https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md) besides YouTube. This plugin makes them all importable:

```js
// data/sources/ytdlp.js
export default {
  id: "ytdlp",
  label: "Other Sites",
  description: "SoundCloud, Bandcamp, Vimeo … – anything yt-dlp supports.",
  order: 15,
  fields: [{ name: "url", type: "url", label: "Link", placeholder: "https://soundcloud.com/…", required: true }],
  actions: [
    { id: "play", label: "Import & play", primary: true, play: true },
    { id: "add", label: "Import only" },
  ],
  async add({ input, kind }, ctx) {
    const url = input.url.trim();
    const track = ctx.createTrack({ title: new URL(url).hostname + " …", kind, status: "importing", data: { origin: url } });
    this.restore(track, ctx);
    return track;
  },
  restore(track, ctx) {
    const args = ["--no-playlist", "-q", "-f", "bestaudio/best", "-o", "-", track.data.origin];
    ctx.import(track, { command: "yt-dlp", args });
  },
};
```

## Example: static web radio station list

```js
// data/sources/webradio.js
const STATIONS = [
  { title: "Medieval Radio", url: "https://example.com/medieval.mp3", kind: "music" },
  { title: "Rain & Thunder", url: "https://example.com/rain.mp3", kind: "ambience" },
];

export default {
  id: "webradio",
  label: "Web Radio",
  order: 35,
  fields: [],
  async browse({ query }) {
    const q = query.toLowerCase();
    return STATIONS.filter((s) => s.title.toLowerCase().includes(q))
      .map((s) => ({ title: s.title, subtitle: s.url, kind: s.kind, input: { url: s.url, title: s.title } }));
  },
  async add({ input, kind }, ctx) {
    return ctx.findTrack((t) => t.url === input.url)
      ?? ctx.createTrack({ title: input.title, kind, url: input.url, live: true });
  },
};
```

The built-in sources in `server/src/sources/` (YouTube, Upload, Stream, Tabletop Audio) are also good references.
