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

import { Library, hashFile } from "./library.js";
import { transcode, activeImports } from "./importer.js";
import { SourceRegistry } from "./sources/index.js";
import { Auth, RateLimiter } from "./auth.js";
import { UserStore } from "./users.js";
import { Stations } from "./station.js";
import { startBackups } from "./backup.js";
import { PlaylistStore } from "./playlists.js";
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

const users = new UserStore({ dataDir: DATA_DIR, adminName: env.ADMIN_USER });
const library = new Library(DATA_DIR);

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
  onTrackUpdated: (t) => stations.peek(t.ownerId)?.channels.refreshTrack(t),
  onTrackFailed: (id) => { const t = library.get(id); if (t) stations.peek(t.ownerId)?.player.onTrackGone(id); },
});
await sources.loadAll(SOURCES_DIR);
const playlists = new PlaylistStore(DATA_DIR);
const stations = new Stations({ library, playlists, sources });

function deleteTrack(id) {
  const t = library.get(id);
  if (!t) return;
  stations.peek(t.ownerId)?.player.onTrackGone(id);
  playlists.removeTrack(id);
  library.remove(id);
}

/** Account mit allem löschen: Sender, Playlists, Tracks (Dateien nur, wenn sonst niemand sie nutzt). */
function deleteUser(id) {
  stations.remove(id);
  closeSockets((ws) => ws.ownerId === id, 4003, "Account gelöscht");
  playlists.removeOwner(id);
  for (const t of library.list(id)) library.remove(t.id);
  auth.revokeUser(id);
  users.remove(id);
}

/** Altbestand (Tracks und Playlists ohne Besitzer, aus der Zeit vor den Accounts) einem Account geben. */
function assignLegacy(userId) {
  let tracks = 0, pls = 0;
  for (const t of library.list(null)) {
    const own = library.ownTrackOfMedia(userId, t.mediaId);
    if (own) { playlists.replaceTrack(t.id, own); library.remove(t.id); } // hat der Account schon
    else library.setOwner(t.id, userId);
    tracks++;
  }
  for (const p of playlists.list(null)) { playlists.setOwner(p.id, userId); pls++; }
  return { tracks, playlists: pls };
}

const cleanup = new Cleanup({
  dataDir: DATA_DIR, library, playlists, sources,
  playing: () => stations.playingTrackIds(),
  onDelete: deleteTrack,
});

startBackups({ dataDir: DATA_DIR, keep: +(env.BACKUP_KEEP || 14) });

// Im Hintergrund nachholen:
//  * externe Tracks ohne bekannte Länge nachmessen (ohne Länge kein automatisches Weiterschalten)
//  * Uploads aus der Zeit vor den Accounts bekommen ihren Datei-Hash (Duplikat-Erkennung)
(async () => {
  for (const m of library.mediaList()) {
    if (m.duration || m.live || m.file || !m.url || m.status !== "ready") continue;
    const d = await probeDuration(m.url);
    if (d && library.getMedia(m.id)) {
      for (const v of library.updateMedia(m.id, { duration: d })) stations.peek(v.ownerId)?.channels.refreshTrack(v);
    }
  }
  for (const m of library.mediaList()) {
    if (m.key || !m.file || m.source !== "upload") continue;
    try { library.setKey(m.id, await hashFile(library.filePath(m))); } catch { /* Datei fehlt */ }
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
  const name = String(req.body?.username ?? "").trim().slice(0, 64);
  const keys = [req.ip, `u:${name.toLowerCase()}`];
  const blocked = keys.find((k) => !auth.loginLimiter.take(k));
  if (blocked) {
    const wait = auth.loginLimiter.retryAfter(blocked);
    res.set("Retry-After", String(wait));
    throw httpError(429, `Zu viele Versuche – bitte in ${Math.ceil(wait / 60)} min erneut.`);
  }
  const pw = req.body?.password;
  let user = null;
  if (name.toLowerCase() === users.adminName.toLowerCase()) {
    if (typeof pw === "string" && auth.verifyAdmin(pw)) user = users.admin;
  } else {
    user = users.verify(name, pw);
  }
  if (!user) {
    console.warn(`[auth] fehlgeschlagener Login für „${name}“ von ${req.ip}`);
    throw httpError(401, "Benutzername oder Passwort falsch");
  }
  for (const k of keys) auth.loginLimiter.reset(k);
  const token = auth.createSession({ userId: user.id, ip: req.ip, ua: String(req.get("user-agent") || "").slice(0, 200) });
  auth.setCookie(req, res, token);
  res.json({ ok: true, user: UserStore.public(user) });
});

app.post("/api/logout", requireAppHeader, (req, res) => {
  auth.revoke(Auth.tokenFrom(req));
  auth.clearCookie(res);
  res.json({ ok: true });
});

const apiLimiter = new RateLimiter({ limit: 600, windowMs: 60_000 });

/** Angemeldeten Account zu einer Anfrage (oder einem WebSocket-Handshake) finden. */
function userFrom(req) {
  const session = auth.check(Auth.tokenFrom(req));
  return session ? users.get(session.userId) ?? null : null;
}

const api = express.Router();
api.use(requireAppHeader);
api.use((req, _res, next) => {
  const token = Auth.tokenFrom(req);
  const user = userFrom(req);
  if (!user) return next(httpError(401, "Nicht angemeldet"));
  if (!apiLimiter.take(token)) return next(httpError(429, "Zu viele Anfragen"));
  req.user = user;
  next();
});

function stationInfo(u) {
  return { key: u.stationKey, listeners: countSockets((ws) => ws.kind === "listener" && ws.ownerId === u.id) };
}

api.get("/session", (req, res) => {
  const u = req.user;
  res.json({
    ok: true, version: VERSION, user: UserStore.public(u),
    ...(u.role === "admin" ? {} : { station: stationInfo(u) }),
  });
});

// Eigene Sitzungen überall beenden (gilt nur für den eigenen Account).
api.post("/sessions/revoke-all", (req, res) => {
  auth.revokeUser(req.user.id);
  auth.clearCookie(res);
  closeSockets((ws) => ws.kind !== "listener" && ws.userId === req.user.id, 4001, "Abgemeldet");
  res.json({ ok: true });
});

// ---------- Admin (nur Verwaltung, kein eigenes Radio) ----------

const admin = express.Router();
admin.use((req, _res, next) => next(req.user.role === "admin" ? undefined : httpError(403, "Nur für den Admin")));

function userRow(u) {
  const usage = library.usage(u.id);
  return {
    ...UserStore.public(u),
    tracks: usage.tracks,
    bytes: usage.bytes,
    playlists: playlists.list(u.id).length,
    sessions: auth.countFor(u.id),
    listeners: countSockets((ws) => ws.kind === "listener" && ws.ownerId === u.id),
    onAir: stations.peek(u.id)?.playingTrackIds().length ?? 0,
  };
}

admin.get("/users", (_req, res) => {
  res.json({
    users: users.list().map(userRow),
    legacy: { tracks: library.list(null).length, playlists: playlists.list(null).length },
    adminName: users.adminName,
  });
});

admin.post("/users", (req, res) => {
  const u = users.create({ name: req.body?.name, password: req.body?.password });
  console.log(`[admin] Account „${u.name}“ angelegt`);
  res.json(userRow(u));
});

admin.patch("/users/:id", (req, res) => {
  const { name, password } = req.body ?? {};
  if (!users.users.has(req.params.id)) throw httpError(404, "Account nicht gefunden");
  if (name != null) users.rename(req.params.id, name);
  if (password != null) {
    users.setPassword(req.params.id, password);
    auth.revokeUser(req.params.id); // altes Passwort → alle Geräte neu anmelden
    closeSockets((ws) => ws.kind === "app" && ws.userId === req.params.id, 4001, "Passwort geändert");
  }
  res.json(userRow(users.get(req.params.id)));
});

admin.post("/users/:id/revoke-sessions", (req, res) => {
  if (!users.users.has(req.params.id)) throw httpError(404, "Account nicht gefunden");
  auth.revokeUser(req.params.id);
  closeSockets((ws) => ws.kind === "app" && ws.userId === req.params.id, 4001, "Abgemeldet");
  res.json({ ok: true });
});

admin.delete("/users/:id", (req, res) => {
  const u = users.users.get(req.params.id);
  if (!u) throw httpError(404, "Account nicht gefunden");
  deleteUser(u.id);
  console.log(`[admin] Account „${u.name}“ gelöscht`);
  res.json({ ok: true });
});

admin.post("/legacy/assign", (req, res) => {
  const u = users.users.get(String(req.body?.userId ?? ""));
  if (!u) throw httpError(404, "Account nicht gefunden");
  res.json(assignLegacy(u.id));
});

admin.get("/cleanup", (_req, res) => {
  const owners = new Map(users.list().map((u) => [u.id, u.name]));
  res.json({
    settings: cleanup.settings,
    modes: CLEANUP_MODES,
    stats: cleanup.stats(),
    candidates: cleanup.candidates().map(({ media: m, linked, lastUsed }) => ({
      id: m.id, title: m.title, source: m.source, lastUsed,
      size: cleanup.fileSize(m), archivable: cleanup.canArchive(m),
      owners: [...new Set(linked.map((t) => owners.get(t.ownerId) ?? "ohne Account"))],
    })),
  });
});

admin.put("/cleanup/settings", (req, res) => {
  const settings = cleanup.updateSettings(req.body ?? {});
  broadcastLibrary(null); // Markierungen neu berechnen lassen
  res.json(settings);
});

admin.post("/cleanup/run", (req, res) => {
  const { action, ids } = req.body ?? {};
  if (action !== "archive" && action !== "delete") throw httpError(400, "Unbekannte Aktion");
  res.json(cleanup.run(action, Array.isArray(ids) ? ids.map(String) : undefined));
});

api.use("/admin", admin);

// ---------- Ab hier: das eigene Radio eines Accounts ----------

api.use((req, _res, next) => {
  if (req.user.role === "admin") return next(httpError(403, "Der Admin hat kein eigenes Radio – bitte mit einem Account anmelden."));
  req.station = stations.get(req.user.id);
  next();
});

api.post("/account/password", (req, res) => {
  const { current, password } = req.body ?? {};
  if (!users.verify(req.user.name, current)) throw httpError(403, "Aktuelles Passwort ist falsch");
  users.setPassword(req.user.id, password);
  // Andere Geräte abmelden, dieses bleibt angemeldet.
  const token = Auth.tokenFrom(req);
  auth.revokeUser(req.user.id);
  const fresh = auth.createSession({ userId: req.user.id, ip: req.ip, ua: String(req.get("user-agent") || "").slice(0, 200) });
  auth.setCookie(req, res, fresh);
  auth.revoke(token);
  res.json({ ok: true });
});

api.get("/station", (req, res) => res.json(stationInfo(req.user)));

api.post("/station/regenerate", (req, res) => {
  const u = users.regenerateKey(req.user.id);
  // Wer mit dem alten Schlüssel zuhört, fliegt raus.
  closeSockets((ws) => ws.kind === "listener" && ws.ownerId === u.id, 4004, "Sender-Schlüssel wurde geändert");
  res.json(stationInfo(u));
});

/** Track des angemeldeten Accounts oder 404. */
function ownTrack(req, id) {
  const t = library.getOwned(String(id ?? ""), req.user.id);
  if (!t) throw httpError(404, "Track nicht gefunden");
  return t;
}
function ownPlaylist(req, id) {
  const p = playlists.getOwned(String(id ?? ""), req.user.id);
  if (!p) throw httpError(404, "Playlist nicht gefunden");
  return p;
}

// ---------- Bibliothek ----------

const publicTrack = ({ ownerId, data, ...t }) => ({ ...t, data: data?.origin ? { origin: data.origin } : {} });

api.get("/state", (req, res) => res.json(req.station.channels.snapshot()));
api.get("/tracks", (req, res) => {
  const stale = cleanup.staleTrackIds();
  res.json(library.list(req.user.id).map((t) => ({ ...publicTrack(t), stale: stale.has(t.id) })));
});

api.patch("/tracks/:id", (req, res) => {
  ownTrack(req, req.params.id);
  const { title, kind, tags, pinned } = req.body ?? {};
  const patch = {};
  if (pinned != null) patch.pinned = !!pinned;
  if (typeof title === "string" && title.trim()) patch.title = title.trim().slice(0, 200);
  if (kind) patch.kind = kindOf(kind);
  if (Array.isArray(tags)) patch.tags = tags.slice(0, 20).map((t) => String(t).slice(0, 40));
  const t = library.update(req.params.id, patch);
  req.station.channels.refreshTrack(t);
  res.json(publicTrack(t));
});

api.delete("/tracks/:id", (req, res) => {
  ownTrack(req, req.params.id);
  deleteTrack(req.params.id);
  res.json({ ok: true });
});

api.get("/backup", (req, res) => {
  const day = new Date().toISOString().slice(0, 10);
  res.attachment(`foundry-radio-${req.user.name}-${day}.json`);
  res.json({
    version: 4, exportedAt: Date.now(), account: req.user.name,
    tracks: library.list(req.user.id).map(publicTrack), playlists: playlists.list(req.user.id),
  });
});

// ---------- Quellen ----------

api.get("/sources", (_req, res) => res.json(sources.describe()));

api.get("/sources/:id/browse", async (req, res) => {
  res.json(await sources.browse(req.params.id, req.query.q, req.user.id));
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
    result = await sources.add(req.params.id, { input, files, kind: kindOf(kind), action, ownerId: req.user.id });
  } catch (err) {
    // Hochgeladene Dateien, die keiner übernommen hat, wieder löschen.
    const used = new Set(library.mediaList().map((m) => m.file));
    for (const f of files) if (!used.has(f.filename)) fs.rm(f.path, { force: true }, () => {});
    throw err;
  }

  const first = result.tracks[0];
  if (result.play && first && first.status !== "error") req.station.playTrack(first.kind, first);
  else for (const t of result.tracks) if (t.status === "archived") sources.restore(t); // erneut hinzugefügt
  res.json(result.tracks.map(publicTrack));
});

// ---------- Kanäle ----------

api.post("/channels/:ch/:action", (req, res) => {
  const { ch, action } = req.params;
  const body = req.body ?? {};
  const { channels, player } = req.station;
  channels.get(ch); // validiert
  switch (action) {
    case "play": req.station.playTrack(ch, ownTrack(req, body.trackId), { fade: body.fade, position: +body.position || 0 }); break;
    case "stop": req.station.stop(ch, { fade: body.fade }); break;
    case "playlist":
      ownPlaylist(req, body.playlistId);
      if (body.trackId) ownTrack(req, body.trackId);
      player.start(ch, body.playlistId, { startTrackId: body.trackId, fade: body.fade });
      break;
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

api.get("/playlists", (req, res) => res.json(playlists.list(req.user.id)));

api.post("/playlists", (req, res) => {
  res.json(playlists.create({ name: req.body?.name, kind: req.body?.kind, ownerId: req.user.id }));
});

api.patch("/playlists/:id", (req, res) => {
  ownPlaylist(req, req.params.id);
  const body = req.body ?? {};
  if (Array.isArray(body.trackIds)) {
    body.trackIds = [...new Set(body.trackIds.map(String))].filter((id) => library.getOwned(id, req.user.id));
  }
  res.json(playlists.update(req.params.id, body));
});

api.post("/playlists/:id/tracks", (req, res) => {
  const p = ownPlaylist(req, req.params.id);
  const ids = [].concat(req.body?.trackIds ?? req.body?.trackId ?? []).map(String);
  for (const id of ids) {
    const t = ownTrack(req, id);
    if (t.live) throw httpError(400, `„${t.title}“ ist ein Live-Stream und hat kein Ende – passt nicht in eine Playlist`);
  }
  const fresh = ids.filter((id) => !p.trackIds.includes(id));
  res.json(playlists.update(p.id, { trackIds: [...p.trackIds, ...fresh] }));
});

api.delete("/playlists/:id", (req, res) => {
  ownPlaylist(req, req.params.id);
  playlists.remove(req.params.id);
  res.json({ ok: true });
});

app.use("/api", api);

// ---------- Medien (öffentlich lesbar, IDs sind nicht erratbar; geteilt zwischen Accounts) ----------

app.get("/media/:id", (req, res, next) => {
  const t = library.getMedia(req.params.id);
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
  extensions: ["html"], // /admin → admin.html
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

// ---------- WebSocket ----------
//
// Drei Arten von Verbindungen:
//   /ws?station=<Schlüssel>  Foundry-Clients: hören nur den Sender dieses Accounts (nur lesend)
//   /ws?app=1                Web-App eines angemeldeten Accounts (Cookie): Zustand + Änderungs-Hinweise
//                            für die eigene Bibliothek; der Admin bekommt nur Hinweise für die Übersicht
// Ohne gültigen Schlüssel wird die Verbindung mit einem Code (4002/4004) geschlossen.

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 1024 });
const wsLimiter = new RateLimiter({ limit: 60, windowMs: 60_000 });

function send(ws, msg) { if (ws.readyState === 1) ws.send(typeof msg === "string" ? msg : JSON.stringify(msg)); }
function sendWhere(pred, msg) {
  const data = JSON.stringify(msg);
  for (const c of wss.clients) if (pred(c)) send(c, data);
}
function countSockets(pred) { let n = 0; for (const c of wss.clients) if (c.readyState === 1 && pred(c)) n++; return n; }
function closeSockets(pred, code, reason) { for (const c of wss.clients) if (pred(c)) c.close(code, reason); }

let adminTimer = null;
/** Admin-Übersicht neu laden lassen (gebündelt). */
function notifyAdmin() {
  clearTimeout(adminTimer);
  adminTimer = setTimeout(() => sendWhere((c) => c.kind === "admin", { type: "admin" }), 500);
}

/** owners: Set betroffener Accounts oder null = alle. */
function broadcastLibrary(owners) {
  sendWhere((c) => c.kind === "app" && (!owners || owners.has(c.ownerId)), { type: "library" });
  notifyAdmin();
}

stations.onState((ownerId, snap) => {
  sendWhere((c) => c.ownerId === ownerId && c.kind !== "admin", { type: "state", ...snap });
  notifyAdmin();
});
library.onChange((owners) => broadcastLibrary(owners));
playlists.onChange(() => { sendWhere((c) => c.kind === "app", { type: "playlists" }); notifyAdmin(); });
users.onChange(notifyAdmin);

const sameOrigin = (req) => {
  const origin = req.headers.origin;
  if (!origin) return true;
  try { return new URL(origin).host === req.headers.host; } catch { return false; }
};

wss.on("connection", (ws, req) => {
  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));
  const params = new URL(req.url, "http://x").searchParams;

  if (params.has("app")) {
    const user = sameOrigin(req) ? userFrom(req) : null;
    if (!user) return ws.close(4001, "Nicht angemeldet");
    ws.userId = user.id;
    if (user.role === "admin") ws.kind = "admin";
    else {
      ws.kind = "app";
      ws.ownerId = user.id;
      send(ws, { type: "state", ...stations.get(user.id).channels.snapshot() });
    }
  } else {
    const key = params.get("station");
    if (!key) return ws.close(4002, "Kein Sender-Schlüssel eingestellt");
    const user = users.byStationKey(key);
    if (!user) return ws.close(4004, "Unbekannter Sender-Schlüssel");
    ws.kind = "listener";
    ws.ownerId = user.id;
    send(ws, { type: "state", ...stations.get(user.id).channels.snapshot() });
    notifyAdmin();
    ws.on("close", notifyAdmin);
  }

  const key = `${req.socket.remoteAddress}:${req.socket.remotePort}`;
  ws.on("message", (raw) => {
    if (!wsLimiter.take(key)) return;
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg?.type === "ping" && Number.isFinite(msg.t0)) {
      send(ws, { type: "pong", t0: msg.t0, server: Date.now() });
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
  console.log(`Admin: „${users.adminName}“ · ${users.list().length} Account(s)` + (users.list().length ? "" : " – lege unter /admin den ersten an."));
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
