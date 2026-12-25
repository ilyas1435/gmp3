# gmp3 — YouTube/video to MP3

Paste a YouTube video, playlist, channel, or several links and get MP3 files (or a ZIP). A small self-hosted web app (API + UI) for personal use.

## Quick start (any Linux)

One-liner deploy from GitHub (installs all system deps, WARP+Privoxy, edge-tts, deno, builds, and starts):

```bash
git clone https://github.com/ilyas1435/gmp3.git && cd gmp3 && ./gmp3 install && source ~/.bashrc && gmp3 start
```

`./gmp3 install` delegates to `scripts/setup-server.sh` (cross-distro, environment-aware; supports `--skip-infra` and `--dry-run`), then runs `pnpm install --frozen-lockfile`, `pnpm build`, and PM2/service startup. Auto-configured dependencies: Node 22, pnpm 10.26.1, PM2, ffmpeg, yt-dlp + deno, aria2c, unzip, curl, git, python3 + edge-tts (global + project .venv), privoxy HTTP bridge on :8118, Cloudflare WARP proxy on :40000. Use `gmp3 doctor` to verify.

```bash
gmp3 doctor   # verify edge-tts, deno, privoxy, warp-cli, WARP routing
gmp3 update   # pull + refresh deps + yt-dlp + rebuild
```

## How to use

1. Paste a video, playlist, channel, or several links (comma/newline separated; up to 150 per job).
2. Click **Convert to MP3**. For a playlist, pick tracks; for a channel, pick latest/popular and a count.
3. Watch **Progress**, then download the MP3 or ZIP from **History** when done.

Settings (Show settings) cover audio format/bitrate/sample rate/channels/speed/language, connection fragments per download, and performance: MP3 compression level (0 = slowest/best quality, 9 = fastest; bitrate/VBR controls size and perceptual quality), concurrent conversions, low-CPU mode, and the aria2c downloader (toggle + splits 1–16, default 4). MP3 encoding (libmp3lame) is single-threaded, so concurrent conversions — not threads per job — are the real CPU parallelism; the Summary tab's **Apply recommended** sizes that limit from this machine's CPU cores and RAM. Connection settings affect only per-download network work: yt-dlp `-N` fragment concurrency only helps fragmented/HLS/live streams (normal YouTube audio is a single file), while other-site HTTP connections are aria2c `-x/-s` splits for Archive.org and direct downloads. When aria2c is enabled for YouTube, aria2c splits set its parallel connections; none of these change how many videos run at once. Presets: Safe/Anti-Ban (FFmpeg conversions 2, aria2c off), Balanced (3, aria2c on/4, recommended), Fast (4, aria2c on/4). Note: aria2c values above 4 give no speed gain and increase 403 risk; it is off by default.

## Update and dependencies

- `gmp3 update` — pulls the current branch, runs `pnpm install`, updates yt-dlp, cleans generated files, rebuilds, and verifies versions. Commit or stash local changes first (a dirty tree blocks the pull).
- `gmp3 doctor` — verify required tools and versions.
- System packages (ffmpeg, aria2, python3, unzip, curl) are auto-detected and installed via apt/dnf/pacman/zypper/apk.

## YouTube cookies (only if needed)

YouTube may require sign-in or bot checks. If needed, export `cookies.txt` (e.g. the "Get cookies.txt LOCALLY" extension), put it where the app expects, and enable YouTube cookies in Settings. Treat the file as a secret — never share it. See the yt-dlp docs for export instructions. Only download content you have the right to use.

## Data and notes

Settings and logs are stored locally; output files live in the project's data/uploads folders. This is a personal, single-user app — don't expose it publicly without adding protection. Speed depends on your connection, the source, and the number of items.

## Development

```bash
pnpm install
pnpm dev        # API on 8081 + Vite on 8080 (hot reload)
pnpm build      # production build
pnpm typecheck  # TypeScript checks
pnpm start      # production (builds once, serves UI + API)
```