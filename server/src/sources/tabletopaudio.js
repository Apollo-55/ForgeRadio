// Quelle: Tabletop Audio (https://tabletopaudio.com) – durchsuchbarer Katalog,
// Tracks werden direkt von dort gestreamt.
const CATALOG_URL = process.env.TTA_CATALOG_URL || "https://tabletopaudio.com/tta_data";
const TTL = 12 * 60 * 60 * 1000;

let cache = null;
let cachedAt = 0;

async function catalog() {
  if (cache && Date.now() - cachedAt < TTL) return cache;
  const res = await fetch(CATALOG_URL, { headers: { "User-Agent": "foundry-radio" } });
  if (!res.ok) throw new Error(`Tabletop Audio antwortet mit ${res.status}`);
  const raw = await res.json();
  const list = Array.isArray(raw) ? raw : raw.tracks ?? [];
  cache = list
    .map((t) => ({
      title: t.track_title ?? t.title ?? "Unbekannt",
      type: t.track_type ?? t.type ?? "",
      genre: [].concat(t.track_genre ?? t.genre ?? []).join(", "),
      tags: [].concat(t.tags ?? []).map(String),
      description: t.flavor_text ?? t.description ?? "",
      image: t.small_image ?? t.large_image ?? null,
      url: t.link ?? t.url,
    }))
    .filter((t) => t.url);
  cachedAt = Date.now();
  return cache;
}

export default {
  id: "tabletopaudio",
  label: "Tabletop Audio",
  description: "Ambience und Musik von tabletopaudio.com durchsuchen.",
  credit: 'Tracks von <a href="https://tabletopaudio.com" target="_blank" rel="noopener">tabletopaudio.com</a> (Tim Gerke). Wenn dir die Tracks gefallen, unterstütze ihn auf Patreon.',
  order: 40,
  fields: [],

  async browse({ query }) {
    const q = query.trim().toLowerCase();
    return (await catalog())
      .filter((t) => !q || [t.title, t.genre, t.description, ...t.tags].join(" ").toLowerCase().includes(q))
      .slice(0, 100)
      .map((t) => ({
        title: t.title,
        subtitle: [t.type, t.genre, t.description].filter(Boolean).join(" · "),
        image: t.image,
        kind: /music/i.test(t.type) ? "music" : "ambience",
        preview: t.url,
        input: { url: t.url, title: t.title, tags: t.tags.join(",") },
      }));
  },

  async add({ input, kind }, ctx) {
    let url;
    try { url = new URL(input.url); } catch { throw ctx.error(400, "Ungültige URL"); }
    const existing = ctx.findTrack((t) => t.url === url.href);
    if (existing) return existing;
    const tags = String(input.tags ?? "").split(",").map((s) => s.trim()).filter(Boolean).slice(0, 20);
    const track = ctx.createTrack({ title: input.title || "Tabletop Audio", kind, url: url.href, tags, key: url.href });
    if (track.linked || track.existing) return track;
    // Länge im Hintergrund messen – braucht die Playlist zum automatischen Weiterschalten.
    ctx.probeDuration(url.href).then((d) => d && ctx.updateTrack(track.id, { duration: d }));
    return track;
  },
};
