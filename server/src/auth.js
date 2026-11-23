// Anmeldung: Benutzername + Passwort → Sitzungs-Token im HttpOnly-Cookie.
// Jede Sitzung gehört zu einem Account (userId). Gespeichert wird nur ein Hash des Tokens;
// Sitzungen überleben Neustarts. Das Admin-Passwort kommt aus der Konfiguration (Klartext oder scrypt-Hash).
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const COOKIE = "fr_session";
const SESSION_TTL = 30 * 24 * 60 * 60 * 1000; // 30 Tage, verlängert sich bei Nutzung

// ---------- Passwort-Hashes (scrypt) ----------

export function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const N = 2 ** 15, r = 8, p = 1;
  const hash = crypto.scryptSync(pw, salt, 32, { N, r, p, maxmem: 64 * 1024 * 1024 });
  return `scrypt$${N}$${r}$${p}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyHash(pw, stored) {
  const [alg, N, r, p, salt, hash] = stored.split("$");
  if (alg !== "scrypt") return false;
  const expected = Buffer.from(hash, "base64");
  const got = crypto.scryptSync(String(pw), Buffer.from(salt, "base64"), expected.length, {
    N: +N, r: +r, p: +p, maxmem: 64 * 1024 * 1024,
  });
  return crypto.timingSafeEqual(got, expected);
}

const sha256 = (s) => crypto.createHash("sha256").update(String(s)).digest();

// ---------- Rate-Limiter (fester Zeitraum, im Speicher) ----------

export class RateLimiter {
  constructor({ limit, windowMs }) {
    this.limit = limit;
    this.windowMs = windowMs;
    this.hits = new Map();
    setInterval(() => {
      const now = Date.now();
      for (const [k, v] of this.hits) if (v.reset <= now) this.hits.delete(k);
    }, 60_000).unref();
  }
  /** true = erlaubt */
  take(key) {
    const now = Date.now();
    let e = this.hits.get(key);
    if (!e || e.reset <= now) this.hits.set(key, (e = { count: 0, reset: now + this.windowMs }));
    e.count++;
    return e.count <= this.limit;
  }
  retryAfter(key) {
    const e = this.hits.get(key);
    return e ? Math.max(1, Math.ceil((e.reset - Date.now()) / 1000)) : 1;
  }
  reset(key) { this.hits.delete(key); }
}

// ---------- Sitzungen ----------

export class Auth {
  constructor({ dataDir, password, passwordHash, crossSite = false }) {
    this.crossSite = crossSite; // Web-App wird von einer anderen Domain eingebettet (Foundry-Fenster)
    if (!password && !passwordHash) throw new Error("RADIO_PASSWORD oder RADIO_PASSWORD_HASH muss gesetzt sein");
    if (passwordHash && !passwordHash.startsWith("scrypt$")) throw new Error("RADIO_PASSWORD_HASH hat ein unbekanntes Format");
    this.password = password;
    this.passwordHash = passwordHash;
    this.file = path.join(dataDir, "sessions.json");
    this.sessions = new Map(); // sha256(token) hex → { userId, created, expires, ip, ua }
    this.#load();
    // 10 Versuche pro 15 Minuten und IP, danach Sperre bis zum Fensterende.
    this.loginLimiter = new RateLimiter({ limit: 10, windowMs: 15 * 60 * 1000 });
    this.saveTimer = null;
  }

  #load() {
    try {
      const data = JSON.parse(fs.readFileSync(this.file, "utf8"));
      const now = Date.now();
      // Sitzungen ohne Account stammen aus der Zeit vor den Accounts → verwerfen.
      for (const [k, v] of Object.entries(data)) if (v.expires > now && v.userId) this.sessions.set(k, v);
    } catch { /* noch keine Sitzungen */ }
  }

  #save() {
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.flush(), 500);
  }

  /** Ausstehende Änderungen sofort schreiben (auch beim Beenden des Servers). */
  flush() {
    if (!this.saveTimer) return;
    clearTimeout(this.saveTimer);
    this.saveTimer = null;
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify(Object.fromEntries(this.sessions)), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
  }

  /** Admin-Passwort prüfen. */
  verifyAdmin(pw) {
    if (typeof pw !== "string" || pw.length > 1024) return false;
    if (this.passwordHash) return verifyHash(pw, this.passwordHash);
    return crypto.timingSafeEqual(sha256(pw), sha256(this.password));
  }

  /** meta: { userId, ip, ua } */
  createSession(meta) {
    const token = crypto.randomBytes(32).toString("base64url");
    const now = Date.now();
    this.sessions.set(sha256(token).toString("hex"), { created: now, expires: now + SESSION_TTL, ...meta });
    this.#save();
    return token;
  }

  /** Gibt die Sitzung ({ userId, … }) zurück oder null. */
  check(token) {
    if (!token) return null;
    const key = sha256(token).toString("hex");
    const s = this.sessions.get(key);
    if (!s) return null;
    const now = Date.now();
    if (s.expires <= now) { this.sessions.delete(key); this.#save(); return null; }
    // Gleitende Verlängerung, aber höchstens einmal pro Stunde speichern.
    if (s.expires - now < SESSION_TTL - 60 * 60 * 1000) { s.expires = now + SESSION_TTL; this.#save(); }
    return s;
  }

  revoke(token) {
    if (this.sessions.delete(sha256(token ?? "").toString("hex"))) this.#save();
  }

  /** Alle Sitzungen eines Accounts beenden. */
  revokeUser(userId) {
    let changed = false;
    for (const [k, s] of this.sessions) if (s.userId === userId) { this.sessions.delete(k); changed = true; }
    if (changed) this.#save();
  }

  countFor(userId) {
    const now = Date.now();
    let n = 0;
    for (const s of this.sessions.values()) if (s.userId === userId && s.expires > now) n++;
    return n;
  }

  // ---------- Express-Helfer ----------

  /** Token aus Authorization-Header oder Cookie (Express-Request oder roher http-Request). */
  static tokenFrom(req) {
    const h = req.headers.authorization || "";
    if (h.startsWith("Bearer ")) return h.slice(7);
    const m = (req.headers.cookie || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
    try { return m ? decodeURIComponent(m[1]) : null; } catch { return null; }
  }

  setCookie(req, res, token) {
    // CSRF-Schutz bleibt in beiden Fällen über den Pflicht-Header X-Requested-With bestehen.
    const crossSite = this.crossSite && req.secure;
    res.cookie(COOKIE, token, {
      httpOnly: true,
      sameSite: crossSite ? "none" : "strict",
      secure: req.secure,
      maxAge: SESSION_TTL,
      path: "/",
    });
  }

  clearCookie(res) { res.clearCookie(COOKIE, { path: "/" }); }
}
