# Foundry Radio – Plan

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
* **Steuern geht nur über die Web-UI bzw. REST-API**, geschützt mit `RADIO_PASSWORD`.
* **Zwei Kanäle laufen parallel:** `music` und `ambience` (z. B. Taverne + Regen). In Foundry hängen sie an den Reglern „Playlist-Lautstärke“ bzw. „Ambient-Lautstärke“ jedes Spielers.
* **Uhren-Sync:** Clients messen per Ping/Pong den Versatz zur Serveruhr und korrigieren Drift (> 1,5 s).

## Quellen

| Quelle | Umsetzung |
|---|---|
| Datei-Upload | Upload in `/data/media`, Dauer per `ffprobe` |
| Stream-Link | externe URL, als „live“ markiert (kein Spulen) |
| Tabletop Audio | Katalog wird serverseitig geholt und gecacht, Tracks als externe URL |
| YouTube | Import per `yt-dlp \| ffmpeg` → MP3. Abspielen ist schon während des Imports möglich (der Server streamt die wachsende Datei an alle). Danach liegt der Track lokal. |

## Phasen

1. **(diese Phase)** Grundgerüst: Server, Bibliothek, beide Kanäle, Upload, Stream-Link, YouTube-Import mit Sofort-Play, Tabletop-Audio-Browser, Foundry-Modul (Wiedergabe, Sync, Crossfade, Lautstärke-Kopplung), Docker, Modul-Installation per Manifest-URL aus dem Container.
2. Komfort: Szenen-Presets („Kampf“ = Musik X + Ambience Y), Warteschlangen/Playlists mit Auto-Weiter, Tags & Filter.
3. Foundry-Integration: Presets an Szenen koppeln (Szenenwechsel → Preset), kleines „Jetzt läuft“-Overlay optional.
4. Härtung: Login-Token statt Klartext-Passwort, Rate-Limits, Backups der Bibliothek.
