# Static HexGL build served by unprivileged nginx (runs as uid 101, port 8080).
FROM nginxinc/nginx-unprivileged:1.27-alpine

ENV GAME_TITLE="HexGL" \
    GAME_SUBTITLE="Cluster Cup" \
    APP_VERSION="dev" \
    API_UPSTREAM="http://api:3000" \
    NGINX_ENVSUBST_FILTER="^(GAME_|APP_|API_)"

COPY --chown=101:101 nginx/default.conf.template /etc/nginx/templates/default.conf.template
COPY --chown=101:101 public/ /usr/share/nginx/html/

EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1:8080/healthz || exit 1
