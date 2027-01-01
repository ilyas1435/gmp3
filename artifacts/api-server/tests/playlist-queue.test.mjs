import assert from "node:assert/strict";
import { test } from "node:test";
import { createRequire } from "node:module";
import { runInThisContext } from "node:vm";
import { build } from "esbuild";

async function loadQueue() {
  const bundled = await build({
    entryPoints: [new URL("../src/lib/youtube-playlist-queue.ts", import.meta.url).pathname],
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

const flush = () => new Promise((resolve) => setImmediate(resolve));

test("playlist queue defaults to one active playlist and keeps the rest FIFO", async () => {
  const { YouTubePlaylistQueue } = await loadQueue();
  const queue = new YouTubePlaylistQueue();
  const started = [];
  const resolvers = new Map();

  const enqueue = (jobId) => queue.enqueue(jobId, () => new Promise((resolve) => {
    started.push(jobId);
    resolvers.set(jobId, resolve);
  }));

  const first = enqueue(1);
  const second = enqueue(2);
  const third = enqueue(3);
  await flush();

  assert.deepEqual(started, [1]);
  assert.equal(queue.activeCount, 1);
  assert.equal(queue.waitingCount, 2);

  resolvers.get(1)();
  await first;
  await flush();
  assert.deepEqual(started, [1, 2]);
  assert.equal(queue.activeCount, 1);
  assert.equal(queue.waitingCount, 1);

  resolvers.get(2)();
  await second;
  await flush();
  assert.deepEqual(started, [1, 2, 3]);

  resolvers.get(3)();
  await third;
  await flush();
  assert.deepEqual(started, [1, 2, 3]);
  assert.equal(queue.activeCount, 0);
  assert.equal(queue.waitingCount, 0);
});
