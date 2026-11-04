import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import express from "express";
import multer from "multer";
import { WebSocketServer } from "ws";

import { Library } from "./library.js";
import { Channels, CHANNEL_IDS } from "./channels.js";
import { isYoutubeUrl, fetchInfo, startImport, activeImports } from "./youtube.js";
import { getCatalog } from "./tabletopaudio.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const execFileP = promisify(execFile);

const PORT = +(process.env.PORT || 3000);
const DATA_DIR = process.env.DATA_DIR || path.resolve(__dirname, "../../data");
const MODULE_DIR = process.env.MODULE_DIR || path.resolve(__dirname, "../../module");
const PUBLIC_URL = (process.env.PUBLIC_URL || "").replace(/\/+$/, "");
const PASSWORD = process.env.RADIO_PASSWORD || "";
const MAX_UPLOAD_MB = +(process.env.MAX_UPLOAD_MB || 300);

if (!PASSWORD) {
  console.error("RADIO_PASSWORD ist nicht gesetzt – Abbruch.");
  process.exit(1);
}

const library = new Library(DATA_DIR);
const channels = new Channels();

// ---------- Hilfsfunktionen ----------

const httpError = (status, message) => Object.assign(new Error(message), { status });

function checkPassword(given) {
  const a = crypto.createHash("sha256").update(String(given ?? "")).digest();
  const b = crypto.createHash("sha256").update(PASSWORD).digest();
  return crypto.timingSafeEqual(a, b);
}

function requireAuth(req, _res, next) {
  const h = req.get("authorization") || "";
  const token = h.startsWith("Bearer ") ? h.slice(7) : null;
  if (!checkPassword(token)) return next(httpError(401, "Nicht angemeldet"));
  next();
}

/** Was die Clients über einen Track wissen müssen. */
function playable(track) {
  const local = !!track.file || track.status === "importing";
  return {
    id: track.id,
    title: track.title,
    source: track.source,
    url: local ? `/media/${track.id}` : track.url,
    live: track.source === "stream" || track.status === "importing",
    duration: track.duration,
  };
}

async function probeDuration(file) {
  try {
    const { stdout } = await execFileP("ffprobe", [
      "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", file,
    ]);
    const d = parseFloat(stdout);
    return Number.isFinite(d) ? Math.round(d * 10) / 10 : null;
  } catch { return null; }
}

function validHttpUrl(u) {
  try { const x = new URL(u); return x.protocol === "http:" || x.protocol === "https:"; }
  catch { return false; }
}

const KINDS = new Set(["music", "ambience"]);
const kindOf = (k) => (KINDS.has(k) ? k : "music");

// ---------- App ----------

const app = express();
app.disable("x-powered-by");
app.set("trust proxy", true);
app.use(express.json({ limit: "100kb" }));

app.get("/api/health", (_req, res) => res.json({ ok: true }));

app.post("/api/login", (req, res) => {
  if (!checkPassword(req.body?.password)) throw httpError(401, "Falsches Passwort");
  res.json({ ok: true });
});

const api = express.Router();
api.use(requireAuth);

api.get("/state", (_req, res) => res.json(channels.snapshot()));
api.get("/tracks", (_req, res) => res.json(library.list()));

// --- Upload ---
const upload = multer({
  storage: multer.diskStorage({
    destination: library.mediaDir,
    filename: (_req, file, cb) => {
      const ext = (path.extname(file.originalname) || ".mp3").toLowerCase().replace(/[^.a-z0-9]/g, "");
      cb(null, Library.newId() + ext);
    },
  }),
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const ok = /^audio\//.test(file.mimetype) || /\.(mp3|ogg|oga|opus|wav|flac|m4a|aac|webm)$/i.test(file.originalname);
    cb(ok ? null : httpError(400, `Keine Audiodatei: ${file.originalname}`), ok);
  },
});

api.post("/tracks/upload", upload.array("files", 50), async (req, res) => {
  const added = [];
  for (const f of req.files ?? []) {
    const original = Buffer.from(f.originalname, "latin1").toString("utf8");
    const title = original.replace(/\.[^.]+$/, "").replace(/[_]+/g, " ").trim();
    const duration = await probeDuration(f.path);
    added.push(library.add({
      source: "upload", title, file: f.filename, duration, kind: kindOf(req.body.kind),
    }));
  }
  res.json(added);
});

// --- Stream-Link ---
api.post("/tracks/stream", (req, res) => {
  const { url, title, kind } = req.body ?? {};
  if (!validHttpUrl(url)) throw httpError(400, "Ungültige URL");
  if (isYoutubeUrl(url)) throw httpError(400, "YouTube-Links bitte über „YouTube importieren“ hinzufügen");
  res.json(library.add({ source: "stream", url, title: title || new URL(url).hostname, kind: kindOf(kind) }));
});

// --- Tabletop Audio ---
api.get("/tabletopaudio", async (_req, res) => res.json(await getCatalog()));

api.post("/tracks/tabletopaudio", (req, res) => {
  const { url, title, kind, tags } = req.body ?? {};
  if (!validHttpUrl(url)) throw httpError(400, "Ungültige URL");
  const existing = library.list().find((t) => t.source === "tabletopaudio" && t.url === url);
  if (existing) return res.json(existing);
  res.json(library.add({
    source: "tabletopaudio", url, title, kind: kindOf(kind),
    tags: Array.isArray(tags) ? tags.slice(0, 20).map(String) : [],
  }));
});

// --- YouTube ---
api.post("/tracks/youtube", (req, res) => {
  const { url, kind, playOn } = req.body ?? {};
  if (!isYoutubeUrl(url)) throw httpError(400, "Kein YouTube-Link");

  const track = library.add({
    source: "youtube", origin: url, title: "YouTube-Import …", status: "importing", kind: kindOf(kind),
  });

  fetchInfo(url).then((info) => {
    if (!info || !library.get(track.id)) return;
    library.update(track.id, { title: info.title, duration: info.duration });
    for (const id of CHANNEL_IDS) {
      const ch = channels.state[id];
      if (ch.track?.id === track.id) ch.track.title = info.title, channels.set(id, {});
    }
  });

  startImport({
    id: track.id, url, mediaDir: library.mediaDir,
    onDone: async (err, result) => {
      if (!library.get(track.id)) return; // inzwischen gelöscht
      if (err) {
        console.warn(`[youtube] ${url}: ${err.message}`);
        library.update(track.id, { status: "error", error: err.message });
        channels.dropTrack(track.id);
        return;
      }
      const duration = await probeDuration(path.join(library.mediaDir, result.file));
      library.update(track.id, { status: "ready", file: result.file, ...(duration ? { duration } : {}) });
    },
  });

  if (CHANNEL_IDS.includes(playOn)) channels.play(playOn, playable(track));
  res.json(track);
});

api.patch("/tracks/:id", (req, res) => {
  const { title, kind, tags } = req.body ?? {};
  const patch = {};
  if (typeof title === "string" && title.trim()) patch.title = title.trim().slice(0, 200);
  if (kind) patch.kind = kindOf(kind);
  if (Array.isArray(tags)) patch.tags = tags.slice(0, 20).map((t) => String(t).slice(0, 40));
  const t = library.update(req.params.id, patch);
  if (!t) throw httpError(404, "Track nicht gefunden");
  res.json(t);
});

api.delete("/tracks/:id", (req, res) => {
  channels.dropTrack(req.params.id);
  if (!library.remove(req.params.id)) throw httpError(404, "Track nicht gefunden");
  res.json({ ok: true });
});

// --- Kanäle ---
api.post("/channels/:ch/:action", (req, res) => {
  const { ch, action } = req.params;
  const body = req.body ?? {};
  channels.get(ch); // validiert
  switch (action) {
    case "play": {
      const t = library.get(body.trackId);
      if (!t) throw httpError(404, "Track nicht gefunden");
      if (t.status === "error") throw httpError(409, `Track defekt: ${t.error}`);
      channels.play(ch, playable(t), { fade: body.fade, position: +body.position || 0 });
      break;
    }
    case "stop": channels.stop(ch, { fade: body.fade }); break;
    case "pause": channels.pause(ch); break;
    case "resume": channels.resume(ch); break;
    case "seek": channels.seek(ch, body.position); break;
    case "set": channels.set(ch, body); break;
    default: throw httpError(404, "Unbekannte Aktion");
  }
  res.json(channels.snapshot());
});

app.use("/api", api);

// ---------- Medien (öffentlich, IDs sind nicht erratbar) ----------

app.get("/media/:id", (req, res, next) => {
  const t = library.get(req.params.id);
  if (!t) return next(httpError(404, "Nicht gefunden"));
  res.set("Access-Control-Allow-Origin", "*");

  const imp = activeImports.get(t.id);
  if (imp && t.status === "importing") {
    res.set({ "Content-Type": "audio/mpeg", "Cache-Control": "no-store" });
    return imp.pipeTo(res);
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

app.use(express.static(path.join(__dirname, "../public"), { index: "index.html" }));

app.use((err, _req, res, _next) => {
  const status = err.status || (err.code === "LIMIT_FILE_SIZE" ? 413 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: err.message || "Fehler" });
});

// ---------- WebSocket: Status an alle (nur lesend) ----------

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws", maxPayload: 4096 });

function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const c of wss.clients) if (c.readyState === 1) c.send(data);
}

channels.onChange((snap) => broadcast({ type: "state", ...snap }));
library.onChange(() => broadcast({ type: "library" }));

wss.on("connection", (ws) => {
  ws.isAlive = true;
  ws.on("pong", () => (ws.isAlive = true));
  ws.send(JSON.stringify({ type: "state", ...channels.snapshot() }));
  ws.on("message", (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (msg?.type === "ping") ws.send(JSON.stringify({ type: "pong", t0: msg.t0, server: Date.now() }));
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
  console.log(`foundry-radio läuft auf Port ${PORT} (Daten: ${DATA_DIR})`);
  if (!PUBLIC_URL) console.log("Hinweis: PUBLIC_URL nicht gesetzt – Modul-Manifest nutzt die Request-Adresse.");
});

for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => server.close(() => process.exit(0)));
