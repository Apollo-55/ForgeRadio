# 📻 ForgeRadio

Eine Radio-Web-App für Foundry VTT v13. Du wählst die Musik in einer eigenen Oberfläche aus, und alle Spieler hören sie synchron in Foundry. Foundry-Playlists und der Music Player werden dabei nicht benutzt.

* **Mehrere Accounts:** Jeder hat eine eigene Bibliothek, eigene Playlists und einen eigenen **Sender**. Mehrere GMs können gleichzeitig zu verschiedenen Foundry-Welten oder -Installationen streamen. Gleiche Audiodateien werden nur einmal gespeichert.
* Zwei Kanäle gleichzeitig: **Musik** und **Ambience**, mit Crossfade, Loop, Pause, Spulen und Lautstärke
* Quellen: **YouTube-Import** (spielt schon während des Imports), **Datei-Upload**, **Stream-Links**, **Tabletop Audio**
* Jeder Spieler regelt die Lautstärke wie gewohnt über die Foundry-Regler „Playlists“ (Musik) und „Ambient“ (Ambience)
* Späteinsteiger und Reloads springen automatisch an die richtige Stelle
* Das Foundry-Modul wird direkt aus dem Container installiert
* **Quellen sind Module:** Eine neue Quelle ist eine einzelne Datei, siehe [SOURCES.md](SOURCES.md)

## 1. Container starten

Klone das Repository auf den Server, auf dem Foundry läuft, und lege deine eigene Einstellungsdatei an:

```bash
cp docker-compose.override.example.yml docker-compose.override.yml
```

Trage in `docker-compose.override.yml` mindestens zwei Werte ein:

* `RADIO_PASSWORD`: das Passwort des **Admins** (Benutzername `admin`, änderbar mit `ADMIN_USER`)
* `PUBLIC_URL`: die öffentliche HTTPS-Adresse des Radios, z. B. `https://radio.example.com`

```bash
docker compose up -d
```

Das fertige Image (`ghcr.io/apollo-55/forgeradio`, für amd64 und arm64) lädt Docker automatisch von GitHub. Wer lieber selbst baut, findet die zwei Zeilen dafür in `docker-compose.override.example.yml`.

**Update auf die neueste Version:**

```bash
git pull && docker compose pull && docker compose up -d
```

> **`docker-compose.yml` bitte nicht bearbeiten.** Alle eigenen Einstellungen (Passwort, Adresse, Port, Netzwerk) gehören in `docker-compose.override.yml`. Docker Compose liest diese Datei automatisch mit ein, Git ignoriert sie, und `git pull` lässt sie in Ruhe. Was am Ende gilt, zeigt `docker compose config`. Nach Änderungen immer `docker compose up -d` ausführen: ein `restart` übernimmt keine neuen Werte.

Die Bibliothek und alle Audiodateien liegen in `./data`.

### Accounts anlegen

Öffne `https://radio.example.com/admin` und melde dich als `admin` mit `RADIO_PASSWORD` an. Dort legst du die Accounts an (Name + Passwort), setzt Passwörter zurück, meldest Geräte ab oder löschst Accounts.

* Der Admin **verwaltet nur**: Er hat keine Bibliothek und keinen Sender. Am Anfang gibt es deshalb kein Radio, erst die Accounts bringen eins mit.
* **Bibliotheken sind strikt getrennt.** Kein Account sieht die Tracks oder Playlists eines anderen.
* **Gleiche Dateien liegen nur einmal auf dem Server.** Importieren zwei Accounts dasselbe YouTube-Video oder laden dieselbe Datei hoch, verweisen beide Bibliotheken auf dieselbe Audiodatei (der zweite Import ist sofort fertig). Gelöscht wird die Datei erst, wenn sie in keiner Bibliothek mehr vorkommt.
* **Update von einer Version vor 0.7:** Die vorhandene Bibliothek gehört zunächst keinem Account. In `/admin` erscheint der Kasten „Bibliothek aus der Zeit vor den Accounts“, mit dem du sie einem Account zuweist. Alte Anmeldungen gelten nicht mehr. Und in jeder Foundry-Welt muss einmal der Sender-Schlüssel eingetragen werden (Abschnitt 3).

## 2. HTTPS über deinen Reverse-Proxy

Foundry läuft fast immer über HTTPS. Dann **muss** auch das Radio über HTTPS erreichbar sein, sonst blockiert der Browser die Wiedergabe. Am einfachsten ist eine eigene Subdomain. Wichtig ist, dass WebSockets durchgereicht werden.

**nginx**

```nginx
server {
    server_name radio.example.com;
    listen 443 ssl;           # Zertifikat wie bei deiner Foundry-Domain
    client_max_body_size 300m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_buffering off;  # wichtig für „spielen während Import“
        proxy_read_timeout 1d;
    }
}
```

**Caddy**

```
radio.example.com {
    reverse_proxy 127.0.0.1:3000
}
```

Läuft dein Proxy selbst in Docker (Traefik, Nginx Proxy Manager …), hänge den Container an dessen Netzwerk (siehe Kommentar in `docker-compose.override.yml`) und leite die Subdomain auf `foundry-radio:3000`.

## 3. Modul in Foundry installieren

In Foundry unter **Add-on Modules → Install Module** diese Manifest-URL eintragen:

```
https://radio.example.com/module/module.json
```

Danach das Modul in deiner Welt aktivieren. Die Server-Adresse steht schon im Manifest. In den Moduleinstellungen kannst du sie bei Bedarf überschreiben.

**Sender-Schlüssel eintragen:** Welche Welt welchen Sender hört, legt der Sender-Schlüssel fest. Melde dich in der Web-App mit deinem Account an, öffne unten **„Mein Sender & Konto“**, kopiere den Schlüssel und trage ihn in Foundry unter **Einstellungen → Moduleinstellungen → ForgeRadio → Sender-Schlüssel** ein. Ohne Schlüssel spielt in der Welt nichts, und der GM bekommt einen Hinweis.

* Eine Foundry-Installation kann mehrere Welten haben, jede mit dem Schlüssel eines anderen Accounts.
* Der Schlüssel erlaubt nur **Zuhören**, nicht Steuern. „Neu erzeugen“ macht den alten Schlüssel sofort ungültig, z. B. wenn er in falsche Hände geraten ist.

Für dich als GM erscheint im Playlist-Tab ein Button **„Radio“** mit einem Verbindungspunkt (grün = verbunden), der die Web-App öffnet. Alternativ geht das mit **Alt+R**.

### Radio als Fenster in Foundry

Der Button **„Radio“** im Playlist-Tab und **Alt+R** öffnen die Web-App standardmäßig als **verschiebbares Fenster direkt in Foundry**, in kompakter Ansicht mit Decks, Playlists, Bibliothek und 🎧-Vorhören. Erneut klicken schließt es wieder. „Vollansicht ↗“ öffnet die komplette Web-App im Browser-Tab, z. B. zum Hinzufügen oder Aufräumen. In den Moduleinstellungen kannst du unter „Radio öffnen als“ auch wieder den Browser-Tab wählen.

Damit das Einbetten erlaubt ist, muss das Radio deine Foundry-Adresse kennen:

* Laufen beide unter **derselben Domain** (z. B. `radio.manic-gaming.de` und `foundry.manic-gaming.de`), ist nichts zu tun: Erlaubt sind automatisch alle Subdomains der Domain aus `PUBLIC_URL`.
* Sonst in `docker-compose.override.yml` `FOUNDRY_URL: "https://deine-foundry-adresse"` eintragen. Liegt Foundry auf einer ganz anderen Domain, kann der Browser das Login-Cookie im Fenster blockieren, wenn er Drittanbieter-Cookies sperrt. Dann bleibt der Browser-Tab.

## 4. Benutzung

Öffne `https://radio.example.com` und melde dich mit deinem Account (Name + Passwort) an. Alles, was du dort tust, läuft nur auf **deinem** Sender. Unter „Mein Sender & Konto“ siehst du, wie viele Foundry-Clients gerade zuhören, und änderst dein Passwort.

* **YouTube:** Link einfügen und „Importieren & sofort spielen“ klicken. Der Track ist nach 2–5 Sekunden bei den Spielern zu hören und liegt danach dauerhaft in der Bibliothek. Während des ersten Imports kann man noch nicht spulen.
* **Upload:** Dateien hineinziehen, mehrere gleichzeitig gehen (mp3, ogg, opus, wav, flac, m4a).
* **Stream-Link:** direkte Audio-URLs oder Webradio-Streams (Icecast/Shoutcast). Webseiten-Links funktionieren nicht.
* **Tabletop Audio:** Katalog durchsuchen, dann ▶ für sofort spielen oder „+“ für die Bibliothek.

### Vorhören

Mit 🎧 bei einem Track (in der Bibliothek, in Playlists und im Tabletop-Audio-Katalog) hörst du ihn **nur in deinem Browser** an. Die Spieler bekommen davon nichts mit, und die Kanäle Musik und Ambience laufen unverändert weiter. Unten erscheint eine Leiste mit Pause, Spulen und einer eigenen Lautstärke. Ein zweiter Klick auf 🎧, ✕ oder **Esc** beendet das Vorhören.

### Playlists

* **Anlegen:** „+ Neue Playlist“ oder bei einem Track in der Bibliothek „+ Playlist“ → „Neue Playlist …“.
* **Befüllen:** In der Bibliothek über „+ Playlist“. Ein ✓ zeigt, dass der Track schon drin ist.
* **Sortieren:** Playlist aufklappen (▸), dann per Ziehen am ⋮⋮ oder mit ↑ ↓.
* **Abspielen:** „▶ Musik“ oder „▶ Ambience“ startet die Playlist von vorn. ▶ bei einem einzelnen Eintrag startet ab dort.
* **Steuern im Deck:** ⏮ ⏭ springen. ⏮ startet nach mehr als 5 Sekunden Laufzeit den aktuellen Titel neu. Das Deck zeigt auch, welcher Titel als Nächstes kommt.
* **Optionen:** „Zufällige Reihenfolge“ und „Am Ende wiederholen“. Ohne Wiederholen hört die Musik nach dem letzten Titel auf.
* Den **Wechsel zum nächsten Titel steuert der Server**, mit der eingestellten Fade-Zeit als Überblendung. Das funktioniert auch, wenn die Web-App geschlossen ist.
* **Loop im Deck** hält die Playlist beim aktuellen Titel an, er wiederholt sich dann. Loop aus, und es geht weiter.
* Spielst du einen einzelnen Track aus der Bibliothek, endet der Playlist-Modus auf diesem Kanal.
* Du kannst eine laufende Playlist bearbeiten (sortieren, Tracks hinzufügen oder entfernen); das wirkt sofort.
* **Live-Streams** haben kein Ende und können deshalb nicht in Playlists.

Bei jedem Track wählst du „▶ Musik“ oder „▶ Ambience“. Läuft auf dem Kanal schon etwas, wird mit der eingestellten Fade-Zeit übergeblendet.

## Sicherheit

* **Anmeldung:** Nach dem Login gibt es ein Sitzungs-Cookie (HttpOnly, SameSite=Strict, 30 Tage gültig, verlängert sich bei Nutzung). Das Passwort selbst wird im Browser nicht gespeichert. „Überall abmelden“ beendet alle Sitzungen des eigenen Accounts.
* **Accounts:** Passwörter der Accounts liegen nur als scrypt-Hash in `./data/users.json`. Jeder Zugriff auf Tracks, Playlists und Kanäle wird gegen den angemeldeten Account geprüft. Setzt der Admin ein neues Passwort, werden alle Geräte des Accounts abgemeldet.
* **Passwort als Hash statt im Klartext:**
  ```bash
  docker compose run --rm foundry-radio node server/src/hash-password.js
  ```
  Den ausgegebenen Wert als `RADIO_PASSWORD_HASH` in `docker-compose.override.yml` eintragen, `RADIO_PASSWORD` entfernen und mit `docker compose up -d` neu starten.
* **Schutz gegen Passwort-Raten:** Nach 10 Fehlversuchen pro IP oder pro Benutzername ist der Login 15 Minuten gesperrt. Damit die echte IP ankommt, muss der Reverse-Proxy `X-Forwarded-For` setzen (nginx: `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`).
* **Weitere Maßnahmen:** CSRF-Schutz, Content-Security-Policy, Begrenzung der Anfragen pro Minute; der Container läuft ohne Root-Rechte.
* **Öffentlich lesbar** sind nur der Wiedergabestatus eines Senders (WebSocket, nur mit dessen Sender-Schlüssel) und die Audiodateien unter nicht erratbaren Adressen. Das brauchen die Spieler-Clients.

## Speicher & Aufräumen

YouTube-Importe belegen Platz, je nach Länge etwa 1 MB pro Minute. Aufräumen ist Sache des Admins: Unter **„Speicher & Aufräumen“** in `/admin` siehst du, wie viel belegt ist, und stellst für den ganzen Server ein, was mit lange nicht gespielten Importen passiert:

| Einstellung | Wirkung |
|---|---|
| nur markieren (Standard) | Tracks, die länger als X Tage (Standard: 60) nicht gespielt wurden, bekommen in der Bibliothek ein ⏳. Aufräumen kannst du dann per Hand. |
| archivieren | Die Audiodatei wird gelöscht, der Eintrag bleibt (📦). Beim nächsten Abspielen wird der Track automatisch neu geladen und läuft dabei sofort. |
| ganz löschen | Datei und Eintrag werden entfernt. |
| nichts tun | aus |

* Der automatische Lauf erfolgt alle 6 Stunden.
* **Nie betroffen** sind eigene Uploads und alles, was bei **irgendeinem** Account angepinnt (📌), in einer Playlist oder gerade auf Sendung ist. Als ungenutzt gilt eine Datei erst, wenn sie bei keinem Account mehr gespielt wurde.
* Archivieren betrifft alle Accounts, die die Datei verknüpft haben; ihre Einträge bleiben. „Löschen“ entfernt die Einträge bei allen diesen Accounts. Die Liste zeigt, wem eine Datei gehört.
* In der Web-App findet jeder Account mit dem Filter „⏳ Ungenutzt“, „📦 Aufgeräumt“ oder „📌 Angepinnt“ die betroffenen Tracks schnell und kann sie mit 📌 schützen.
* Archivieren geht nur bei Quellen, die einen Track neu laden können (YouTube). Andere werden beim Archivieren übersprungen.

## Backups

* Bibliothek (`library.json`), Playlists (`playlists.json`) und Accounts (`users.json`) werden täglich nach `./data/backups/` gesichert. Die letzten 14 Tage bleiben erhalten (`BACKUP_KEEP`).
* Der Button **„Backup“** in der Web-App lädt die eigene Bibliothek samt Playlists als JSON herunter.
* Die **Audiodateien** liegen in `./data/media`. Sichere den ganzen `./data`-Ordner mit deinem normalen Server-Backup, z. B.:
  ```bash
  tar czf foundry-radio-$(date +%F).tar.gz data
  ```

## YouTube: wichtige Hinweise

* Herunterladen widerspricht den YouTube-Nutzungsbedingungen. Für eine private Runde mit Freunden ist das praktisch unkritisch, für öffentliche Streams solltest du es nicht nutzen.
* **Server in Rechenzentren** (Hetzner, Netcup, AWS …) werden von YouTube oft geblockt. Die Meldung in der Bibliothek lautet dann: *„YouTube blockiert diesen Server (Bot-Erkennung)“*. Abhilfe:
  1. Exportiere mit einer Browser-Erweiterung wie „Get cookies.txt LOCALLY“ die YouTube-Cookies eines **Zweit-Google-Kontos**, nicht deines Hauptkontos.
  2. Lege die Datei als `./data/cookies.txt` ab.
  3. Aktiviere in `docker-compose.override.yml` die Zeile `YTDLP_COOKIES: "/data/cookies.txt"` und starte mit `docker compose up -d` neu.
* yt-dlp aktualisiert sich bei jedem Containerstart selbst (`YTDLP_AUTO_UPDATE`). Wenn Importe plötzlich scheitern, hilft oft schon `docker compose restart`.

## Einstellungen (Umgebungsvariablen)

| Variable | Standard | Bedeutung |
|---|---|---|
| `RADIO_PASSWORD` | – | Passwort des Admins (oder `RADIO_PASSWORD_HASH`) |
| `RADIO_PASSWORD_HASH` | – | Admin-Passwort als scrypt-Hash (empfohlen) |
| `ADMIN_USER` | `admin` | Benutzername des Admins (kann kein Account haben) |
| `PUBLIC_URL` | Request-Adresse | Öffentliche Adresse (für das Modul-Manifest) |
| `MAX_UPLOAD_MB` | `300` | Maximale Größe pro Datei |
| `YTDLP_COOKIES` | – | Pfad zu cookies.txt bei YouTube-Bot-Sperre |
| `YTDLP_AUTO_UPDATE` | `true` | yt-dlp beim Start aktualisieren |
| `SOURCES_DIR` | `/data/sources` | Ordner für eigene Quell-Module |
| `BACKUP_KEEP` | `14` | Anzahl täglicher Backups |
| `PUID` / `PGID` | `1000` | Benutzer/Gruppe, als die der Server läuft und denen `./data` gehört |
| `FOUNDRY_URL` | Subdomains von `PUBLIC_URL` | Adresse(n) von Foundry, die die Web-App als Fenster einbetten dürfen |
| `TRUST_PROXY` | private Netze | Welchen Proxys `X-Forwarded-For` geglaubt wird |

## Fehlersuche

* **Spieler hören nichts:** Ist in den Moduleinstellungen der richtige **Sender-Schlüssel** eingetragen? Ein ungültiger oder neu erzeugter Schlüssel wird dem GM als Fehler gemeldet. Ist das Modul aktiv? Steht in der Browser-Konsole (F12) „ForgeRadio | verbunden mit …“? Ist der Playlist-Regler des Spielers über 0? Hat der Spieler einmal ins Fenster geklickt? Browser erlauben Ton erst nach einer Interaktion; das Modul meldet das mit einem Hinweis.
* **Roter Punkt am Radio-Button:** Der Proxy reicht vermutlich keine WebSockets durch (`Upgrade`/`Connection`-Header).
* **„Mixed Content“-Fehler:** Das Radio läuft über `http://`, Foundry über `https://`. Richte HTTPS ein (Abschnitt 2).
* **Chrome zeigt „Nicht sicher“, obwohl das Zertifikat gültig ist:** In Chrome F12 drücken, dann den Tab „Security“ öffnen; dort steht der genaue Grund, Mixed-Content-Meldungen erscheinen in der „Console“. Ab v0.5.3 lässt die Web-App über HTTPS nur noch HTTPS-Inhalte zu. Dafür muss der Reverse-Proxy `X-Forwarded-Proto` senden (nginx: `proxy_set_header X-Forwarded-Proto $scheme;`; Caddy, Traefik und Nginx Proxy Manager tun das automatisch).
* **`EACCES: permission denied` für `/data`:** Ab v0.4.1 korrigiert der Container die Rechte an `./data` beim Start selbst. Soll `./data` deinem Server-Benutzer gehören statt UID 1000, setze in `docker-compose.override.yml` `PUID`/`PGID` auf die Werte von `id -u` und `id -g`.
* **`git pull` meldet, dass lokale Änderungen an `docker-compose.yml` überschrieben würden:** Übertrage deine Werte nach `docker-compose.override.yml` (siehe Abschnitt 1) und setze die Datei dann mit `git checkout -- docker-compose.yml` zurück.
* **„Der Admin hat kein eigenes Radio“:** Der Admin verwaltet nur. Lege unter `/admin` einen Account an und melde dich damit an.
* **Account hat sein Passwort vergessen:** In `/admin` beim Account „🔑 Passwort“ ein neues setzen.
* **Admin-Anmeldung schlägt trotz richtigem Passwort fehl:** Mit `docker compose exec foundry-radio printenv RADIO_PASSWORD RADIO_PASSWORD_HASH` prüfen, was der Container wirklich kennt. Ist der Hash gesetzt, gilt nur der Hash.
* **Neue Funktion nach einem Update nicht zu sehen:** Oben links neben „ForgeRadio“ steht die laufende Version. Ist sie alt, läuft noch das alte Image: `docker compose pull && docker compose up -d` (wer selbst baut: `git pull && docker compose up -d --build`). Ist die Web-App beim Update offen, erscheint oben ein Hinweis „Neue Version … Jetzt neu laden“.
* **Logs:** `docker compose logs -f foundry-radio`

## Versionen und Releases

Was sich geändert hat, steht in [CHANGELOG.md](CHANGELOG.md). Server und Foundry-Modul tragen immer dieselbe Versionsnummer.

| Image-Tag | Inhalt |
|---|---|
| `latest` | letzte veröffentlichte Version (Standard in `docker-compose.yml`) |
| `0.7.0`, `0.7` | eine bestimmte Version bzw. die neueste 0.7.x |
| `dev` | neuester Stand von `main`, zum Ausprobieren |
| `sha-<commit>` | genau ein Commit auf `main` |

**Für Entwickler:**

* Jede Änderung bekommt eine Zeile unter `## Unveröffentlicht` in `CHANGELOG.md`.
* Jeder Pull Request wird automatisch geprüft: Syntax, Tests (`node --test tools/*.test.mjs`), Image bauen und Smoke-Test (`tools/smoke-test.sh`).
* Jeder Push auf `main` lädt das Image als `dev` hoch.
* **Version veröffentlichen:** auf GitHub unter **Actions → Version veröffentlichen → Run workflow** `patch`, `minor` oder `major` wählen. Der Workflow erhöht die Version in `server/package.json`, `server/package-lock.json` und `module/module.json`, macht aus „Unveröffentlicht“ den Abschnitt der neuen Version, prüft das Image, schreibt Commit und Tag `v<Version>` nach `main`, lädt das Image als `latest`, `<Version>`, `<Major.Minor>` und `dev` hoch und legt ein GitHub-Release mit den Changelog-Einträgen an.

## Aufbau

```
server/src/            Kern: Accounts, Bibliothek, Sender/Kanäle, Import-Pipeline, Anmeldung, Backups
server/src/sources/    Quell-Module (YouTube, Upload, Stream, Tabletop Audio)
server/public/         Web-UI (Tabs werden aus den Quell-Modulen erzeugt) und Verwaltung (/admin)
module/                Foundry-v13-Modul (wird vom Server als ZIP ausgeliefert)
tools/                 Release-Skript, Tests, Smoke-Test für das Image
.github/               Workflows: Tests (Pull Requests), dev-Image (main), Version veröffentlichen
```

Die Architektur und die geplanten nächsten Schritte stehen in [PLAN.md](PLAN.md).
