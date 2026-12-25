# Self-hosted server with ALL sources (incl. UAFlix and UAni, which block Cloudflare IPs).
# docker build -t lampa-ua . && docker run -d -p 8787:8787 --restart unless-stopped lampa-ua
# Plugin URL: http://<host>:8787/ua.js
FROM node:22-alpine
WORKDIR /app
COPY package.json ./
COPY src ./src
COPY plugin ./plugin
COPY scripts/dev-server.js ./scripts/dev-server.js
ENV PORT=8787
EXPOSE 8787
CMD ["node", "scripts/dev-server.js"]
