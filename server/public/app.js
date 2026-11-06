// Foundry Radio – Web-UI (ohne Build-Schritt).
// Die „Hinzufügen“-Tabs werden aus den Quell-Modulen des Servers erzeugt (GET api/sources).
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

let tracks = [];
let state = null;          // { music: {...}, ambience: {...} }
let clockOffset = 0;       // serverZeit - lokaleZeit
let sourceList = [];
let loadedVersion = null; // Version, mit der diese Seite geladen wurde
let playlists = [];
const openPlaylists = new Set(); // aufgeklappte Playlists (bleiben beim Neuzeichnen offen)
const sourceLabel = (id) => sourceList.find((s) => s.id === id)?.label ?? id;
const CHANNEL_LABEL = { music: "Musik", ambience: "Ambience" };
const HEADERS = { "X-Requested-With": "foundry-radio" };

// Kompakte Ansicht (z. B. im Fenster in Foundry): ?compact=1
const COMPACT = new URLSearchParams(location.search).has("compact");
document.body.classList.toggle("compact", COMPACT);

/* ---------------- API ---------------- */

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

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/* ---------------- Login ---------------- */

function showLogin() {
  $("#app").hidden = true;
  $("#login").hidden = false;
  $("#login-password").focus();
}

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("#login-error");
  try {
    await api("login", { method: "POST", body: { password: $("#login-password").value } });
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
  showLogin();
}));
$("#logout-all").addEventListener("click", run(async () => {
  if (!confirm("Alle angemeldeten Geräte (auch dieses) abmelden?")) return;
  await api("sessions/revoke-all", { method: "POST" });
  showLogin();
}));

/* ---------------- WebSocket ---------------- */

let ws;
function connectWs() {
  const url = new URL("ws", location.href);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  ws = new WebSocket(url);
  ws.onopen = () => {
    $("#conn").classList.add("ok");
    checkVersion();
    ws.send(JSON.stringify({ type: "ping", t0: Date.now() }));
  };
  ws.onclose = () => {
    $("#conn").classList.remove("ok");
    setTimeout(connectWs, 2000);
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === "state") {
      if (!clockOffset) clockOffset = msg.serverTime - Date.now();
      state = msg.channels;
      renderDecks();
      renderTracks();
      renderPlaylists();
    } else if (msg.type === "pong") {
      clockOffset = msg.server - (msg.t0 + Date.now()) / 2;
    } else if (msg.type === "library" && !$("#app").hidden) {
      loadTracks().catch(() => {});
      clearTimeout(loadCleanup.timer);
      loadCleanup.timer = setTimeout(() => loadCleanup().catch(() => {}), 500);
    } else if (msg.type === "playlists" && !$("#app").hidden) {
      loadPlaylists().catch(() => {});
    }
  };
}

/** Nach einem Server-Update (Neuverbindung) auf Neuladen hinweisen. */
async function checkVersion() {
  try {
    const { version } = await (await fetch("api/health")).json();
    if (loadedVersion && version && version !== loadedVersion) {
      const el = $("#update");
      el.querySelector("span").textContent = `Neue Version v${version} ist da (geladen: v${loadedVersion}).`;
      el.hidden = false;
    }
  } catch {}
}

/* ---------------- Decks ---------------- */

const fmt = (s) => {
  if (s == null || !Number.isFinite(s)) return "–:––";
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
};

function position(ch) {
  if (!ch?.track) return 0;
  let pos = ch.playing ? (Date.now() + clockOffset - ch.startedAt) / 1000 : ch.pausedAt ?? 0;
  const d = ch.track.duration;
  if (d && pos > d) pos = ch.loop ? pos % d : d;
  return pos;
}

function buildDeck(deckEl) {
  const id = deckEl.dataset.channel;
  deckEl.querySelector(".deck-body").innerHTML = `
    <div class="now"><div class="title muted">Stille</div><div class="sub"></div></div>
    <div class="pl-now" hidden></div>
    <div class="progress"><div class="bar"></div></div>
    <div class="times"><span class="pos">0:00</span><span class="dur"></span></div>
    <div class="controls">
      <button class="icon" data-act="prev" title="Vorheriger Titel (Playlist)" hidden>⏮</button>
      <button class="icon" data-act="toggle" title="Pause / Weiter">⏯</button>
      <button class="icon" data-act="next" title="Nächster Titel (Playlist)" hidden>⏭</button>
      <button class="icon" data-act="stop" title="Stopp (ausblenden)">⏹</button>
      <label class="vol" title="Lautstärke für alle">🔊 <input type="range" min="0" max="1" step="0.01" data-set="volume"></label>
      <label title="Endlosschleife"><input type="checkbox" data-set="loop"> Loop</label>
      <label title="Überblendzeit in Sekunden">Fade <input type="number" min="0" max="15" step="0.5" data-set="fade"> s</label>
    </div>`;

  const ch = () => state?.[id];
  deckEl.querySelector('[data-act="toggle"]').onclick = run(async () => {
    const c = ch();
    if (!c?.track) return;
    await api(`channels/${id}/${c.playing ? "pause" : "resume"}`, { method: "POST" });
  });
  deckEl.querySelector('[data-act="prev"]').onclick = run(() => api(`channels/${id}/prev`, { method: "POST" }));
  deckEl.querySelector('[data-act="next"]').onclick = run(() => api(`channels/${id}/next`, { method: "POST" }));
  deckEl.querySelector('[data-act="stop"]').onclick = run(() => api(`channels/${id}/stop`, { method: "POST" }));

  const vol = deckEl.querySelector('[data-set="volume"]');
  let volTimer;
  vol.oninput = () => {
    clearTimeout(volTimer);
    volTimer = setTimeout(run(() => api(`channels/${id}/set`, { method: "POST", body: { volume: +vol.value } })), 120);
  };
  deckEl.querySelector('[data-set="loop"]').onchange = run((e) =>
    api(`channels/${id}/set`, { method: "POST", body: { loop: e.target.checked } }));
  deckEl.querySelector('[data-set="fade"]').onchange = run((e) =>
    api(`channels/${id}/set`, { method: "POST", body: { fade: Math.round(+e.target.value * 1000) } }));

  deckEl.querySelector(".progress").onclick = run(async (e) => {
    const c = ch();
    if (!c?.track || c.track.live || !c.track.duration) return;
    const r = e.currentTarget.getBoundingClientRect();
    const p = ((e.clientX - r.left) / r.width) * c.track.duration;
    await api(`channels/${id}/seek`, { method: "POST", body: { position: p } });
  });
}

function renderDecks() {
  for (const deckEl of $$(".deck")) {
    const id = deckEl.dataset.channel;
    const c = state?.[id];
    if (!c) continue;
    const title = $(".now .title", deckEl);
    title.textContent = c.track ? c.track.title : "Stille";
    title.classList.toggle("muted", !c.track);
    $(".now .sub", deckEl).textContent = c.track
      ? `${sourceLabel(c.track.source)}${c.track.live ? " · live" : ""}${c.playing ? "" : " · pausiert"}`
      : "";
    const pl = c.playlist;
    const plEl = $(".pl-now", deckEl);
    plEl.hidden = !pl;
    if (pl) {
      plEl.innerHTML = `<span class="pl-name">▤ ${esc(pl.name)}</span> <span class="muted">${pl.index + 1}/${pl.count}${pl.shuffle ? " · 🔀" : ""}${pl.repeat ? " · 🔁" : ""}</span>`
        + `<div class="muted">${pl.next ? `Als Nächstes: ${esc(pl.next)}` : "Letzter Titel"}${c.loop ? " · Loop an – Playlist hält an diesem Titel" : ""}</div>`;
    }
    $('[data-act="prev"]', deckEl).hidden = !pl;
    $('[data-act="next"]', deckEl).hidden = !pl;
    $(".progress", deckEl).classList.toggle("live", !!c.track?.live);
    $(".dur", deckEl).textContent = c.track?.live ? "live" : fmt(c.track?.duration);
    $('[data-act="toggle"]', deckEl).textContent = c.playing ? "⏸" : "▶";
    $('[data-act="toggle"]', deckEl).disabled = !c.track;
    $('[data-act="stop"]', deckEl).disabled = !c.track;
    const vol = $('[data-set="volume"]', deckEl);
    if (document.activeElement !== vol) vol.value = c.volume;
    $('[data-set="loop"]', deckEl).checked = c.loop;
    const fade = $('[data-set="fade"]', deckEl);
    if (document.activeElement !== fade) fade.value = c.fade / 1000;
  }
  tickProgress();
}

function tickProgress() {
  for (const deckEl of $$(".deck")) {
    const c = state?.[deckEl.dataset.channel];
    if (!c) continue;
    const pos = position(c);
    $(".pos", deckEl).textContent = c.track ? fmt(pos) : "0:00";
    const d = c.track?.duration;
    $(".bar", deckEl).style.width = c.track && !c.track.live && d ? `${Math.min(100, (pos / d) * 100)}%` : "0";
  }
}
setInterval(tickProgress, 500);

/* ---------------- Bibliothek ---------------- */

async function loadTracks() {
  tracks = await api("tracks");
  renderTracks();
  renderPlaylists();
}

function renderTracks() {
  const q = $("#search").value.trim().toLowerCase();
  const kind = $("#filter").value;
  const list = $("#tracks");
  const match = {
    "": () => true,
    stale: (t) => t.stale,
    archived: (t) => t.status === "archived",
    pinned: (t) => t.pinned,
  };
  const shown = tracks.filter((t) =>
    (match[kind] ? match[kind](t) : t.kind === kind) &&
    (!q || t.title.toLowerCase().includes(q) || t.tags.some((g) => g.toLowerCase().includes(q))));

  if (!shown.length) {
    list.innerHTML = `<li class="empty">${tracks.length ? "Nichts gefunden." : "Noch keine Tracks – füge oben welche hinzu."}</li>`;
    return;
  }

  list.replaceChildren(...shown.map((t) => {
    const li = document.createElement("li");
    li.className = "track";
    for (const id of ["music", "ambience"]) if (state?.[id]?.track?.id === t.id) li.classList.add(`playing-${id}`);

    const restorable = sourceList.find((s) => s.id === t.source)?.restorable;
    const status = t.status === "importing"
      ? `<span><span class="spin">⟳</span> importiert …</span>`
      : t.status === "error" ? `<span class="err" title="${esc(t.error)}">⚠ ${esc(t.error)}</span>`
      : t.status === "archived" ? `<span class="badge archived" title="Audiodatei wurde aufgeräumt">📦 ${restorable ? "aufgeräumt – lädt beim Abspielen neu" : "aufgeräumt"}</span>`
      : t.stale ? `<span class="badge stale" title="Zuletzt gespielt: ${esc(ago(t.lastPlayedAt ?? t.createdAt))}">⏳ ungenutzt seit ${esc(ago(t.lastPlayedAt ?? t.createdAt))}</span>` : "";
    li.innerHTML = `
      <div class="meta">
        <div class="name">${esc(t.title)}</div>
        <div class="info">
          <span class="badge ${t.kind}">${CHANNEL_LABEL[t.kind]}</span>
          <span>${esc(sourceLabel(t.source))}</span>
          ${t.duration ? `<span>${fmt(t.duration)}</span>` : ""}
          ${t.tags.map((g) => `<span class="badge">${esc(g)}</span>`).join("")}
          ${status}
        </div>
      </div>
      <div class="actions">
        ${pvButton(`t:${t.id}`, t.title, trackUrl(t), { live: t.live, disabled: !canPreview(t) })}
        <button class="small play-m" data-play="music" title="Auf Kanal Musik spielen">▶ Musik</button>
        <button class="small play-a" data-play="ambience" title="Auf Kanal Ambience spielen">▶ Ambience</button>
        <select class="small add-pl" title="Zu Playlist hinzufügen" ${t.live ? "disabled" : ""}>
          <option value="">+ Playlist</option>
          ${playlists.map((p) => `<option value="${esc(p.id)}">${esc(p.name)}${p.trackIds.includes(t.id) ? " ✓" : ""}</option>`).join("")}
          <option value="__new">Neue Playlist …</option>
        </select>
        <button class="small pin ${t.pinned ? "active" : ""}" data-pin title="${t.pinned ? "Angepinnt – wird nie aufgeräumt" : "Anpinnen: nie aufräumen"}">📌</button>
        <button class="small" data-edit title="Umbenennen / Tags">✎</button>
        <button class="small danger" data-del title="Löschen">🗑</button>
      </div>`;
    for (const b of $$("[data-play]", li)) {
      b.disabled = t.status === "error" || (t.status === "archived" && !restorable);
      b.onclick = run(() => api(`channels/${b.dataset.play}/play`, { method: "POST", body: { trackId: t.id } }));
    }
    $("[data-pin]", li).onclick = run(() => api(`tracks/${t.id}`, { method: "PATCH", body: { pinned: !t.pinned } }));
    const sel = $(".add-pl", li);
    if (t.live) sel.title = "Live-Streams haben kein Ende und passen nicht in Playlists";
    sel.onchange = run(async () => {
      let id = sel.value;
      sel.value = "";
      if (!id) return;
      if (id === "__new") {
        const name = prompt("Name der neuen Playlist");
        if (!name) return;
        id = (await api("playlists", { method: "POST", body: { name, kind: t.kind } })).id;
      }
      const p = await api(`playlists/${id}/tracks`, { method: "POST", body: { trackId: t.id } });
      toast(`Zu „${p.name}“ hinzugefügt.`);
    });
    $("[data-edit]", li).onclick = run(async () => {
      const title = prompt("Titel", t.title);
      if (title == null) return;
      const tags = prompt("Tags (mit Komma getrennt)", t.tags.join(", "));
      if (tags == null) return;
      await api(`tracks/${t.id}`, {
        method: "PATCH",
        body: { title, tags: tags.split(",").map((s) => s.trim()).filter(Boolean) },
      });
    });
    $("[data-del]", li).onclick = run(async () => {
      if (!confirm(`„${t.title}“ löschen?`)) return;
      await api(`tracks/${t.id}`, { method: "DELETE" });
    });
    return li;
  }));
}

$("#search").addEventListener("input", renderTracks);
$("#filter").addEventListener("change", renderTracks);

/* ---------------- Speicher & Aufräumen ---------------- */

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

let cleanupData = null;

async function loadCleanup() {
  cleanupData = await api("cleanup");
  renderCleanup();
}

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
          <div class="info"><span>${esc(sourceLabel(t.source))}</span><span>${bytes(t.size)}</span>
            <span>zuletzt gespielt vor ${esc(ago(t.lastUsed))}</span>
            ${t.archivable ? "" : `<span class="muted" title="Diese Quelle kann den Track nicht neu laden">nur löschbar</span>`}</div>
        </div>
        <div class="actions">
          <button class="small" data-keep title="Anpinnen: nie aufräumen">📌 Behalten</button>
          <button class="small" data-archive ${t.archivable ? "" : "disabled"}>📦 Archivieren</button>
          <button class="small danger" data-delete>🗑</button>
        </div>`;
      $("[data-keep]", li).onclick = run(() => api(`tracks/${t.id}`, { method: "PATCH", body: { pinned: true } }));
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
  if (!ids && action === "delete" && !confirm(`Alle ${cleanupData.candidates.length} ungenutzten Importe endgültig löschen?`)) return;
  const r = await api("cleanup/run", { method: "POST", body: { action, ids } });
  toast(`${r.archived + r.deleted} Track(s) aufgeräumt, ${bytes(r.freed)} frei.`
    + (r.skipped ? ` ${r.skipped} übersprungen (nicht wiederherstellbar).` : ""));
  await loadCleanup();
}

$("#cleanup-settings").addEventListener("submit", run(async (e) => {
  e.preventDefault();
  const f = e.target;
  if (f.mode.value === "delete" && !confirm("Ungenutzte Importe dann automatisch endgültig löschen?")) return;
  await api("cleanup/settings", { method: "PUT", body: { days: +f.days.value, mode: f.mode.value } });
  toast("Gespeichert.");
  await loadCleanup();
}));
$("#cleanup-archive").addEventListener("click", run(() => cleanupRun("archive")));
$("#cleanup-delete").addEventListener("click", run(() => cleanupRun("delete")));

/* ---------------- Playlists ---------------- */

async function loadPlaylists() {
  playlists = await api("playlists");
  renderPlaylists();
  renderTracks();
}

$("#pl-new").addEventListener("click", run(async () => {
  const name = prompt("Name der neuen Playlist");
  if (!name) return;
  const p = await api("playlists", { method: "POST", body: { name } });
  openPlaylists.add(p.id);
}));

const savePl = (p, patch) => api(`playlists/${p.id}`, { method: "PATCH", body: patch });

function renderPlaylists() {
  const list = $("#playlists");
  if (!playlists.length) {
    list.innerHTML = `<li class="empty">Noch keine Playlists. Lege eine an oder nutze „+ Playlist“ bei einem Track.</li>`;
    return;
  }
  const byId = new Map(tracks.map((t) => [t.id, t]));
  list.replaceChildren(...playlists.map((p) => {
    const items = p.trackIds.map((id) => byId.get(id)).filter(Boolean);
    const total = items.reduce((s, t) => s + (t.duration || 0), 0);
    const activeOn = ["music", "ambience"].find((c) => state?.[c]?.playlist?.id === p.id);
    const currentId = activeOn && state[activeOn].track?.id;

    const li = document.createElement("li");
    li.className = "pl" + (activeOn ? ` playing-${activeOn}` : "");
    li.innerHTML = `
      <div class="pl-head">
        <button class="ghost small pl-toggle" aria-expanded="${openPlaylists.has(p.id)}" title="Auf-/zuklappen">${openPlaylists.has(p.id) ? "▾" : "▸"}</button>
        <div class="meta">
          <div class="name">${esc(p.name)}</div>
          <div class="info">
            <span>${items.length} Track${items.length === 1 ? "" : "s"}</span>
            ${total ? `<span>${fmt(total)}</span>` : ""}
            ${p.shuffle ? "<span>🔀 Zufall</span>" : ""}${p.repeat ? "<span>🔁 Wiederholen</span>" : ""}
            ${activeOn ? `<span class="badge ${activeOn}">läuft auf ${CHANNEL_LABEL[activeOn]}</span>` : ""}
          </div>
        </div>
        <div class="actions">
          <button class="small play-m" data-start="music" ${items.length ? "" : "disabled"}>▶ Musik</button>
          <button class="small play-a" data-start="ambience" ${items.length ? "" : "disabled"}>▶ Ambience</button>
        </div>
      </div>
      <div class="pl-body" ${openPlaylists.has(p.id) ? "" : "hidden"}>
        <div class="pl-opts">
          <label><input type="checkbox" data-opt="shuffle" ${p.shuffle ? "checked" : ""}> Zufällige Reihenfolge</label>
          <label><input type="checkbox" data-opt="repeat" ${p.repeat ? "checked" : ""}> Am Ende wiederholen</label>
          <span class="spacer"></span>
          <button class="small" data-rename>✎ Umbenennen</button>
          <button class="small danger" data-delete>🗑 Löschen</button>
        </div>
        <ol class="pl-tracks"></ol>
      </div>`;

    $(".pl-toggle", li).onclick = () => {
      openPlaylists.has(p.id) ? openPlaylists.delete(p.id) : openPlaylists.add(p.id);
      renderPlaylists();
    };
    for (const b of $$("[data-start]", li)) {
      b.onclick = run(() => api(`channels/${b.dataset.start}/playlist`, { method: "POST", body: { playlistId: p.id } }));
    }
    for (const c of $$("[data-opt]", li)) c.onchange = run(() => savePl(p, { [c.dataset.opt]: c.checked }));
    $("[data-rename]", li).onclick = run(async () => {
      const name = prompt("Name", p.name);
      if (name) await savePl(p, { name });
    });
    $("[data-delete]", li).onclick = run(async () => {
      if (!confirm(`Playlist „${p.name}“ löschen? Die Tracks bleiben in der Bibliothek.`)) return;
      await api(`playlists/${p.id}`, { method: "DELETE" });
    });

    const ol = $(".pl-tracks", li);
    if (!items.length) ol.innerHTML = `<li class="muted">Leer – füge Tracks über „+ Playlist“ in der Bibliothek hinzu.</li>`;
    const ids = items.map((t) => t.id);
    const move = (from, to) => {
      if (to < 0 || to >= ids.length || from === to) return;
      const next = [...ids];
      next.splice(to, 0, next.splice(from, 1)[0]);
      return savePl(p, { trackIds: next });
    };
    items.forEach((t, i) => {
      const row = document.createElement("li");
      row.className = "pl-track" + (t.id === currentId ? " current" : "");
      row.draggable = true;
      row.innerHTML = `
        <span class="grip" title="Ziehen zum Sortieren">⋮⋮</span>
        <span class="t">${esc(t.title)}${t.status === "error" ? ' <span class="err">⚠</span>' : ""}</span>
        <span class="muted">${fmt(t.duration)}</span>
        ${pvButton(`t:${t.id}`, t.title, trackUrl(t), { live: t.live, disabled: !canPreview(t), cls: "icon-s" })}
        <button class="small icon-s" data-up title="Nach oben" ${i === 0 ? "disabled" : ""}>↑</button>
        <button class="small icon-s" data-down title="Nach unten" ${i === items.length - 1 ? "disabled" : ""}>↓</button>
        <button class="small icon-s" data-from title="Playlist ab hier auf ${CHANNEL_LABEL[activeOn ?? p.kind]} spielen">▶</button>
        <button class="small icon-s danger" data-remove title="Aus Playlist entfernen">✕</button>`;
      $("[data-up]", row).onclick = run(() => move(i, i - 1));
      $("[data-down]", row).onclick = run(() => move(i, i + 1));
      $("[data-from]", row).onclick = run(() =>
        api(`channels/${activeOn ?? p.kind}/playlist`, { method: "POST", body: { playlistId: p.id, trackId: t.id } }));
      $("[data-remove]", row).onclick = run(() => savePl(p, { trackIds: ids.filter((x) => x !== t.id) }));
      row.addEventListener("dragstart", (e) => { e.dataTransfer.setData("text/plain", String(i)); row.classList.add("dragging"); });
      row.addEventListener("dragend", () => row.classList.remove("dragging"));
      row.addEventListener("dragover", (e) => { e.preventDefault(); row.classList.add("over"); });
      row.addEventListener("dragleave", () => row.classList.remove("over"));
      row.addEventListener("drop", run(async (e) => {
        e.preventDefault();
        row.classList.remove("over");
        await move(+e.dataTransfer.getData("text/plain"), i);
      }));
      ol.append(row);
    });
    return li;
  }));
}

/* ---------------- Quellen (Hinzufügen-Tabs) ---------------- */

const KIND_SELECT = `<select name="kind" title="Vorgeschlagener Kanal"><option value="music">Musik</option><option value="ambience">Ambience</option></select>`;

function renderSources() {
  const tabs = $("#source-tabs");
  const panels = $("#source-panels");
  tabs.replaceChildren();
  panels.replaceChildren();

  sourceList.forEach((src) => {
    const tab = document.createElement("button");
    tab.type = "button";
    tab.role = "tab";
    tab.textContent = src.label;
    tab.dataset.tab = src.id;
    tabs.append(tab);

    const panel = src.fields.length || !src.browsable ? buildForm(src) : document.createElement("div");
    panel.classList.add("tab-panel");
    panel.dataset.panel = src.id;
    if (src.browsable) panel.append(buildBrowser(src));
    const hint = document.createElement("p");
    hint.className = "hint";
    hint.textContent = src.description;
    if (src.credit) hint.insertAdjacentHTML("beforeend", ` ${src.credit}`); // vom Server-Modul, vertrauenswürdig
    if (src.description || src.credit) panel.append(hint);
    panels.append(panel);

    tab.onclick = () => selectTab(src.id);
  });
  if (sourceList.length) selectTab(sourceList[0].id);
}

function selectTab(id) {
  for (const t of $$("#source-tabs button")) t.classList.toggle("active", t.dataset.tab === id);
  for (const p of $$("#source-panels .tab-panel")) p.hidden = p.dataset.panel !== id;
  const panel = $(`#source-panels [data-panel="${id}"]`);
  panel?.dispatchEvent(new Event("shown"));
}

function buildForm(src) {
  const form = document.createElement("form");
  const hasFile = src.fields.some((f) => f.type === "file");

  for (const f of src.fields) {
    let el;
    if (f.type === "file") {
      el = document.createElement("label");
      el.className = "drop";
      el.innerHTML = `<input type="file" name="${esc(f.name)}" ${f.multiple ? "multiple" : ""} accept="${esc(f.accept ?? "")}" ${f.required ? "required" : ""}>`;
      const input = $("input", el);
      el.addEventListener("dragover", (e) => { e.preventDefault(); el.classList.add("over"); });
      el.addEventListener("dragleave", () => el.classList.remove("over"));
      el.addEventListener("drop", (e) => { e.preventDefault(); el.classList.remove("over"); input.files = e.dataTransfer.files; });
    } else if (f.type === "select") {
      el = document.createElement("select");
      el.name = f.name;
      el.title = f.label ?? f.name;
      for (const o of f.options ?? []) el.add(new Option(o.label ?? o.value, o.value));
    } else if (f.type === "textarea") {
      el = document.createElement("textarea");
      el.name = f.name;
      el.placeholder = f.placeholder ?? f.label ?? "";
      el.required = !!f.required;
    } else {
      el = document.createElement("input");
      el.type = f.type;
      el.name = f.name;
      el.placeholder = f.placeholder ?? f.label ?? "";
      el.required = !!f.required;
      el.setAttribute("aria-label", f.label ?? f.name);
    }
    form.append(el);
  }

  form.insertAdjacentHTML("beforeend", KIND_SELECT);
  for (const a of src.actions) {
    const b = document.createElement("button");
    b.type = "submit";
    b.value = a.id;
    b.textContent = a.label;
    if (a.primary) b.className = "primary";
    form.append(b);
  }
  const bar = document.createElement("progress");
  bar.max = 1;
  bar.hidden = true;
  form.append(bar);

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const action = e.submitter?.value ?? src.actions[0]?.id;
    const fd = new FormData(form);
    fd.set("action", action);
    const buttons = $$("button", form);
    buttons.forEach((b) => (b.disabled = true));
    try {
      const added = await sendForm(`api/sources/${src.id}/add`, fd, hasFile ? bar : null);
      form.reset();
      const n = added.length;
      toast(src.actions.find((a) => a.id === action)?.play ? "Läuft gleich bei allen." : `${n} Track${n === 1 ? "" : "s"} hinzugefügt.`);
    } catch (ex) {
      toast(ex.message, true);
    } finally {
      buttons.forEach((b) => (b.disabled = false));
      bar.hidden = true;
    }
  });
  return form;
}

/** multipart-Upload mit Fortschrittsanzeige (XHR, weil fetch keinen Upload-Fortschritt kennt). */
function sendForm(url, formData, bar) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", url);
    xhr.setRequestHeader("X-Requested-With", "foundry-radio");
    if (bar) {
      bar.hidden = false;
      bar.value = 0;
      xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) bar.value = ev.loaded / ev.total; };
    }
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status === 401) { showLogin(); return reject(new Error("Bitte erneut anmelden")); }
      if (xhr.status >= 400) return reject(new Error(data.error || `Fehler ${xhr.status}`));
      resolve(data);
    };
    xhr.onerror = () => reject(new Error("Verbindung fehlgeschlagen"));
    xhr.send(formData);
  });
}

function buildBrowser(src) {
  const wrap = document.createElement("div");
  wrap.className = "browser";
  wrap.innerHTML = `
    <input type="search" placeholder="${esc(src.label)} durchsuchen …">
    <ul class="browse-list"><li class="muted">Wird geladen …</li></ul>`;
  const input = $("input", wrap);
  const list = $("ul", wrap);
  let loaded = false;
  let timer;

  const load = run(async () => {
    try {
      const items = await api(`sources/${src.id}/browse?q=${encodeURIComponent(input.value)}`);
      loaded = true;
      renderBrowse(src, list, items);
    } catch (e) {
      list.innerHTML = `<li class="err">Nicht erreichbar: ${esc(e.message)}</li>`;
    }
  });
  input.addEventListener("input", () => { clearTimeout(timer); timer = setTimeout(load, 250); });
  // Erst laden, wenn der Tab geöffnet wird.
  queueMicrotask(() => wrap.closest(".tab-panel")?.addEventListener("shown", () => { if (!loaded) load(); }));
  return wrap;
}

function renderBrowse(src, list, items) {
  if (!items.length) { list.innerHTML = `<li class="muted">Nichts gefunden.</li>`; return; }
  const add = (item, action) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(item.input ?? {})) fd.set(k, v);
    fd.set("kind", item.kind ?? "music");
    fd.set("action", action);
    return sendForm(`api/sources/${src.id}/add`, fd, null);
  };
  list.replaceChildren(...items.map((item) => {
    const li = document.createElement("li");
    li.innerHTML = `
      ${item.image ? `<img src="${esc(item.image)}" alt="" loading="lazy">` : ""}
      <div class="meta"><div>${esc(item.title)}</div><div>${esc(item.subtitle ?? "")}</div></div>
      ${item.preview ? pvButton(`b:${src.id}:${item.preview}`, item.title, item.preview) : ""}
      <button class="small" data-add>+ Hinzufügen</button>
      <button class="small ${item.kind === "ambience" ? "play-a" : "play-m"}" data-play title="Hinzufügen und auf ${CHANNEL_LABEL[item.kind ?? "music"]} spielen">▶</button>`;
    $("[data-add]", li).onclick = run(async (e) => {
      await add(item, "add");
      e.target.textContent = "✓ In Bibliothek";
    });
    $("[data-play]", li).onclick = run(async () => {
      const [track] = await add(item, "add");
      await api(`channels/${item.kind ?? "music"}/play`, { method: "POST", body: { trackId: track.id } });
    });
    return li;
  }));
}

/* ---------------- Vorhören (nur in diesem Browser) ---------------- */

const pv = { audio: new Audio(), key: null, live: false };
pv.audio.preload = "auto";
try {
  const v = parseFloat(localStorage.getItem("fr-preview-volume"));
  if (v >= 0 && v <= 1) pv.audio.volume = v;
} catch {}
$("#pv-vol").value = pv.audio.volume;

const trackUrl = (t) => (t.file || t.status === "importing" ? `media/${t.id}` : t.url);
const canPreview = (t) => t.status !== "error" && t.status !== "archived" && !!trackUrl(t);

function pvButton(key, title, url, { live = false, disabled = false, cls = "" } = {}) {
  const tip = disabled ? "Vorhören nicht möglich (aufgeräumt oder defekt)" : "Vorhören – nur für dich, die Spieler hören nichts";
  return `<button class="small pv ${cls} ${pv.key === key ? "active" : ""}" data-pv="${esc(key)}" data-pv-title="${esc(title)}"
    data-pv-url="${esc(url ?? "")}" ${live ? "data-pv-live" : ""} title="${tip}" ${disabled ? "disabled" : ""}>🎧</button>`;
}

function syncPvButtons() {
  for (const b of $$("[data-pv]")) b.classList.toggle("active", b.dataset.pv === pv.key);
  $("#pv-toggle").textContent = pv.audio.paused ? "▶" : "⏸";
}

function startPreview(key, title, url, live) {
  pv.key = key;
  pv.live = live;
  pv.audio.src = url;
  pv.audio.play().catch((e) => {
    // Ladefehler meldet der "error"-Handler unten verständlicher.
    if (e.name === "NotAllowedError") toast("Der Browser blockiert die Wiedergabe – bitte noch einmal klicken.", true);
  });
  $("#pv-title").textContent = title;
  $("#pv-bar").value = 0;
  $("#pv-pos").textContent = "0:00";
  $("#preview").hidden = false;
  document.body.classList.add("previewing");
  syncPvButtons();
}

function stopPreview() {
  pv.key = null;
  pv.audio.pause();
  pv.audio.removeAttribute("src");
  pv.audio.load(); // bricht Downloads/Streams ab
  $("#preview").hidden = true;
  document.body.classList.remove("previewing");
  syncPvButtons();
}

// Ein Klick-Handler für alle 🎧-Buttons, auch nach dem Neuzeichnen von Listen.
document.addEventListener("click", (e) => {
  const b = e.target.closest("[data-pv]");
  if (!b || b.disabled) return;
  if (pv.key === b.dataset.pv) return stopPreview();
  startPreview(b.dataset.pv, b.dataset.pvTitle, b.dataset.pvUrl, b.hasAttribute("data-pv-live"));
});

$("#pv-toggle").addEventListener("click", () => {
  if (pv.audio.paused) pv.audio.play().catch(() => {});
  else pv.audio.pause();
});
$("#pv-close").addEventListener("click", stopPreview);
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && pv.key && !e.target.closest("input, textarea, select")) stopPreview();
});
$("#pv-vol").addEventListener("input", (e) => {
  pv.audio.volume = +e.target.value;
  try { localStorage.setItem("fr-preview-volume", e.target.value); } catch {}
});

const pvBar = $("#pv-bar");
let pvSeeking = false;
pvBar.addEventListener("input", () => { pvSeeking = true; $("#pv-pos").textContent = fmt(+pvBar.value); });
pvBar.addEventListener("change", () => { pvSeeking = false; pv.audio.currentTime = +pvBar.value; });

for (const ev of ["play", "pause", "ended"]) pv.audio.addEventListener(ev, syncPvButtons);
pv.audio.addEventListener("loadedmetadata", () => {
  const d = pv.audio.duration;
  const seekable = !pv.live && Number.isFinite(d);
  pvBar.disabled = !seekable;
  pvBar.max = seekable ? d : 1;
  $("#pv-dur").textContent = seekable ? fmt(d) : "live";
});
pv.audio.addEventListener("timeupdate", () => {
  if (pvSeeking) return;
  $("#pv-pos").textContent = fmt(pv.audio.currentTime);
  if (!pvBar.disabled) pvBar.value = pv.audio.currentTime;
});
pv.audio.addEventListener("error", () => {
  if (pv.key) toast("Vorhören nicht möglich: Die Audioquelle ist nicht erreichbar oder das Format wird nicht unterstützt.", true);
});

/* ---------------- Start ---------------- */

async function start() {
  try {
    const session = await api("session");
    loadedVersion ??= session.version;
    $("#version").textContent = `v${loadedVersion}`;
  } catch {
    showLogin();
    return;
  }
  $("#login").hidden = true;
  $("#app").hidden = false;
  try {
    sourceList = await api("sources");
    renderSources();
    await loadTracks();
    await loadPlaylists();
    await loadCleanup();
    state = (await api("state")).channels;
    renderDecks();
  } catch (e) {
    toast(e.message, true);
  }
  if (!ws) connectWs();
}

for (const d of $$(".deck")) buildDeck(d);
start();
