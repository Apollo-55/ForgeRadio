# ForgeRadio – Plan

Ziel: Eine eigene Radio-Web-App, in der der GM Musik auswählt. Sie läuft synchron bei allen Spielern in Foundry VTT (v13), ohne Playlists und ohne Music Player.

## Architektur

```
                         ┌──────────────── Docker-Container "foundry-radio" ───────────────┐
 GM-Browser ──HTTPS──►   │  Web-UI (Radio)   REST-API (Passwort)   WebSocket /ws (lesend) │
                         │  Bibliothek (JSON)  Medien /media/:id   Modul-Manifest /module │
                         │  yt-dlp + ffmpeg (YouTube-Import)                              │
                         └──────────────────────────────▲─────────────────────────────────┘
                                                        │ wss:// (nur Status)  +  https:// (Audio)
                    Foundry-Clients (GM + Spieler) mit Modul "foundry-radio"
```

* **Der Server ist die einzige Quelle der Wahrheit.** Er kennt pro Kanal den Track, den Startzeitpunkt, Pause, Lautstärke und Loop.
* **Jeder Foundry-Client verbindet sich direkt und nur lesend** mit dem Server. Der GM-Client muss also nichts weiterleiten. Späteinsteiger und Reloads bekommen sofort den aktuellen Stand und springen an die richtige Stelle.
* **Accounts:** Der Admin (`ADMIN_USER` + `RADIO_PASSWORD`) legt unter `/admin` Accounts an und hat selbst kein Radio. Jeder Account hat eine eigene Bibliothek, eigene Playlists und einen eigenen **Sender** (Kanäle + Playlist-Steuerung, `station.js`).
* **Steuern geht nur über die Web-UI bzw. REST-API**, mit Benutzername + Passwort. Jede Anfrage prüft, dass Track/Playlist dem Account gehören.
* **Zuhören per Sender-Schlüssel:** Foundry verbindet sich mit `/ws?station=<Schlüssel>` und bekommt nur den Zustand dieses Senders. Ohne Schlüssel gibt es keinen Standard-Sender.
* **Geteilte Dateien:** `library.json` trennt `media` (Datei/URL, einmal pro Quelle, erkannt über `key`) und `tracks` (Eintrag pro Account). Eine Datei wird erst gelöscht, wenn kein Track mehr auf sie verweist.
* **Zwei Kanäle laufen parallel:** `music` und `ambience` (z. B. Taverne + Regen). In Foundry hängen sie an den Reglern „Playlist-Lautstärke“ bzw. „Ambient-Lautstärke“ jedes Spielers.
* **Uhren-Sync:** Clients messen per Ping/Pong den Versatz zur Serveruhr und korrigieren Drift (> 1,5 s).

## Quellen

| Quelle | Umsetzung |
|---|---|
| Datei-Upload | Upload in `/data/media`, Dauer per `ffprobe` |
| Stream-Link | externe URL, als „live“ markiert (kein Spulen) |
| Tabletop Audio | Katalog wird serverseitig geholt und gecacht, Tracks als externe URL |
| YouTube | Import per `yt-dlp \| ffmpeg` → MP3. Abspielen ist schon während des Imports möglich (der Server streamt die wachsende Datei an alle). Danach liegt der Track lokal. |

## Quellen als Module

Jede Quelle ist eine Datei (`server/src/sources/*.js` oder ohne Neubau in `/data/sources/`). Sie beschreibt Felder, Buttons und optional `browse()`. Der Kern stellt über `ctx` Bibliothek, Import-Pipeline (`ctx.import`) und Hilfen bereit. Details stehen in SOURCES.md.

## Phasen

1. ✅ Grundgerüst: Server, Bibliothek, beide Kanäle, Upload, Stream-Link, YouTube-Import mit Sofort-Play, Tabletop-Audio-Browser, Foundry-Modul (Wiedergabe, Sync, Crossfade, Lautstärke-Kopplung), Docker, Modul-Installation per Manifest-URL aus dem Container.
2. Komfort:
   * ✅ Playlists mit automatischem Weiter (serverseitig, Crossfade), Zufall, Wiederholen, Sortieren per Drag & Drop
   * ✅ Aufräumen: ungenutzte Importe markieren, archivieren (Datei weg, Neu-Laden bei Bedarf) oder löschen; Schutz für Uploads, Playlists, 📌
   * (zurückgestellt) Szenen-Presets („Kampf“ = Musik X + Ambience Y)
3. (zurückgestellt) Foundry-Integration: Presets an Szenen koppeln (Szenenwechsel → Preset), kleines „Jetzt läuft“-Overlay optional.
4. ✅ Härtung: Sitzungs-Cookies statt Passwort im Browser, Passwort-Hash (scrypt), Login-Sperre und Rate-Limits, CSRF-Schutz, CSP, tägliche Bibliotheks-Backups und JSON-Export, `no-new-privileges`.
5. ✅ Quellen als austauschbare Module (SOURCES.md).
6. ✅ Mehrere Accounts: Verwaltung unter /admin, getrennte Bibliotheken und Playlists, ein Sender pro Account (gleichzeitiges Streamen), Dateien nur einmal gespeichert (Referenzzählung), Altbestand zuweisbar.
   * später: mehrere Sender pro Account, Teilen zwischen Accounts, Speicher-Limits pro Account
