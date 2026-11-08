// Quelle: eigene Audiodateien hochladen.
import fs from "node:fs";
import path from "node:path";
import { hashFile } from "../library.js";

export default {
  id: "upload",
  label: "Datei-Upload",
  description: "Eigene Audiodateien hochladen (mp3, ogg, opus, wav, flac, m4a). Mehrere Dateien gleichzeitig möglich.",
  order: 20,
  fields: [{ name: "files", type: "file", label: "Audiodateien", accept: "audio/*", multiple: true, required: true }],
  actions: [{ id: "add", label: "Hochladen", primary: true }],

  async add({ files, kind }, ctx) {
    if (!files.length) throw ctx.error(400, "Keine Datei ausgewählt");
    const tracks = [];
    for (const f of files) {
      // Der Kern hat die Datei schon nach /data/media gelegt (f.path, f.filename).
      const title = f.originalname.replace(/\.[^.]+$/, "").replace(/_+/g, " ").trim();
      const duration = await ctx.probeDuration(f.path);
      if (duration == null) {
        fs.rm(f.path, { force: true }, () => {});
        throw ctx.error(400, `„${f.originalname}“ ist keine lesbare Audiodatei`);
      }
      // Gleicher Datei-Inhalt schon vorhanden (auch bei anderen Accounts) → nur verknüpfen.
      const key = await hashFile(f.path);
      const track = ctx.createTrack({ title, kind, file: path.basename(f.path), duration, key, ownTitle: true });
      if (track.linked || track.existing) fs.rm(f.path, { force: true }, () => {});
      tracks.push(track);
    }
    return tracks;
  },
};
