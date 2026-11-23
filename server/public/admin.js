// ForgeRadio – Verwaltung (/admin). Nur für den Admin: Accounts anlegen/ändern/löschen,
// Altbestand zuweisen, Speicher aufräumen. Der Admin hat kein eigenes Radio.
const $ = (sel, root = document) => root.querySelector(sel);
const HEADERS = { "X-Requested-With": "foundry-radio" };

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(`api/${path}`, {
    method,
    credentials: "same-origin",
    headers: { ...HEADERS, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401 && path !== "login") { showLogin(); throw new Error("Bitte erneut anmelden"); }
  if (!res.ok) throw new Error(data.error || `Fehler ${res.status}`);
  return data;
}

function toast(msg, error = false) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.toggle("error", error);
  el.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (el.hidden = true), error ? 6000 : 2500);
}

const run = (fn) => async (...args) => {
  try { await fn(...args); } catch (e) { toast(e.message, true); }
};

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

const bytes = (n) => {
  if (!n) return "0 MB";
  if (n >= 1e9) return `${(n / 1e9).toFixed(1)} GB`;
  return `${Math.max(0.1, n / 1e6).toFixed(n >= 1e8 ? 0 : 1)} MB`;
};

function ago(ts) {
  const d = Math.floor((Date.now() - ts) / 86400000);
  if (d < 1) return "heute";
  if (d === 1) return "gestern";
  if (d < 60) return `${d} Tagen`;
  return `${Math.round(d / 30)} Monaten`;
}

const date = (ts) => new Date(ts).toLocaleDateString("de-DE");

/* ---------------- Login ---------------- */

function showLogin() {
  $("#app").hidden = true;
  $("#login").hidden = false;
  ($("#login-user").value ? $("#login-password") : $("#login-user")).focus();
}

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("#login-error");
  try {
    await api("login", { method: "POST", body: { username: $("#login-user").value.trim(), password: $("#login-password").value } });
  } catch (ex) {
    err.textContent = ex.message;
    err.hidden = false;
    return;
  }
  err.hidden = true;
  $("#login-password").value = "";
  start();
});

$("#logout").addEventListener("click", run(async () => {
  await api("logout", { method: "POST" });
  ws?.close(4001);
  showLogin();
}));
$("#logout-all").addEventListener("click", run(async () => {
  if (!confirm("Den Admin auf allen Geräten (auch diesem) abmelden?")) return;
  await api("sessions/revoke-all", { method: "POST" });
  ws?.close(4001);
  showLogin();
}));

/* ---------------- WebSocket: nur „bitte neu laden“-Hinweise ---------------- */

let ws;
function connectWs() {
  const url = new URL("ws?app=1", location.href);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  ws = new WebSocket(url);
  ws.onopen = () => $("#conn").classList.add("ok");
  ws.onclose = (ev) => {
    $("#conn").classList.remove("ok");
    ws = null;
    if (ev.code === 4001) return showLogin();
    setTimeout(() => { if (!ws) connectWs(); }, 2000);
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === "admin" && !$("#app").hidden) {
      loadUsers().catch(() => {});
      if ($("#cleanup").open) loadCleanup().catch(() => {});
    }
  };
}

/* ---------------- Accounts ---------------- */

let data = { users: [], legacy: { tracks: 0, playlists: 0 } };

async function loadUsers() {
  data = await api("admin/users");
  renderUsers();
}

function renderUsers() {
  const list = $("#users");
  if (!data.users.length) {
    list.innerHTML = `<li class="empty">Noch keine Accounts – lege oben den ersten an.</li>`;
  } else {
    list.replaceChildren(...data.users.map((u) => {
      const li = document.createElement("li");
      li.className = "track";
      li.innerHTML = `
        <div class="meta">
          <div class="name">👤 ${esc(u.name)}</div>
          <div class="info">
            <span>seit ${esc(date(u.createdAt))}</span>
            <span>${u.tracks} Track${u.tracks === 1 ? "" : "s"} · ${bytes(u.bytes)}</span>
            <span>${u.playlists} Playlist${u.playlists === 1 ? "" : "s"}</span>
            <span title="Angemeldete Geräte">${u.sessions} Sitzung${u.sessions === 1 ? "" : "en"}</span>
            ${u.listeners ? `<span class="badge ambience" title="Verbundene Foundry-Clients">📡 ${u.listeners} hör${u.listeners === 1 ? "t" : "en"} zu</span>` : ""}
            ${u.onAir ? `<span class="badge music">♪ auf Sendung</span>` : ""}
          </div>
        </div>
        <div class="actions">
          <button class="small" data-rename title="Umbenennen">✎ Name</button>
          <button class="small" data-pw title="Neues Passwort setzen (meldet alle Geräte ab)">🔑 Passwort</button>
          <button class="small" data-revoke title="Alle Geräte dieses Accounts abmelden" ${u.sessions ? "" : "disabled"}>Abmelden</button>
          <button class="small danger" data-del title="Account mit Bibliothek und Playlists löschen">🗑</button>
        </div>`;
      $("[data-rename]", li).onclick = run(async () => {
        const name = prompt("Neuer Name", u.name);
        if (!name || name === u.name) return;
        await api(`admin/users/${u.id}`, { method: "PATCH", body: { name } });
        toast("Umbenannt. Der Account meldet sich ab jetzt mit dem neuen Namen an.");
        await loadUsers();
      });
      $("[data-pw]", li).onclick = run(async () => {
        const password = prompt(`Neues Passwort für „${u.name}“ (min. 8 Zeichen)`);
        if (!password) return;
        await api(`admin/users/${u.id}`, { method: "PATCH", body: { password } });
        toast("Passwort gesetzt, alle Geräte des Accounts wurden abgemeldet.");
        await loadUsers();
      });
      $("[data-revoke]", li).onclick = run(async () => {
        await api(`admin/users/${u.id}/revoke-sessions`, { method: "POST" });
        toast(`„${u.name}“ wurde überall abgemeldet.`);
        await loadUsers();
      });
      $("[data-del]", li).onclick = run(async () => {
        if (!confirm(`Account „${u.name}“ mit ${u.tracks} Track(s) und ${u.playlists} Playlist(s) endgültig löschen?\n\nAudiodateien, die auch andere Accounts nutzen, bleiben erhalten.`)) return;
        if (prompt(`Zur Bestätigung den Namen eingeben: ${u.name}`) !== u.name) return toast("Abgebrochen.");
        await api(`admin/users/${u.id}`, { method: "DELETE" });
        toast(`„${u.name}“ gelöscht.`);
        await loadUsers();
      });
      return li;
    }));
  }

  const { tracks, playlists } = data.legacy;
  $("#legacy").hidden = !tracks && !playlists;
  $("#legacy-text").textContent = `Es gibt noch ${tracks} Track(s) und ${playlists} Playlist(s) ohne Account – aus der Zeit, als ForgeRadio nur ein Passwort hatte. `
    + "Weise sie einem Account zu, dann erscheinen sie in dessen Bibliothek. Bis dahin kann niemand sie abspielen.";
  const sel = $("#legacy-form").userId;
  sel.replaceChildren(new Option("Account wählen …", ""), ...data.users.map((u) => new Option(u.name, u.id)));
}

$("#new-user").addEventListener("submit", run(async (e) => {
  e.preventDefault();
  const f = e.target;
  const u = await api("admin/users", { method: "POST", body: { name: f.elements.name.value.trim(), password: f.elements.password.value } });
  f.reset();
  toast(`Account „${u.name}“ angelegt.`);
  await loadUsers();
}));

$("#legacy-form").addEventListener("submit", run(async (e) => {
  e.preventDefault();
  const userId = e.target.userId.value;
  const name = data.users.find((u) => u.id === userId)?.name;
  if (!userId || !confirm(`Alle Tracks und Playlists ohne Account an „${name}“ geben?`)) return;
  const r = await api("admin/legacy/assign", { method: "POST", body: { userId } });
  toast(`${r.tracks} Track(s) und ${r.playlists} Playlist(s) an „${name}“ übergeben.`);
  await loadUsers();
}));

/* ---------------- Speicher & Aufräumen ---------------- */

let cleanupData = null;

async function loadCleanup() {
  cleanupData = await api("admin/cleanup");
  renderCleanup();
}

const SOURCE_LABEL = { youtube: "YouTube", upload: "Datei-Upload", stream: "Stream-Link", tabletopaudio: "Tabletop Audio" };

function renderCleanup() {
  const c = cleanupData;
  if (!c) return;
  const { stats, settings, candidates } = c;
  $("#cleanup-summary").textContent = `${bytes(stats.total)} belegt`
    + (stats.candidates ? ` · ${stats.candidates} ungenutzt (${bytes(stats.reclaimable)})` : "");
  const form = $("#cleanup-settings");
  if (!form.contains(document.activeElement)) {
    form.days.value = settings.days;
    form.mode.value = settings.mode;
  }
  const disk = stats.disk ? ` · Datenträger: ${bytes(stats.disk.free)} von ${bytes(stats.disk.size)} frei` : "";
  const last = stats.lastRun && (stats.lastRun.archived || stats.lastRun.deleted)
    ? ` · Zuletzt aufgeräumt: ${ago(stats.lastRun.at)}, ${bytes(stats.lastRun.freed)} frei geworden` : "";
  $("#cleanup-stats").textContent =
    `${stats.files} Audiodateien, ${bytes(stats.total)}${stats.archived ? ` · ${stats.archived} archiviert` : ""}${disk}${last}`;

  const list = $("#cleanup-list");
  if (settings.mode === "off") {
    list.innerHTML = `<li class="empty">Aufräumen ist ausgeschaltet.</li>`;
  } else if (!candidates.length) {
    list.innerHTML = `<li class="empty">Nichts aufzuräumen – alle Importe wurden in den letzten ${settings.days} Tagen gespielt.</li>`;
  } else {
    list.replaceChildren(...candidates.map((t) => {
      const li = document.createElement("li");
      li.className = "track";
      li.innerHTML = `
        <div class="meta">
          <div class="name">${esc(t.title)}</div>
          <div class="info"><span>${esc(SOURCE_LABEL[t.source] ?? t.source)}</span><span>${bytes(t.size)}</span>
            <span>zuletzt gespielt vor ${esc(ago(t.lastUsed))}</span>
            <span title="In diesen Bibliotheken">👤 ${esc(t.owners.join(", "))}</span>
            ${t.archivable ? "" : `<span class="muted" title="Diese Quelle kann den Track nicht neu laden">nur löschbar</span>`}</div>
        </div>
        <div class="actions">
          <button class="small" data-archive ${t.archivable ? "" : "disabled"}>📦 Archivieren</button>
          <button class="small danger" data-delete>🗑</button>
        </div>`;
      $("[data-archive]", li).onclick = run(() => cleanupRun("archive", [t.id]));
      $("[data-delete]", li).onclick = run(() => cleanupRun("delete", [t.id]));
      return li;
    }));
  }
  const archivable = candidates.filter((t) => t.archivable);
  $("#cleanup-archive").disabled = !archivable.length;
  $("#cleanup-archive").textContent = `📦 Alle archivieren (${bytes(archivable.reduce((s, t) => s + t.size, 0))})`;
  $("#cleanup-delete").disabled = !candidates.length;
  $("#cleanup-delete").textContent = `🗑 Alle löschen (${bytes(stats.reclaimable)})`;
}

async function cleanupRun(action, ids) {
  if (action === "delete" && !confirm(ids
    ? "Diesen Import bei allen Accounts endgültig löschen?"
    : `Alle ${cleanupData.candidates.length} ungenutzten Importe bei allen Accounts endgültig löschen?`)) return;
  const r = await api("admin/cleanup/run", { method: "POST", body: { action, ids } });
  toast(`${r.archived + r.deleted} Datei(en) aufgeräumt, ${bytes(r.freed)} frei.`
    + (r.skipped ? ` ${r.skipped} übersprungen (nicht wiederherstellbar).` : ""));
  await loadCleanup();
}

$("#cleanup-settings").addEventListener("submit", run(async (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.mode.value === "delete" && !confirm("Ungenutzte Importe dann automatisch bei allen Accounts endgültig löschen?")) return;
  await api("admin/cleanup/settings", { method: "PUT", body: { days: +f.days.value, mode: f.mode.value } });
  toast("Gespeichert.");
  await loadCleanup();
}));
$("#cleanup-archive").addEventListener("click", run(() => cleanupRun("archive")));
$("#cleanup-delete").addEventListener("click", run(() => cleanupRun("delete")));

/* ---------------- Start ---------------- */

async function start() {
  try {
    const session = await api("session");
    // Normale Accounts gehören ins Radio.
    if (session.user?.role !== "admin") { location.href = "./"; return; }
    $("#version").textContent = `v${session.version}`;
    $("#who").textContent = `🛠 ${session.user.name}`;
  } catch {
    showLogin();
    return;
  }
  $("#login").hidden = true;
  $("#app").hidden = false;
  try {
    await loadUsers();
    await loadCleanup();
  } catch (e) {
    toast(e.message, true);
  }
  if (!ws) connectWs();
}

start();
