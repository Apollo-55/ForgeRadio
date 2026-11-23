# Änderungen

Neue Einträge kommen unter „Unveröffentlicht“. Der Workflow „Version veröffentlichen“ macht daraus die nächste Version.

## Unveröffentlicht

- GitHub: Fertige Docker-Images unter `ghcr.io/apollo-55/forgeradio` (amd64 und arm64). `latest` und die Versionsnummer kommen vom Knopf „Version veröffentlichen“ (Actions), `dev` von jedem Push auf `main`.
- GitHub: Jeder Pull Request baut das Image und prüft es mit einem Smoke-Test (`.github/workflows/tests.yml`).
- `docker-compose.yml` nutzt jetzt das fertige Image statt selbst zu bauen. Update: `docker compose pull && docker compose up -d`. Selbst bauen geht weiter, siehe `docker-compose.override.example.yml`.
- Server und Foundry-Modul tragen dieselbe Versionsnummer.

## 0.6.1 (2026-11-06)

Stand vor den automatischen Releases:

- Anzeigename: ForgeRadio
- Radio als Fenster in Foundry (kompakte Ansicht)
- Über HTTPS nur HTTPS-Inhalte zulassen (kein Mixed Content)
- Versionsanzeige, Update-Hinweis, kein Browser-Cache für die Oberfläche; sauberes Beenden
- Eigene Einstellungen in `docker-compose.override.yml` (von Git ignoriert)
- Vorhören: Tracks lokal im Browser des GM anhören
- Fix: Rechte am Daten-Volume beim Start korrigieren (EACCES auf `/data`)
- Aufräumen: ungenutzte Importe markieren, archivieren oder löschen
- Playlists: serverseitiges Auto-Weiter mit Crossfade, Zufall, Wiederholen, Sortieren
- Quellen als Module, Härtung (Sitzungen, Passwort-Hash, Rate-Limits, CSRF, CSP), Backups
- Foundry Radio: Server, Web-UI, Foundry-v13-Modul, Docker
