# Änderungen

Neue Einträge kommen unter „Unveröffentlicht“. Der Workflow „Version veröffentlichen“ macht daraus die nächste Version.

## Unveröffentlicht

## 0.8.0 (2026-12-14)

- Public open-source release preparation: MIT license (`LICENSE`), English web UI, API messages, and documentation (`README.md`, `SOURCES.md`).

## 0.7.0 (2026-11-23)

- **Mehrere Accounts:** eigene Bibliothek, Playlists und Sender pro Account.
  - Verwaltung unter `/admin`: Der Admin (`ADMIN_USER` + `RADIO_PASSWORD`) legt Accounts an, setzt Passwörter, meldet Geräte ab, löscht Accounts und räumt Speicher auf. Er hat selbst kein Radio.
  - Anmeldung mit Benutzername und Passwort; Sitzungen gehören zu einem Account.
  - Ein Sender pro Account, mehrere Accounts können gleichzeitig senden. Foundry-Modul: neue Einstellung „Sender-Schlüssel“ pro Welt.
  - Gleiche Quellen (YouTube-Link, Datei, URL) werden nur einmal gespeichert und von mehreren Bibliotheken genutzt.
  - Migration: Die bisherige Bibliothek und Playlists bleiben erhalten und werden in `/admin` einem Account zugewiesen.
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
