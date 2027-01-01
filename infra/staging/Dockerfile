# Staging image shared by the application, worker, scheduler, monitor and one-off setup.
FROM node:24-bookworm-slim@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202 AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1

FROM base AS build
# better-sqlite3 has no prebuilt binary for this platform and is compiled here.
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# Build-time placeholder only; the running service is given its own generated secret.
RUN SESSION_SECRET=build-only-not-a-secret-0000000000000000 PROTAXFILER_DB_PATH=:memory: npm run build && rm -rf .next/cache

FROM base AS run
# pg_dump and pg_restore must match the server's major version.
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates postgresql-common \
  && /usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y \
  && apt-get install -y --no-install-recommends postgresql-client-17 \
  && rm -rf /var/lib/apt/lists/*
ENV NODE_ENV=production
COPY --from=build /app /app
# Volumes take their ownership from these directories.
RUN mkdir -p /var/ptf/data /var/ptf/backups /var/ptf/secondary /var/ptf/state /var/ptf/keys /var/ptf/faults /var/ptf/run \
  && chown -R node:node /var/ptf /app/.next
USER node
