// Tabletop-Audio-Katalog (https://tabletopaudio.com) – serverseitig geholt und gecacht.
const CATALOG_URL = process.env.TTA_CATALOG_URL || "https://tabletopaudio.com/tta_data";
const TTL = 12 * 60 * 60 * 1000;

let cache = null;
let cachedAt = 0;

export async function getCatalog() {
  if (cache && Date.now() - cachedAt < TTL) return cache;
  const res = await fetch(CATALOG_URL, { headers: { "User-Agent": "foundry-radio/0.1" } });
  if (!res.ok) throw new Error(`Tabletop Audio antwortet mit ${res.status}`);
  const raw = await res.json();
  const list = Array.isArray(raw) ? raw : raw.tracks ?? [];
  cache = list
    .map((t) => ({
      key: String(t.key ?? t.id ?? t.link),
      title: t.track_title ?? t.title ?? "Unbekannt",
      type: t.track_type ?? t.type ?? "",
      genre: [].concat(t.track_genre ?? t.genre ?? []).join(", "),
      tags: [].concat(t.tags ?? []),
      description: t.flavor_text ?? t.description ?? "",
      image: t.small_image ?? t.large_image ?? null,
      url: t.link ?? t.url,
    }))
    .filter((t) => t.url);
  cachedAt = Date.now();
  return cache;
}
