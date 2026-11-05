#!/bin/sh
set -e

# Der Container startet als root, korrigiert die Rechte am Daten-Volume und läuft dann
# als normaler Benutzer weiter (PUID/PGID, Standard 1000 = Benutzer "node").
# Hintergrund: Legt Docker ./data beim ersten Start selbst an, gehört der Ordner root.
PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
RUN=""

if [ "$(id -u)" = "0" ]; then
  mkdir -p /data
  if [ "$(stat -c %u:%g /data)" != "$PUID:$PGID" ] || [ -n "$(find /data \( ! -user "$PUID" -o ! -group "$PGID" \) -print -quit)" ]; then
    echo "Setze Besitzer von /data auf $PUID:$PGID"
    chown -R "$PUID:$PGID" /data
  fi
  [ -e /usr/local/bin/yt-dlp ] && chown "$PUID:$PGID" /usr/local/bin/yt-dlp
  RUN="setpriv --reuid=$PUID --regid=$PGID --clear-groups --"
  export HOME=/tmp   # Cache von yt-dlp/deno
fi

# YouTube ändert regelmäßig etwas – ein aktuelles yt-dlp vermeidet die meisten Fehler.
if [ "$YTDLP_AUTO_UPDATE" = "true" ] && command -v yt-dlp >/dev/null 2>&1; then
  $RUN yt-dlp -U >/dev/null 2>&1 && echo "yt-dlp: $($RUN yt-dlp --version)" || echo "yt-dlp: Update übersprungen"
fi

exec $RUN "$@"
