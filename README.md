# 📻 Foundry Radio

Eine Radio-Web-App für Foundry VTT v13. Du wählst die Musik in einer eigenen Oberfläche aus, und alle Spieler hören sie synchron in Foundry. Foundry-Playlists und der Music Player werden dabei nicht benutzt.

* Zwei Kanäle gleichzeitig: **Musik** und **Ambience**, mit Crossfade, Loop, Pause, Spulen und Lautstärke
* Quellen: **YouTube-Import** (spielt schon während des Imports), **Datei-Upload**, **Stream-Links**, **Tabletop Audio**
* Jeder Spieler regelt die Lautstärke wie gewohnt über die Foundry-Regler „Playlists“ (Musik) und „Ambient“ (Ambience)
* Späteinsteiger und Reloads springen automatisch an die richtige Stelle
* Das Foundry-Modul wird direkt aus dem Container installiert

## 1. Container starten

Kopiere den Ordner auf den Server, auf dem Foundry läuft, und trage in `docker-compose.yml` zwei Werte ein:

* `RADIO_PASSWORD`: das Passwort für die Web-App
* `PUBLIC_URL`: die öffentliche HTTPS-Adresse des Radios, z. B. `https://radio.example.com`

```bash
docker compose up -d --build
```

Die Bibliothek und alle Audiodateien liegen in `./data`.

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

Läuft dein Proxy selbst in Docker (Traefik, Nginx Proxy Manager …), hänge den Container an dessen Netzwerk (siehe Kommentar in `docker-compose.yml`) und leite die Subdomain auf `foundry-radio:3000`.

## 3. Modul in Foundry installieren

In Foundry unter **Add-on Modules → Install Module** diese Manifest-URL eintragen:

```
https://radio.example.com/module/module.json
```

Danach das Modul in deiner Welt aktivieren. Die Server-Adresse steht schon im Manifest, du musst also nichts weiter einstellen. In den Moduleinstellungen kannst du sie bei Bedarf überschreiben.

Für dich als GM erscheint im Playlist-Tab ein Button **„Radio“** mit einem Verbindungspunkt (grün = verbunden), der die Web-App öffnet. Alternativ geht das mit **Alt+R**.

## 4. Benutzung

Öffne `https://radio.example.com` und melde dich mit dem Passwort an.

* **YouTube:** Link einfügen und „Importieren & sofort spielen“ klicken. Der Track ist nach 2–5 Sekunden bei den Spielern zu hören und liegt danach dauerhaft in der Bibliothek. Während des ersten Imports kann man noch nicht spulen.
* **Upload:** Dateien hineinziehen, mehrere gleichzeitig gehen (mp3, ogg, opus, wav, flac, m4a).
* **Stream-Link:** direkte Audio-URLs oder Webradio-Streams (Icecast/Shoutcast). Webseiten-Links funktionieren nicht.
* **Tabletop Audio:** Katalog durchsuchen, dann ▶ für sofort spielen oder „+“ für die Bibliothek.

Bei jedem Track wählst du „▶ Musik“ oder „▶ Ambience“. Läuft auf dem Kanal schon etwas, wird mit der eingestellten Fade-Zeit übergeblendet.

## YouTube: wichtige Hinweise

* Herunterladen widerspricht den YouTube-Nutzungsbedingungen. Für eine private Runde mit Freunden ist das praktisch unkritisch, für öffentliche Streams solltest du es nicht nutzen.
* **Server in Rechenzentren** (Hetzner, Netcup, AWS …) werden von YouTube oft geblockt. Die Meldung in der Bibliothek lautet dann: *„YouTube blockiert diesen Server (Bot-Erkennung)“*. Abhilfe:
  1. Exportiere mit einer Browser-Erweiterung wie „Get cookies.txt LOCALLY“ die YouTube-Cookies eines **Zweit-Google-Kontos**, nicht deines Hauptkontos.
  2. Lege die Datei als `./data/cookies.txt` ab.
  3. Aktiviere in `docker-compose.yml` die Zeile `YTDLP_COOKIES: "/data/cookies.txt"` und starte mit `docker compose up -d` neu.
* yt-dlp aktualisiert sich bei jedem Containerstart selbst (`YTDLP_AUTO_UPDATE`). Wenn Importe plötzlich scheitern, hilft oft schon `docker compose restart`.

## Einstellungen (Umgebungsvariablen)

| Variable | Standard | Bedeutung |
|---|---|---|
| `RADIO_PASSWORD` | – (Pflicht) | Passwort der Web-App |
| `PUBLIC_URL` | Request-Adresse | Öffentliche Adresse (für das Modul-Manifest) |
| `MAX_UPLOAD_MB` | `300` | Maximale Größe pro Datei |
| `YTDLP_COOKIES` | – | Pfad zu cookies.txt bei YouTube-Bot-Sperre |
| `YTDLP_AUTO_UPDATE` | `true` | yt-dlp beim Start aktualisieren |

## Fehlersuche

* **Spieler hören nichts:** Ist das Modul aktiv? Steht in der Browser-Konsole (F12) „Foundry Radio | verbunden mit …“? Ist der Playlist-Regler des Spielers über 0? Hat der Spieler einmal ins Fenster geklickt? Browser erlauben Ton erst nach einer Interaktion; das Modul meldet das mit einem Hinweis.
* **Roter Punkt am Radio-Button:** Der Proxy reicht vermutlich keine WebSockets durch (`Upgrade`/`Connection`-Header).
* **„Mixed Content“-Fehler:** Das Radio läuft über `http://`, Foundry über `https://`. Richte HTTPS ein (Abschnitt 2).
* **Logs:** `docker compose logs -f foundry-radio`

## Aufbau

```
server/   Node.js-Server (Express + WebSocket), Web-UI in server/public
module/   Foundry-v13-Modul (wird vom Server als ZIP ausgeliefert)
```

Die Architektur und die geplanten nächsten Schritte stehen in [PLAN.md](PLAN.md).
