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
  if (res.status === 401 && path !== "login") { showLogin(); throw new Error("Please sign in again"); }
  if (!res.ok) throw new Error(data.error || `Error ${res.status}`);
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
  if (d < 1) return "today";
  if (d === 1) return "yesterday";
  if (d < 60) return `${d} days ago`;
  return `${Math.round(d / 30)} months ago`;
}

const date = (ts) => new Date(ts).toLocaleDateString("en-US");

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
  if (!confirm("Sign out the admin on all devices (including this one)?")) return;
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
    list.innerHTML = `<li class="empty">No accounts yet – create the first one above.</li>`;
  } else {
    list.replaceChildren(...data.users.map((u) => {
      const li = document.createElement("li");
      li.className = "track";
      li.innerHTML = `
        <div class="meta">
          <div class="name">👤 ${esc(u.name)}</div>
          <div class="info">
            <span>since ${esc(date(u.createdAt))}</span>
            <span>${u.tracks} track${u.tracks === 1 ? "" : "s"} · ${bytes(u.bytes)}</span>
            <span>${u.playlists} playlist${u.playlists === 1 ? "" : "s"}</span>
            <span title="Active sessions">${u.sessions} session${u.sessions === 1 ? "" : "s"}</span>
            ${u.listeners ? `<span class="badge ambience" title="Connected Foundry clients">📡 ${u.listeners} listening</span>` : ""}
            ${u.onAir ? `<span class="badge music">♪ on air</span>` : ""}
          </div>
        </div>
        <div class="actions">
          <button class="small" data-rename title="Rename">✎ Name</button>
          <button class="small" data-pw title="Set new password (signs out all devices)">🔑 Password</button>
          <button class="small" data-revoke title="Sign out all devices of this account" ${u.sessions ? "" : "disabled"}>Sign out</button>
          <button class="small danger" data-del title="Delete account with library and playlists">🗑</button>
        </div>`;
      $("[data-rename]", li).onclick = run(async () => {
        const name = prompt("New name", u.name);
        if (!name || name === u.name) return;
        await api(`admin/users/${u.id}`, { method: "PATCH", body: { name } });
        toast("Renamed. This account now signs in with the new name.");
        await loadUsers();
      });
      $("[data-pw]", li).onclick = run(async () => {
        const password = prompt(`New password for "${u.name}" (min. 8 characters)`);
        if (!password) return;
        await api(`admin/users/${u.id}`, { method: "PATCH", body: { password } });
        toast("Password updated; all devices for this account were signed out.");
        await loadUsers();
      });
      $("[data-revoke]", li).onclick = run(async () => {
        await api(`admin/users/${u.id}/revoke-sessions`, { method: "POST" });
        toast(`"${u.name}" signed out everywhere.`);
        await loadUsers();
      });
      $("[data-del]", li).onclick = run(async () => {
        if (!confirm(`Permanently delete account "${u.name}" with ${u.tracks} track(s) and ${u.playlists} playlist(s)?\n\nAudio files still used by other accounts will be kept.`)) return;
        if (prompt(`Type the name to confirm: ${u.name}`) !== u.name) return toast("Cancelled.");
        await api(`admin/users/${u.id}`, { method: "DELETE" });
        toast(`"${u.name}" deleted.`);
        await loadUsers();
      });
      return li;
    }));
  }

  const { tracks, playlists } = data.legacy;
  $("#legacy").hidden = !tracks && !playlists;
  $("#legacy-text").textContent = `There are ${tracks} track(s) and ${playlists} playlist(s) without an account — from before multi-account support. `
    + "Assign them to an account to make them appear in its library. Until then, nobody can play them.";
  const sel = $("#legacy-form").userId;
  sel.replaceChildren(new Option("Select account …", ""), ...data.users.map((u) => new Option(u.name, u.id)));
}

$("#new-user").addEventListener("submit", run(async (e) => {
  e.preventDefault();
  const f = e.target;
  const u = await api("admin/users", { method: "POST", body: { name: f.elements.name.value.trim(), password: f.elements.password.value } });
  f.reset();
  toast(`Account "${u.name}" created.`);
  await loadUsers();
}));

$("#legacy-form").addEventListener("submit", run(async (e) => {
  e.preventDefault();
  const userId = e.target.userId.value;
  const name = data.users.find((u) => u.id === userId)?.name;
  if (!userId || !confirm(`Assign all unassigned tracks and playlists to "${name}"?`)) return;
  const r = await api("admin/legacy/assign", { method: "POST", body: { userId } });
  toast(`${r.tracks} track(s) and ${r.playlists} playlist(s) assigned to "${name}".`);
  await loadUsers();
}));

/* ---------------- Speicher & Aufräumen ---------------- */

let cleanupData = null;

async function loadCleanup() {
  cleanupData = await api("admin/cleanup");
  renderCleanup();
}

const SOURCE_LABEL = { youtube: "YouTube", upload: "File Upload", stream: "Stream Link", tabletopaudio: "Tabletop Audio" };

function renderCleanup() {
  const c = cleanupData;
  if (!c) return;
  const { stats, settings, candidates } = c;
  $("#cleanup-summary").textContent = `${bytes(stats.total)} used`
    + (stats.candidates ? ` · ${stats.candidates} unused (${bytes(stats.reclaimable)})` : "");
  const form = $("#cleanup-settings");
  if (!form.contains(document.activeElement)) {
    form.days.value = settings.days;
    form.mode.value = settings.mode;
  }
  const disk = stats.disk ? ` · Disk: ${bytes(stats.disk.free)} of ${bytes(stats.disk.size)} free` : "";
  const last = stats.lastRun && (stats.lastRun.archived || stats.lastRun.deleted)
    ? ` · Last cleanup: ${ago(stats.lastRun.at)}, ${bytes(stats.lastRun.freed)} freed` : "";
  $("#cleanup-stats").textContent =
    `${stats.files} audio files, ${bytes(stats.total)}${stats.archived ? ` · ${stats.archived} archived` : ""}${disk}${last}`;

  const list = $("#cleanup-list");
  if (settings.mode === "off") {
    list.innerHTML = `<li class="empty">Cleanup is turned off.</li>`;
  } else if (!candidates.length) {
    list.innerHTML = `<li class="empty">Nothing to clean up – all imports were played within the last ${settings.days} days.</li>`;
  } else {
    list.replaceChildren(...candidates.map((t) => {
      const li = document.createElement("li");
      li.className = "track";
      li.innerHTML = `
        <div class="meta">
          <div class="name">${esc(t.title)}</div>
          <div class="info"><span>${esc(SOURCE_LABEL[t.source] ?? t.source)}</span><span>${bytes(t.size)}</span>
            <span>last played ${esc(ago(t.lastUsed))}</span>
            <span title="In these libraries">👤 ${esc(t.owners.join(", "))}</span>
            ${t.archivable ? "" : `<span class="muted" title="This source cannot re-download the track">delete only</span>`}</div>
        </div>
        <div class="actions">
          <button class="small" data-archive ${t.archivable ? "" : "disabled"}>📦 Archive</button>
          <button class="small danger" data-delete>🗑</button>
        </div>`;
      $("[data-archive]", li).onclick = run(() => cleanupRun("archive", [t.id]));
      $("[data-delete]", li).onclick = run(() => cleanupRun("delete", [t.id]));
      return li;
    }));
  }
  const archivable = candidates.filter((t) => t.archivable);
  $("#cleanup-archive").disabled = !archivable.length;
  $("#cleanup-archive").textContent = `📦 Archive all (${bytes(archivable.reduce((s, t) => s + t.size, 0))})`;
  $("#cleanup-delete").disabled = !candidates.length;
  $("#cleanup-delete").textContent = `🗑 Delete all (${bytes(stats.reclaimable)})`;
}

async function cleanupRun(action, ids) {
  if (action === "delete" && !confirm(ids
    ? "Permanently delete this import across all accounts?"
    : `Permanently delete all ${cleanupData.candidates.length} unused imports across all accounts?`)) return;
  const r = await api("admin/cleanup/run", { method: "POST", body: { action, ids } });
  toast(`${r.archived + r.deleted} file(s) cleaned up, ${bytes(r.freed)} freed.`
    + (r.skipped ? ` ${r.skipped} skipped (not restorable).` : ""));
  await loadCleanup();
}

$("#cleanup-settings").addEventListener("submit", run(async (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.mode.value === "delete" && !confirm("Automatically delete unused imports across all accounts?")) return;
  await api("admin/cleanup/settings", { method: "PUT", body: { days: +f.days.value, mode: f.mode.value } });
  toast("Saved.");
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
