// Quelle: externe Stream-/Audio-URL (Webradio, Icecast, direkte MP3-Links).
// Die Foundry-Clients laden die URL direkt – der Server lädt nichts herunter.

export default {
  id: "stream",
  label: "Stream-Link",
  description: "Direkte Audio-URL oder Webradio-Stream (Icecast/Shoutcast). Webseiten-Links funktionieren nicht.",
  order: 30,
  fields: [
    { name: "url", type: "url", label: "Stream-URL", placeholder: "https://… (direkte Audio-/Stream-URL)", required: true },
    { name: "title", type: "text", label: "Titel", placeholder: "Titel (optional)" },
  ],
  actions: [
    { id: "play", label: "Hinzufügen & spielen", primary: true, play: true },
    { id: "add", label: "Nur hinzufügen" },
  ],

  async add({ input, kind }, ctx) {
    let url;
    try { url = new URL(input.url); } catch { throw ctx.error(400, "Ungültige URL"); }
    if (!/^https?:$/.test(url.protocol)) throw ctx.error(400, "Nur http(s)-Links");
    return ctx.createTrack({ title: input.title?.trim() || url.hostname, kind, url: url.href, live: true, key: url.href, ownTitle: !!input.title?.trim() });
  },
};
