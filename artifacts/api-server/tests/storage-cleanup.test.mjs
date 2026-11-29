import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import express from "express";

const routePath = new URL("../src/routes/storage-cleanup.ts", import.meta.url).pathname;
const bundled = await build({
  entryPoints: [routePath],
  bundle: true,
  write: false,
  platform: "node",
  format: "cjs",
  external: ["express"],
});

function conversion(id, status, extras = {}) {
  return {
    id,
    youtubeUrl: `https://example.invalid/${id}`,
    status,
    createdAt: "2026-01-01T00:00:00.000Z",
    completedAt: null,
    sourceEntries: [],
    failedItems: [],
    bundleSourceIds: null,
    ...extras,
  };
}

async function fixture(t, { conversions = [], archiveUploadJobs = [] } = {}) {
  const root = await mkdtemp(join(tmpdir(), "gmp3-storage-cleanup-"));
  const uploads = join(root, "uploads");
  const cache = join(root, ".cache");
  const nodeCache = join(root, "node_modules", ".cache");
  const data = join(root, "data");
  const statePath = join(data, "app-state.json");
  const previousCwd = process.cwd();
  const previousStatePath = process.env.APP_STATE_FILE;
  await Promise.all([
    mkdir(uploads, { recursive: true }),
    mkdir(cache, { recursive: true }),
    mkdir(nodeCache, { recursive: true }),
    mkdir(data, { recursive: true }),
  ]);
  await writeFile(statePath, JSON.stringify({
    version: 1,
    nextConversionId: 500,
    conversions,
    settings: [],
    archiveUploadJobs,
    conversionGroups: [],
  }));

  process.chdir(root);
  process.env.APP_STATE_FILE = statePath;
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
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/storage-cleanup`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    process.chdir(previousCwd);
    if (previousStatePath === undefined) delete process.env.APP_STATE_FILE;
    else process.env.APP_STATE_FILE = previousStatePath;
    await rm(root, { recursive: true, force: true });
  });
  return { baseUrl, root, uploads, cache, nodeCache, statePath };
}

test("preview and cleanup remove only temporary, zero-size, and known cache files", async (t) => {
  const env = await fixture(t);
  const partial = join(env.uploads, "12_track.part.mp3");
  const empty = join(env.uploads, "13_empty.mp3");
  const completeMp3 = join(env.uploads, "14_complete.mp3");
  const completeZip = join(env.uploads, "15_complete.zip");
  const cacheFile = join(env.cache, "playlist-metadata.json");
  const nodeCacheFile = join(env.nodeCache, "keep-me");
  const outsideFile = join(env.root, "outside.part");
  const symlinkedPartial = join(env.uploads, "16_link.part");
  await Promise.all([
    writeFile(partial, "partial audio"),
    writeFile(empty, ""),
    writeFile(completeMp3, "finished audio"),
    writeFile(completeZip, "finished archive"),
    writeFile(cacheFile, "{}"),
    writeFile(nodeCacheFile, "runtime package cache"),
    writeFile(outsideFile, "outside the allowed upload folder"),
  ]);
  await symlink(outsideFile, symlinkedPartial);

  const previewResponse = await fetch(`${env.baseUrl}/preview`);
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json();
  assert.equal(preview.totalFiles, 3);
  assert.equal(preview.temporary.files, 1);
  assert.equal(preview.empty.files, 1);
  assert.equal(preview.cache.files, 1);
  assert.equal(preview.blockedByActivity, false);
  assert.ok(preview.totalBytes > 0);

  const unconfirmed = await fetch(env.baseUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(unconfirmed.status, 400);

  const response = await fetch(env.baseUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirm: true }),
  });
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.removedFiles, 3);
  assert.equal(result.failedFiles, 0);
  assert.equal(result.removedBytes, preview.totalBytes);
  await Promise.all([
    assert.rejects(readFile(partial)),
    assert.rejects(readFile(empty)),
    assert.rejects(readFile(cacheFile)),
  ]);
  assert.equal(await readFile(completeMp3, "utf8"), "finished audio");
  assert.equal(await readFile(completeZip, "utf8"), "finished archive");
  assert.equal(await readFile(nodeCacheFile, "utf8"), "runtime package cache");
  assert.equal(await readFile(outsideFile, "utf8"), "outside the allowed upload folder");
  assert.equal(await readFile(symlinkedPartial, "utf8"), "outside the allowed upload folder");
  assert.ok(JSON.parse(await readFile(env.statePath, "utf8")));
});

test("active conversions, bundles, and Archive.org uploads block cleanup", async (t) => {
  const now = "2026-01-01T00:00:00.000Z";
  const env = await fixture(t, {
    conversions: [
      conversion(21, "downloading"),
      conversion(22, "zipping", { bundleSourceIds: [23] }),
    ],
    archiveUploadJobs: [{
      id: "active-upload",
      status: "uploading",
      conversionIds: [24],
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      multipartSessions: [],
      results: [],
    }],
  });
  const protectedFiles = [21, 22, 23, 24].map((id) => join(env.uploads, `${id}_active.part`));
  await Promise.all(protectedFiles.map((path) => writeFile(path, "active")));

  const previewResponse = await fetch(`${env.baseUrl}/preview`);
  assert.equal(previewResponse.status, 200);
  const preview = await previewResponse.json();
  assert.equal(preview.blockedByActivity, true);
  assert.equal(preview.activeConversions, 2);
  assert.equal(preview.activeUploads, 1);
  assert.equal(preview.totalFiles, 0);

  const response = await fetch(env.baseUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ confirm: true }),
  });
  assert.equal(response.status, 409);
  for (const path of protectedFiles) assert.equal(await readFile(path, "utf8"), "active");
});
