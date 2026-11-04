// Foundry Radio – Web-UI (ohne Build-Schritt).
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, v); } catch {} },
};

let password = store.get("fr-pass");
let tracks = [];
let state = null;          // { music: {...}, ambience: {...} }
let clockOffset = 0;       // serverZeit - lokaleZeit
let ttaCatalog = null;

const SOURCE_LABEL = { upload: "Datei", stream: "Stream", youtube: "YouTube", tabletopaudio: "Tabletop Audio" };
const CHANNEL_LABEL = { music: "Musik", ambience: "Ambience" };

/* ---------------- API ---------------- */

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(`api/${path}`, {
    method,
    headers: { Authorization: `Bearer ${password}`, ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) { logout(); throw new Error("Bitte erneut anmelden"); }
  const data = await res.json().catch(() => ({}));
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

/* ---------------- Login ---------------- */

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const pw = $("#login-password").value;
  const res = await fetch("api/login", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ password: pw }),
  });
  if (!res.ok) {
    $("#login-error").textContent = "Falsches Passwort";
    $("#login-error").hidden = false;
    return;
  }
  password = pw;
  store.set("fr-pass", pw);
  start();
});

function logout() {
  password = null;
  store.set("fr-pass", null);
  $("#app").hidden = true;
  $("#login").hidden = false;
}
$("#logout").addEventListener("click", logout);

/* ---------------- WebSocket ---------------- */

let ws;
function connectWs() {
  const url = new URL("ws", location.href);
  url.protocol = location.protocol === "https:" ? "wss:" : "ws:";
  ws = new WebSocket(url);
  ws.onopen = () => {
    $("#conn").classList.add("ok");
    ws.send(JSON.stringify({ type: "ping", t0: Date.now() }));
  };
  ws.onclose = () => {
    $("#conn").classList.remove("ok");
    setTimeout(connectWs, 2000);
  };
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === "state") {
      clockOffset = msg.serverTime - Date.now();
      state = msg.channels;
      renderDecks();
      renderTracks();
    } else if (msg.type === "pong") {
      const t1 = Date.now();
      clockOffset = msg.server - (msg.t0 + t1) / 2;
    } else if (msg.type === "library") {
      loadTracks();
    }
  };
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
    <div class="progress"><div class="bar"></div></div>
    <div class="times"><span class="pos">0:00</span><span class="dur"></span></div>
    <div class="controls">
      <button class="icon" data-act="toggle" title="Pause / Weiter">⏯</button>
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
      ? `${SOURCE_LABEL[c.track.source] ?? ""}${c.track.live ? " · live" : ""}${c.playing ? "" : " · pausiert"}`
      : "";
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
}

function renderTracks() {
  const q = $("#search").value.trim().toLowerCase();
  const kind = $("#filter").value;
  const list = $("#tracks");
  const shown = tracks.filter((t) =>
    (!kind || t.kind === kind) &&
    (!q || t.title.toLowerCase().includes(q) || t.tags.some((g) => g.toLowerCase().includes(q))));

  if (!shown.length) {
    list.innerHTML = `<li class="empty">${tracks.length ? "Nichts gefunden." : "Noch keine Tracks – füge oben welche hinzu."}</li>`;
    return;
  }

  list.replaceChildren(...shown.map((t) => {
    const li = document.createElement("li");
    li.className = "track";
    for (const id of ["music", "ambience"]) if (state?.[id]?.track?.id === t.id) li.classList.add(`playing-${id}`);

    const status = t.status === "importing"
      ? `<span><span class="spin">⟳</span> importiert …</span>`
      : t.status === "error" ? `<span class="err" title="${esc(t.error)}">⚠ ${esc(t.error)}</span>` : "";
    li.innerHTML = `
      <div class="meta">
        <div class="name">${esc(t.title)}</div>
        <div class="info">
          <span class="badge ${t.kind}">${CHANNEL_LABEL[t.kind]}</span>
          <span>${SOURCE_LABEL[t.source]}</span>
          ${t.duration ? `<span>${fmt(t.duration)}</span>` : ""}
          ${t.tags.map((g) => `<span class="badge">${esc(g)}</span>`).join("")}
          ${status}
        </div>
      </div>
      <div class="actions">
        <button class="small play-m" data-play="music" title="Auf Kanal Musik spielen">▶ Musik</button>
        <button class="small play-a" data-play="ambience" title="Auf Kanal Ambience spielen">▶ Ambience</button>
        <button class="small" data-edit title="Umbenennen / Tags">✎</button>
        <button class="small danger" data-del title="Löschen">🗑</button>
      </div>`;
    for (const b of $$("[data-play]", li)) {
      b.disabled = t.status === "error";
      b.onclick = run(() => api(`channels/${b.dataset.play}/play`, { method: "POST", body: { trackId: t.id } }));
    }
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

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

$("#search").addEventListener("input", renderTracks);
$("#filter").addEventListener("change", renderTracks);

/* ---------------- Hinzufügen ---------------- */

for (const tab of $$(".tabs button")) {
  tab.addEventListener("click", () => {
    for (const t of $$(".tabs button")) t.classList.toggle("active", t === tab);
    for (const p of $$(".tab-panel")) p.hidden = p.dataset.panel !== tab.dataset.tab;
    if (tab.dataset.tab === "tta") loadTta();
  });
}

// YouTube
$('[data-panel="youtube"]').addEventListener("submit", run(async (e) => {
  e.preventDefault();
  const f = e.target;
  const mode = e.submitter?.value;
  const kind = f.kind.value;
  await api("tracks/youtube", { method: "POST", body: { url: f.url.value, kind, playOn: mode === "play" ? kind : undefined } });
  f.url.value = "";
  toast(mode === "play" ? "Import läuft – spielt gleich." : "Import gestartet.");
}));

// Stream
$('[data-panel="stream"]').addEventListener("submit", run(async (e) => {
  e.preventDefault();
  const f = e.target;
  await api("tracks/stream", { method: "POST", body: { url: f.url.value, title: f.title.value, kind: f.kind.value } });
  f.reset();
  toast("Stream hinzugefügt.");
}));

// Upload
const drop = $("#drop");
drop.addEventListener("dragover", (e) => { e.preventDefault(); drop.classList.add("over"); });
drop.addEventListener("dragleave", () => drop.classList.remove("over"));
drop.addEventListener("drop", (e) => {
  e.preventDefault();
  drop.classList.remove("over");
  $('input[type="file"]', drop).files = e.dataTransfer.files;
});

$('[data-panel="upload"]').addEventListener("submit", (e) => {
  e.preventDefault();
  const f = e.target;
  const fd = new FormData();
  fd.append("kind", f.kind.value);
  for (const file of f.files.files) fd.append("files", file);
  const bar = $("#upload-progress");
  bar.hidden = false;
  bar.value = 0;

  const xhr = new XMLHttpRequest();
  xhr.open("POST", "api/tracks/upload");
  xhr.setRequestHeader("Authorization", `Bearer ${password}`);
  xhr.upload.onprogress = (ev) => { if (ev.lengthComputable) bar.value = ev.loaded / ev.total; };
  xhr.onload = () => {
    bar.hidden = true;
    let data = {};
    try { data = JSON.parse(xhr.responseText); } catch {}
    if (xhr.status >= 400) return toast(data.error || `Upload fehlgeschlagen (${xhr.status})`, true);
    f.reset();
    toast(`${data.length} Datei(en) hochgeladen.`);
  };
  xhr.onerror = () => { bar.hidden = true; toast("Upload fehlgeschlagen", true); };
  xhr.send(fd);
});

// Tabletop Audio
async function loadTta() {
  if (ttaCatalog) return renderTta();
  try {
    ttaCatalog = await api("tabletopaudio");
    renderTta();
  } catch (e) {
    $("#tta-list").innerHTML = `<li class="err">Katalog nicht erreichbar: ${esc(e.message)}</li>`;
  }
}

function renderTta() {
  const q = $("#tta-search").value.trim().toLowerCase();
  const list = ttaCatalog.filter((t) => !q ||
    [t.title, t.genre, t.description, ...t.tags].join(" ").toLowerCase().includes(q)).slice(0, 100);
  const inLib = new Set(tracks.filter((t) => t.source === "tabletopaudio").map((t) => t.url));
  $("#tta-list").replaceChildren(...list.map((t) => {
    const li = document.createElement("li");
    li.innerHTML = `
      ${t.image ? `<img src="${esc(t.image)}" alt="" loading="lazy">` : ""}
      <div class="meta"><div>${esc(t.title)}</div><div>${esc([t.type, t.genre].filter(Boolean).join(" · "))} ${esc(t.description)}</div></div>
      <button class="small" data-add>${inLib.has(t.url) ? "✓ In Bibliothek" : "+ Hinzufügen"}</button>
      <button class="small play-a" data-play title="Hinzufügen und auf Ambience spielen">▶</button>`;
    const kind = /music/i.test(t.type) ? "music" : "ambience";
    const add = () => api("tracks/tabletopaudio", { method: "POST", body: { url: t.url, title: t.title, kind, tags: t.tags } });
    $("[data-add]", li).onclick = run(async (e) => { await add(); e.target.textContent = "✓ In Bibliothek"; });
    $("[data-play]", li).onclick = run(async () => {
      const track = await add();
      await api(`channels/${kind}/play`, { method: "POST", body: { trackId: track.id } });
    });
    return li;
  }));
  if (!list.length) $("#tta-list").innerHTML = `<li class="muted">Nichts gefunden.</li>`;
}
$("#tta-search").addEventListener("input", () => ttaCatalog && renderTta());

/* ---------------- Start ---------------- */

async function start() {
  $("#login").hidden = true;
  $("#app").hidden = false;
  try {
    await loadTracks();
    state = (await api("state")).channels;
    renderDecks();
  } catch (e) {
    if (!password) return;
    toast(e.message, true);
  }
  if (!ws) connectWs();
}

for (const d of $$(".deck")) buildDeck(d);
if (password) start(); else $("#login").hidden = false;
