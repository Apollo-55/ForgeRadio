import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import express from "express";
import multer from "multer";
import { WebSocketServer } from "ws";

import { Library } from "./library.js";
import { Channels } from "./channels.js";
import { transcode, activeImports } from "./importer.js";
import { SourceRegistry } from "./sources/index.js";
import { Auth, RateLimiter } from "./auth.js";
import { startBackups } from "./backup.js";
import { PlaylistStore, PlaylistPlayer } from "./playlists.js";
import { Cleanup, MODES as CLEANUP_MODES } from "./cleanup.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const VERSION = JSON.parse(fs.readFileSync(path.join(__dirname, "../package.json"), "utf8")).version;
const execFileP = promisify(execFile);

const env = process.env;
const PORT = +(env.PORT || 3000);
const DATA_DIR = env.DATA_DIR || path.resolve(__dirname, "../../data");
const MODULE_DIR = env.MODULE_DIR || path.resolve(__dirname, "../../module");
const SOURCES_DIR = env.SOURCES_DIR || path.join(DATA_DIR, "sources");
const PUBLIC_URL = (env.PUBLIC_URL || "").replace(/\/+$/, "");

// Wer darf die Web-App einbetten (Fenster in Foundry)? FOUNDRY_URL = Adresse(n) deines Foundry,
// mehrere durch Leerzeichen getrennt. Ohne Angabe: alle Subdomains derselben Domain wie PUBLIC_URL
// (radio.example.com → https://example.com und https://*.example.com).
const siteOf = (u) => { try { return new URL(u).hostname.split(".").slice(-2).join("."); } catch { return null; } };
const FRAME_ANCESTORS = (() => {
  const list = (env.FOUNDRY_URL || "").split(/\s+/).filter(Boolean)
    .map((u) => { try { return new URL(u).origin; } catch { console.warn(`[config] FOUNDRY_URL ungültig: ${u}`); return null; } })
    .filter(Boolean);
  if (list.length) return list;
  const site = siteOf(PUBLIC_URL);
  return site ? [`https://${site}`, `https://*.${site}`] : [];
})();
// Liegt Foundry auf einer ganz anderen Domain, braucht das Login-Cookie im Fenster SameSite=None.
const CROSS_SITE_FRAME = !!env.FOUNDRY_URL && !!PUBLIC_URL &&
  env.FOUNDRY_URL.split(/\s+/).filter(Boolean).some((u) => siteOf(u) !== siteOf(PUBLIC_URL));
const MAX_UPLOAD_MB = +(env.MAX_UPLOAD_MB || 300);
const TRUST_PROXY = env.TRUST_PROXY || "loopback, linklocal, uniquelocal";

// ---------- Kern ----------

let auth;
try {
  auth = new Auth({
    dataDir: DATA_DIR, password: env.RADIO_PASSWORD, passwordHash: env.RADIO_PASSWORD_HASH,
    crossSite: CROSS_SITE_FRAME,
  });
} catch (err) {
  console.error(err.message + " – Abbruch.");
  console.error("Tipp: Einstellungen gehören in docker-compose.override.yml (Vorlage: docker-compose.override.example.yml).");
  process.exit(1);
}

const library = new Library(DATA_DIR);
const channels = new Channels();

const httpError = (status, message) => Object.assign(new Error(message), { status });

async function probeDuration(file) {
  try {
    const { stdout } = await execFileP("ffprobe", [
      "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file,
    ]);
    const d = parseFloat(stdout);
    return Number.isFinite(d) ? Math.round(d * 10) / 10 : null;
  } catch { return null; }
}

const sources = new SourceRegistry({
  library,
  transcode,
  probeDuration,
  httpError,
  onTrackUpdated: (t) => channels.refreshTrack(t),
  onTrackFailed: (id) => player.onTrackGone(id),
});
await sources.loadAll(SOURCES_DIR);
const playlists = new PlaylistStore(DATA_DIR);
const player = new PlaylistPlayer({
  channels, library, store: playlists,
  playable: (t) => sources.playable(t),
  canRestore: (t) => sources.canRestore(t),
  prepare: (t) => sources.restore(t),
});

function deleteTrack(id) {
  player.onTrackGone(id);
  playlists.removeTrack(id);
  library.remove(id);
}

const cleanup = new Cleanup({ dataDir: DATA_DIR, library, playlists, channels, sources, onDelete: deleteTrack });

/** Einzelnen Track auf einem Kanal starten (beendet Playlist-Modus, lädt Aufgeräumtes neu). */
function playTrack(ch, t, { fade, position } = {}) {
  if (t.status === "error") throw httpError(409, `Track defekt: ${t.error}`);
  t = sources.restore(t);
  const loop = player.release(ch);
  channels.play(ch, sources.playable(t), { fade, position, loop });
}

// Zuletzt gespielt merken (für das Aufräumen) – bei jedem neuen Play auf einem Kanal.
const lastPlayIds = {};
channels.onChange(({ channels: chs }) => {
  for (const [id, c] of Object.entries(chs)) {
    if (!c.playId || lastPlayIds[id] === c.playId) continue;
    lastPlayIds[id] = c.playId;
    const t = library.get(c.track?.id);
    if (t) library.update(t.id, { lastPlayedAt: Date.now(), playCount: (t.playCount ?? 0) + 1 });
  }
});
startBackups({ dataDir: DATA_DIR, keep: +(env.BACKUP_KEEP || 14) });

// Externe Tracks ohne bekannte Länge (z. B. ältere Tabletop-Audio-Einträge) im Hintergrund nachmessen –
// ohne Länge kann eine Playlist nicht automatisch weiterschalten.
(async () => {
  for (const t of library.list()) {
    if (t.duration || t.live || t.file || !t.url || t.status !== "ready") continue;
    const d = await probeDuration(t.url);
    if (d && library.get(t.id)) library.update(t.id, { duration: d });
  }
})();

const kindOf = (k) => (k === "ambience" ? "ambience" : "music");

// ---------- App & Sicherheits-Header ----------

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", TRUST_PROXY);

app.use((_req, res, next) => {
  res.set({
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "same-origin",
    "Cross-Origin-Opener-Policy": "same-origin",
  });
  next();
});

// Über HTTPS (laut Reverse-Proxy) nur HTTPS-Inhalte zulassen und http://-Adressen hochstufen,
// damit Chrome nie „Nicht sicher“ wegen Mixed Content anzeigt. Lokal per http://…:3000 bleibt alles erlaubt.
function uiCsp(secure) {
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data: https:",
    secure ? "connect-src 'self' wss:" : "connect-src 'self' ws: wss:",
    secure ? "media-src 'self' https:" : "media-src 'self' https: http:", // Vorhören externer Tracks
    `frame-ancestors ${FRAME_ANCESTORS.length ? ["'self'", ...FRAME_ANCESTORS].join(" ") : "'none'"}`,
    "base-uri 'none'",
    "form-action 'self'",
    ...(secure ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}

app.use(express.json({ limit: "100kb" }));

// ---------- Anmeldung ----------

app.get("/api/health", (_req, res) => res.json({ ok: true, version: VERSION }));

// Gegen CSRF: Cookies sind SameSite=Strict, zusätzlich müssen ändernde Anfragen
// diesen Header tragen (kann ein fremdes Formular nicht setzen).
function requireAppHeader(req, _res, next) {
  if (req.method !== "GET" && req.method !== "HEAD" && req.get("x-requested-with") !== "foundry-radio") {
    return next(httpError(403, "Fehlender Header X-Requested-With"));
  }
  next();
}

app.post("/api/login", requireAppHeader, (req, res) => {
  const key = req.ip;
  if (!auth.loginLimiter.take(key)) {
    res.set("Retry-After", String(auth.loginLimiter.retryAfter(key)));
    throw httpError(429, `Zu viele Versuche – bitte in ${Math.ceil(auth.loginLimiter.retryAfter(key) / 60)} min erneut.`);
  }
  if (!auth.verifyPassword(req.body?.password)) {
    console.warn(`[auth] fehlgeschlagener Login von ${req.ip}`);
    throw httpError(401, "Falsches Passwort");
  }
  auth.loginLimiter.reset(key);
  const token = auth.createSession({ ip: req.ip, ua: String(req.get("user-agent") || "").slice(0, 200) });
  auth.setCookie(req, res, token);
  res.json({ ok: true });
});

app.post("/api/logout", requireAppHeader, (req, res) => {
  auth.revoke(Auth.tokenFrom(req));
  auth.clearCookie(res);
  res.json({ ok: true });
});

const apiLimiter = new RateLimiter({ limit: 600, windowMs: 60_000 });

const api = express.Router();
api.use(requireAppHeader);
api.use((req, _res, next) => {
  const token = Auth.tokenFrom(req);
  if (!auth.check(token)) return next(httpError(401, "Nicht angemeldet"));
  if (!apiLimiter.take(token)) return next(httpError(429, "Zu viele Anfragen"));
  next();
});

api.get("/session", (_req, res) => res.json({ ok: true, version: VERSION }));

api.post("/sessions/revoke-all", (_req, res) => {
  auth.revokeAll();
  auth.clearCookie(res);
  res.json({ ok: true });
});

// ---------- Bibliothek ----------

api.get("/state", (_req, res) => res.json(channels.snapshot()));
api.get("/tracks", (_req, res) => {
  const stale = new Set(cleanup.candidates().map((t) => t.id));
  res.json(library.list().map((t) => ({ ...t, stale: stale.has(t.id) })));
});

api.patch("/tracks/:id", (req, res) => {
  const { title, kind, tags, pinned } = req.body ?? {};
  const patch = {};
  if (pinned != null) patch.pinned = !!pinned;
  if (typeof title === "string" && title.trim()) patch.title = title.trim().slice(0, 200);
  if (kind) patch.kind = kindOf(kind);
  if (Array.isArray(tags)) patch.tags = tags.slice(0, 20).map((t) => String(t).slice(0, 40));
  const t = library.update(req.params.id, patch);
  if (!t) throw httpError(404, "Track nicht gefunden");
  channels.refreshTrack(t);
  res.json(t);
});

api.delete("/tracks/:id", (req, res) => {
  if (!library.get(req.params.id)) throw httpError(404, "Track nicht gefunden");
  deleteTrack(req.params.id);
  res.json({ ok: true });
});

api.get("/backup", (_req, res) => {
  const day = new Date().toISOString().slice(0, 10);
  res.attachment(`foundry-radio-library-${day}.json`);
  res.json({ version: 3, exportedAt: Date.now(), tracks: library.list(), playlists: playlists.list() });
});

// ---------- Quellen ----------

api.get("/sources", (_req, res) => res.json(sources.describe()));

api.get("/sources/:id/browse", async (req, res) => {
  res.json(await sources.browse(req.params.id, req.query.q));
});

const upload = multer({
  storage: multer.diskStorage({
    destination: library.mediaDir,
    filename: (_req, file, cb) => {
      const ext = (path.extname(file.originalname) || ".mp3").toLowerCase().replace(/[^.a-z0-9]/g, "");
      cb(null, Library.newId() + ext);
    },
  }),
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 50, fields: 30 },
  fileFilter: (req, file, cb) => {
    // Nur Quellen mit Datei-Feld dürfen Dateien annehmen.
    const src = sources.sources.get(req.params.id)?.src;
    if (!src?.fields?.some((f) => f.type === "file")) return cb(httpError(400, "Diese Quelle nimmt keine Dateien an"));
    const ok = /^audio\//.test(file.mimetype) || /\.(mp3|ogg|oga|opus|wav|flac|m4a|aac|webm)$/i.test(file.originalname);
    cb(ok ? null : httpError(400, `Keine Audiodatei: ${file.originalname}`), ok);
  },
});

api.post("/sources/:id/add", upload.array("files", 50), async (req, res) => {
  const files = (req.files ?? []).map((f) => ({
    ...f,
    originalname: Buffer.from(f.originalname, "latin1").toString("utf8"),
  }));
  const { action, kind, ...input } = req.body ?? {};
  for (const k of Object.keys(input)) input[k] = String(input[k]).slice(0, 4000);

  let result;
  try {
    result = await sources.add(req.params.id, { input, files, kind: kindOf(kind), action });
  } catch (err) {
    // Hochgeladene Dateien, die keiner übernommen hat, wieder löschen.
    const used = new Set(library.list().map((t) => t.file));
    for (const f of files) if (!used.has(f.filename)) fs.rm(f.path, { force: true }, () => {});
    throw err;
  }

  const first = result.tracks[0];
  if (result.play && first && first.status !== "error") playTrack(first.kind, first);
  else for (const t of result.tracks) if (t.status === "archived") sources.restore(t); // erneut hinzugefügt
  res.json(result.tracks);
});

// ---------- Kanäle ----------

api.post("/channels/:ch/:action", (req, res) => {
  const { ch, action } = req.params;
  const body = req.body ?? {};
  channels.get(ch); // validiert
  switch (action) {
    case "play": {
      const t = library.get(body.trackId);
      if (!t) throw httpError(404, "Track nicht gefunden");
      playTrack(ch, t, { fade: body.fade, position: +body.position || 0 });
      break;
    }
    case "stop": {
      const loop = player.release(ch);
      channels.stop(ch, { fade: body.fade });
      if (loop != null) channels.set(ch, { loop });
      break;
    }
    case "playlist": player.start(ch, body.playlistId, { startTrackId: body.trackId, fade: body.fade }); break;
    case "next": player.step(ch, 1); break;
    case "prev": player.step(ch, -1); break;
    case "pause": channels.pause(ch); break;
    case "resume": channels.resume(ch); break;
    case "seek": channels.seek(ch, body.position); break;
    case "set": channels.set(ch, body); break;
    default: throw httpError(404, "Unbekannte Aktion");
  }
  res.json(channels.snapshot());
});

// ---------- Playlists ----------

api.get("/playlists", (_req, res) => res.json(playlists.list()));

api.post("/playlists", (req, res) => {
  res.json(playlists.create({ name: req.body?.name, kind: req.body?.kind }));
});

api.patch("/playlists/:id", (req, res) => {
  const body = req.body ?? {};
  if (Array.isArray(body.trackIds)) {
    body.trackIds = [...new Set(body.trackIds.map(String))].filter((id) => library.get(id));
  }
  const p = playlists.update(req.params.id, body);
  if (!p) throw httpError(404, "Playlist nicht gefunden");
  res.json(p);
});

api.post("/playlists/:id/tracks", (req, res) => {
  const p = playlists.get(req.params.id);
  if (!p) throw httpError(404, "Playlist nicht gefunden");
  const ids = [].concat(req.body?.trackIds ?? req.body?.trackId ?? []).map(String);
  for (const id of ids) {
    const t = library.get(id);
    if (!t) throw httpError(404, "Track nicht gefunden");
    if (t.live) throw httpError(400, `„${t.title}“ ist ein Live-Stream und hat kein Ende – passt nicht in eine Playlist`);
  }
  const fresh = ids.filter((id) => !p.trackIds.includes(id));
  res.json(playlists.update(p.id, { trackIds: [...p.trackIds, ...fresh] }));
});

api.delete("/playlists/:id", (req, res) => {
  if (!playlists.remove(req.params.id)) throw httpError(404, "Playlist nicht gefunden");
  res.json({ ok: true });
});

// ---------- Aufräumen ----------

api.get("/cleanup", (_req, res) => {
  res.json({
    settings: cleanup.settings,
    modes: CLEANUP_MODES,
    stats: cleanup.stats(),
    candidates: cleanup.candidates().map((t) => ({
      id: t.id, title: t.title, source: t.source, lastUsed: cleanup.lastUsed(t),
      size: cleanup.fileSize(t), archivable: cleanup.canArchive(t),
    })),
  });
});

api.put("/cleanup/settings", (req, res) => {
  const settings = cleanup.updateSettings(req.body ?? {});
  broadcast({ type: "library" }); // Markierungen neu berechnen lassen
  res.json(settings);
});

api.post("/cleanup/run", (req, res) => {
  const { action, ids } = req.body ?? {};
  if (action !== "archive" && action !== "delete") throw httpError(400, "Unbekannte Aktion");
  res.json(cleanup.run(action, Array.isArray(ids) ? ids.map(String) : undefined));
});

app.use("/api", api);

// ---------- Medien (öffentlich lesbar, IDs sind nicht erratbar) ----------

app.get("/media/:id", (req, res, next) => {
  const t = library.get(req.params.id);
  if (!t) return next(httpError(404, "Nicht gefunden"));
  res.set("Access-Control-Allow-Origin", "*");

  const live = activeImports.get(t.id);
  if (live && t.status === "importing") {
    res.set({ "Content-Type": "audio/mpeg", "Cache-Control": "no-store" });
    return live.pipeTo(res);
  }
  const file = library.filePath(t);
  if (!file || !fs.existsSync(file)) return next(httpError(404, "Datei fehlt"));
  res.sendFile(file, { maxAge: "7d", immutable: true });
});

// ---------- Foundry-Modul ausliefern ----------

const moduleZips = new Map(); // baseUrl → Promise<zipPath>

function baseUrlOf(req) {
  return PUBLIC_URL || `${req.protocol}://${req.get("host")}`;
}

function moduleManifest(baseUrl) {
  const manifest = JSON.parse(fs.readFileSync(path.join(MODULE_DIR, "module.json"), "utf8"));
  manifest.manifest = `${baseUrl}/module/module.json`;
  manifest.download = `${baseUrl}/module/foundry-radio.zip`;
  manifest.flags = { ...(manifest.flags || {}), radioServer: baseUrl };
  return manifest;
}

function buildZip(baseUrl) {
  if (!moduleZips.has(baseUrl)) {
    if (moduleZips.size > 5) moduleZips.clear(); // Host-Header nicht unbegrenzt cachen
    moduleZips.set(baseUrl, (async () => {
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "fr-module-"));
      const dir = path.join(tmp, "foundry-radio");
      fs.cpSync(MODULE_DIR, dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "module.json"), JSON.stringify(moduleManifest(baseUrl), null, 2));
      const zip = path.join(tmp, "foundry-radio.zip");
      await new Promise((resolve, reject) => {
        const p = spawn("zip", ["-qr", zip, "foundry-radio"], { cwd: tmp });
        p.on("error", reject);
        p.on("close", (c) => (c === 0 ? resolve() : reject(new Error(`zip exit ${c}`))));
      });
      return zip;
    })().catch((e) => { moduleZips.delete(baseUrl); throw e; }));
  }
  return moduleZips.get(baseUrl);
}

app.get("/module/module.json", (req, res) => {
  res.set("Access-Control-Allow-Origin", "*").json(moduleManifest(baseUrlOf(req)));
});
app.get("/module/foundry-radio.zip", async (req, res) => {
  res.set("Access-Control-Allow-Origin", "*").sendFile(await buildZip(baseUrlOf(req)));
});

// ---------- Web-UI ----------

app.use(express.static(path.join(__dirname, "../public"), {
  index: "index.html",
  // no-cache = immer beim Server nachfragen (per ETag, kostet kaum etwas) → nach einem Update
  // lädt der Browser sofort die neue Oberfläche statt einer zwischengespeicherten.
  setHeaders: (res) => res.set({
    "Content-Security-Policy": uiCsp(res.req.secure),
    // X-Frame-Options kann keine fremden Adressen erlauben – nur setzen, wenn niemand einbetten darf.
    ...(FRAME_ANCESTORS.length ? {} : { "X-Frame-Options": "DENY" }),
    "Cache-Control": "no-cache",
  }),
}));

app.use((err, _req, res, _next) => {
  const status = err.status || (err.code === "LIMIT_FILE_SIZE" ? 413 : err.code?.startsWith?.("LIMIT_") ? 400 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? "Interner Fehler – siehe Server-Log" : err.message });
});

// ---------- WebSocket: Status an alle (nur lesend) ----------

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 1024 });
const wsLimiter = new RateLimiter({ limit: 60, windowMs: 60_000 });

function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const c of wss.clients) if (c.readyState === 1) c.send(data);
}

channels.onChange((snap) => broadcast({ type: "state", ...snap }));
library.onChange(() => broadcast({ type: "library" }));
playlists.onChange(() => broadcast({ type: "playlists" }));

wss.on("connection", (ws, req) => {
  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));
  ws.send(JSON.stringify({ type: "state", ...channels.snapshot() }));
  const key = `${req.socket.remoteAddress}:${req.socket.remotePort}`;
  ws.on("message", (raw) => {
    if (!wsLimiter.take(key)) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg?.type === "ping" && Number.isFinite(msg.t0)) {
      ws.send(JSON.stringify({ type: "pong", t0: msg.t0, server: Date.now() }));
    }
  });
});

setInterval(() => {
  for (const ws of wss.clients) {
    if (!ws.isAlive) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30_000).unref();

server.listen(PORT, () => {
  console.log(`foundry-radio v${VERSION} läuft auf Port ${PORT} (Daten: ${DATA_DIR})`);
  if (!PUBLIC_URL) console.log("Hinweis: PUBLIC_URL nicht gesetzt – Modul-Manifest nutzt die Request-Adresse.");
  if (env.RADIO_PASSWORD && !env.RADIO_PASSWORD_HASH) {
    console.log("Hinweis: Passwort steht im Klartext in der Konfiguration – RADIO_PASSWORD_HASH ist sicherer (siehe README).");
  }
});

// Sauber beenden: Die Foundry-Clients halten ihre WebSocket-Verbindung dauerhaft offen –
// ohne sie aktiv zu schließen, würde server.close() ewig warten (docker stop bräuchte 10 s + SIGKILL).
function shutdown() {
  auth.flush();
  for (const ws of wss.clients) ws.close(1001, "Server startet neu");
  wss.close();
  server.close(() => process.exit(0));
  server.closeAllConnections?.();
  setTimeout(() => process.exit(0), 3000).unref();
}
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, shutdown);
