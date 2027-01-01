import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import express from "express";
import { build } from "esbuild";

const temp = await mkdtemp(join(tmpdir(), "mp3-audio-profile-settings-"));
const stateFile = join(temp, "state.json");
const previousStateFile = process.env.APP_STATE_FILE;
process.env.APP_STATE_FILE = stateFile;
await writeFile(stateFile, JSON.stringify({
  version: 1,
  nextConversionId: 1,
  conversions: [],
  settings: [],
  archiveUploadJobs: [],
}));

const compiled = await build({
  stdin: {
    contents: `
      export { default as router } from "./src/routes/settings";
    `,
    resolveDir: resolve(import.meta.dirname, ".."),
    loader: "ts",
  },
  bundle: true,
  platform: "node",
  format: "cjs",
  write: false,
  external: ["express"],
  plugins: [{
    name: "stub-settings-side-effects",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => {
        if (args.path !== "./conversions" && args.path !== "../lib/logger") return;
        return { path: args.path, namespace: "settings-test-stub" };
      });
      builder.onLoad({ filter: /.*/, namespace: "settings-test-stub" }, (args) => ({
        contents: args.path === "./conversions"
          ? "export const setCookiesEnabled = () => {}; export const setNetworkSettings = () => {}; export const setPlaylistConcurrency = () => {}; export const setPlaylistQueueConcurrency = () => {}; export const setFfmpegSettings = () => {}; export const setAria2cSettings = () => {}; export const setYoutubeProxySettings = () => {};"
          : "export const logger = { error: () => {} };",
        loader: "js",
      }));
    },
  }],
});

function loadRouter() {
  const module = { exports: {} };
  new Function("require", "module", "exports", compiled.outputFiles[0].text)(
    createRequire(import.meta.url), module, module.exports,
  );
  return module.exports.router;
}

function startServer(router) {
  const app = express();
  app.use(express.json());
  app.use(router);
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  const server = app.listen(0, "127.0.0.1");
  return new Promise((resolve) => server.once("listening", () => resolve(server)));
}

const initialServer = await startServer(loadRouter());
const base = `http://127.0.0.1:${initialServer.address().port}/settings`;
async function request(method, body) {
  const response = await fetch(base, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

after(async () => {
  await new Promise((resolve) => initialServer.close(resolve));
  if (previousStateFile === undefined) delete process.env.APP_STATE_FILE;
  else process.env.APP_STATE_FILE = previousStateFile;
  await rm(temp, { recursive: true, force: true });
});

test("Archive.org upload mode defaults to normal and persists playlist mode after reload", async () => {
  assert.equal((await request("GET")).body.archiveUploadMode, "normal");
  const saved = await request("PUT", { archiveUploadMode: "playlist" });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.archiveUploadMode, "playlist");
  const freshServer = await startServer(loadRouter());
  try {
    const response = await fetch(`http://127.0.0.1:${freshServer.address().port}/settings`);
    assert.equal((await response.json()).archiveUploadMode, "playlist");
  } finally {
    await new Promise((resolve) => freshServer.close(resolve));
  }
  assert.equal((await request("PUT", { archiveUploadMode: "unsafe" })).status, 400);
  assert.equal((await request("GET")).body.archiveUploadMode, "playlist");
});

test("audio profile colors are accepted, stored and returned after a fresh route load", async () => {
  const profile = {
    name: "Voice",
    bitrate: 24,
    bitrateType: "vbr",
    sampleRate: 11025,
    channels: 1,
    speed: 1,
    audioLanguage: "original",
    color: "#8b5cf6",
  };
  const saved = await request("PUT", { audioProfiles: [profile] });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.body.audioProfiles, [profile]);

  const freshServer = await startServer(loadRouter());
  try {
    const response = await fetch(`http://127.0.0.1:${freshServer.address().port}/settings`);
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).audioProfiles, [profile]);
  } finally {
    await new Promise((resolve) => freshServer.close(resolve));
  }
});

test("FFmpeg performance defaults are low-CPU, exclude removed threads and persist valid values", async () => {
  const defaults = await request("GET");
  assert.equal(defaults.status, 200);
  assert.equal("ffmpegThreads" in defaults.body, false);
  assert.equal(defaults.body.ffmpegCompressionLevel, 9);
  assert.equal(defaults.body.ffmpegConcurrency, 2);
  assert.equal(defaults.body.ffmpegLowCpuMode, true);

  const saved = await request("PUT", {
    ffmpegCompressionLevel: 4,
    ffmpegConcurrency: 1,
    ffmpegLowCpuMode: false,
  });
  assert.equal(saved.status, 200);
  assert.equal("ffmpegThreads" in saved.body, false);
  assert.equal(saved.body.ffmpegCompressionLevel, 4);
  assert.equal(saved.body.ffmpegConcurrency, 1);
  assert.equal(saved.body.ffmpegLowCpuMode, false);

  const reloaded = await request("GET");
  assert.equal("ffmpegThreads" in reloaded.body, false);
  assert.equal(reloaded.body.ffmpegCompressionLevel, 4);
  assert.equal(reloaded.body.ffmpegConcurrency, 1);
  assert.equal(reloaded.body.ffmpegLowCpuMode, false);
});

test("invalid FFmpeg performance values are rejected", async () => {
  assert.equal((await request("PUT", { ffmpegCompressionLevel: 10 })).status, 400);
  assert.equal((await request("PUT", { ffmpegConcurrency: 17 })).status, 400);
  assert.equal((await request("PUT", { ffmpegLowCpuMode: "yes" })).status, 400);
});

test("removed ffmpegThreads is rejected alone and ignored in mixed updates", async () => {
  const only = await request("PUT", { ffmpegThreads: 2 });
  assert.equal(only.status, 400);
  assert.match(only.body.error, /ffmpegThreads.*removed|removed.*ffmpegThreads/i);
  assert.match(only.body.error, /single-threaded/i);

  const mixed = await request("PUT", {
    ffmpegThreads: 2,
    ffmpegCompressionLevel: 3,
    ffmpegConcurrency: 3,
  });
  assert.equal(mixed.status, 200);
  assert.equal(mixed.body.ffmpegCompressionLevel, 3);
  assert.equal(mixed.body.ffmpegConcurrency, 3);
  assert.equal("ffmpegThreads" in mixed.body, false);

  const persisted = JSON.parse(await readFile(stateFile, "utf8"));
  assert.equal(persisted.settings.some((row) => row.key === "ffmpegThreads"), false);
});

test("a stale stored ffmpegThreads row is stripped from the settings response", async () => {
  const current = JSON.parse(await readFile(stateFile, "utf8"));
  const settings = current.settings.filter((row) => row.key !== "ffmpegThreads");
  settings.push({ key: "ffmpegThreads", value: 8, updatedAt: new Date().toISOString() });
  await writeFile(stateFile, JSON.stringify({ ...current, settings }));

  const freshServer = await startServer(loadRouter());
  try {
    const response = await fetch(`http://127.0.0.1:${freshServer.address().port}/settings`);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal("ffmpegThreads" in body, false);
  } finally {
    await new Promise((resolve) => freshServer.close(resolve));
  }
});

test("the YouTube cookies toggle is stored independently and survives a reload", async () => {
  const saved = await request("PUT", { cookiesEnabled: true });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.cookiesEnabled, true);

  const reloaded = await request("GET");
  assert.equal(reloaded.status, 200);
  assert.equal(reloaded.body.cookiesEnabled, true);
});

test("Google Shell Mode is stored independently, survives a reload and rejects non-boolean values", async () => {
  const defaults = await request("GET");
  assert.equal(defaults.status, 200);
  assert.equal(defaults.body.googleShellMode, false);

  const saved = await request("PUT", { googleShellMode: true });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.googleShellMode, true);

  const reloaded = await request("GET");
  assert.equal(reloaded.status, 200);
  assert.equal(reloaded.body.googleShellMode, true);

  const invalid = await request("PUT", { googleShellMode: "yes" });
  assert.equal(invalid.status, 400);

  const unchanged = await request("GET");
  assert.equal(unchanged.body.googleShellMode, true);
});

test("invalid profile colors return a validation error and leave saved profiles unchanged", async () => {
  const invalid = {
    name: "Bad color",
    bitrate: 24,
    bitrateType: "vbr",
    sampleRate: 11025,
    channels: 1,
    speed: 1,
    audioLanguage: "original",
    color: "purple",
  };
  const response = await request("PUT", { audioProfiles: [invalid] });
  assert.equal(response.status, 400);
  const persisted = JSON.parse(await readFile(stateFile, "utf8"));
  const profilesRow = persisted.settings.find((row) => row.key === "audioProfiles");
  assert.deepEqual(profilesRow.value, [{
    name: "Voice",
    bitrate: 24,
    bitrateType: "vbr",
    sampleRate: 11025,
    channels: 1,
    speed: 1,
    audioLanguage: "original",
    color: "#8b5cf6",
  }]);
});

test("profile edits keep their saved color and deleting a profile removes it", async () => {
  const updated = {
    name: "Voice",
    bitrate: 32,
    bitrateType: "vbr",
    sampleRate: 11025,
    channels: 1,
    speed: 1,
    audioLanguage: "original",
    color: "#8b5cf6",
  };
  const edit = await request("PUT", { audioProfiles: [updated] });
  assert.equal(edit.status, 200);
  assert.deepEqual(edit.body.audioProfiles, [updated]);

  const deletion = await request("PUT", { audioProfiles: [] });
  assert.equal(deletion.status, 200);
  assert.deepEqual(deletion.body.audioProfiles, []);
});

test("TTS title setting is saved independently from audio profiles", async () => {
  // Standalone TTS mode
  const tts = await request("PUT", { ttsTitleMode: "playlist-and-files", ttsVoice: "andrew" });
  assert.equal(tts.status, 200);
  assert.equal(tts.body.ttsTitleMode, "playlist-and-files");
  assert.equal(tts.body.ttsVoice, "andrew");

  // Legacy profile carrying its own ttsTitleMode must not override the standalone one,
  // and ttsTitleMode is stripped from the stored profile.
  const legacyProfile = {
    name: "Legacy",
    bitrate: 24,
    bitrateType: "vbr",
    sampleRate: 11025,
    channels: 1,
    speed: 1,
    audioLanguage: "original",
    color: "#8b5cf6",
    ttsTitleMode: "off",
  };
  const saved = await request("PUT", { audioProfiles: [legacyProfile] });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.ttsTitleMode, "playlist-and-files");
  assert.equal(saved.body.audioProfiles[0].ttsTitleMode, undefined);

  // Also verify a previously persisted profile with legacy ttsTitleMode is cleaned on read.
  const persisted = JSON.parse(await readFile(stateFile, "utf8"));
  const profilesRow = persisted.settings.find((row) => row.key === "audioProfiles");
  profilesRow.value[0].ttsTitleMode = "off";
  await writeFile(stateFile, JSON.stringify(persisted));
  const freshServer = await startServer(loadRouter());
  try {
    const response = await fetch(`http://127.0.0.1:${freshServer.address().port}/settings`);
    const body = await response.json();
    assert.equal(body.ttsTitleMode, "playlist-and-files");
    assert.equal(body.audioProfiles[0].ttsTitleMode, undefined);
  } finally {
    await new Promise((resolve) => freshServer.close(resolve));
  }
});

test("simultaneous playlist slots are separate from items concurrency and persist", async () => {
  const defaults = await request("GET");
  assert.equal(defaults.status, 200);
  assert.equal(defaults.body.playlistQueueConcurrency, 1);
  assert.equal(defaults.body.youtubePlaylistQueueConcurrency, 1);
  assert.equal(defaults.body.playlistConcurrency, 7);
  assert.equal(defaults.body.youtubePlaylistConcurrency, 7);

  const saved = await request("PUT", {
    playlistConcurrency: 5,
    youtubePlaylistConcurrency: 6,
    playlistQueueConcurrency: 2,
    youtubePlaylistQueueConcurrency: 3,
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.playlistConcurrency, 5);
  assert.equal(saved.body.youtubePlaylistConcurrency, 6);
  assert.equal(saved.body.playlistQueueConcurrency, 2);
  assert.equal(saved.body.youtubePlaylistQueueConcurrency, 3);

  const freshServer = await startServer(loadRouter());
  try {
    const response = await fetch(`http://127.0.0.1:${freshServer.address().port}/settings`);
    const body = await response.json();
    assert.equal(body.playlistConcurrency, 5);
    assert.equal(body.youtubePlaylistConcurrency, 6);
    assert.equal(body.playlistQueueConcurrency, 2);
    assert.equal(body.youtubePlaylistQueueConcurrency, 3);
  } finally {
    await new Promise((resolve) => freshServer.close(resolve));
  }

  assert.equal((await request("PUT", { playlistQueueConcurrency: 0 })).status, 400);
  assert.equal((await request("PUT", { playlistQueueConcurrency: 17 })).status, 400);
  assert.equal((await request("PUT", { youtubePlaylistQueueConcurrency: 0 })).status, 400);
  assert.equal((await request("PUT", { youtubePlaylistQueueConcurrency: 17 })).status, 400);
});
