/**
 * ForgeRadio – Client-Teil.
 * Jeder Client (GM und Spieler) verbindet sich nur lesend mit dem Radio-Server,
 * bekommt den Kanal-Zustand und spielt ihn synchron in eigenen <audio>-Elementen ab.
 * Foundry-Playlists und der Music Player werden nicht verwendet.
 */
const MOD = "foundry-radio";
const CHANNEL_VOLUME_SETTING = {
  music: "globalPlaylistVolume",
  ambience: "globalAmbientVolume",
};
const DRIFT_TOLERANCE = 1.5; // Sekunden

const t = (key, data) => (data ? game.i18n.format(`FOUNDRY_RADIO.${key}`, data) : game.i18n.localize(`FOUNDRY_RADIO.${key}`));
const log = (...a) => console.log("ForgeRadio |", ...a);

/* ------------------------------------------------------------------ */
/*  Einstellungen                                                     */
/* ------------------------------------------------------------------ */

Hooks.once("init", () => {
  game.settings.register(MOD, "serverUrl", {
    name: "FOUNDRY_RADIO.Settings.ServerUrl.Name",
    hint: "FOUNDRY_RADIO.Settings.ServerUrl.Hint",
    scope: "world",
    config: true,
    type: String,
    default: "",
    onChange: () => radio?.reconnect(),
  });
  // Welcher Sender in dieser Welt läuft: Schlüssel aus der Web-App („Mein Sender & Konto“).
  // Bewusst ohne Voreinstellung – jede Welt trägt den Sender ihres GMs ein.
  game.settings.register(MOD, "stationKey", {
    name: "FOUNDRY_RADIO.Settings.StationKey.Name",
    hint: "FOUNDRY_RADIO.Settings.StationKey.Hint",
    scope: "world",
    config: true,
    type: String,
    default: "",
    onChange: () => radio?.reconnect(),
  });
  game.settings.register(MOD, "enabled", {
    name: "FOUNDRY_RADIO.Settings.Enabled.Name",
    hint: "FOUNDRY_RADIO.Settings.Enabled.Hint",
    scope: "client",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => radio?.applyAll(),
  });
  game.settings.register(MOD, "openMode", {
    name: "FOUNDRY_RADIO.Settings.OpenMode.Name",
    hint: "FOUNDRY_RADIO.Settings.OpenMode.Hint",
    scope: "client",
    config: true,
    type: String,
    choices: {
      window: "FOUNDRY_RADIO.Settings.OpenMode.Window",
      tab: "FOUNDRY_RADIO.Settings.OpenMode.Tab",
    },
    default: "window",
  });
  game.keybindings.register(MOD, "open", {
    name: "FOUNDRY_RADIO.Keybinding.Open",
    editable: [{ key: "KeyR", modifiers: ["Alt"] }],
    restricted: true,
    onDown: () => { radio?.openWebApp(); return true; },
  });
});

let radio = null;

Hooks.once("ready", () => {
  radio = new RadioClient();
  game.modules.get(MOD).api = radio;
  radio.connect();
});

Hooks.on("clientSettingChanged", (key) => {
  if (key === "core.globalPlaylistVolume" || key === "core.globalAmbientVolume") radio?.applyAll(true);
});

// GM: Button „Radio“ im Playlist-Tab, öffnet die Web-App.
Hooks.on("renderPlaylistDirectory", (_app, html) => {
  if (!game.user.isGM || !radio) return;
  const root = html instanceof HTMLElement ? html : html[0];
  if (!root || root.querySelector(".foundry-radio-open")) return;
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "foundry-radio-open";
  btn.innerHTML = `<span class="fr-dot"></span><i class="fa-solid fa-radio"></i> ${t("Button")}`;
  btn.addEventListener("click", () => radio.openWebApp());
  const target = root.querySelector(".header-actions") ?? root.querySelector(".directory-header") ?? root;
  target.prepend(btn);
  radio.statusButtons.add(btn);
  radio.updateStatusButtons();
});

/* ------------------------------------------------------------------ */
/*  Fenster mit der Web-App (kompakte Ansicht) – nur für den GM        */
/* ------------------------------------------------------------------ */

class RadioWindow extends foundry.applications.api.ApplicationV2 {
  constructor(client) {
    super();
    this.client = client;
  }

  static DEFAULT_OPTIONS = {
    id: "foundry-radio-window",
    classes: ["foundry-radio-window"],
    window: {
      title: "ForgeRadio",
      icon: "fa-solid fa-radio",
      resizable: true,
      controls: [{ icon: "fa-solid fa-up-right-from-square", label: "FOUNDRY_RADIO.Window.OpenTab", action: "openTab" }],
    },
    position: { width: 440, height: 720 },
    actions: {
      openTab() { this.client.openWebApp({ mode: "tab" }); },
    },
  };

  async _renderHTML() {
    const frame = document.createElement("iframe");
    frame.src = `${this.client.serverUrl}/?compact=1`;
    frame.allow = "autoplay";
    frame.title = "ForgeRadio";
    return frame;
  }

  // Das iframe nur einmal einsetzen – sonst würde die Web-App bei jedem Render neu laden.
  _replaceHTML(frame, content) {
    if (!content.querySelector("iframe")) content.replaceChildren(frame);
  }
}

/* ------------------------------------------------------------------ */
/*  Verbindung & Uhren-Sync                                           */
/* ------------------------------------------------------------------ */

class RadioClient {
  constructor() {
    this.ws = null;
    this.clockOffset = 0;      // serverZeit - lokaleZeit (ms)
    this.bestRtt = Infinity;
    this.state = null;
    this.players = { music: new ChannelPlayer(this, "music"), ambience: new ChannelPlayer(this, "ambience") };
    this.retry = 0;
    this.connected = false;
    this.warned = false;
    this.statusButtons = new Set();
    this.gestureHooked = false;
    setInterval(() => this.correctDrift(), 5000);
    setInterval(() => this.syncClock(), 60_000);
  }

  get serverUrl() {
    const configured = game.settings.get(MOD, "serverUrl")?.trim();
    const fromManifest = game.modules.get(MOD)?.flags?.radioServer;
    return (configured || fromManifest || "").replace(/\/+$/, "");
  }

  resolve(url) {
    try { return new URL(url, this.serverUrl + "/").href; } catch { return url; }
  }

  now() { return Date.now() + this.clockOffset; }

  /** Web-App öffnen: als Fenster in Foundry (Standard) oder im Browser-Tab. Erneuter Aufruf schließt das Fenster. */
  openWebApp({ mode } = {}) {
    if (!this.serverUrl) return ui.notifications.warn(t("NoServer"));
    mode ??= game.settings.get(MOD, "openMode");
    if (mode === "tab") return window.open(this.serverUrl, "foundry-radio");
    this.window ??= new RadioWindow(this);
    if (this.window.rendered) return this.window.close();
    this.window.render({ force: true });
  }

  get stationKey() { return game.settings.get(MOD, "stationKey")?.trim() ?? ""; }

  /** Kein (gültiger) Sender: alles verstummen lassen. */
  silence() {
    this.state = null;
    for (const p of Object.values(this.players)) p.retire(0);
  }

  connect() {
    const base = this.serverUrl;
    if (!base) { if (game.user.isGM) ui.notifications.warn(t("NoServer")); return; }
    const key = this.stationKey;
    if (!key) {
      this.silence();
      if (game.user.isGM) ui.notifications.warn(t("NoStation"));
      return;
    }
    if (location.protocol === "https:" && base.startsWith("http:")) {
      if (game.user.isGM) ui.notifications.error(t("MixedContent"), { permanent: true });
      return;
    }
    const wsUrl = base.replace(/^http/, "ws") + "/ws?station=" + encodeURIComponent(key);
    const ws = new WebSocket(wsUrl);
    this.ws = ws;

    ws.addEventListener("open", () => {
      log("verbunden mit", base);
      if (this.warned && game.user.isGM) ui.notifications.info(t("Reconnected"));
      this.retry = 0;
      this.warned = false;
      this.connected = true;
      this.bestRtt = Infinity;
      this.updateStatusButtons();
      for (let i = 0; i < 5; i++) setTimeout(() => this.syncClock(), i * 300);
    });
    ws.addEventListener("message", (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      if (msg.type === "pong") this.onPong(msg);
      else if (msg.type === "state") this.onState(msg);
    });
    ws.addEventListener("close", (ev) => {
      if (this.ws !== ws) return; // bewusst ersetzt
      this.connected = false;
      this.updateStatusButtons();
      // Schlüssel fehlt/ungültig/neu erzeugt oder Account gelöscht: nicht endlos neu versuchen –
      // erst wieder, wenn der GM einen Schlüssel einträgt (onChange → reconnect).
      if (ev.code === 4002 || ev.code === 4003 || ev.code === 4004) {
        this.ws = null;
        this.silence();
        log("Sender abgelehnt:", ev.code, ev.reason);
        if (game.user.isGM) ui.notifications.error(t("BadStation"), { permanent: true });
        return;
      }
      const delay = Math.min(15_000, 1000 * 2 ** this.retry++);
      if (this.retry === 4 && game.user.isGM && !this.warned) {
        this.warned = true;
        ui.notifications.warn(t("Disconnected", { url: base }));
      }
      setTimeout(() => { if (this.ws === ws) this.connect(); }, delay);
    });
  }

  reconnect() {
    const old = this.ws;
    this.ws = null;
    old?.close();
    this.connect();
  }

  syncClock() {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify({ type: "ping", t0: Date.now() }));
  }

  onPong({ t0, server }) {
    const t1 = Date.now();
    const rtt = t1 - t0;
    // Die Messung mit der kürzesten Laufzeit ist die genaueste; ältere Werte altern langsam.
    if (rtt <= this.bestRtt * 1.2) {
      this.bestRtt = rtt;
      this.clockOffset = server - (t0 + t1) / 2;
    }
    this.bestRtt *= 1.05;
  }

  onState(msg) {
    // Vor dem ersten Pong: grobe Schätzung aus der Serverzeit im Status.
    if (this.bestRtt === Infinity) this.clockOffset = msg.serverTime - Date.now();
    this.state = msg.channels;
    this.applyAll();
  }

  applyAll(volumeOnly = false) {
    if (!this.state) return;
    for (const [id, player] of Object.entries(this.players)) {
      const ch = this.state[id];
      if (!ch) continue;
      if (volumeOnly) player.applyVolume(ch);
      else player.apply(ch);
    }
  }

  correctDrift() {
    if (!this.state) return;
    for (const [id, player] of Object.entries(this.players)) player.correctDrift(this.state[id]);
  }

  userVolume(channelId) {
    if (!game.settings.get(MOD, "enabled")) return 0;
    const input = game.settings.get("core", CHANNEL_VOLUME_SETTING[channelId]) ?? 0.5;
    const helper = foundry.audio?.AudioHelper;
    return helper?.inputToVolume ? helper.inputToVolume(input) : input;
  }

  /** Autoplay-Sperre des Browsers: beim ersten Klick erneut versuchen. */
  needGesture() {
    if (this.gestureHooked) return;
    this.gestureHooked = true;
    ui.notifications.info(t("ClickToPlay"));
    const retry = () => {
      window.removeEventListener("pointerdown", retry, true);
      window.removeEventListener("keydown", retry, true);
      this.gestureHooked = false;
      this.applyAll();
    };
    window.addEventListener("pointerdown", retry, true);
    window.addEventListener("keydown", retry, true);
  }

  updateStatusButtons() {
    for (const b of this.statusButtons) {
      if (!b.isConnected) { this.statusButtons.delete(b); continue; }
      b.classList.toggle("connected", this.connected);
      b.classList.toggle("disconnected", !this.connected);
    }
  }
}

/* ------------------------------------------------------------------ */
/*  Wiedergabe eines Kanals                                           */
/* ------------------------------------------------------------------ */

class ChannelPlayer {
  constructor(client, id) {
    this.client = client;
    this.id = id;
    this.current = null; // { audio, playId, live, fadeTimer }
  }

  targetVolume(ch) {
    return Math.max(0, Math.min(1, ch.volume * this.client.userVolume(this.id)));
  }

  expectedPosition(ch, audio) {
    let pos = ch.playing ? (this.client.now() - ch.startedAt) / 1000 : (ch.pausedAt ?? 0);
    const dur = audio && Number.isFinite(audio.duration) ? audio.duration : ch.track?.duration;
    if (dur && pos >= dur) pos = ch.loop ? pos % dur : dur;
    return Math.max(0, pos);
  }

  apply(ch) {
    const fade = ch.fade ?? 2000;

    if (!ch.track || !ch.playId) {
      this.retire(fade);
      return;
    }

    // Neuer Play-Befehl → neues Element, Crossfade.
    if (!this.current || this.current.playId !== ch.playId) {
      this.retire(fade);
      const audio = new Audio();
      audio.preload = "auto";
      audio.loop = !!ch.loop;
      audio.volume = 0;
      const cur = { audio, playId: ch.playId, live: !!ch.track.live, fadeTimer: null };
      this.current = cur;
      audio.addEventListener("loadedmetadata", () => {
        if (this.current !== cur || cur.live) return;
        const st = this.client.state?.[this.id];
        if (st?.playId === cur.playId) audio.currentTime = this.expectedPosition(st, audio);
      }, { once: true });
      audio.addEventListener("error", () => log(`Fehler beim Laden (${this.id}):`, ch.track.url, audio.error?.message));
      audio.src = this.client.resolve(ch.track.url);
      if (ch.playing) this.start(cur, ch, fade);
      return;
    }

    // Gleicher Play: Pause / Fortsetzen / Loop / Lautstärke / Spulen.
    const cur = this.current;
    const { audio } = cur;
    audio.loop = !!ch.loop;

    if (ch.playing) {
      if (audio.paused) this.start(cur, ch, 600);
      else {
        this.syncPosition(cur, ch, 0.75);
        this.fadeTo(cur, this.targetVolume(ch), 400);
      }
    } else if (!audio.paused) {
      this.fadeTo(cur, 0, 400, () => {
        audio.pause();
        if (!cur.live) audio.currentTime = this.expectedPosition(ch, audio);
      });
    } else if (!cur.live && audio.readyState >= 1) {
      audio.currentTime = this.expectedPosition(ch, audio);
    }
  }

  applyVolume(ch) {
    if (this.current && ch.playing) this.fadeTo(this.current, this.targetVolume(ch), 250);
  }

  start(cur, ch, fade) {
    this.syncPosition(cur, ch, 0.75);
    cur.audio.play().then(
      () => this.fadeTo(cur, this.targetVolume(ch), fade),
      (err) => {
        if (err?.name === "NotAllowedError") this.client.needGesture();
        else if (err?.name !== "AbortError") log(`Abspielen fehlgeschlagen (${this.id}):`, err);
      },
    );
  }

  syncPosition(cur, ch, tolerance) {
    if (cur.live || cur.audio.readyState < 1) return;
    const want = this.expectedPosition(ch, cur.audio);
    if (Math.abs(cur.audio.currentTime - want) > tolerance) cur.audio.currentTime = want;
  }

  correctDrift(ch) {
    const cur = this.current;
    if (!cur || !ch || ch.playId !== cur.playId || !ch.playing || cur.audio.paused) return;
    if (!ch.loop && cur.audio.ended) return;
    this.syncPosition(cur, ch, DRIFT_TOLERANCE);
  }

  /** Aktuelles Element ausblenden und verwerfen. */
  retire(fade) {
    const cur = this.current;
    if (!cur) return;
    this.current = null;
    this.fadeTo(cur, 0, fade, () => {
      cur.audio.pause();
      cur.audio.removeAttribute("src");
      cur.audio.load(); // bricht laufende Downloads/Streams ab
    });
  }

  fadeTo(cur, target, duration, done) {
    clearInterval(cur.fadeTimer);
    const { audio } = cur;
    const from = audio.volume;
    if (duration <= 0 || Math.abs(from - target) < 0.005) {
      audio.volume = target;
      done?.();
      return;
    }
    const startT = performance.now();
    cur.fadeTimer = setInterval(() => {
      const k = Math.min(1, (performance.now() - startT) / duration);
      audio.volume = Math.max(0, Math.min(1, from + (target - from) * k));
      if (k >= 1) { clearInterval(cur.fadeTimer); done?.(); }
    }, 40);
  }
}
