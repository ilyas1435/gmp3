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
  assert.match(source, /signalProcess\(proc, "SIGTERM"\)/);
  assert.match(source, /signalProcess\(proc, "SIGKILL"\)/);
});

test("yt-dlp runs in its own process group so aria2c children are killed too", () => {
  assert.match(source, /const processGroupProcs = new WeakSet/);
  assert.match(source, /detached: true/);
  assert.match(source, /process\.kill\(-proc\.pid, signal\)/);
  // Scope kill snapshots targets and escalates on the same captured set.
  assert.match(source, /const targets = \[\.\.\.\(scopedProcs\.get\(scope\) \?\? \[\]\)\];/);
  assert.match(source, /for \(const proc of targets\) signalProcess\(proc, "SIGTERM"\)/);
  assert.match(source, /for \(const proc of targets\) signalProcess\(proc, "SIGKILL"\)/);
});

test("YouTube streaming uses chunked native yt-dlp with progress and stale-part cleanup", () => {
  const start = source.indexOf("async function streamYtDlpToMp3Attempt(");
  const end = source.indexOf("export async function streamYtDlpToMp3(", start);
  assert.ok(start >= 0 && end > start);
  const block = source.slice(start, end);
  // Native yt-dlp with --http-chunk-size avoids YouTube's per-connection
  // throttle and emits normal [download] progress lines.
  assert.match(block, /"--http-chunk-size", YOUTUBE_HTTP_CHUNK_SIZE/);
  assert.doesNotMatch(block, /getAria2cArgs\(true\)/);
  assert.doesNotMatch(block, /setInterval\(/);
  assert.match(block, /onActivity\?\.\(\)/);
  assert.match(block, /recordDownloadLine\(jobId,/);
  // Stale sparse .part/.aria2 files are cleared before an attempt and on failure.
  assert.match(block, /removeStreamAttemptSources\(rawTemplate\)/);
  assert.match(source, /filesize: numberValue\("FILESIZE_APPROX:"\) \?\? numberValue\("FILESIZE:"\)/);
  // Streaming no longer tries aria2c first; it passes the activity bumper through.
  assert.match(source, /streamYtDlpToMp3Attempt\(\s*jobId, url, outputMp3, job, format, onProgress, useCookies, scope, onActivity/);
  assert.doesNotMatch(source, /aria2c YouTube stream failed/);
  assert.ok((source.match(/trackScope,\s*bumpActivity,?\s*\)/g) ?? []).length >= 2);
});

test("single YouTube downloads use chunked native yt-dlp instead of aria2c", () => {
  const start = source.indexOf("async function downloadSingleAttempt(");
  const end = source.indexOf("async function downloadSingle(", start);
  assert.ok(start >= 0 && end > start);
  const block = source.slice(start, end);
  assert.match(block, /isYoutube\s*\?\s*\["--http-chunk-size", YOUTUBE_HTTP_CHUNK_SIZE\]/);
  assert.match(source, /const YOUTUBE_HTTP_CHUNK_SIZE = "10M"/);
  assert.match(source, /const useAria2c = !isYoutube && aria2cSettings\.aria2cEnabled/);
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
