#!/bin/sh
set -e
# YouTube ändert regelmäßig etwas – ein aktuelles yt-dlp vermeidet die meisten Fehler.
if [ "$YTDLP_AUTO_UPDATE" = "true" ]; then
  yt-dlp -U >/dev/null 2>&1 && echo "yt-dlp: $(yt-dlp --version)" || echo "yt-dlp: Update übersprungen"
fi
exec "$@"
