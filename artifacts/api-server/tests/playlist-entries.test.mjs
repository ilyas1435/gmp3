import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { runInThisContext } from "node:vm";
import { build } from "esbuild";

function evaluate(bundle) {
  const module = { exports: {} };
  runInThisContext(`(function(require,module,exports){${bundle}\n})`)(
    createRequire(import.meta.url), module, module.exports,
  );
  return module.exports;
}

async function bundle(entry) {
  const output = await build({
    entryPoints: [new URL(entry, import.meta.url).pathname],
    platform: "node", format: "cjs", bundle: true, write: false,
  });
  return output.outputFiles[0].text;
}

const api = evaluate(await bundle("../src/lib/playlist-entries.ts"));

test("Archive.org titles containing tabs keep the file URL", () => {
  // Regression: this exact shape produced `url: "مقدمة في الكتاب"` and made
  // yt-dlp fail with "'مقدمة في الكتاب' is not a valid URL".
  const line = JSON.stringify({
    id: "sharh__ar-rawdh_al-murbi3/001.mp3",
    title: "1-\tمقدمة في الكتاب",
    url: "https://archive.org/download/sharh__ar-rawdh_al-murbi3/001.mp3",
  });
  const entries = api.parseFlatPlaylistJson(line);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].id, "sharh__ar-rawdh_al-murbi3/001.mp3");
  assert.equal(entries[0].url, "https://archive.org/download/sharh__ar-rawdh_al-murbi3/001.mp3");
  assert.equal(entries[0].title, "1- مقدمة في الكتاب");
});

test("YouTube flat entries keep the watch URL", () => {
  const line = JSON.stringify({
    id: "GvgqDSnpRQM",
    title: "Andrew Willis, Skatepark Engineer",
    url: "https://www.youtube.com/watch?v=GvgqDSnpRQM",
    webpage_url: "https://www.youtube.com/watch?v=GvgqDSnpRQM",
  });
  const [entry] = api.parseFlatPlaylistJson(line);
  assert.equal(entry.url, "https://www.youtube.com/watch?v=GvgqDSnpRQM");
});

test("ignores diagnostics, partial lines, and entries missing id/url", () => {
  const output = [
    "[youtube] Extracting URL: https://example.com/playlist",
    "",
    '{"id":"a","title":"A","url":"https://example.com/a"}',
    '{"id":"b","title":"B"}',
    '{"title":"no id","url":"https://example.com/c"}',
    '{"id":"d","title":"D","url":"https://example.com/d"}',
  ].join("\n");
  const entries = api.parseFlatPlaylistJson(output);
  assert.deepEqual(entries.map((entry) => entry.id), ["a", "d"]);
});

test("falls back to webpage_url and normalizes embedded newlines", () => {
  const line = JSON.stringify({
    id: "x",
    title: "line one\nline two",
    webpage_url: "https://example.com/x",
  });
  const [entry] = api.parseFlatPlaylistJson(line);
  assert.equal(entry.url, "https://example.com/x");
  assert.equal(entry.title, "line one line two");
});
