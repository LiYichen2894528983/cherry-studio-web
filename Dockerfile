ARG CHERRY_BASE_REGISTRY=docker.io/library
FROM ${CHERRY_BASE_REGISTRY}/node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS package
ARG TARGETARCH
ARG CHERRY_DEB_URL
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/web
COPY upstream.json package*.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY scripts/patch-asar.cjs scripts/patch-2211.cjs scripts/patch-2212.cjs scripts/patch-transfer.cjs ./scripts/
COPY scripts/eyes-disclosure/patch.json ./scripts/eyes-disclosure/patch.json
COPY scripts/eyes-disclosure/assets ./scripts/eyes-disclosure/assets
RUN --mount=type=bind,source=vendor,target=/mnt/packages,readonly set -eu; \
    case "$TARGETARCH" in amd64|arm64) ;; *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1;; esac; \
    asset="$(node -p "require('./upstream.json')[process.argv[1]].asset" "$TARGETARCH")"; \
    hash="$(node -p "require('./upstream.json')[process.argv[1]].sha256" "$TARGETARCH")"; \
    tag="$(node -p "require('./upstream.json').tag")"; \
    if [ -f "/mnt/packages/$asset" ]; then cp "/mnt/packages/$asset" /tmp/cherry.deb; else \
    curl --proto '=https' --proto-redir '=https' --fail --retry 3 --location --silent --show-error \
      "${CHERRY_DEB_URL:-https://github.com/CherryHQ/cherry-studio/releases/download/$tag/$asset}" -o /tmp/cherry.deb; fi; \
    echo "$hash  /tmp/cherry.deb" | sha256sum -c -; \
    test "$(dpkg-deb -f /tmp/cherry.deb Architecture)" = "$TARGETARCH"; \
    dpkg-deb -x /tmp/cherry.deb /tmp/cherry-package; \
    mv '/tmp/cherry-package/opt/Cherry Studio' /opt/cherry; \
    node scripts/patch-asar.cjs /opt/cherry/resources/app.asar "${tag#v}"; \
    rm -rf /tmp/cherry.deb /tmp/cherry-package

FROM ${CHERRY_BASE_REGISTRY}/debian:bookworm-slim@sha256:8fc23199a66929a35c183c2592c022cd5a99f07fd512fc0e1b9cee4b7329fe2c
RUN sed -i "s@http://deb.debian.org@http://mirrors.bfsu.edu.cn@g" /etc/apt/sources.list.d/debian.sources && apt-get update && apt-get install -y --no-install-recommends \
      ca-certificates curl dbus-x11 fonts-noto-cjk fonts-noto-color-emoji libasound2 libatspi2.0-0 \
      libgbm1 libgtk-3-0 libnotify4 libnss3 libsecret-1-0 libuuid1 libxss1 libxtst6 xauth xdg-utils xvfb \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --uid 10001 --home-dir /data --no-create-home cherry \
    && install -d -m 0700 -o 10001 -g 10001 /data
WORKDIR /opt/web
COPY --from=package /opt/web/node_modules ./node_modules
COPY package.json upstream.json ./
COPY src ./src
COPY public ./public
COPY scripts/entrypoint.sh ./scripts/entrypoint.sh
COPY LICENSE ./
ENV HOME=/data LANG=C.UTF-8 CHERRY_PORT=8080 CHERRY_PROFILE=/data/profile CHERRY_WEB_BOOTSTRAP=/opt/web/src/boot.cjs CHERRY_RESTART_BY_CONTAINER=1
USER 10001:10001
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=15s --timeout=3s --start-period=120s \
    CMD curl -fsS "http://127.0.0.1:${CHERRY_PORT}/healthz" || exit 1
ENTRYPOINT ["/bin/bash", "/opt/web/scripts/entrypoint.sh"]
COPY --from=package /opt/cherry /opt/cherry
