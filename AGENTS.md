# AGENTS.md

**Version: 2.0.2** — keep `VERSION` and root `package.json` version in sync (bumped together via `pnpm release`).

## What this repo is
- Small pnpm workspace (see `pnpm-workspace.yaml`) for **mp3Coffee/gmp3**: a personal YouTube/audio-to-MP3 web app aimed at Google Cloud Shell.
- Main pieces: `artifacts/api-server` (Express API, JSON-file state, download/convert/archive logic), `artifacts/yt-mp3` (React/Vite UI), `lib/api-zod` (shared Zod schemas/types), `lib/api-client-react` (React Query client helpers), `lib/api-spec/openapi.yaml`.
- Root `VERSION` is the app version source of truth; `artifacts/yt-mp3/vite.config.ts` reads it at build/dev time and throws if it is not `x.y.z`. Keep `VERSION` and root `package.json` version in sync (the updater enforces this).

## Commands (run from repo root unless noted)
- Install/setup (Cloud Shell / Debian path): `./gmp3 install` (installs system deps via apt, ensures pnpm 10.26.1 in `~/.local`, runs `pnpm install --frozen-lockfile`, cleans generated output, configures Cloud Shell startup, symlinks `~/.local/bin/gmp3`).
- Start (production, default): `./gmp3 start` (or `pnpm start`). Builds the web UI once (`artifacts/yt-mp3/dist/public`), builds the API, then starts the API on `GMP3_WEB_PORT` (default 8080) serving both `/api` and the pre-built SPA — no Vite dev server, no proxy.
- Dev mode (Vite dev server + API proxy): `./gmp3 dev` (`GMP3_MODE=dev ./gmp3 start` / `pnpm dev`) starts the API on `GMP3_API_PORT` (default 8081) and Vite on `GMP3_WEB_PORT` (default 8080).
- Request logs: `./gmp3 logs` / `GMP3_LOG_REQUESTS=1 pnpm start` (or `GMP3_LOG_REQUESTS=1 pnpm dev` for dev).
- PM2: after `pnpm build`, `pm2 start ecosystem.config.cjs` runs the single API process (cwd must be `artifacts/api-server`) serving both UI and API.
- Build: `pnpm build` (builds `@workspace/yt-mp3` then `@workspace/api-server`).
- Typecheck: `pnpm typecheck` (runs root `tsc --build` for libs, then api-server and yt-mp3 typechecks).
- Update (main/origin-ilyas1435/gmp3 only, clean tree required): `./gmp3 update` / `pnpm update:cloudshell` — pulls latest, refreshes deps + yt-dlp, cleans and rebuilds. Aborts if the tree has uncommitted changes.
- Release (always bump → build → pm2 restart → commit → push): `pnpm release <patch|minor|major>` (`./scripts/release.sh <patch|minor|major>`). Bumps `VERSION` + `package.json` in sync, runs `pnpm typecheck` + `pnpm build`, restarts pm2 app `gmp3` if managed, then commits and pushes to `origin main`.
- Clean generated artifacts only: `pnpm clean:generated` (removes `dist/` and `*.tsbuildinfo`; keeps runtime data, `node_modules`, pnpm store, cookies, credentials, yt-dlp).

## Tests / focused verification
- No root `test` script and no lint/format CI config. Run package tests directly, e.g. `pnpm --filter @workspace/api-server run test:settings` or `pnpm --filter @workspace/yt-mp3 run test:settings-ui`.
- API tests are Node tests (`node --test`, some scripts use `--experimental-strip-types`); see `artifacts/api-server/package.json` `scripts.test:*` for the exact command/environment per suite.
- Web tests are also Node tests in `artifacts/yt-mp3/tests` (run via that package's `test:*` scripts).

## Runtime / architecture gotchas
- API dev command is not watch-mode TS execution: `artifacts/api-server` `dev` runs `setup.sh` -> `pnpm build` (esbuild bundle via `build.mjs`, ESM output in `dist/`) -> `node --enable-source-maps dist/index.mjs`. `setup.sh` ensures Python 3 and a cached `bin/yt-dlp` (downloads via `update-yt-dlp.sh` unless missing or `GMP3_UPDATE_YTDLP=1`).
- API state is a JSON file (`APP_STATE_FILE`, default `artifacts/api-server/data/app-state.json`) managed by `src/lib/state-store.ts`; runtime uploads/output live under `artifacts/api-server/uploads/`. Do not treat these as generated build output.
- Frontend talks to the API under `/api` (Vite dev proxy configured by `API_PROXY_TARGET`; production builds are served by the API itself from `artifacts/yt-mp3/dist/public` via `GMP3_WEB_DIST` and same-origin `/api`). API routes are composed in `artifacts/api-server/src/routes/index.ts`.
- `pnpm` is intentionally pinned to `10.26.1` (`packageManager`, `scripts/ensure-pnpm.sh`). Node must satisfy `^20.19.0 || >=22.12.0`.
- `scripts/cleanup-generated.sh` is safe for generated output only; runtime cleanup is a separate app feature (`StorageCleanupPanel` / storage-cleanup route) that must respect active jobs.

## Repo conventions worth preserving
- Prefer workspace `catalog:` versions and existing package boundaries; add shared API contracts in `lib/api-zod` / `lib/api-spec` rather than duplicating shapes ad hoc.
- There are no `.github` workflows or Cursor/Copilot instruction files in this repo; this file is the local agent instruction source.

## Mandatory Post-Change Deployment Checklist (every update)

After any code change, before reporting completion:
1. Bump `VERSION` and root `package.json` version together (use `pnpm release <patch|minor|major>` or `./scripts/release.sh`).
2. Run `pnpm typecheck` and `pnpm build` — both must pass.
3. Restart PM2: `pm2 restart gmp3 --update-env` (NEVER `pm2 restart all` — it kills the OpenCode web service), then `pm2 save`.
4. Verify live deployment: `curl -s http://127.0.0.1:8080/ | grep -o '2\.0\.[0-9]*'` (or check `/api/healthz` + frontend header) must report the new version. Do not claim done until the live server reports the new version.
