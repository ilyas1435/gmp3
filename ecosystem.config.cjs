// PM2 production config for gmp3.
// Build first: `pnpm build` (web UI + API). Then: `pm2 start ecosystem.config.cjs --update-env`.
// The single API process serves both the pre-built UI and /api on WEB_PORT.
module.exports = {
  apps: [
    {
      name: "gmp3",
      script: "dist/index.mjs",
      cwd: __dirname + "/artifacts/api-server",
      env: {
        NODE_ENV: "production",
        PORT: process.env.GMP3_WEB_PORT || 8080,
        GMP3_WEB_DIST: __dirname + "/artifacts/yt-mp3/dist/public",
      },
      max_restarts: 10,
      restart_delay: 3000,
      kill_timeout: 8000,
    },
  ],
};
