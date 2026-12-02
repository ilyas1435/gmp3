import assert from "node:assert/strict";
import test from "node:test";
import { createWriteStream, existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createRequire } from "node:module";
import { runInThisContext } from "node:vm";
import express from "express";
import archiver from "archiver";
import { build } from "esbuild";

function evaluate(bundle) {
  const module = { exports: {} };
  runInThisContext(`(function(require,module,exports){${bundle}\n})`)(
    createRequire(import.meta.url), module, module.exports,
  );
  return module.exports;
}

async function bundle(entry, plugins = []) {
  const output = await build({
    entryPoints: [new URL(entry, import.meta.url).pathname],
    platform: "node", format: "cjs", bundle: true, write: false,
    external: ["express"], plugins,
  });
  return output.outputFiles[0].text;
}

async function zipFixture(path, entries) {
  await new Promise((resolve, reject) => {
    const output = createWriteStream(path);
    const zip = archiver("zip", { zlib: { level: 1 } });
    output.once("close", resolve);
    output.once("error", reject);
    zip.once("error", reject);
    zip.pipe(output);
    for (const [name, contents] of entries) zip.append(contents, { name });
    void zip.finalize().catch(reject);
  });
}

const fixtureEntries = [
  ["77_010_العاشر.mp3", "ID3-ten"],
  ["notes.txt", "ignored"],
  ["77_002_الثاني.mp3", "ID3-two"],
  ["77_001_الأول.mp3", "ID3-one"],
];
const metadata = {
  title: "قائمة عربية",
  creator: "المُنشئ", description: "وصف عربي للقائمة",
};

test("playlist ZIP reading preserves Arabic, sorts numeric tracks and constrains extraction", async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "archive-playlist-fixture-"));
  const api = evaluate(await bundle("../src/lib/archive-playlist-zip.ts"));
  try {
    const path = join(directory, "playlist.zip");
    await zipFixture(path, fixtureEntries);
    const tracks = await api.listPlaylistZipTracks(path, 77);
    assert.deepEqual(tracks.map(({ title, order }) => [title, order]), [
      ["الأول", 1], ["الثاني", 2], ["العاشر", 3],
    ]);
    const extracted = join(directory, "one.mp3");
    await api.extractPlaylistZipTrack(path, tracks[0], extracted, 100);
    assert.equal(await readFile(extracted, "utf8"), "ID3-one");
    const tooLarge = join(directory, "limited.mp3");
    await assert.rejects(api.extractPlaylistZipTrack(path, tracks[0], tooLarge, 2), /storage limit/);
    assert.equal(existsSync(tooLarge), false);
    const aborted = new AbortController();
    aborted.abort();
    const cancelledPath = join(directory, "cancelled.mp3");
    await assert.rejects(api.extractPlaylistZipTrack(path, tracks[0], cancelledPath, 100, aborted.signal));
    assert.equal(existsSync(cancelledPath), false);

    await t.test("rejects unsafe entry paths before extraction", () => {
      for (const value of ["../escape.mp3", "/tmp/a.mp3", "C:/a.mp3", "folder\\a.mp3", "a/../b.mp3", "a\nb.mp3"]) {
        assert.throws(() => api.validatePlaylistZipEntryName(value));
      }
    });
    await t.test("rejects corrupt, empty and duplicate ZIPs", async () => {
      const invalid = join(directory, "invalid.zip");
      await writeFile(invalid, "invalid");
      await assert.rejects(api.listPlaylistZipTracks(invalid), /Could not read/);
      const empty = join(directory, "empty.zip");
      await zipFixture(empty, [["readme.txt", "no audio"]]);
      await assert.rejects(api.listPlaylistZipTracks(empty), /does not contain any MP3/);
      const duplicate = join(directory, "duplicate.zip");
      await zipFixture(duplicate, [["a.mp3", "one"], ["a.mp3", "two"]]);
      await assert.rejects(api.listPlaylistZipTracks(duplicate), /duplicate paths/);
      const unsafe = join(directory, "unsafe.zip");
      await zipFixture(unsafe, [["safe/x.mp3", "ID3"]]);
      const bytes = await readFile(unsafe);
      await writeFile(unsafe, Buffer.from(bytes.toString("latin1").replaceAll("safe/x.mp3", ".././x.mp3"), "latin1"));
      await assert.rejects(api.listPlaylistZipTracks(unsafe), /path/);
    });
    await t.test("keeps ZIP entry order for tracks without numeric prefixes", async () => {
      const plain = join(directory, "plain.zip");
      await zipFixture(plain, [["ب.mp3", "b"], ["أ.mp3", "a"]]);
      assert.deepEqual((await api.listPlaylistZipTracks(plain)).map(({ title }) => title), ["ب", "أ"]);
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("playlist upload jobs use one Archive.org item and clean up without changing source files", async (t) => {
  const routerBundle = await bundle("../src/routes/archive.ts", [{
    name: "local-archive-transport",
    setup(builder) {
      builder.onResolve({ filter: /\/archive-uploader$/ }, () => ({ path: "test-uploader", namespace: "fixture" }));
      builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
        contents: `
          export const uploadArchiveFile = input => globalThis.__archiveUploadFixture(input);
          export const abortArchiveMultipartUpload = (...args) => globalThis.__archiveAbortFixture(...args);
          export const checkArchiveUploadLimit = async () => globalThis.__archiveCheckFixture?.();
        `, loader: "js",
      }));
    },
  }]);
  const originalCwd = process.cwd();
  const previousEnv = { APP_STATE_FILE: process.env.APP_STATE_FILE, NODE_ENV: process.env.NODE_ENV, LOG_LEVEL: process.env.LOG_LEVEL };
  const originalMock = globalThis.__archiveUploadFixture;
  const originalAbort = globalThis.__archiveAbortFixture;
  const originalCheck = globalThis.__archiveCheckFixture;
  try {
    for (const scenario of ["success", "normal", "failure", "cancel", "limited", "preflight", "invalid", "restart"]) {
      await t.test(scenario, async () => {
        const directory = await mkdtemp(join(tmpdir(), "archive-playlist-api-"));
        const statePath = join(directory, "state.json");
        const zipPath = join(directory, "source.zip");
        const extractedPaths = [];
        const calls = [];
        const aborted = [];
        let base;
        let jobId;
        let active = 0;
        let maxActive = 0;
        const now = new Date().toISOString();
        await zipFixture(zipPath, fixtureEntries);
        const sourceBefore = await readFile(zipPath);
        await writeFile(join(directory, "ia-credentials.json"), JSON.stringify({ access: "test", secret: "test" }));
        const interruptedDirectory = scenario === "restart"
          ? await mkdtemp(join(tmpdir(), "gmp3-archive-playlist-"))
          : null;
        if (interruptedDirectory) await writeFile(join(interruptedDirectory, "stale.mp3"), "ID3");
        await writeFile(statePath, JSON.stringify({
          version: 1, nextConversionId: 78,
          conversions: [{ id: 77, title: "عنوان القائمة", youtubeUrl: "https://example.com/playlist", status: "done", isPlaylist: true, zipPath, itemCount: 3, createdAt: now, completedAt: now }],
          settings: [{ key: "archiveUploadMode", value: scenario === "normal" ? "normal" : "playlist", updatedAt: now }],
          archiveUploadJobs: scenario === "restart" ? [{
            id: "interrupted", uploadMode: "playlist", metadata, status: "uploading",
            conversionIds: [77], total: 3, completed: 1, failed: 0, attempts: 1,
            currentFileId: 77, currentFileFraction: 0.5, multipartSessions: [],
            results: [{ id: 77, trackIndex: 1, title: "الأول", url: "https://archive.org/download/fixture/one.mp3" }],
            iaPageUrl: "https://archive.org/details/fixture", identifier: "fixture",
            createdAt: now, updatedAt: now, completedAt: null,
          }] : [],
        }));
        process.env.APP_STATE_FILE = statePath;
        process.env.NODE_ENV = "production";
        process.env.LOG_LEVEL = "silent";
        process.chdir(directory);
        globalThis.__archiveAbortFixture = async (...args) => aborted.push(args);
        globalThis.__archiveCheckFixture = async () => {
          if (scenario === "preflight") throw new Error("Archive.org reports SlowDown (HTTP 503). No files were sent.");
        };
        globalThis.__archiveUploadFixture = async (input) => {
          active++;
          maxActive = Math.max(maxActive, active);
          calls.push({ ...input, contents: await readFile(input.filePath, "utf8") });
          if (scenario !== "normal") extractedPaths.push(input.filePath);
          try {
            input.onProgress?.(0.5);
            if (scenario === "limited") throw new Error("Archive.org upload failed with HTTP 429");
            if (scenario === "failure" && calls.length === 2) {
              await input.onCheckpoint?.({ conversionId: 77, remoteFilename: input.remoteFilename, fileSize: 7, fileMtimeMs: 1, uploadId: "partial", parts: [] });
              throw new Error("Test network failure");
            }
            if (scenario === "cancel") {
              while (!jobId) await new Promise((resolve) => setTimeout(resolve, 5));
              const response = await fetch(`${base}/cancel/${jobId}`, { method: "POST" });
              assert.equal(response.status, 200);
              assert.equal(input.signal.aborted, true);
              throw new Error("Cancelled");
            }
            input.onProgress?.(1);
            return `https://archive.org/download/${input.identifier}/${encodeURIComponent(input.remoteFilename)}`;
          } finally {
            active--;
          }
        };
        const loaded = evaluate(routerBundle);
        const app = express();
        app.use(express.json());
        app.use("/api", loaded.default);
        const server = app.listen(0, "127.0.0.1");
        await new Promise((resolve) => server.once("listening", resolve));
        base = `http://127.0.0.1:${server.address().port}/api/archive`;
        try {
          if (scenario === "restart") {
            const progress = await fetch(`${base}/status/interrupted`).then((response) => response.json());
            assert.equal(progress.percent, 50);
            assert.equal(progress.currentFilePercent, 50);
            assert.equal(progress.currentFileNumber, 2);
            assert.match(progress.activity, /current file/);
            await loaded.finalizeInterruptedArchiveUploadJobs();
            const job = JSON.parse(await readFile(statePath, "utf8")).archiveUploadJobs[0];
            assert.equal(job.status, "error");
            assert.equal(job.completed, 1);
            assert.equal(job.failed, 2);
            assert.equal(job.results.length, 3);
            assert.ok(job.results[0].url);
            assert.equal(existsSync(interruptedDirectory), false);
            assert.equal(calls.length, 0, "restart must not retry any track");
            return;
          }
          if (scenario === "invalid") {
            for (const body of [
              { ids: [77] }, { ids: [77, 999], metadata },
              { ids: [77.1], metadata }, { ids: [77], metadata: { ...metadata, title: "" } },
            ]) {
              const response = await fetch(`${base}/upload`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
              assert.ok([400, 409].includes(response.status));
            }
            assert.equal(calls.length, 0);
            return;
          }
          const response = await fetch(`${base}/upload`, {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ids: [77], ...(scenario === "normal" ? {} : { metadata }) }),
          });
          assert.equal(response.status, 200);
          const started = await response.json();
          jobId = started.jobId;
          let savedJob;
          for (let i = 0; i < 300; i++) {
            const state = JSON.parse(await readFile(statePath, "utf8"));
            savedJob = state.archiveUploadJobs.find((job) => job.id === jobId);
            const terminal = savedJob && savedJob.status !== "uploading";
            const removed = extractedPaths.every((path) => !existsSync(dirname(path)));
            if (terminal && active === 0 && removed) break;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          assert.notEqual(savedJob.status, "uploading", "job must reach a terminal state");
          assert.equal(maxActive, scenario === "preflight" ? 0 : 1, "playlist tracks must upload sequentially");
          assert.deepEqual(await readFile(zipPath), sourceBefore, "original ZIP must not change");
          const state = JSON.parse(await readFile(statePath, "utf8"));
          assert.equal(state.conversions[0].status, "done");
          for (const path of extractedPaths) {
            assert.equal(existsSync(path), false);
            assert.equal(existsSync(dirname(path)), false, "temporary extraction folder must be removed");
          }
          assert.deepEqual(savedJob.multipartSessions, []);
          if (scenario === "success") {
            assert.equal(savedJob.completed, 3);
            assert.deepEqual(calls.map(({ queueDerive }) => queueDerive), [false, false, true], "derive only after the final track");
            assert.deepEqual(calls.map(({ remoteFilename }) => remoteFilename), ["001 - الأول.mp3", "002 - الثاني.mp3", "003 - العاشر.mp3"]);
            assert.deepEqual(calls.map(({ contents }) => contents), ["ID3-one", "ID3-two", "ID3-ten"]);
            assert.ok(calls.every((call) => call.identifier === started.identifier && call.mimeType === "audio/mpeg"));
            assert.ok(calls.every((call) => JSON.stringify(call.itemMetadata) === JSON.stringify(metadata)));
            assert.deepEqual(savedJob.results.map(({ trackIndex }) => trackIndex), [1, 2, 3]);
            assert.equal(savedJob.iaPageUrl, started.iaPageUrl);
          } else if (scenario === "preflight") {
            assert.equal(calls.length, 0, "a blocked account must send no files");
            assert.equal(extractedPaths.length, 0);
            assert.equal(savedJob.status, "error");
            assert.match(savedJob.error, /503/);
          } else if (scenario === "normal") {
            assert.equal(calls.length, 1);
            assert.equal(calls[0].mimeType, "application/zip");
            assert.equal(calls[0].filePath, zipPath);
            assert.equal(calls[0].itemMetadata, undefined);
          } else if (scenario === "failure") {
            assert.equal(calls.length, 3, "failed file must not retry");
            assert.equal(savedJob.failed, 1);
            assert.equal(savedJob.completed, 2);
            assert.equal(aborted.length, 1, "multipart remnants must be aborted");
          } else if (scenario === "cancel") {
            assert.equal(calls.length, 1);
            assert.equal(savedJob.status, "cancelled");
          } else if (scenario === "limited") {
            assert.equal(calls.length, 1, "rate limiting must stop subsequent requests");
            assert.equal(savedJob.failed, 3);
            assert.match(savedJob.error, /Remaining tracks were stopped/);
            assert.equal(savedJob.results.length, 3);
          }
        } finally {
          await new Promise((resolve) => server.close(resolve));
          process.chdir(originalCwd);
          await rm(directory, { recursive: true, force: true });
        }
      });
    }
  } finally {
    process.chdir(originalCwd);
    globalThis.__archiveUploadFixture = originalMock;
    globalThis.__archiveAbortFixture = originalAbort;
    globalThis.__archiveCheckFixture = originalCheck;
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});
