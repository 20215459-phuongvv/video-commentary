# ─────────────────────────────────────────────
# Stage 1: deps  – install all npm packages
# ─────────────────────────────────────────────
FROM node:20-bookworm-slim AS deps
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

# ─────────────────────────────────────────────
# Stage 2: builder – compile Next.js + worker
# ─────────────────────────────────────────────
FROM node:20-bookworm-slim AS builder
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Next.js reads MODE at build time (Edge middleware).
ARG MODE=production
ENV MODE=$MODE \
    NEXT_TELEMETRY_DISABLED=1

RUN npm run build
RUN npm run build:worker

# ─────────────────────────────────────────────
# Stage 3: runner – lean production image
# ─────────────────────────────────────────────
FROM node:20-bookworm-slim AS runner
WORKDIR /app

# Install ffmpeg (used by ffmpeg-static / ffprobe-static as fallback, and by explicit paths)
RUN apt-get update && apt-get install -y --no-install-recommends \
        ffmpeg \
    && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    # Point ffmpeg/ffprobe at the system binaries so the app never depends on the npm static packages.
    FFMPEG_PATH=/usr/bin/ffmpeg \
    FFPROBE_PATH=/usr/bin/ffprobe

# Non-root user for security
RUN addgroup --system --gid 1001 appgroup && \
    adduser  --system --uid 1001 --ingroup appgroup appuser

# Copy only what is needed to run
COPY --from=builder --chown=appuser:appgroup /app/.next        ./.next
COPY --from=builder --chown=appuser:appgroup /app/worker.mjs   ./worker.mjs
COPY --from=builder --chown=appuser:appgroup /app/public        ./public
COPY --from=builder --chown=appuser:appgroup /app/docs          ./docs
COPY --from=builder --chown=appuser:appgroup /app/assets        ./assets

# Runtime node_modules (all deps – Next.js and the worker both need them)
COPY --from=deps --chown=appuser:appgroup /app/node_modules ./node_modules

# Scripts needed for migration (tsx + source)
COPY --from=builder --chown=appuser:appgroup /app/scripts   ./scripts
COPY --from=builder --chown=appuser:appgroup /app/db        ./db
COPY --from=builder --chown=appuser:appgroup /app/lib       ./lib
COPY --from=builder --chown=appuser:appgroup /app/tsconfig.json ./tsconfig.json
COPY --from=builder --chown=appuser:appgroup /app/package.json  ./package.json

# Persistent data volume
VOLUME ["/app/data"]

USER appuser

EXPOSE 3000

# Default command: run the Next.js web server.
# The worker is started separately (see docker-compose or deploy.sh).
CMD ["node", "node_modules/next/dist/bin/next", "start", "--port", "3000"]
