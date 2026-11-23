# Eigene Quellen schreiben

Jede Quelle ist **eine JavaScript-Datei**. Der Server lädt sie beim Start automatisch. Die Web-Oberfläche baut daraus einen eigenen Tab mit Formularfeldern, Buttons und optional einem durchsuchbaren Katalog. Am Kern oder an der Oberfläche musst du nichts ändern.

Es gibt zwei Ablageorte:

| Ort | Wofür |
|---|---|
| `server/src/sources/` | eingebaute Quellen; Änderungen brauchen `docker compose up -d --build` |
| `./data/sources/` (Volume) | **eigene Quellen ohne Neubau**: Datei hineinlegen und `docker compose restart` |

Dateien, die mit `_` beginnen, werden ignoriert. Eine eigene Quelle mit derselben `id` wie eine eingebaute ersetzt diese.

> Quellen laufen mit vollen Rechten im Server. Lege nur Code ab, dem du vertraust.

## Grundgerüst

```js
// data/sources/meine-quelle.js
export default {
  id: "meine-quelle",            // a–z, 0–9, „-“; wird in der Bibliothek gespeichert
  label: "Meine Quelle",         // Tab-Beschriftung
  description: "Kurzer Hilfetext unter dem Formular.",
  order: 50,                     // Reihenfolge der Tabs (kleiner = weiter links)

  // Formularfelder. Typen: text, url, textarea, select (options: [{value,label}]), file (multiple, accept)
  fields: [
    { name: "url", type: "url", label: "Link", placeholder: "https://…", required: true },
  ],

  // Buttons. play: true → der erste zurückgegebene Track startet sofort auf seinem Kanal.
  actions: [
    { id: "play", label: "Hinzufügen & spielen", primary: true, play: true },
    { id: "add",  label: "Nur hinzufügen" },
  ],

  // Pflicht: erzeugt einen oder mehrere Tracks.
  async add({ input, files, kind, action }, ctx) {
    return ctx.createTrack({ title: "…", kind, url: input.url });
  },

  // Optional: Katalog durchsuchen → Liste mit „+ Hinzufügen“ und „▶“.
  // „input“ jedes Eintrags wird beim Klick an add() übergeben.
  async browse({ query }, ctx) {
    // preview (optional): Audio-URL für den 🎧-Button zum Vorhören im Browser des GM
    return [{ title: "…", subtitle: "…", image: null, kind: "ambience", preview: "https://…", input: { url: "…" } }];
  },

  // Optional: aufgeräumten (archivierten) Track neu laden. Ohne restore() können Tracks
  // dieser Quelle beim Aufräumen nur gelöscht, nicht archiviert werden.
  restore(track, ctx) {
    ctx.import(track, { url: track.data.origin });
  },

  // Optional: Abspiel-URL erst beim Abspielen bestimmen (z. B. ablaufende, signierte Links).
  resolve(track, ctx) {
    return { url: track.url, live: false };
  },
};
```

## Was `add()` bekommt

| Parameter | Inhalt |
|---|---|
| `input` | Formularwerte als Strings, z. B. `input.url` |
| `files` | hochgeladene Dateien (nur bei einem `file`-Feld): `{ path, filename, originalname, size }`. Sie liegen schon in `/data/media`. |
| `kind` | `"music"` oder `"ambience"` (Auswahl im Formular) |
| `action` | `id` des geklickten Buttons |

## Was `ctx` bietet

| Funktion | Zweck |
|---|---|
| `ctx.createTrack({ title, kind, url?, file?, live?, duration?, tags?, data?, status?, key?, ownTitle? })` | Track in der Bibliothek des angemeldeten Accounts anlegen. `url` = extern abspielen. `file` = Datei in `/data/media`. `live: true` = nicht spulbar. `data` = beliebige eigene Infos. **`key`** = Kennung der Quelle (z. B. Link oder Datei-Hash): Gibt es sie schon bei irgendeinem Account, wird sie nur verknüpft und das Ergebnis hat `linked: true` (bzw. `existing: true`, wenn dieser Account sie schon hat) – dann nichts herunterladen. `ownTitle: true` = der Titel stammt vom Benutzer, nicht von der Quelle. |
| `ctx.updateTrack(id, patch)` | Titel, Dauer usw. nachträglich setzen (gilt für alle Accounts, die die Quelle verknüpft haben); ein laufender Track wird live aktualisiert |
| `ctx.findTrack(t => …)` | vorhandenen Track dieser Quelle in der Bibliothek des Accounts finden |
| `ctx.import(track, input, { errorHint })` | **Im Hintergrund in eine lokale MP3 umwandeln.** Der Track spielt schon währenddessen. Die Datei gehört allen verknüpften Tracks. `input` = `{ url }` (ffmpeg liest direkt) oder `{ command, args }` (stdout eines Programms, z. B. yt-dlp). Status und Fehler verwaltet der Kern. |
| `ctx.probeDuration(pfad)` | Dauer einer Datei in Sekunden (ffprobe) |
| `ctx.config(name, standard)` | liest die Umgebungsvariable `SOURCE_<ID>_<NAME>`, z. B. `SOURCE_MEINE_QUELLE_API_KEY` |
| `ctx.error(status, text)` | Fehler, dessen Text in der Oberfläche angezeigt wird: `throw ctx.error(400, "…")` |
| `ctx.log(...)` | Log-Ausgabe mit Quellen-Präfix |
| `ctx.mediaDir` | Pfad zu `/data/media` |

## Beispiel: SoundCloud, Bandcamp & Co. über yt-dlp

yt-dlp kann neben YouTube [über 1000 Seiten](https://github.com/yt-dlp/yt-dlp/blob/master/supportedsites.md). Diese Quelle macht sie alle importierbar:

```js
// data/sources/ytdlp.js
export default {
  id: "ytdlp",
  label: "Andere Seiten",
  description: "SoundCloud, Bandcamp, Vimeo … – alles, was yt-dlp kann.",
  order: 15,
  fields: [{ name: "url", type: "url", label: "Link", placeholder: "https://soundcloud.com/…", required: true }],
  actions: [
    { id: "play", label: "Importieren & spielen", primary: true, play: true },
    { id: "add", label: "Nur importieren" },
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

## Beispiel: festes Webradio mit Senderliste

```js
// data/sources/webradio.js
const STATIONS = [
  { title: "Mittelalter-Radio", url: "https://example.com/mittelalter.mp3", kind: "music" },
  { title: "Regen & Gewitter", url: "https://example.com/rain.mp3", kind: "ambience" },
];

export default {
  id: "webradio",
  label: "Webradio",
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

Die eingebauten Quellen in `server/src/sources/` (YouTube, Upload, Stream, Tabletop Audio) sind ebenfalls gute Vorlagen.
