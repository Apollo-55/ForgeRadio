// Tägliche Sicherung von Bibliothek, Playlists und Accounts nach /data/backups.
// Die Audiodateien selbst liegen in /data/media – dafür das ganze Volume sichern (siehe README).
import fs from "node:fs";
import path from "node:path";

const FILES = ["library", "playlists", "users"];

export function startBackups({ dataDir, keep = 14 }) {
  const dir = path.join(dataDir, "backups");
  fs.mkdirSync(dir, { recursive: true });

  const run = () => {
    const day = new Date().toISOString().slice(0, 10);
    for (const name of FILES) {
      const src = path.join(dataDir, `${name}.json`);
      if (!fs.existsSync(src)) continue;
      try {
        fs.copyFileSync(src, path.join(dir, `${name}-${day}.json`));
        if (name === "users") fs.chmodSync(path.join(dir, `${name}-${day}.json`), 0o600);
        const re = new RegExp(`^${name}-\\d{4}-\\d{2}-\\d{2}\\.json$`);
        const old = fs.readdirSync(dir).filter((f) => re.test(f)).sort();
        for (const f of old.slice(0, Math.max(0, old.length - keep))) fs.rmSync(path.join(dir, f));
      } catch (err) {
        console.error(`[backup] ${name} fehlgeschlagen:`, err.message);
      }
    }
  };

  run();
  setInterval(run, 6 * 60 * 60 * 1000).unref(); // alle 6 h, pro Tag bleibt eine Datei
}
