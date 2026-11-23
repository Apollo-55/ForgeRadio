# ---- Foundry Radio -------------------------------------------------------
FROM denoland/deno:bin-2.5.6 AS deno

FROM node:22-bookworm-slim

# ffmpeg/ffprobe: Umwandlung & Dauer; zip: Modul-Paket; deno: JS-Runtime, die yt-dlp für YouTube braucht
RUN apt-get update \
 && apt-get install -y --no-install-recommends ffmpeg zip ca-certificates curl tini \
 && rm -rf /var/lib/apt/lists/*
COPY --from=deno /deno /usr/local/bin/deno

# yt-dlp als Standalone-Binary (kann sich beim Start selbst aktualisieren, siehe YTDLP_AUTO_UPDATE)
# TARGETARCH setzt docker buildx (amd64 oder arm64)
ARG TARGETARCH
RUN case "${TARGETARCH:-amd64}" in \
      amd64) asset=yt-dlp_linux ;; \
      arm64) asset=yt-dlp_linux_aarch64 ;; \
      *) echo "Nicht unterstützte Architektur: $TARGETARCH" >&2; exit 1 ;; \
    esac \
 && curl -fsSL -o /usr/local/bin/yt-dlp "https://github.com/yt-dlp/yt-dlp/releases/latest/download/$asset" \
 && chmod 755 /usr/local/bin/yt-dlp \
 && chown node:node /usr/local/bin/yt-dlp

WORKDIR /app
COPY server/package.json server/package-lock.json ./server/
RUN cd server && npm ci --omit=dev --no-audit --no-fund
COPY server ./server
COPY module ./module
COPY docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    MODULE_DIR=/app/module \
    YTDLP_AUTO_UPDATE=true

RUN mkdir -p /data && chown node:node /data
VOLUME /data
# Kein "USER node": das Entrypoint-Skript korrigiert die Rechte an /data und wechselt dann
# selbst zum Benutzer PUID/PGID (Standard 1000).
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
  CMD curl -fsS http://localhost:3000/api/health || exit 1

ENTRYPOINT ["/usr/bin/tini", "--", "docker-entrypoint.sh"]
CMD ["node", "server/src/index.js"]
