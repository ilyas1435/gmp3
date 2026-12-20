import assert from "node:assert/strict";
import { after, test } from "node:test";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import express from "express";
import { build } from "esbuild";

const temp = await mkdtemp(join(tmpdir(), "mp3-monitoring-enabled-"));
const stateFile = join(temp, "state.json");
const previousStateFile = process.env.APP_STATE_FILE;
process.env.APP_STATE_FILE = stateFile;
// monitoringEnabled: true → monitoring is enabled.
await writeFile(stateFile, JSON.stringify({
  version: 1,
  nextConversionId: 1,
  conversions: [],
  settings: [{ key: "monitoringEnabled", value: true, updatedAt: new Date().toISOString() }],
  archiveUploadJobs: [],
}));

const compiled = await build({
  stdin: {
    contents: `
      export { default as router } from "./src/routes/monitoring";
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
    name: "stub-conversions-side-effects",
    setup(builder) {
      builder.onResolve({ filter: /.*/ }, (args) => {
        if (args.path !== "./conversions" && args.path !== "../lib/logger") return;
        return { path: args.path, namespace: "monitoring-enabled-test-stub" };
      });
      builder.onLoad({ filter: /.*/, namespace: "monitoring-enabled-test-stub" }, (args) => ({
        contents: args.path === "./conversions"
          ? `export const activeJobs = new Map(); export const getActiveJobTitle = async () => null;`
          : "export const logger = { error: () => {}, warn: () => {} };",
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
  app.use("/api", router);
  app.use((error, _req, res, _next) => res.status(500).json({ error: error.message }));
  const server = app.listen(0, "127.0.0.1");
  return new Promise((resolve) => server.once("listening", () => resolve(server)));
}

const server = await startServer(loadRouter());
const base = `http://127.0.0.1:${server.address().port}/api/monitoring`;
async function request(path, init = {}) {
  const response = await fetch(`${base}${path}`, init);
  return { status: response.status, body: await response.json().catch(() => ({})) };
}

test("GET /monitoring/system returns system stats when monitoring is enabled", async () => {
  const { status, body } = await request("/system");
  assert.strictEqual(status, 200);
  assert.ok(typeof body.cpuCount === "number" && body.cpuCount >= 1);
  assert.ok(typeof body.cpuModel === "string");
  assert.ok(typeof body.totalMemoryMB === "number");
  assert.ok(typeof body.freeMemoryMB === "number");
  assert.ok(typeof body.platform === "string");
  assert.ok(typeof body.arch === "string");
  assert.ok(typeof body.node === "string");
  assert.ok(typeof body.memoryUsagePercent === "number");
  assert.ok(Array.isArray(body.loadAverage));
  assert.ok(body.network && typeof body.network.rxTotalBytes === "number");
  assert.ok(body.app && typeof body.app.pid === "number" && typeof body.app.threads === "number");
});

test("GET /monitoring/processes returns empty array when monitoring enabled and no processes", async () => {
  const { status, body } = await request("/processes");
  assert.strictEqual(status, 200);
  assert.ok(Array.isArray(body.processes));
  assert.strictEqual(body.processes.length, 0);
  assert.strictEqual(body.summary.processCount, 0);
  assert.strictEqual(body.summary.threadCount, 0);
});

test("GET /monitoring/overview returns aggregate data when monitoring enabled", async () => {
  const { status, body } = await request("/overview");
  assert.strictEqual(status, 200);
  assert.ok(body.system);
  assert.ok(body.system.network && body.system.app);
  assert.ok(Array.isArray(body.downloads));
  assert.ok(Array.isArray(body.recentErrors));
  assert.ok(Array.isArray(body.archiveJobs));
  assert.strictEqual(body.monitoringEnabled, true);
});

after(async () => {
  server.close();
  await rm(temp, { recursive: true, force: true });
  if (previousStateFile !== undefined) process.env.APP_STATE_FILE = previousStateFile;
  else delete process.env.APP_STATE_FILE;
});
