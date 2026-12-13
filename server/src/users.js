// Accounts (users.json). Der Admin ist kein Eintrag hier: Er meldet sich mit ADMIN_USER und
// RADIO_PASSWORD/RADIO_PASSWORD_HASH aus der Konfiguration an und verwaltet nur die Accounts –
// er hat weder Bibliothek noch Sender.
//
// Jeder Account hat einen Sender-Schlüssel: Wer ihn kennt, kann zuhören (Foundry-Modul), aber
// nichts steuern. Gesteuert wird nur mit Benutzername + Passwort.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { hashPassword, verifyHash } from "./auth.js";

export const ADMIN_ID = "admin";
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _.-]{1,31}$/u;
export const MIN_PASSWORD = 8;

const newKey = () => crypto.randomBytes(18).toString("base64url");
const norm = (s) => String(s ?? "").trim().toLowerCase();

export class UserStore {
  constructor({ dataDir, adminName }) {
    this.file = path.join(dataDir, "users.json");
    this.adminName = String(adminName || "admin").trim();
    this.users = new Map();
    this.listeners = new Set();
    try {
      for (const u of JSON.parse(fs.readFileSync(this.file, "utf8")).users ?? []) this.users.set(u.id, u);
    } catch { /* noch keine Accounts */ }
  }

  #save() {
    const tmp = this.file + ".tmp";
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, users: [...this.users.values()] }, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.file);
    for (const fn of this.listeners) fn();
  }

  onChange(fn) { this.listeners.add(fn); }

  /** Öffentliche Sicht (ohne Hash). */
  static public(u) {
    return u && { id: u.id, name: u.name, role: u.role ?? "user", createdAt: u.createdAt };
  }

  get admin() { return { id: ADMIN_ID, name: this.adminName, role: "admin" }; }

  list() { return [...this.users.values()].sort((a, b) => a.name.localeCompare(b.name, "de")); }
  get(id) { return id === ADMIN_ID ? this.admin : this.users.get(id); }
  byName(name) { return [...this.users.values()].find((u) => norm(u.name) === norm(name)); }
  byStationKey(key) {
    if (!key || typeof key !== "string") return null;
    const k = Buffer.from(key);
    for (const u of this.users.values()) {
      const s = Buffer.from(u.stationKey);
      if (s.length === k.length && crypto.timingSafeEqual(s, k)) return u;
    }
    return null;
  }

  #checkName(name, exceptId) {
    name = String(name ?? "").trim();
    if (!NAME_RE.test(name)) {
      throw Object.assign(new Error("Name: 2–32 characters (letters, digits, spaces, _ . -)"), { status: 400 });
    }
    if (norm(name) === norm(this.adminName)) throw Object.assign(new Error("This name is reserved for the admin"), { status: 409 });
    const other = this.byName(name);
    if (other && other.id !== exceptId) throw Object.assign(new Error("An account with this name already exists"), { status: 409 });
    return name;
  }

  static checkPassword(pw) {
    if (typeof pw !== "string" || pw.length < MIN_PASSWORD || pw.length > 1024) {
      throw Object.assign(new Error(`Password: at least ${MIN_PASSWORD} characters`), { status: 400 });
    }
  }

  create({ name, password }) {
    name = this.#checkName(name);
    UserStore.checkPassword(password);
    const u = {
      id: crypto.randomBytes(6).toString("base64url"),
      name,
      role: "user",
      hash: hashPassword(password),
      stationKey: newKey(),
      createdAt: Date.now(),
    };
    this.users.set(u.id, u);
    this.#save();
    return u;
  }

  rename(id, name) {
    const u = this.users.get(id);
    if (!u) return null;
    u.name = this.#checkName(name, id);
    this.#save();
    return u;
  }

  setPassword(id, password) {
    const u = this.users.get(id);
    if (!u) return null;
    UserStore.checkPassword(password);
    u.hash = hashPassword(password);
    this.#save();
    return u;
  }

  regenerateKey(id) {
    const u = this.users.get(id);
    if (!u) return null;
    u.stationKey = newKey();
    this.#save();
    return u;
  }

  remove(id) {
    const ok = this.users.delete(id);
    if (ok) this.#save();
    return ok;
  }

  /** Passwort eines Accounts prüfen (gleicher Aufwand auch für unbekannte Namen). */
  verify(name, password) {
    if (typeof password !== "string" || password.length > 1024) return null;
    const u = this.byName(name);
    const ok = verifyHash(password, u?.hash ?? DUMMY_HASH);
    return ok && u ? u : null;
  }
}

const DUMMY_HASH = hashPassword(crypto.randomBytes(16).toString("hex"));
