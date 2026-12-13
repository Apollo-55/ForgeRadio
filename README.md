# 📻 ForgeRadio

A self-hosted radio web app for Foundry VTT v13. You pick the music in a dedicated web interface and all players hear it in sync inside Foundry — without using Foundry's built-in Playlists or Music Player.

* **Multi-account:** Every user has their own library, playlists, and **station**. Multiple GMs can stream to different Foundry worlds or installations at the same time. Identical audio files are stored only once.
* Two simultaneous channels: **Music** and **Ambience**, with crossfade, loop, pause, seek, and volume control
* Sources: **YouTube import** (plays while still importing), **file upload**, **stream links**, **Tabletop Audio**
* Each player controls volume as usual via Foundry's core "Playlists" (Music) and "Ambient" (Ambience) sliders
* Late joiners and page reloads automatically seek to the right position
* The Foundry module is installed directly from the container
* **Pluggable sources:** Each source is a single JavaScript file, see [SOURCES.md](SOURCES.md)

> [!NOTE]
> The web app UI and the Foundry module are in English (with a German translation included for the Foundry module); auxiliary developer docs ([CHANGELOG.md](CHANGELOG.md), [SOURCES.md](SOURCES.md), [PLAN.md](PLAN.md)) are in German.

## 1. Start the container

Clone the repository onto the server where Foundry runs and create your own override configuration:

```bash
cp docker-compose.override.example.yml docker-compose.override.yml
```

Set at least two values in `docker-compose.override.yml`:

* `RADIO_PASSWORD`: password for the **admin** account (username `admin`, configurable via `ADMIN_USER`)
* `PUBLIC_URL`: public HTTPS URL of the radio server, e.g. `https://radio.example.com`

```bash
docker compose up -d
```

Docker automatically pulls the prebuilt image (`ghcr.io/apollo-55/forgeradio`, for `amd64` and `arm64`) from GitHub. If you prefer building from source, uncomment the two build lines in `docker-compose.override.example.yml`.

**Updating to the latest version:**

```bash
git pull && docker compose pull && docker compose up -d
```

> **Do not edit `docker-compose.yml`.** Put all custom settings (password, URL, port, network) into `docker-compose.override.yml`. Docker Compose merges it automatically, Git ignores it, and `git pull` leaves it untouched. You can inspect the effective config with `docker compose config`. Always run `docker compose up -d` after changes (`restart` does not pick up new environment variables).

The library metadata and all audio files are stored in `./data`.

### Creating accounts

Open `https://radio.example.com/admin` and sign in as `admin` with `RADIO_PASSWORD`. There you can create accounts (username + password), reset passwords, revoke sessions, or delete accounts.

* The admin **only manages accounts**: it has no library or station of its own. At first there is no radio until you create an account.
* **Libraries are strictly isolated.** No account can see another account's tracks or playlists.
* **Identical files are stored only once on disk.** If two accounts import the same YouTube video or upload the same file, both libraries link to the same audio file (the second import finishes immediately). The file is only deleted when no account references it anymore.
* **Upgrading from a version before 0.7:** Existing library items initially belong to no account. In `/admin`, a "legacy library" section lets you assign them to an account. Existing login sessions are invalidated, and each Foundry world must configure its station key once (Section 3).

## 2. HTTPS via reverse proxy

Foundry usually runs over HTTPS. In that case, ForgeRadio **must** also be served over HTTPS, otherwise browsers block playback (mixed content). The easiest setup is a dedicated subdomain. Make sure WebSockets are forwarded.

**nginx**

```nginx
server {
    server_name radio.example.com;
    listen 443 ssl;           # certificate matching your Foundry domain
    client_max_body_size 300m;

    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_buffering off;  # important for "play while importing"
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

If your reverse proxy itself runs in Docker (Traefik, Nginx Proxy Manager, etc.), attach the container to its Docker network (see comment in `docker-compose.override.example.yml`) and proxy the subdomain to `foundry-radio:3000`.

## 3. Install the Foundry module

In Foundry under **Add-on Modules → Install Module**, enter this manifest URL:

```
https://radio.example.com/module/module.json
```

Then enable the module in your world. The server URL is already embedded in the manifest, and you can override it in the module settings if needed.

**Set the station key:** Which world listens to which station is determined by the station key. Sign in to the web app with your account, open **"My Station & Account"** at the bottom, copy the key, and paste it in Foundry under **Configure Settings → Module Settings → ForgeRadio → Station key**. Without a key, nothing plays in that world and the GM sees a notice.

* One Foundry server can host multiple worlds, each using a different account's station key.
* The key only grants **listen** access, not control. Regenerating the key immediately invalidates the old one (e.g. if it leaked).

For the GM, a **"Radio"** button with a connection indicator dot (green = connected) appears in the Playlists sidebar tab to open the web app. You can also press **Alt+R**.

### Radio as a window inside Foundry

By default, clicking **"Radio"** or pressing **Alt+R** opens the web app as a **movable window directly inside Foundry** in a compact layout showing decks, playlists, library, and 🎧 local preview. Clicking again closes it. The header control opens the full web app in a browser tab (e.g. for adding or organizing tracks). In the module settings under **"Open radio as"**, you can switch back to opening in a browser tab.

To allow iframe embedding, ForgeRadio needs to know your Foundry origin:

* If both share the **same root domain** (e.g. `radio.example.com` and `foundry.example.com`), nothing extra is needed: all subdomains of the domain in `PUBLIC_URL` are allowed automatically.
* Otherwise set `FOUNDRY_URL: "https://your-foundry-domain"` in `docker-compose.override.yml`. Note that if Foundry runs on a completely different domain and the user's browser blocks third-party cookies, the login cookie inside the iframe may be blocked — use the browser tab mode in that case.

## 4. Usage

Open `https://radio.example.com` and sign in with your account (username + password). Everything you do there affects only **your** station. Under **"My Station & Account"** you can see how many Foundry clients are currently listening and change your password.

* **YouTube:** Paste a link and click import & play. The track starts playing for all players within 2–5 seconds and stays in your library permanently. Seeking is disabled until the initial import completes.
* **Upload:** Drag and drop audio files, including multiple files at once (`mp3`, `ogg`, `opus`, `wav`, `flac`, `m4a`).
* **Stream link:** Direct audio URLs or web radio streams (Icecast/Shoutcast). HTML web pages do not work.
* **Tabletop Audio:** Search the catalog, then click ▶ to play immediately or `+` to add to your library.

### Local preview

Clicking 🎧 on any track (in the library, playlists, or Tabletop Audio catalog) plays it **only in your own browser**. Players hear nothing, and the Music and Ambience channels keep playing undisturbed. A bar at the bottom provides pause, seek, and an independent preview volume slider. Clicking 🎧 again, ✕, or pressing **Esc** stops the preview.

### Playlists

* **Create:** Click **"+ New Playlist"** or **"+ Playlist" → "New playlist …"** on any track.
* **Populate:** Use **"+ Playlist"** on tracks in the library (a ✓ indicates tracks already in that playlist).
* **Reorder:** Expand a playlist (▸), then drag by the ⋮⋮ handle or use ↑ ↓.
* **Play:** **"▶ Music"** or **"▶ Ambience"** starts the playlist from the beginning; ▶ on a single entry starts from that track.
* **Deck controls:** ⏮ / ⏭ skip tracks (⏮ restarts the current track if more than 5 seconds have elapsed). The deck also shows the upcoming track.
* **Options:** Shuffle and repeat at end. Without repeat, playback stops after the last track.
* **Server-side transitions:** The server triggers the next track with the configured crossfade time, even when the web UI is closed.
* **Loop in the deck** repeats the current track and pauses playlist progression until Loop is turned off.
* Playing a single track directly from the library ends playlist mode on that channel.
* You can edit a running playlist (reorder, add, or remove tracks) and changes take effect immediately.
* **Live streams** have no end and cannot be added to playlists.

Each track lets you choose **"▶ Music"** or **"▶ Ambience"**. If something is already playing on that channel, it crossfades using the configured fade duration.

## Security

* **Sessions:** Signing in issues a session cookie (`HttpOnly`, `SameSite=Strict`, valid for 30 days, sliding renewal on use). Passwords are never stored in the browser. Revoking all sessions signs out every device for that account.
* **Accounts:** Account passwords are stored as `scrypt` hashes in `./data/users.json`. Every request to tracks, playlists, and channels verifies ownership against the authenticated account. When the admin resets a password, all active sessions for that account are revoked.
* **Hashed admin password instead of plaintext:**
  ```bash
  docker compose run --rm foundry-radio node server/src/hash-password.js
  ```
  Put the generated value into `RADIO_PASSWORD_HASH` in `docker-compose.override.yml`, remove `RADIO_PASSWORD`, and run `docker compose up -d`.
* **Brute-force protection:** After 10 failed login attempts per IP or per username, login is locked for 15 minutes. Make sure your reverse proxy forwards `X-Forwarded-For` (nginx: `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`).
* **Additional hardening:** CSRF protection (`X-Requested-With` header), Content-Security-Policy, API rate limiting, and non-root execution inside the container.
* **Publicly readable endpoints:** Only a station's playback state (WebSocket, requiring its station key) and audio files under unguessable IDs are readable without login, as required by Foundry player clients.

## Storage & Cleanup

YouTube imports take roughly 1 MB per minute of audio. Cleanup is managed by the admin under **"Storage & Cleanup"** in `/admin`, where you can view disk usage and choose what happens to unused imports:

| Mode | Effect |
|---|---|
| Mark only (default) | Tracks unplayed for longer than X days (default: 60) are marked with ⏳ in the library for manual cleanup. |
| Archive | Deletes the audio file while keeping the library entry (📦). Playing the track again automatically re-downloads and streams it immediately. |
| Delete completely | Removes both the file and the library entry. |
| Do nothing | Disabled |

* Automatic cleanup runs every 6 hours.
* **Never affected:** Uploaded files and anything pinned (📌), used in a playlist, or currently on air for **any** account. A file only counts as unused when no account has played it within the threshold.
* Archiving affects all accounts linked to that file while keeping their entries; deleting removes their entries as well. The list shows which accounts use a file.
* In the web app, accounts can filter by **"⏳ Unused"**, **"📦 Archived"**, or **"📌 Pinned"** and protect tracks with 📌.
* Archiving only works for sources that support re-importing (e.g. YouTube); other sources are skipped when archiving.

## Backups

* Library (`library.json`), playlists (`playlists.json`), and accounts (`users.json`) are backed up daily to `./data/backups/`. The last 14 days are kept (`BACKUP_KEEP`).
* The **"Backup"** button in the web app downloads your account's library and playlists as JSON.
* **Audio files** live in `./data/media`. Back up the entire `./data` directory with your regular server backup, e.g.:
  ```bash
  tar czf foundry-radio-$(date +%F).tar.gz data
  ```

## YouTube: important notes

* Downloading violates YouTube's Terms of Service. While typically unproblematic for private sessions with friends, do not use it for public streams or public instances.
* **Datacenter IPs** (Hetzner, Netcup, AWS, etc.) are frequently blocked by YouTube's bot detection (`"YouTube blocked this server (bot detection)"`). Workaround:
  1. Export cookies using a browser extension such as "Get cookies.txt LOCALLY" from a **secondary Google account**, never your main account.
  2. Save the file as `./data/cookies.txt`.
  3. Uncomment `YTDLP_COOKIES: "/data/cookies.txt"` in `docker-compose.override.yml` and run `docker compose up -d`.
* `yt-dlp` updates itself on every container start (`YTDLP_AUTO_UPDATE`). If imports suddenly break, `docker compose restart` often fixes it.

## Configuration (environment variables)

| Variable | Default | Description |
|---|---|---|
| `RADIO_PASSWORD` | – | Admin password (or use `RADIO_PASSWORD_HASH`) |
| `RADIO_PASSWORD_HASH` | – | Admin password as an `scrypt` hash (recommended) |
| `ADMIN_USER` | `admin` | Admin username (cannot have its own radio/library) |
| `PUBLIC_URL` | Request URL | Public HTTPS URL (used in the module manifest and iframe CSP) |
| `MAX_UPLOAD_MB` | `300` | Maximum upload size per file |
| `YTDLP_COOKIES` | – | Path to `cookies.txt` for YouTube bot-detection workarounds |
| `YTDLP_AUTO_UPDATE` | `true` | Update `yt-dlp` on container start |
| `SOURCES_DIR` | `/data/sources` | Directory for custom source plugins |
| `BACKUP_KEEP` | `14` | Number of daily JSON backups to retain |
| `PUID` / `PGID` | `1000` | User/group ID the server runs as and owns `./data` |
| `FOUNDRY_URL` | Subdomains of `PUBLIC_URL` | Foundry origin(s) allowed to embed the web app in an iframe |
| `TRUST_PROXY` | Private networks | Proxies trusted for `X-Forwarded-For` |

## Troubleshooting

* **Players hear nothing:** Check that the correct **Station key** is set in Foundry's module settings (an invalid or regenerated key shows an error to the GM). Make sure the module is enabled, check the browser console (F12) for `ForgeRadio | connected to …`, verify the player's Playlist volume slider is above 0, and make sure the player has clicked once inside the Foundry window (browsers block autoplay until a user gesture; the module displays a prompt for this).
* **Red dot on the Radio button:** Your reverse proxy is likely not forwarding WebSockets (`Upgrade`/`Connection` headers).
* **Mixed Content error:** ForgeRadio is served over `http://` while Foundry uses `https://`. Set up HTTPS (Section 2).
* **Chrome shows "Not secure" despite a valid certificate:** Press F12 in Chrome and check the **Security** and **Console** tabs for mixed content warnings. Over HTTPS, ForgeRadio enforces HTTPS-only content and upgrades insecure requests based on `X-Forwarded-Proto` (nginx: `proxy_set_header X-Forwarded-Proto $scheme;`; Caddy, Traefik, and Nginx Proxy Manager send this automatically).
* **`EACCES: permission denied` on `/data`:** The container entrypoint adjusts `./data` ownership on startup. If `./data` should belong to a different host user than UID 1000, set `PUID`/`PGID` in `docker-compose.override.yml` to match `id -u` and `id -g`.
* **`git pull` complains about local edits to `docker-compose.yml`:** Move your custom settings to `docker-compose.override.yml` (Section 1) and reset the tracked file with `git checkout -- docker-compose.yml`.
* **"The admin account has no radio":** The admin account only manages users. Create a regular account in `/admin` and sign in with that.
* **Forgot account password:** In `/admin`, click **"🔑 Password"** next to the account to set a new one.
* **Admin login fails despite correct password:** Run `docker compose exec foundry-radio printenv RADIO_PASSWORD RADIO_PASSWORD_HASH` to inspect the active environment variables. If `RADIO_PASSWORD_HASH` is set, `RADIO_PASSWORD` is ignored.
* **New features missing after update:** Check the version next to "ForgeRadio" in the top-left corner. Pull the latest image with `docker compose pull && docker compose up -d` (or `git pull && docker compose up -d --build` when building locally). If the web app is open during an update, a reload banner appears at the top.
* **Logs:** `docker compose logs -f foundry-radio`

## Versions and releases

See [CHANGELOG.md](CHANGELOG.md) for release notes. Server and Foundry module always share the same version number.

| Image tag | Contents |
|---|---|
| `latest` | Latest released version (default in `docker-compose.yml`) |
| `0.7.0`, `0.7` | Specific version or latest `0.7.x` patch |
| `dev` | Latest commit on `main` |
| `sha-<commit>` | Specific commit on `main` |

**For developers:**

* Add a line under `## Unveröffentlicht` in `CHANGELOG.md` for each change.
* Every pull request automatically runs syntax checks, tests (`node --test tools/*.test.mjs`), Docker build, and the smoke test (`tools/smoke-test.sh`).
* Every push to `main` publishes the `dev` image.
* **Publishing a release:** In GitHub under **Actions → Version veröffentlichen → Run workflow**, choose `patch`, `minor`, or `major`. The workflow bumps the version in `server/package.json`, `server/package-lock.json`, and `module/module.json`, moves `Unveröffentlicht` to the new version section, tests the image, commits and tags `v<version>` on `main`, pushes the `latest`, `<version>`, `<major>.<minor>`, and `dev` tags, and creates a GitHub Release.

## Project layout

```
server/src/            Core: accounts, library, stations/channels, import pipeline, auth, backups
server/src/sources/    Source plugins (YouTube, Upload, Stream, Tabletop Audio)
server/public/         Web UI (tabs generated from source plugins) and admin UI (/admin)
module/                Foundry VTT v13 module (packaged and served as ZIP by the server)
tools/                 Release script, unit tests, container smoke test
.github/               Workflows: PR checks, dev image (main), release workflow
```

Architecture notes and future ideas are documented in [PLAN.md](PLAN.md).

## License

This project is licensed under the [MIT License](LICENSE). Provided as a self-hosted hobby project without warranty.
