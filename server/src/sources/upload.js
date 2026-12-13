// Quelle: eigene Audiodateien hochladen.
import fs from "node:fs";
import path from "node:path";
import { hashFile } from "../library.js";

export default {
  id: "upload",
  label: "File Upload",
  description: "Upload your own audio files (mp3, ogg, opus, wav, flac, m4a). Multiple files supported.",
  order: 20,
  fields: [{ name: "files", type: "file", label: "Audio files", accept: "audio/*", multiple: true, required: true }],
  actions: [{ id: "add", label: "Upload", primary: true }],

  async add({ files, kind }, ctx) {
    if (!files.length) throw ctx.error(400, "No file selected");
    const tracks = [];
    for (const f of files) {
      // Der Kern hat die Datei schon nach /data/media gelegt (f.path, f.filename).
      const title = f.originalname.replace(/\.[^.]+$/, "").replace(/_+/g, " ").trim();
      const duration = await ctx.probeDuration(f.path);
      if (duration == null) {
        fs.rm(f.path, { force: true }, () => {});
        throw ctx.error(400, `"${f.originalname}" is not a readable audio file`);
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
