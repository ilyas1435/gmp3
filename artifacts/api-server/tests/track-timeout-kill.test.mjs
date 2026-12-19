import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const source = readFileSync(new URL("../src/routes/conversions.ts", import.meta.url), "utf8");

test("a track timeout kills the track's processes instead of orphaning them", () => {
  // The timeout helper accepts a per-track scope and kills it before rejecting.
  assert.match(source, /async function withTrackTimeout<[^>]+>\(\s*promise: Promise<[^>]+>,\s*ms: number,\s*label: string,\s*scope\?: string,\s*activity\?: TrackActivity,?\s*\)/);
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
  assert.match(block, /yt = registerProc\(jobId, runYtDlp\(ytArgs,[\s\S]*?\), scope\);/);
});

test("timeouts wrap each attempt individually so a stalled attempt can be retried", () => {
  // Old bug shape: one shared timeout around the whole retry sequence.
  assert.doesNotMatch(source, /withTrackTimeout\(\s*withRetry\(/);
  // Piped, playlist yt-dlp, and multi-URL paths all retry per-attempt timeouts.
  const attempts = source.match(/withRetry\(\(\) => withTrackTimeout\(/g) ?? [];
  assert.ok(attempts.length >= 3, `expected >= 3 per-attempt timeout sites, found ${attempts.length}`);
});

test("a fired timeout wins the race over the killed attempt's own rejection", () => {
  // Regression: SIGTERM makes ffmpeg exit 255 instantly, and that rejection
  // used to surface as "ffmpeg exited with code 255" instead of the timeout.
  assert.match(source, /if \(timedOut\) return new Promise<never>/);
  assert.match(source, /timedOut = true;/);
});

test("the track timeout is inactivity-based, fed by progress callbacks", () => {
  // Long tracks that keep making progress must not be killed for length alone.
  assert.match(source, /const idleFor = activity \? now - activity\.lastAt : now - startedAt;/);
  assert.match(source, /const overallCapMs = ms \* 4;/);
  // Multi-URL and playlist loops both define a bumper and pass it as the
  // progress callback to every download/convert path.
  assert.ok((source.match(/const bumpActivity/g) ?? []).length >= 2);
  assert.ok((source.match(/bumpActivity/g) ?? []).length >= 9);
  // Both per-attempt timeout endings pass the activity ref, as does Piped's.
  assert.ok((source.match(/TRACK_TIMEOUT_MS, trackTitle, trackScope, trackActivity\)/g) ?? []).length >= 2);
  assert.match(source, /trackActivity,\s*\), 1, 1000, trackTitle\);/);
});

test("yt-dlp failures never surface arbitrary info lines as the error", () => {
  // Regression: killed-by-SIGTERM yt-dlp prints no ERROR line, and the old
  // fallback picked "[jsc:node] Solving JS challenges using node" verbatim.
  assert.match(source, /if \(errorLine\) return clean\(errorLine\);/);
  assert.match(source, /error\|unable\|failed\|timed/);
  assert.match(source, /return meaningful \? clean\(meaningful\) : "";/);
  // ffmpeg's SIGTERM exit (255, empty stderr) gets an explanatory message.
  assert.match(source, /ffmpeg exited with code 255 \(terminated/);
});
