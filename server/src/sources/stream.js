// Quelle: externe Stream-/Audio-URL (Webradio, Icecast, direkte MP3-Links).
// Die Foundry-Clients laden die URL direkt – der Server lädt nichts herunter.

export default {
  id: "stream",
  label: "Stream Link",
  description: "Direct audio URL or web radio stream (Icecast/Shoutcast). Web page links do not work.",
  order: 30,
  fields: [
    { name: "url", type: "url", label: "Stream URL", placeholder: "https://… (direct audio/stream URL)", required: true },
    { name: "title", type: "text", label: "Title", placeholder: "Title (optional)" },
  ],
  actions: [
    { id: "play", label: "Add & play", primary: true, play: true },
    { id: "add", label: "Add only" },
  ],

  async add({ input, kind }, ctx) {
    let url;
    try { url = new URL(input.url); } catch { throw ctx.error(400, "Invalid URL"); }
    if (!/^https?:$/.test(url.protocol)) throw ctx.error(400, "Only http(s) links are supported");
    return ctx.createTrack({ title: input.title?.trim() || url.hostname, kind, url: url.href, live: true, key: url.href, ownTitle: !!input.title?.trim() });
  },
};
