import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, readFile, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import express from "express";
import { build } from "esbuild";

const temp = await mkdtemp(join(tmpdir(), "mp3-history-groups-"));
const stateFile = join(temp, "state.json");
const audioFile = join(temp, "keep.mp3");
const previousStateFile = process.env.APP_STATE_FILE;
process.env.APP_STATE_FILE = stateFile;
await writeFile(audioFile, "test audio");
const createdAt = new Date().toISOString();
const rows = [1, 2, 3, 4].map((id) => ({
  id, status: id < 3 ? "done" : id === 3 ? "error" : "downloading",
  title: `Fixture ${id}`, youtubeUrl: "https://example.invalid/fixture",
  outputPath: audioFile, zipPath: null, createdAt, completedAt: id < 3 ? createdAt : null,
}));
await writeFile(stateFile, JSON.stringify({
  version: 1, nextConversionId: 5, conversions: rows, settings: [], archiveUploadJobs: [],
}));
const compiled = await build({
  stdin: {
    contents: `
      export { historyGroups } from "./src/lib/history-groups";
      export { jsonState, conversionsTable, eq } from "./src/lib/state-store";
      export { default as router } from "./src/routes/conversion-groups";
    `,
    resolveDir: resolve(import.meta.dirname, ".."),
    loader: "ts",
  },
  bundle: true, platform: "node", format: "cjs", write: false,
  external: ["express"],
});
function loadFreshModule() {
  const module = { exports: {} };
  new Function("require", "module", "exports", compiled.outputFiles[0].text)(
    createRequire(import.meta.url), module, module.exports,
  );
  return module.exports;
}
const { historyGroups: groups, jsonState, conversionsTable, eq, router } = loadFreshModule();
const app = express();
app.use(express.json());
app.use("/api", router);
app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
const server = app.listen(0, "127.0.0.1");
await new Promise((resolve) => server.once("listening", resolve));
const base = `http://127.0.0.1:${server.address().port}/api/conversion-groups`;
async function request(path = "", method = "GET", body) {
  const response = await fetch(base + path, {
    method, headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}
after(async () => {
  await new Promise((resolve) => server.close(resolve));
  if (previousStateFile === undefined) delete process.env.APP_STATE_FILE;
  else process.env.APP_STATE_FILE = previousStateFile;
  await rm(temp, { recursive: true, force: true });
});

test("history groups preserve data and use the shared atomic JSON store", async (t) => {
  let first;
  let second;
  await t.test("old state without groups is readable and unchanged", async () => {
    assert.deepEqual((await request()).body, []);
    assert.equal((await jsonState.select().from(conversionsTable)).length, 4);
  });
  await t.test("create persists a trimmed name, color and deduplicated completed membership", async () => {
    const result = await request("", "POST", { name: "  My audio  ", color: "#7c3aed", conversionIds: [1, 1] });
    assert.equal(result.status, 201);
    first = result.body;
    assert.equal(first.name, "My audio");
    assert.deepEqual(first.conversionIds, [1]);
    assert.deepEqual(JSON.parse(await readFile(stateFile, "utf8")).conversionGroups[0], first);
  });
  await t.test("invalid names/colors and active/failed/missing IDs cannot change groups", async () => {
    const before = await groups.list();
    for (const input of [
      { name: " ", color: "#ffffff", conversionIds: [2] },
      { name: "Bad", color: "red;display:none", conversionIds: [2] },
      { name: "Bad", color: "#ffffff", conversionIds: [1, 4] },
      { name: "Bad", color: "#ffffff", conversionIds: [3] },
      { name: "Bad", color: "#ffffff", conversionIds: [999] },
      { name: "Bad", color: "#ffffff", conversionIds: [] },
    ]) assert.equal((await request("", "POST", input)).status, 400);
    assert.deepEqual(await groups.list(), before);
  });
  await t.test("moving a member never duplicates it across groups", async () => {
    second = (await request("", "POST", { name: "Second", color: "#2563eb", conversionIds: [2] })).body;
    const result = await request(`/${second.id}`, "PATCH", { addConversionIds: [1] });
    assert.equal(result.status, 200);
    assert.deepEqual(result.body.conversionIds, [2, 1]);
    assert.deepEqual((await groups.list()).find((group) => group.id === first.id).conversionIds, []);
  });
  await t.test("rename/recolor/remove membership preserves all audio and history", async () => {
    const result = await request(`/${second.id}`, "PATCH", { name: "Renamed", color: "#059669", removeConversionIds: [1] });
    assert.equal(result.body.name, "Renamed");
    assert.equal(result.body.color, "#059669");
    assert.deepEqual(result.body.conversionIds, [2]);
    assert.equal((await jsonState.select().from(conversionsTable)).length, 4);
    assert.equal(await readFile(audioFile, "utf8"), "test audio");
  });
  await t.test("invalid updates and missing groups return errors without altering history", async () => {
    assert.equal((await request(`/${second.id}`, "PATCH", {})).status, 400);
    assert.equal((await request(`/${second.id}`, "PATCH", { addConversionIds: [1], removeConversionIds: [1] })).status, 400);
    assert.equal((await request("/missing", "PATCH", { name: "New" })).status, 404);
    assert.equal((await request("/missing", "DELETE")).status, 404);
  });
  await t.test("concurrent membership changes and audio progress updates do not overwrite each other", async () => {
    await Promise.all([
      groups.update(first.id, { addConversionIds: [1] }),
      groups.update(first.id, { addConversionIds: [2] }),
      jsonState.update(conversionsTable).set({ progress: 47 }).where(eq(conversionsTable.id, 4)),
    ]);
    assert.deepEqual(new Set((await groups.list()).find((group) => group.id === first.id).conversionIds), new Set([1, 2]));
    assert.equal((await jsonState.select().from(conversionsTable)).find((row) => row.id === 4).progress, 47);
  });
  await t.test("a fresh process-equivalent store reads persisted groups and memberships", async () => {
    assert.deepEqual(await loadFreshModule().historyGroups.list(), await groups.list());
  });
  await t.test("a grouped conversion being resumed remains visible as processing, not a grouped history row", async () => {
    await jsonState.update(conversionsTable).set({ status: "downloading" }).where(eq(conversionsTable.id, 1));
    assert.deepEqual((await groups.list()).find((group) => group.id === first.id).conversionIds, [2]);
    await jsonState.update(conversionsTable).set({ status: "done" }).where(eq(conversionsTable.id, 1));
    assert.deepEqual((await groups.list()).find((group) => group.id === first.id).conversionIds, [1, 2]);
  });
  await t.test("deleting a record removes dangling membership without removing other members", async () => {
    await jsonState.delete(conversionsTable).where(eq(conversionsTable.id, 2));
    assert.deepEqual((await groups.list()).find((group) => group.id === first.id).conversionIds, [1]);
  });
  await t.test("ungroup removes only the group, never its remaining conversion or audio", async () => {
    const before = await jsonState.select().from(conversionsTable);
    const result = await request(`/${first.id}`, "DELETE");
    assert.equal(result.status, 200);
    assert.equal(result.body.ungrouped, 1);
    assert.deepEqual(await jsonState.select().from(conversionsTable), before);
    assert.equal(await readFile(audioFile, "utf8"), "test audio");
    assert.ok(!(await groups.list()).some((group) => group.id === first.id));
  });
});
