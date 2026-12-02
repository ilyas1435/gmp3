import assert from "node:assert/strict";
import { test } from "node:test";
import { createServer, request as httpRequest } from "node:http";
import { createHash } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRequire } from "node:module";
import { runInThisContext } from "node:vm";
import { performance } from "node:perf_hooks";
import { build } from "esbuild";

async function loadUploader() {
  const bundled = await build({
    entryPoints: [new URL("../src/lib/archive-uploader.ts", import.meta.url).pathname],
    bundle: true,
    write: false,
    platform: "node",
    format: "cjs",
  });
  const module = { exports: {} };
  runInThisContext(`(function(require,module,exports){${bundled.outputFiles[0].text}\n})`)(
    createRequire(import.meta.url),
    module,
    module.exports,
  );
  return module.exports;
}

function createArchiveMock({
  partDelayMs = 0,
  failPartTwoOnce = false,
  redirectFirstPartOnce = false,
} = {}) {
  let nextUploadId = 0;
  let failedPartTwo = false;
  let didRedirectFirstPart = false;
  let redirectedPartBytes = 0;
  const sessions = new Map();
  const activeByItem = new Map();
  const maximumByItem = new Map();
  const requestCounts = new Map();
  const completedObjects = new Map();
  const completionQueueDerive = new Map();
  let partStartedResolve;
  const partStarted = new Promise((resolve) => {
    partStartedResolve = resolve;
  });

  const handle = (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host}`);
    const [, identifier, filename] = url.pathname.split("/");

    if (request.method === "POST" && url.searchParams.has("uploads")) {
      const uploadId = `mock-upload-${++nextUploadId}`;
      sessions.set(uploadId, { identifier, filename, parts: new Map() });
      response.writeHead(200, { "Content-Type": "application/xml" });
      response.end(`<InitiateMultipartUploadResult><UploadId>${uploadId}</UploadId></InitiateMultipartUploadResult>`);
      return;
    }

    if (request.method === "PUT" && url.searchParams.has("partNumber")) {
      const uploadId = url.searchParams.get("uploadId");
      const partNumber = Number(url.searchParams.get("partNumber"));
      const session = sessions.get(uploadId);
      if (!session) {
        response.writeHead(404, { "Content-Type": "application/xml" });
        response.end("<Error><Code>NoSuchUpload</Code></Error>");
        return;
      }

      const active = (activeByItem.get(identifier) ?? 0) + 1;
      activeByItem.set(identifier, active);
      maximumByItem.set(identifier, Math.max(maximumByItem.get(identifier) ?? 0, active));
      const key = `${identifier}:${partNumber}`;
      requestCounts.set(key, (requestCounts.get(key) ?? 0) + 1);
      partStartedResolve();
      const chunks = [];
      request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      request.on("end", async () => {
        if (failPartTwoOnce && partNumber === 2 && !failedPartTwo) {
          failedPartTwo = true;
          activeByItem.set(identifier, Math.max(0, (activeByItem.get(identifier) ?? 1) - 1));
          response.writeHead(503, { "Content-Type": "application/xml" });
          response.end("<Error><Code>SlowDown</Code><Message>Test overload</Message></Error>");
          return;
        }

        if (partDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, partDelayMs));
        }
        session.parts.set(partNumber, Buffer.concat(chunks));
        activeByItem.set(identifier, Math.max(0, (activeByItem.get(identifier) ?? 1) - 1));
        // IA may omit the ETag header; completion must use each part's MD5.
        response.writeHead(200);
        response.end();
      });
      return;
    }

    if (request.method === "POST" && url.searchParams.has("uploadId")) {
      const uploadId = url.searchParams.get("uploadId");
      const session = sessions.get(uploadId);
      const chunks = [];
      request.on("data", (chunk) => chunks.push(Buffer.from(chunk)));
      request.on("end", () => {
        if (!session) {
          response.writeHead(404, { "Content-Type": "application/xml" });
          response.end("<Error><Code>NoSuchUpload</Code></Error>");
          return;
        }
        const completionXml = Buffer.concat(chunks).toString();
        const missingPart = [...session.parts.entries()].find(([partNumber, bytes]) => {
          const md5 = createHash("md5").update(bytes).digest("hex");
          return !completionXml.includes(
            `<PartNumber>${partNumber}</PartNumber><ETag>&quot;${md5}&quot;</ETag>`,
          );
        });
        if (missingPart) {
          response.writeHead(400, { "Content-Type": "application/xml" });
          response.end("<Error><Code>InvalidPart</Code></Error>");
          return;
        }
        const data = Buffer.concat(
          [...session.parts.entries()]
            .sort(([left], [right]) => left - right)
            .map(([, bytes]) => bytes),
        );
        completedObjects.set(`${identifier}/${filename}`, data);
        completionQueueDerive.set(identifier, request.headers["x-archive-queue-derive"]);
        response.writeHead(200, { "Content-Type": "application/xml" });
        response.end("<CompleteMultipartUploadResult/>");
      });
      return;
    }

    if (request.method === "DELETE" && url.searchParams.has("uploadId")) {
      sessions.delete(url.searchParams.get("uploadId"));
      response.writeHead(204);
      response.end();
      return;
    }

    response.writeHead(400);
    response.end("Unexpected request");
  };

  const server = createServer();
  server.on("request", handle);
  server.on("checkContinue", (request, response) => {
    const url = new URL(request.url, `http://${request.headers.host}`);
    if (
      redirectFirstPartOnce
      && !didRedirectFirstPart
      && request.method === "PUT"
      && url.searchParams.get("partNumber") === "1"
      && !url.searchParams.has("redirected")
    ) {
      didRedirectFirstPart = true;
      request.on("data", (chunk) => {
        redirectedPartBytes += chunk.length;
      });
      request.resume();
      url.searchParams.set("redirected", "1");
      response.writeHead(307, { Location: `${url.pathname}${url.search}` });
      response.end();
      return;
    }
    response.writeContinue();
    handle(request, response);
  });

  return {
    server,
    completedObjects,
    maximumByItem,
    requestCounts,
    partStarted,
    completionQueueDerive,
    get redirectedPartBytes() {
      return redirectedPartBytes;
    },
  };
}

async function startServer(server) {
  server.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  return `http://127.0.0.1:${server.address().port}`;
}

async function stopServer(server) {
  await new Promise((resolve) => server.close(resolve));
}

test("playlist metadata and Arabic filenames arrive as UTF-8 without changing normal backup defaults", async () => {
  const directory = await mkdtemp(join(tmpdir(), "archive-uploader-arabic-"));
  const filePath = join(directory, "track.mp3");
  await writeFile(filePath, "ID3-test");
  const received = [];
  const server = createServer((request, response) => {
    request.resume();
    request.once("end", () => {
      received.push({ path: request.url, headers: request.headers });
      response.writeHead(200);
      response.end();
    });
  });
  const endpoint = await startServer(server);
  try {
    const { createArchiveUploader } = await loadUploader();
    const uploader = createArchiveUploader({ endpoint, request: httpRequest });
    await uploader.upload({
      filePath, conversionId: 1, identifier: "arabic-item",
      remoteFilename: "001 - الأول.mp3", title: "قائمة",
      credentials: { access: "test", secret: "test" }, mimeType: "audio/mpeg",
      queueDerive: true,
      itemMetadata: {
        title: "قائمة عربية", creator: "المُنشئ", description: "وصف عربي",
      },
    });
    const decode = (key) => {
      const value = received[0].headers[`x-archive-meta-${key}`];
      assert.match(value, /^uri\(.*\)$/);
      return decodeURIComponent(value.slice(4, -1));
    };
    assert.equal(decode("title"), "قائمة عربية");
    assert.equal(decode("creator"), "المُنشئ");
    assert.equal(decode("description"), "وصف عربي");
    assert.equal(received[0].headers["x-archive-meta-source"], undefined);
    assert.equal(received[0].headers["x-archive-meta01-collection"], "opensource_audio");
    assert.equal(received[0].headers["x-archive-meta-mediatype"], "audio");
    assert.equal(decodeURIComponent(received[0].path), "/arabic-item/001 - الأول.mp3");
    assert.equal(received[0].headers["x-archive-queue-derive"], "1");
  } finally {
    await stopServer(server);
    await rm(directory, { recursive: true, force: true });
  }
});

test("Archive.org preflight detects queue limits without exposing echoed credentials", async () => {
  let overLimit = 1;
  let requests = 0;
  const server = createServer((request, response) => {
    requests++;
    assert.equal(request.method, "GET");
    assert.equal(new URL(request.url, "http://local").searchParams.get("check_limit"), "1");
    response.setHeader("Content-Type", "application/json");
    response.end(JSON.stringify({ over_limit: overLimit, accesskey: "echo-sensitive-key" }));
  });
  const endpoint = await startServer(server);
  try {
    const { createArchiveUploader } = await loadUploader();
    const uploader = createArchiveUploader({ endpoint, request: httpRequest });
    await assert.rejects(uploader.checkUploadLimit({ access: "echo-sensitive-key", secret: "test" }, "item"), error => {
      assert.match(error.message, /SlowDown.*503/);
      assert.doesNotMatch(error.message, /echo-sensitive-key/);
      return true;
    });
    overLimit = 0;
    await uploader.checkUploadLimit({ access: "echo-sensitive-key", secret: "test" }, "item");
    assert.equal(requests, 2, "one preflight request per check, never a retry");
  } finally {
    await stopServer(server);
  }
});

test("an unresponsive Archive.org server fails promptly instead of leaving progress stuck", async () => {
  const directory = await mkdtemp(join(tmpdir(), "archive-uploader-stall-"));
  const filePath = join(directory, "track.mp3");
  await writeFile(filePath, "ID3-test");
  let requests = 0;
  const server = createServer((request) => { requests++; request.resume(); });
  const endpoint = await startServer(server);
  try {
    const { createArchiveUploader } = await loadUploader();
    const uploader = createArchiveUploader({ endpoint, request: httpRequest, requestTimeoutMs: 80 });
    await assert.rejects(uploader.upload({
      filePath, conversionId: 1, identifier: "stalled", remoteFilename: "one.mp3",
      title: "test", credentials: { access: "test", secret: "test" }, mimeType: "audio/mpeg",
    }), /timed out/);
    assert.equal(requests, 1, "a stalled upload must not retry");
    const multipartUploader = createArchiveUploader({
      endpoint, request: httpRequest, requestTimeoutMs: 80,
      multipartThresholdBytes: 1, partSizeBytes: 4,
    });
    await assert.rejects(multipartUploader.upload({
      filePath, conversionId: 1, identifier: "stalled", remoteFilename: "two.mp3",
      title: "test", credentials: { access: "test", secret: "test" }, mimeType: "audio/mpeg",
    }), /timed out/);
    assert.equal(requests, 2, "multipart initiation must also fail without retry");
  } finally {
    server.closeAllConnections();
    await stopServer(server);
    await rm(directory, { recursive: true, force: true });
  }
});

test("multipart uploads use two bounded streams and beat the serial local baseline", async () => {
  const directory = await mkdtemp(join(tmpdir(), "archive-uploader-throughput-"));
  const filePath = join(directory, "fixture.bin");
  const contents = Buffer.from("abcdefgh");
  await writeFile(filePath, contents);
  const mock = createArchiveMock({ partDelayMs: 120, redirectFirstPartOnce: true });
  const endpoint = await startServer(mock.server);

  try {
    const { createArchiveUploader } = await loadUploader();
    const serialUploader = createArchiveUploader({
      endpoint,
      request: httpRequest,
      multipartThresholdBytes: 4,
      partSizeBytes: 4,
      partConcurrency: 1,
    });
    const parallelUploader = createArchiveUploader({
      endpoint,
      request: httpRequest,
      multipartThresholdBytes: 4,
      partSizeBytes: 4,
      partConcurrency: 2,
    });
    const upload = (uploader, identifier) => uploader.upload({
      filePath,
      conversionId: 1,
      identifier,
      remoteFilename: "fixture.bin",
      title: "Fixture",
      credentials: { access: "test", secret: "test" },
      mimeType: "application/octet-stream",
    });

    let startedAt = performance.now();
    await upload(serialUploader, "serial-item");
    const serialDuration = performance.now() - startedAt;

    const progress = [];
    startedAt = performance.now();
    await parallelUploader.upload({
      filePath,
      conversionId: 2,
      identifier: "parallel-item",
      remoteFilename: "fixture.bin",
      title: "Fixture",
      credentials: { access: "test", secret: "test" },
      mimeType: "application/octet-stream",
      onProgress: (fraction) => progress.push(fraction),
    });
    const parallelDuration = performance.now() - startedAt;

    assert.equal(mock.maximumByItem.get("serial-item"), 1);
    assert.equal(mock.maximumByItem.get("parallel-item"), 2);
    assert.equal(mock.redirectedPartBytes, 0);
    assert.ok(
      parallelDuration < serialDuration * 0.8,
      `expected parallel ${parallelDuration.toFixed(0)}ms to beat serial ${serialDuration.toFixed(0)}ms`,
    );
    assert.deepEqual(mock.completedObjects.get("serial-item/fixture.bin"), contents);
    assert.deepEqual(mock.completedObjects.get("parallel-item/fixture.bin"), contents);
    assert.equal(mock.completionQueueDerive.get("serial-item"), "0");
    assert.equal(mock.completionQueueDerive.get("parallel-item"), "0");
    assert.equal(progress.at(-1), 1);
    assert.ok(progress.every((fraction) => fraction >= 0 && fraction <= 1));
  } finally {
    await stopServer(mock.server);
    await rm(directory, { recursive: true, force: true });
  }
});

test("multipart checkpoints resume completed segments after a 503 response", async () => {
  const directory = await mkdtemp(join(tmpdir(), "archive-uploader-resume-"));
  const filePath = join(directory, "fixture.bin");
  const contents = Buffer.from("abcdefghijkl");
  await writeFile(filePath, contents);
  const mock = createArchiveMock({ failPartTwoOnce: true });
  const endpoint = await startServer(mock.server);

  try {
    const { createArchiveUploader } = await loadUploader();
    const uploader = createArchiveUploader({
      endpoint,
      request: httpRequest,
      multipartThresholdBytes: 4,
      partSizeBytes: 4,
      partConcurrency: 2,
    });
    const input = {
      filePath,
      conversionId: 9,
      identifier: "resume-item",
      remoteFilename: "fixture.bin",
      title: "Fixture",
      credentials: { access: "test", secret: "test" },
      mimeType: "application/octet-stream",
    };
    let checkpoint = null;
    await assert.rejects(
      uploader.upload({
        ...input,
        onCheckpoint: async (next) => {
          checkpoint = next;
        },
      }),
      /503.*SlowDown/,
    );
    assert.ok(checkpoint?.uploadId);
    assert.ok(checkpoint.parts.some((part) => part.partNumber === 1));
    const completedPartNumbers = new Set(checkpoint.parts.map((part) => part.partNumber));

    const url = await uploader.upload({
      ...input,
      checkpoint,
      onCheckpoint: async (next) => {
        checkpoint = next;
      },
    });

    assert.match(url, /^https:\/\/archive\.org\/download\/resume-item\//);
    assert.equal(mock.requestCounts.get("resume-item:2"), 2);
    assert.equal(mock.requestCounts.get("resume-item:1"), 1);
    assert.equal(mock.requestCounts.get("resume-item:3"), 1);
    assert.deepEqual(mock.completedObjects.get("resume-item/fixture.bin"), contents);
    assert.equal(checkpoint, null);
  } finally {
    await stopServer(mock.server);
    await rm(directory, { recursive: true, force: true });
  }
});

test("an abort signal cancels an active multipart part before completion", async () => {
  const directory = await mkdtemp(join(tmpdir(), "archive-uploader-cancel-"));
  const filePath = join(directory, "fixture.bin");
  await writeFile(filePath, Buffer.from("abcdefgh"));
  const mock = createArchiveMock({ partDelayMs: 250 });
  const endpoint = await startServer(mock.server);

  try {
    const { createArchiveUploader } = await loadUploader();
    const uploader = createArchiveUploader({
      endpoint,
      request: httpRequest,
      multipartThresholdBytes: 4,
      partSizeBytes: 4,
      partConcurrency: 2,
    });
    const controller = new AbortController();
    const upload = uploader.upload({
      filePath,
      conversionId: 13,
      identifier: "cancel-item",
      remoteFilename: "fixture.bin",
      title: "Fixture",
      credentials: { access: "test", secret: "test" },
      mimeType: "application/octet-stream",
      signal: controller.signal,
    });

    await mock.partStarted;
    controller.abort();
    await assert.rejects(upload, /cancelled/i);
    assert.equal(mock.completedObjects.size, 0);
  } finally {
    await stopServer(mock.server);
    await rm(directory, { recursive: true, force: true });
  }
});
