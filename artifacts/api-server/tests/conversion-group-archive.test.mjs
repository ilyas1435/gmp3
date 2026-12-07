import assert from "node:assert/strict";
import { test } from "node:test";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import express from "express";
import { build } from "esbuild";

const routePath = new URL("../src/routes/conversion-groups.ts", import.meta.url).pathname;
const bundled = await build({
  entryPoints: [routePath],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  external: ["express"],
});

async function fixture(t, {
  freeBytes,
  createZip,
  verifyZip,
  googleShellMode = false,
  temporarySecondSource = false,
} = {}) {
  const directory = await mkdtemp(join(tmpdir(), "gmp3-group-archive-"));
  const uploadsDirectory = join(directory, "uploads");
  const temporaryUploadsDirectory = join(directory, "tmp-uploads");
  const statePath = join(directory, "state.json");
  const previousCwd = process.cwd();
  const previousStatePath = process.env.APP_STATE_FILE;
  await Promise.all([
    mkdir(uploadsDirectory, { recursive: true }),
    mkdir(temporaryUploadsDirectory, { recursive: true }),
  ]);
  const createdAt = new Date("2026-01-01T00:00:00.000Z").toISOString();
  const firstPath = join(uploadsDirectory, "1_first.mp3");
  const secondPath = join(
    temporarySecondSource ? temporaryUploadsDirectory : uploadsDirectory,
    "2_second.mp3",
  );
  await Promise.all([
    writeFile(firstPath, Buffer.from("first audio fixture")),
    writeFile(secondPath, Buffer.from("second audio fixture")),
  ]);
  const conversions = [
    {
      id: 1,
      title: "First song",
      outputPath: firstPath,
      storageMode: "persistent",
    },
    {
      id: 2,
      title: "Second song",
      outputPath: secondPath,
      storageMode: temporarySecondSource ? "temporary" : "persistent",
    },
  ].map((row) => ({
    ...row,
    youtubeUrl: `https://example.invalid/${row.id}`,
    sourceUrls: null,
    sourceEntries: [],
    failedItems: [],
    retryOfConversionId: null,
    retryOfItemIndex: null,
    bundleSourceIds: null,
    status: "done",
    statusLabel: null,
    progress: 100,
    bitrate: 24,
    bitrateType: "vbr",
    sampleRate: 11025,
    channels: 1,
    speed: 1,
    downloadServer: "best",
    audioLanguage: "original",
    selectedItems: null,
    playlistQueueHint: false,
    completedItems: null,
    isPlaylist: false,
    itemCount: 1,
    zipPath: null,
    fileSizeBytes: 20,
    createdAt,
    completedAt: createdAt,
    error: null,
  }));
  const group = {
    id: "summer-set",
    name: "Summer Set",
    color: "#6d5df5",
    conversionIds: [1, 2],
    createdAt,
    updatedAt: createdAt,
  };
  await writeFile(statePath, JSON.stringify({
    version: 1,
    nextConversionId: 3,
    conversions,
    settings: googleShellMode
      ? [{ key: "googleShellMode", value: true, updatedAt: createdAt }]
      : [],
    archiveUploadJobs: [],
    conversionGroups: [group],
  }));

  process.chdir(directory);
  process.env.APP_STATE_FILE = statePath;
  const module = { exports: {} };
  new Function("require", "module", "exports", bundled.outputFiles[0].text)(
    createRequire(import.meta.url), module, module.exports,
  );
  const app = express();
  app.use(express.json());
  const router = module.exports.createConversionGroupsRouter(undefined, {
    uploadsDirectory,
    temporaryUploadsDirectory,
    ...(freeBytes === undefined ? {} : { getAvailableBytes: () => freeBytes }),
    ...(createZip ? { createZip } : {}),
    ...(verifyZip ? { verifyZip } : {}),
  });
  app.use("/api", router);
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/conversion-groups`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    process.chdir(previousCwd);
    if (previousStatePath === undefined) delete process.env.APP_STATE_FILE;
    else process.env.APP_STATE_FILE = previousStatePath;
    await rm(directory, { recursive: true, force: true });
  });

  return {
    baseUrl,
    uploadsDirectory,
    temporaryUploadsDirectory,
    statePath,
    firstPath,
    secondPath,
  };
}

async function readUntil(statePath, predicate) {
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    const state = JSON.parse(await readFile(statePath, "utf8"));
    if (predicate(state)) return state;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("Timed out waiting for the group ZIP job to finish.");
}

test("a verified group ZIP replaces source records and removes their files", async (t) => {
  const env = await fixture(t);
  const response = await fetch(`${env.baseUrl}/summer-set/archive`, { method: "POST" });
  assert.equal(response.status, 202);
  const started = await response.json();
  assert.equal(started.archivedCount, 2);
  assert.equal(started.conversion.status, "zipping");
  assert.deepEqual(started.conversion.bundleSourceIds, [1, 2]);

  const state = await readUntil(env.statePath, (value) =>
    value.conversions.some((conversion) =>
      conversion.id === started.conversion.id && ["done", "error"].includes(conversion.status)));
  const archive = state.conversions.find((conversion) => conversion.id === started.conversion.id);
  assert.equal(archive.status, "done");
  assert.equal(archive.title, "Summer Set");
  assert.deepEqual(archive.bundleSourceIds, null);
  assert.equal(state.conversions.length, 1);
  assert.deepEqual(state.conversionGroups[0].conversionIds, [archive.id]);
  assert.equal(state.conversionGroups[0].name, "Summer Set");
  assert.ok(archive.zipPath.endsWith("_Summer_Set.zip"));
  execFileSync("unzip", ["-tq", archive.zipPath], { stdio: "ignore" });
  assert.deepEqual(
    execFileSync("unzip", ["-Z1", archive.zipPath], { encoding: "utf8" }).trim().split("\n").sort(),
    ["First_song.mp3", "Second_song.mp3"],
  );
  await assert.rejects(readFile(env.firstPath));
  await assert.rejects(readFile(env.secondPath));
});

test("Google Shell Mode archives persistent and temporary sources into /tmp", async (t) => {
  const env = await fixture(t, { googleShellMode: true, temporarySecondSource: true });
  const response = await fetch(`${env.baseUrl}/summer-set/archive`, { method: "POST" });
  assert.equal(response.status, 202);
  const started = await response.json();
  assert.equal(started.conversion.storageMode, "temporary");

  const state = await readUntil(env.statePath, (value) =>
    value.conversions.some((conversion) =>
      conversion.id === started.conversion.id && ["done", "error"].includes(conversion.status)));
  const archive = state.conversions.find((conversion) => conversion.id === started.conversion.id);
  assert.equal(archive.status, "done");
  assert.equal(archive.storageMode, "temporary");
  assert.equal(archive.zipPath, join(env.temporaryUploadsDirectory, `${archive.id}_Summer_Set.zip`));
  execFileSync("unzip", ["-tq", archive.zipPath], { stdio: "ignore" });
  assert.deepEqual(
    execFileSync("unzip", ["-Z1", archive.zipPath], { encoding: "utf8" }).trim().split("\n").sort(),
    ["First_song.mp3", "Second_song.mp3"],
  );
  await assert.rejects(readFile(env.firstPath));
  await assert.rejects(readFile(env.secondPath));
});

test("a ZIP writer failure keeps all original files, records, and group membership", async (t) => {
  const env = await fixture(t, {
    createZip: async () => { throw new Error("simulated archive failure"); },
  });
  const response = await fetch(`${env.baseUrl}/summer-set/archive`, { method: "POST" });
  assert.equal(response.status, 202);
  const { conversion } = await response.json();
  const state = await readUntil(env.statePath, (value) =>
    value.conversions.some((row) => row.id === conversion.id && row.status === "error"));

  assert.deepEqual(state.conversionGroups[0].conversionIds, [1, 2]);
  assert.deepEqual(state.conversions.filter((row) => row.id < 3).map((row) => row.id), [1, 2]);
  assert.equal(state.conversions.find((row) => row.id === conversion.id).error, "simulated archive failure");
  assert.equal(await readFile(env.firstPath, "utf8"), "first audio fixture");
  assert.equal(await readFile(env.secondPath, "utf8"), "second audio fixture");
});

test("insufficient space is reported before a job starts or any original changes", async (t) => {
  const env = await fixture(t, { freeBytes: 0 });
  const response = await fetch(`${env.baseUrl}/summer-set/archive`, { method: "POST" });
  assert.equal(response.status, 507);
  const body = await response.json();
  assert.match(body.error, /not enough free space/i);
  assert.ok(body.requiredBytes > body.availableBytes);

  const state = JSON.parse(await readFile(env.statePath, "utf8"));
  assert.deepEqual(state.conversionGroups[0].conversionIds, [1, 2]);
  assert.deepEqual(state.conversions.map((row) => row.id), [1, 2]);
  assert.equal(await readFile(env.firstPath, "utf8"), "first audio fixture");
  assert.equal(await readFile(env.secondPath, "utf8"), "second audio fixture");
});

test("an invalid archive is discarded and source data remains intact", async (t) => {
  const env = await fixture(t, {
    createZip: async (zipPath) => writeFile(zipPath, "not a ZIP"),
    verifyZip: () => false,
  });
  const response = await fetch(`${env.baseUrl}/summer-set/archive`, { method: "POST" });
  assert.equal(response.status, 202);
  const { conversion } = await response.json();
  const state = await readUntil(env.statePath, (value) =>
    value.conversions.some((row) => row.id === conversion.id && row.status === "error"));

  assert.deepEqual(state.conversionGroups[0].conversionIds, [1, 2]);
  assert.deepEqual(state.conversions.filter((row) => row.id < 3).map((row) => row.id), [1, 2]);
  assert.equal(await readFile(env.firstPath, "utf8"), "first audio fixture");
  assert.equal(await readFile(env.secondPath, "utf8"), "second audio fixture");
  await assert.rejects(readFile(join(env.uploadsDirectory, `${conversion.id}_Summer_Set.zip`)));
});
