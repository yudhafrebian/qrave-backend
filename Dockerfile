# Image production Qrave backend. Dipakai deploy/docker-compose.prod.yaml.
#
#   target "tools"   : semua dependency + Prisma CLI → migrasi & seed (sekali jalan)
#   target "runtime" : hanya dependency production + dist/ → server API (default)
#
# Lihat doc/35-deploy-vps.md.

# ---------------------------------------------------------------------------
# build: kompilasi TypeScript (src/ → dist/, termasuk Prisma client hasil generate)
# ---------------------------------------------------------------------------
FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY prisma ./prisma
COPY prisma.config.ts ./
COPY tsconfig.json tsconfig.build.json ./
# postinstall menjalankan `prisma generate` (butuh schema di atas). prisma.config.ts
# mewajibkan DATABASE_URL, padahal generate tidak menghubungi database: pakai URL
# placeholder yang hanya berlaku di langkah ini (tidak tersimpan di image).
RUN DATABASE_URL="postgresql://build:build@localhost:5432/build" npm ci
COPY scripts ./scripts
COPY src ./src
RUN npm run build

# ---------------------------------------------------------------------------
# tools: migrasi database & seed. Tidak melayani request.
# ---------------------------------------------------------------------------
FROM build AS tools
ENV NODE_ENV=production
CMD ["npx", "prisma", "migrate", "deploy"]

# ---------------------------------------------------------------------------
# runtime: server API. Tanpa devDependencies, tanpa source TypeScript.
# ---------------------------------------------------------------------------
FROM node:24-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
# --ignore-scripts: postinstall (prisma generate) tidak perlu; client sudah ada di dist/.
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=build /app/dist ./dist
# Folder foto (driver storage local). Volume Docker baru mewarisi pemilik folder ini.
RUN mkdir -p uploads && chown node:node uploads
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-4000}/api/health" || exit 1
CMD ["node", "dist/server.js"]
