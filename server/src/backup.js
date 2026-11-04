// Tägliche Sicherung der Bibliothek (library.json) nach /data/backups.
// Die Audiodateien selbst liegen in /data/media – dafür das ganze Volume sichern (siehe README).
import fs from "node:fs";
import path from "node:path";

export function startBackups({ dataDir, keep = 14 }) {
  const dir = path.join(dataDir, "backups");
  fs.mkdirSync(dir, { recursive: true });

  const run = () => {
    const src = path.join(dataDir, "library.json");
    if (!fs.existsSync(src)) return;
    const day = new Date().toISOString().slice(0, 10);
    const target = path.join(dir, `library-${day}.json`);
    try {
      fs.copyFileSync(src, target);
      const old = fs.readdirSync(dir).filter((f) => /^library-\d{4}-\d{2}-\d{2}\.json$/.test(f)).sort();
      for (const f of old.slice(0, Math.max(0, old.length - keep))) fs.rmSync(path.join(dir, f));
    } catch (err) {
      console.error("[backup] fehlgeschlagen:", err.message);
    }
  };

  run();
  setInterval(run, 6 * 60 * 60 * 1000).unref(); // alle 6 h, pro Tag bleibt eine Datei
}
