import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../src/routes/conversions.ts", import.meta.url), "utf8");

test("a track timeout kills the track's processes instead of orphaning them", () => {
  // The timeout helper accepts a per-track scope and kills it before rejecting.
  assert.match(source, /async function withTrackTimeout<[^>]+>\(promise: Promise<[^>]+>, ms: number, label: string, scope\?: string\)/);
  assert.match(source, /if \(scope\) killTrackScope\(scope\);/);
  // Scoped kills terminate, then escalate for anything that ignores SIGTERM.
  assert.match(source, /function killTrackScope\(scope: string\)/);
  assert.match(source, /proc\.kill\("SIGTERM"\)/);
  assert.match(source, /proc\.kill\("SIGKILL"\)/);
});

test("the streaming download registers both children under the track scope", () => {
  const start = source.indexOf("async function streamYtDlpToMp3Attempt(");
  const end = source.indexOf("export async function streamYtDlpToMp3(", start);
  assert.ok(start >= 0 && end > start);
  const block = source.slice(start, end);
  assert.match(block, /spawnFfmpegLimited\(jobId, ffArgs, scope\)/);
  assert.match(block, /registerProc\(jobId, runYtDlp\(ytArgs,[^)]*\), scope\)/);
});

test("timeouts wrap each attempt individually so a stalled attempt can be retried", () => {
  // Old bug shape: one shared timeout around the whole retry sequence.
  assert.doesNotMatch(source, /withTrackTimeout\(\s*withRetry\(/);
  // Piped, playlist yt-dlp, and multi-URL paths all retry per-attempt timeouts.
  const attempts = source.match(/withRetry\(\(\) => withTrackTimeout\(/g) ?? [];
  assert.ok(attempts.length >= 3, `expected >= 3 per-attempt timeout sites, found ${attempts.length}`);
});
