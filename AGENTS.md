# AGENTS.md

## What this repo is
- Small pnpm workspace (see `pnpm-workspace.yaml`) for **mp3Coffee/gmp3**: a personal YouTube/audio-to-MP3 web app aimed at Google Cloud Shell.
- Main pieces: `artifacts/api-server` (Express API, JSON-file state, download/convert/archive logic), `artifacts/yt-mp3` (React/Vite UI), `lib/api-zod` (shared Zod schemas/types), `lib/api-client-react` (React Query client helpers), `lib/api-spec/openapi.yaml`.
- Root `VERSION` is the app version source of truth; `artifacts/yt-mp3/vite.config.ts` reads it at build/dev time and throws if it is not `x.y.z`. Keep `VERSION` and root `package.json` version in sync (the updater enforces this).

## Commands (run from repo root unless noted)
- Install/setup (Cloud Shell / Debian path): `./gmp3 install` (installs system deps via apt, ensures pnpm 10.26.1 in `~/.local`, runs `pnpm install --frozen-lockfile`, cleans generated output, configures Cloud Shell startup, symlinks `~/.local/bin/gmp3`).
- Start: `./gmp3 start` (or `pnpm dev`). This runs `scripts/cloudshell-start.sh`: checks deps, starts API on `GMP3_API_PORT` (default 8081), waits for `/api/healthz`, then starts Vite web on `GMP3_WEB_PORT` (default 8080) with `/api` proxied to the API.
- Request logs: `./gmp3 logs` / `GMP3_LOG_REQUESTS=1 pnpm dev`.
- Build: `pnpm build` (builds `@workspace/yt-mp3` then `@workspace/api-server`).
- Typecheck: `pnpm typecheck` (runs root `tsc --build` for libs, then api-server and yt-mp3 typechecks).
- Update (main/origin-ilyas1435/gmp3 only, clean tree required): `./gmp3 update` / `pnpm update:cloudshell`.
- Clean generated artifacts only: `pnpm clean:generated` (removes `dist/` and `*.tsbuildinfo`; keeps runtime data, `node_modules`, pnpm store, cookies, credentials, yt-dlp).

## Tests / focused verification
- No root `test` script and no lint/format CI config. Run package tests directly, e.g. `pnpm --filter @workspace/api-server run test:settings` or `pnpm --filter @workspace/yt-mp3 run test:settings-ui`.
- API tests are Node tests (`node --test`, some scripts use `--experimental-strip-types`); see `artifacts/api-server/package.json` `scripts.test:*` for the exact command/environment per suite.
- Web tests are also Node tests in `artifacts/yt-mp3/tests` (run via that package's `test:*` scripts).

## Runtime / architecture gotchas
- API dev command is not watch-mode TS execution: `artifacts/api-server` `dev` runs `setup.sh` -> `pnpm build` (esbuild bundle via `build.mjs`, ESM output in `dist/`) -> `node --enable-source-maps dist/index.mjs`. `setup.sh` ensures Python 3 and a cached `bin/yt-dlp` (downloads via `update-yt-dlp.sh` unless missing or `GMP3_UPDATE_YTDLP=1`).
- API state is a JSON file (`APP_STATE_FILE`, default `artifacts/api-server/data/app-state.json`) managed by `src/lib/state-store.ts`; runtime uploads/output live under `artifacts/api-server/uploads/`. Do not treat these as generated build output.
- Frontend talks to the API under `/api` (Vite dev proxy configured by `API_PROXY_TARGET`; production wiring expects same-origin `/api`). API routes are composed in `artifacts/api-server/src/routes/index.ts`.
- `pnpm` is intentionally pinned to `10.26.1` (`packageManager`, `scripts/ensure-pnpm.sh`). Node must satisfy `^20.19.0 || >=22.12.0`.
- `scripts/cleanup-generated.sh` is safe for generated output only; runtime cleanup is a separate app feature (`StorageCleanupPanel` / storage-cleanup route) that must respect active jobs.

## Repo conventions worth preserving
- Prefer workspace `catalog:` versions and existing package boundaries; add shared API contracts in `lib/api-zod` / `lib/api-spec` rather than duplicating shapes ad hoc.
- There are no `.github` workflows or Cursor/Copilot instruction files in this repo; this file is the local agent instruction source.
