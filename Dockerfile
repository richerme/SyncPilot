# ============================================
# Multi-stage Dockerfile para Next.js + Prisma
# Optimizado para deploy en Coolify
# ============================================

# --- Stage 1: Dependencies ---
FROM node:20-alpine AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /app
COPY package.json package-lock.json* ./
COPY prisma ./prisma/
# NODE_ENV= fuerza instalación de devDependencies (requeridas para el build)
RUN NODE_ENV= npm ci

# --- Stage 2: Build ---
FROM node:20-alpine AS builder
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
# Build-time env (Coolify la inyectaba; en GitHub Actions llega como build-arg).
# NEXT_PUBLIC_SITE_URL se incrusta en el bundle, debe ser real.
ARG NEXT_PUBLIC_SITE_URL
ENV NEXT_PUBLIC_SITE_URL=$NEXT_PUBLIC_SITE_URL
RUN npx prisma generate
RUN NODE_ENV=production npm run build

# --- Stage 2b: Prisma CLI aislado para `migrate deploy` al arrancar (PRP-006, fase 1) ---
# El output standalone no trae las dependencias del CLI (@prisma/config → effect, c12,
# deepmerge-ts, empathic…). Mismo patrón que Business OS (c754fb5). Misma versión que el
# prisma de package-lock.
FROM node:20-alpine AS prisma-cli
RUN apk add --no-cache libc6-compat openssl
ARG PRISMA_VERSION=6.19.3
WORKDIR /prisma-cli
RUN npm init -y >/dev/null && npm install --omit=dev --no-audit --no-fund prisma@${PRISMA_VERSION}

# --- Stage 3: Production ---
FROM node:20-alpine AS runner
WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1

# ffmpeg para extracción de audio en procesamiento de video; openssl para el CLI de Prisma
RUN apk add --no-cache ffmpeg openssl

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

COPY --from=builder /app/public ./public
COPY --from=builder /app/prisma ./prisma

# Prisma Client runtime (lo usa scripts/migrate.cjs para revisar la base antes de migrar)
COPY --from=builder /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder /app/node_modules/@prisma/client ./node_modules/@prisma/client

# Script de arranque que migra (PrismaClient para revisar la base + CLI de Prisma para migrar)
COPY --from=builder /app/scripts ./scripts

# CLI de Prisma completo (ver etapa prisma-cli)
COPY --from=prisma-cli --chown=nextjs:nodejs /prisma-cli/node_modules ./prisma-cli/node_modules

# Next.js standalone output (incluye su propio node_modules mínimo)
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Directorio de uploads (Docker volume lo sobreescribirá)
RUN mkdir -p /uploads && chown nextjs:nodejs /uploads

USER nextjs

EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"
ENV UPLOAD_DIR=/uploads

# Aplica las migraciones pendientes y arranca. No es fatal (";"): si la base no responde, la app
# sigue arriba y el error queda en el log.
CMD ["sh", "-c", "node /app/scripts/migrate.cjs 2>&1; node server.js"]
