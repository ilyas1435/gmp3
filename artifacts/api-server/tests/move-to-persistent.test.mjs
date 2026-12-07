import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { createRequire } from "node:module";
import express from "express";

const routePath = new URL("../src/routes/conversions.ts", import.meta.url).pathname;
const bundled = await build({
  entryPoints: [routePath],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  external: ["express"],
});

const createdAt = "2026-01-01T00:00:00.000Z";

function conversion(id, extras = {}) {
  return {
    id,
    youtubeUrl: `https://example.invalid/${id}`,
    sourceUrls: null,
    sourceEntries: [],
    failedItems: [],
    retryOfConversionId: null,
    retryOfItemIndex: null,
    bundleSourceIds: null,
    title: `Job ${id}`,
    status: "done",
    statusLabel: "Done",
    progress: 100,
    bitrate: 128,
    bitrateType: "abr",
    sampleRate: 44100,
    channels: 2,
    speed: 1,
    downloadServer: "auto",
    audioLanguage: "original",
    selectedItems: null,
    completedItems: null,
    playlistQueueHint: false,
    isPlaylist: false,
    itemCount: null,
    outputPath: null,
    zipPath: null,
    storageMode: "temporary",
    fileSizeBytes: null,
    createdAt,
    completedAt: createdAt,
    error: null,
    ...extras,
  };
}

async function fixture(t, conversions) {
  const root = await mkdtemp(join(tmpdir(), "gmp3-move-persistent-"));
  const persistent = join(root, "uploads");
  const temporary = join(root, "tmp-uploads");
  const data = join(root, "data");
  const statePath = join(data, "app-state.json");
  await Promise.all([
    mkdir(persistent, { recursive: true }),
    mkdir(temporary, { recursive: true }),
    mkdir(data, { recursive: true }),
  ]);
  const resolvedConversions = JSON.parse(
    JSON.stringify(conversions)
      .replaceAll("@TEMP@", temporary)
      .replaceAll("@PERSISTENT@", persistent),
  );
  await writeFile(statePath, JSON.stringify({
    version: 1,
    nextConversionId: 1000,
    conversions: resolvedConversions,
    settings: [],
    archiveUploadJobs: [],
    conversionGroups: [],
  }));

  const previousCwd = process.cwd();
  const previousStatePath = process.env.APP_STATE_FILE;
  const previousTempDir = process.env.GMP3_TEMP_UPLOADS_DIR;
  process.chdir(root);
  process.env.APP_STATE_FILE = statePath;
  process.env.GMP3_TEMP_UPLOADS_DIR = temporary;

  const module = { exports: {} };
  new Function("require", "module", "exports", bundled.outputFiles[0].text)(
    createRequire(import.meta.url), module, module.exports,
  );
  const app = express();
  app.use(express.json());
  app.use("/api", module.exports.default);
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    process.chdir(previousCwd);
    if (previousStatePath === undefined) delete process.env.APP_STATE_FILE;
    else process.env.APP_STATE_FILE = previousStatePath;
    if (previousTempDir === undefined) delete process.env.GMP3_TEMP_UPLOADS_DIR;
    else process.env.GMP3_TEMP_UPLOADS_DIR = previousTempDir;
    await rm(root, { recursive: true, force: true });
  });

  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/api/conversions`,
    persistent,
    temporary,
    statePath,
  };
}

async function move(baseUrl, id) {
  const response = await fetch(`${baseUrl}/${id}/move-to-persistent`, { method: "POST" });
  return { status: response.status, body: await response.json() };
}

test("moving a single temporary file copies it to persistent storage and removes leftovers", async (t) => {
  const env = await fixture(t, [
    conversion(501, { outputPath: "@TEMP@/501_Song.mp3" }),
  ]);
  await writeFile(join(env.temporary, "501_Song.mp3"), "finished audio");
  await writeFile(join(env.temporary, "501_raw.part.mp3"), "partial audio");

  const result = await move(env.baseUrl, 501);
  assert.equal(result.status, 200);
  assert.equal(result.body.conversion.storageMode, "persistent");
  assert.equal(basename(result.body.conversion.outputPath), "501_Song.mp3");

  assert.equal(await readFile(join(env.persistent, "501_Song.mp3"), "utf8"), "finished audio");
  assert.equal(existsSync(join(env.temporary, "501_Song.mp3")), false);
  assert.equal(existsSync(join(env.temporary, "501_raw.part.mp3")), false);

  const persisted = JSON.parse(await readFile(env.statePath, "utf8"));
  const row = persisted.conversions.find((item) => item.id === 501);
  assert.equal(row.storageMode, "persistent");
  assert.equal(row.outputPath, join(env.persistent, "501_Song.mp3"));
});

test("moving a retried playlist track moves the whole playlist and its ZIP", async (t) => {
  const env = await fixture(t, [
    conversion(502, {
      isPlaylist: true,
      itemCount: 2,
      zipPath: "@TEMP@/502_My_Playlist.zip",
    }),
    conversion(503, {
      retryOfConversionId: 502,
      retryOfItemIndex: 0,
      outputPath: "@TEMP@/502_001_Alpha.mp3",
    }),
  ]);
  await writeFile(join(env.temporary, "502_001_Alpha.mp3"), "alpha");
  await writeFile(join(env.temporary, "502_002_Beta.mp3"), "beta");
  await writeFile(join(env.temporary, "502_My_Playlist.zip"), "playlist zip");
  await mkdir(join(env.temporary, "502_extracted"), { recursive: true });
  await writeFile(join(env.temporary, "502_extracted", "source.wav"), "wave");

  const result = await move(env.baseUrl, 503);
  assert.equal(result.status, 200);
  assert.equal(result.body.conversion.id, 503);
  assert.equal(result.body.conversion.storageMode, "persistent");
  assert.equal(basename(result.body.conversion.outputPath), "502_001_Alpha.mp3");

  for (const name of ["502_001_Alpha.mp3", "502_002_Beta.mp3", "502_My_Playlist.zip"]) {
    assert.equal(await readFile(join(env.persistent, name), "utf8"), {
      "502_001_Alpha.mp3": "alpha",
      "502_002_Beta.mp3": "beta",
      "502_My_Playlist.zip": "playlist zip",
    }[name]);
    assert.equal(existsSync(join(env.temporary, name)), false);
  }
  assert.equal(existsSync(join(env.temporary, "502_extracted")), false);

  const persisted = JSON.parse(await readFile(env.statePath, "utf8"));
  const parent = persisted.conversions.find((item) => item.id === 502);
  const child = persisted.conversions.find((item) => item.id === 503);
  assert.equal(parent.storageMode, "persistent");
  assert.equal(parent.zipPath, join(env.persistent, "502_My_Playlist.zip"));
  assert.equal(child.storageMode, "persistent");
  assert.equal(child.outputPath, join(env.persistent, "502_001_Alpha.mp3"));

  const again = await move(env.baseUrl, 502);
  assert.equal(again.status, 400);
});

test("only completed temporary conversions can be moved", async (t) => {
  const env = await fixture(t, [
    conversion(504, { status: "downloading", outputPath: "@TEMP@/504_x.mp3" }),
    conversion(505, {
      storageMode: "persistent",
      outputPath: "@PERSISTENT@/505_x.mp3",
    }),
    conversion(506, { outputPath: "@TEMP@/506_missing.mp3" }),
  ]);
  await writeFile(join(env.temporary, "504_x.mp3"), "still downloading");
  await writeFile(join(env.persistent, "505_x.mp3"), "persistent");

  assert.equal((await move(env.baseUrl, 504)).status, 409);
  assert.equal((await move(env.baseUrl, 505)).status, 400);
  assert.equal((await move(env.baseUrl, 506)).status, 404);
  assert.equal((await move(env.baseUrl, 999)).status, 404);
});
