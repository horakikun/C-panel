#  NOTE  This image serves the static panel only (nginx, no Node runtime), so the
#        /api routes are not available and there is no login. For the full panel
#        with SSL / SFTP / terminal use the installer:
#            sudo bash deploy.sh            (see README §1)
#
# ---- build stage: produce a single static dist/index.html ----
FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN if [ -f package-lock.json ]; then npm ci --no-audit --no-fund; else npm install --no-audit --no-fund; fi
COPY . .
RUN npm run build && node deploy/build-info.mjs dist

# ---- serve stage: nginx serves the static file (no Node runtime needed) ----
FROM nginx:1.27-alpine
COPY deploy/docker.nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=5s --retries=3 CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1
