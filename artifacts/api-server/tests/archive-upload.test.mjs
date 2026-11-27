import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { runInThisContext } from "node:vm";
import express from "express";
import { build } from "esbuild";

test("Archive.org uploads stay terminal after cancellation or restart and cannot be retried", async () => {
  const directory = await mkdtemp(join(tmpdir(), "archive-upload-api-"));
  const statePath = join(directory, "state.json");
  const previousPath = process.env.APP_STATE_FILE;
  const previousNodeEnv = process.env.NODE_ENV;
  const previousCwd = process.cwd();
  const now = new Date().toISOString();
  const makeJob = (id, status, attempts) => ({
    id,
    status,
    conversionIds: [1],
    total: 1,
    completed: 0,
    failed: status === "error" ? 1 : 0,
    attempts,
    currentFileId: status === "uploading" ? 1 : null,
    currentFileFraction: 0.25,
    multipartSessions: [],
    results: status === "error" ? [{ id: 1, title: "Track", url: "", error: "Network error" }] : [],
    iaPageUrl: "https://archive.org/details/test-item",
    identifier: "test-item",
    error: status === "error" ? "Network error" : null,
    createdAt: now,
    updatedAt: now,
    completedAt: status === "uploading" ? null : now,
  });

  try {
    process.env.APP_STATE_FILE = statePath;
    process.env.NODE_ENV = "production";
    process.chdir(directory);
    await writeFile(statePath, JSON.stringify({
      version: 1,
      nextConversionId: 1,
      conversions: [],
      settings: [],
      archiveUploadJobs: [
        makeJob("active-job", "uploading", 1),
        makeJob("limited-job", "error", 3),
        makeJob("interrupted-job", "uploading", 1),
      ],
    }));

    const bundled = await build({
      entryPoints: [new URL("../src/routes/archive.ts", import.meta.url).pathname],
      bundle: true,
      write: false,
      platform: "node",
      format: "cjs",
      external: ["express"],
    });
    const module = { exports: {} };
    runInThisContext(`(function(require,module,exports){${bundled.outputFiles[0].text}\n})`)(
      createRequire(import.meta.url),
      module,
      module.exports,
    );

    const app = express();
    app.use(express.json());
    app.use("/api", module.exports.default);
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));

    try {
      const base = `http://127.0.0.1:${server.address().port}/api/archive`;
      const cancelled = await fetch(`${base}/cancel/active-job`, { method: "POST" });
      assert.equal(cancelled.status, 200);
      assert.deepEqual(await cancelled.json(), {
        cancelled: true,
        status: "cancelled",
        attemptsRemaining: 2,
      });

      const status = await fetch(`${base}/status/active-job`);
      const savedStatus = await status.json();
      assert.equal(savedStatus.status, "cancelled");
      assert.equal(savedStatus.completed, 0);

      const duplicateCancel = await fetch(`${base}/cancel/active-job`, { method: "POST" });
      assert.equal(duplicateCancel.status, 409);

      const retry = await fetch(`${base}/retry/limited-job`, { method: "POST" });
      assert.equal(retry.status, 404);

      await module.exports.finalizeInterruptedArchiveUploadJobs();

      const savedState = JSON.parse(await readFile(statePath, "utf8"));
      assert.equal(savedState.archiveUploadJobs.find((job) => job.id === "active-job").status, "cancelled");
      const interrupted = savedState.archiveUploadJobs.find((job) => job.id === "interrupted-job");
      assert.equal(interrupted.status, "error");
      assert.equal(interrupted.currentFileId, null);
      assert.deepEqual(interrupted.multipartSessions, []);
      assert.equal(interrupted.failed, 1);
      assert.match(interrupted.results[0].error, /was not retried/);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    process.chdir(previousCwd);
    if (previousPath === undefined) delete process.env.APP_STATE_FILE;
    else process.env.APP_STATE_FILE = previousPath;
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    await rm(directory, { recursive: true, force: true });
  }
});
