import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import express from "express";
import { build } from "esbuild";

const temp = await mkdtemp(join(tmpdir(), "mp3-group-content-delete-"));
const previousCwd = process.cwd();
const previousStateFile = process.env.APP_STATE_FILE;
const uploadsDirectory = join(temp, "uploads");
const stateFile = join(temp, "state.json");
const timestamp = new Date().toISOString();
await mkdir(uploadsDirectory, { recursive: true });
await mkdir(join(temp, "outside"), { recursive: true });
process.chdir(temp);
process.env.APP_STATE_FILE = stateFile;

const file1 = join(uploadsDirectory, "1_song.mp3");
const file2 = join(uploadsDirectory, "2_playlist.zip");
const file3 = join(uploadsDirectory, "3_unrelated.mp3");
const file4 = join(uploadsDirectory, "4_partial.mp3");
const outsideFile = join(temp, "outside", "5_external.mp3");
await Promise.all([
  writeFile(file1, "audio 1"),
  writeFile(file2, "zip 2"),
  writeFile(file3, "unrelated audio"),
  writeFile(file4, "audio 4"),
  writeFile(outsideFile, "preserve external file"),
]);

const conversions = [
  [1, file1, null, "done"],
  [2, null, file2, "done"],
  [3, file3, null, "done"],
  [4, file4, null, "done"],
  [5, outsideFile, null, "done"],
  [6, null, null, "downloading"],
].map(([id, outputPath, zipPath, status]) => ({
  id, status, title: `Fixture ${id}`, youtubeUrl: `https://example.invalid/${id}`,
  outputPath, zipPath, createdAt: timestamp, completedAt: status === "done" ? timestamp : null,
}));
const group = (id, conversionIds) => ({
  id, name: `Group ${id}`, color: "#6d5df5", conversionIds,
  createdAt: timestamp, updatedAt: timestamp,
});
await writeFile(stateFile, JSON.stringify({
  version: 1,
  nextConversionId: 7,
  conversions,
  settings: [],
  archiveUploadJobs: [],
  conversionGroups: [
    group("successful", [1, 2]),
    group("partial", [4, 5]),
    group("empty", []),
    group("stale", [999]),
    group("active", [6]),
  ],
}));

const compiled = await build({
  stdin: {
    contents: `
      export { default as router } from "./src/routes/conversion-groups";
      export { jsonState, conversionsTable } from "./src/lib/state-store";
      export { historyGroups } from "./src/lib/history-groups";
    `,
    resolveDir: resolve(import.meta.dirname, ".."),
    loader: "ts",
  },
  bundle: true, platform: "node", format: "cjs", write: false,
  external: ["express"],
});
const module = { exports: {} };
new Function("require", "module", "exports", compiled.outputFiles[0].text)(
  createRequire(import.meta.url), module, module.exports,
);
const { router } = module.exports;

const app = express();
app.use(express.json());
app.use("/api", router);
app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${server.address().port}/api/conversion-groups`;

async function deleteContents(id) {
  const response = await fetch(`${base}/${id}/contents`, { method: "DELETE" });
  return { status: response.status, body: await response.json() };
}

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  process.chdir(previousCwd);
  if (previousStateFile === undefined) delete process.env.APP_STATE_FILE;
  else process.env.APP_STATE_FILE = previousStateFile;
  await rm(temp, { recursive: true, force: true });
});

test("permanent group deletion removes only its files and conversion records", async () => {
  const result = await deleteContents("successful");
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.deletedIds, [1, 2]);
  assert.equal(result.body.deletedRecords, 2);
  assert.equal(result.body.groupDeleted, true);
  assert.equal(result.body.remaining, 0);
  assert.deepEqual(result.body.failed, []);
  await assert.rejects(readFile(file1));
  await assert.rejects(readFile(file2));
  assert.equal(await readFile(file3, "utf8"), "unrelated audio");
  const rows = await module.exports.jsonState.select().from(module.exports.conversionsTable);
  assert.deepEqual(rows.map((row) => row.id).sort(), [3, 4, 5, 6]);
});

test("partial file deletion keeps failed records and the group, but reports successes", async () => {
  const result = await deleteContents("partial");
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.deletedIds, [4]);
  assert.equal(result.body.deletedRecords, 1);
  assert.equal(result.body.groupDeleted, false);
  assert.equal(result.body.remaining, 1);
  assert.deepEqual(result.body.failed.map(({ id }) => id), [5]);
  assert.match(result.body.failed[0].error, /outside.*uploads/i);
  await assert.rejects(readFile(file4));
  assert.equal(await readFile(outsideFile, "utf8"), "preserve external file");
  const groups = await module.exports.historyGroups.list();
  assert.deepEqual(groups.find(({ id }) => id === "partial").conversionIds, [5]);
});

test("empty and stale groups can be removed without deleting unrelated files", async () => {
  const empty = await deleteContents("empty");
  assert.deepEqual(empty.body.deletedIds, []);
  assert.equal(empty.body.groupDeleted, true);
  const stale = await deleteContents("stale");
  assert.deepEqual(stale.body.deletedIds, []);
  assert.equal(stale.body.deletedRecords, 0);
  assert.equal(stale.body.groupDeleted, true);
  assert.equal(await readFile(file3, "utf8"), "unrelated audio");
});

test("active conversions are kept and reported as incomplete", async () => {
  const result = await deleteContents("active");
  assert.equal(result.body.deletedRecords, 0);
  assert.equal(result.body.groupDeleted, false);
  assert.deepEqual(result.body.failed.map(({ id }) => id), [6]);
  const rows = await module.exports.jsonState.select().from(module.exports.conversionsTable);
  assert.equal(rows.find((row) => row.id === 6)?.status, "downloading");
});

test("a missing group returns not found without changing files or records", async () => {
  const result = await deleteContents("missing");
  assert.equal(result.status, 404);
  assert.equal(await readFile(file3, "utf8"), "unrelated audio");
  const rows = await module.exports.jsonState.select().from(module.exports.conversionsTable);
  assert.ok(rows.some((row) => row.id === 3));
});
