import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, writeFile, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { runInThisContext } from "node:vm";
import express from "express";
import { build } from "esbuild";

test("HTTP group contract rejects invalid membership and keeps conversions after ungrouping", async () => {
  const directory = await mkdtemp(join(tmpdir(), "conversion-group-api-"));
  const statePath = join(directory, "state.json");
  const previousPath = process.env.APP_STATE_FILE;
  process.env.APP_STATE_FILE = statePath;
  let server;
  try {
    await writeFile(statePath, JSON.stringify({
      version: 1, nextConversionId: 4, settings: [], archiveUploadJobs: [],
      conversions: [1, 2, 3].map(id => ({
        id, status: id === 3 ? "downloading" : "done",
        createdAt: new Date().toISOString(), completedAt: null,
      })),
    }));
    const bundled = await build({
      entryPoints: [new URL("../src/routes/conversion-groups.ts", import.meta.url).pathname],
      bundle: true, write: false, platform: "node", format: "cjs", external: ["express"],
    });
    const module = { exports: {} };
    runInThisContext(`(function(require,module,exports){${bundled.outputFiles[0].text}\n})`)(
      createRequire(import.meta.url), module, module.exports,
    );
    const app = express();
    app.use(express.json());
    app.use("/api", module.exports.default);
    server = app.listen(0, "127.0.0.1");
    await new Promise(resolve => server.once("listening", resolve));
    const base = `http://127.0.0.1:${server.address().port}/api/conversion-groups`;
    const request = async (method, suffix = "", body) => {
      const response = await fetch(base + suffix, {
        method, headers: { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      return { status: response.status, data: await response.json() };
    };
    assert.deepEqual((await request("GET")).data, []);
    const created = await request("POST", "", { name: "Collection", color: "#123456", conversionIds: [1] });
    assert.equal(created.status, 201);
    const id = created.data.id;
    for (const body of [
      { name: "", color: "#123456", conversionIds: [2] },
      { name: "  ", color: "#123456", conversionIds: [2] },
      { name: "X", color: "red", conversionIds: [2] },
      { name: "X", color: "#123456", conversionIds: [3] },
      { name: "X", color: "#123456", conversionIds: [999] },
      { name: "X", color: "#123456", conversionIds: [2.5] },
    ]) assert.equal((await request("POST", "", body)).status, 400);
    assert.equal((await request("PATCH", "/missing", { name: "X" })).status, 404);
    assert.equal((await request("PATCH", `/${id}`, {})).status, 400);
    assert.equal((await request("PATCH", `/${id}`, { removeConversionIds: [1.5] })).status, 400);
    assert.equal((await request("PATCH", `/${id}`, { unexpected: true })).status, 400);
    const updated = await request("PATCH", `/${id}`, {
      name: "Edited", color: "#abcdef", addConversionIds: [2], removeConversionIds: [1],
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.data.name, "Edited");
    assert.equal(updated.data.color, "#abcdef");
    assert.deepEqual(updated.data.conversionIds, [2]);
    assert.deepEqual((await request("GET")).data, [updated.data]);
    assert.deepEqual(await request("DELETE", `/${id}`), { status: 200, data: { ungrouped: 1 } });
    assert.equal((await request("DELETE", `/${id}`)).status, 404);
    const saved = JSON.parse(await readFile(statePath, "utf8"));
    assert.deepEqual(saved.conversions.map(row => row.id), [1, 2, 3]);
    assert.deepEqual(saved.conversionGroups, []);
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    if (previousPath === undefined) delete process.env.APP_STATE_FILE;
    else process.env.APP_STATE_FILE = previousPath;
    await rm(directory, { recursive: true, force: true });
  }
});
