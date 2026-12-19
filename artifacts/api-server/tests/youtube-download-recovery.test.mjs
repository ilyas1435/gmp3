import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  isYtDlpRecoverableNetworkError,
  isYtDlpIncompleteReadError,
  parseYtDlpDownloadProgress,
  YOUTUBE_INCOMPLETE_READ_FALLBACK_ARGS,
  runYouTubeAudioAttempts,
  shouldRetryYouTubeCandidateWithoutCookies,
} from "../src/lib/youtube-download-recovery.ts";

test("recognizes yt-dlp short-read download failures", () => {
  assert.equal(
    isYtDlpIncompleteReadError("yt-dlp: Got error: 250213 bytes read, 9837380 more expected. Giving up after 5 retries"),
    true,
  );
  assert.equal(isYtDlpIncompleteReadError("HTTP Error 403: Forbidden"), false);
  assert.equal(isYtDlpIncompleteReadError("This video is unavailable"), false);
});

test("YouTube retries leave player-client selection to yt-dlp", () => {
  assert.deepEqual(YOUTUBE_INCOMPLETE_READ_FALLBACK_ARGS, []);
});

const attempts = [
  { label: "audio 139", format: "139" },
  { label: "audio 233", format: "233" },
  { label: "smallest remaining audio", format: "worstaudio" },
];

test("a cookie-limited candidate can retry as a guest, but authentication and disk errors cannot", () => {
  assert.equal(shouldRetryYouTubeCandidateWithoutCookies("Requested format is not available"), true);
  assert.equal(shouldRetryYouTubeCandidateWithoutCookies("HTTP Error 403: Forbidden"), true);
  for (const message of ["Sign in to confirm", "Private video", "No space left", "Cancelled", "Connection reset by peer"]) {
    assert.equal(shouldRetryYouTubeCandidateWithoutCookies(message), false);
  }
});

test("successful 139 transfer stops before 233 and larger candidates", async () => {
  const calls = [];
  const result = await runYouTubeAudioAttempts(attempts, async (attempt) => {
    calls.push(attempt.format);
    return "audio.m4a";
  }, () => assert.fail("Unexpected failure"));
  assert.equal(result, "audio.m4a");
  assert.deepEqual(calls, ["139"]);
});

test("missing 139 then failed 233 transfers advance in order with diagnostic reasons", async () => {
  const calls = [];
  const reasons = [];
  await runYouTubeAudioAttempts(attempts, async (attempt) => {
    calls.push(attempt.format);
    if (attempt.format === "139") throw new Error("Requested format is not available");
    if (attempt.format === "233") throw new Error("HTTP Error 403: Forbidden");
    return "audio.m4a";
  }, (attempt, message) => reasons.push([attempt.label, message]));
  assert.deepEqual(calls, ["139", "233", "worstaudio"]);
  assert.equal(reasons.length, 2);
  assert.match(reasons[0][1], /Requested format/);
});

test("cancellation, authentication, disk, and unexpected errors never advance to larger sources", async () => {
  for (const message of ["Cancelled", "Sign in to confirm", "No space left on device", "unexpected internal error"]) {
    let calls = 0;
    await assert.rejects(runYouTubeAudioAttempts(attempts, async () => {
      calls++;
      throw new Error(message);
    }, () => {}));
    assert.equal(calls, 1);
  }
});

test("recognizes a remote disconnect as a recoverable download failure", () => {
  assert.equal(
    isYtDlpRecoverableNetworkError("Connection aborted: RemoteDisconnected('Remote end closed connection without response')"),
    true,
  );
  assert.equal(isYtDlpRecoverableNetworkError("This video is unavailable"), false);
});

test("recognizes transient DNS failures as recoverable network errors", () => {
  for (const message of [
    "yt-dlp: Got error: [Errno -2] Name or service not known. Giving up after 5 retries",
    "Temporary failure in name resolution",
    "getaddrinfo failed",
    "Could not resolve host: www.youtube.com",
  ]) {
    assert.equal(isYtDlpRecoverableNetworkError(message), true, message);
  }
});

test("streaming retries transient network failures before falling back to another format", () => {
  const source = readFileSync(new URL("../src/routes/conversions.ts", import.meta.url), "utf8");
  const start = source.indexOf("export async function streamYtDlpToMp3(");
  const end = source.indexOf("// ─── Archive URL detection", start);
  const block = source.slice(start, end);
  assert.match(block, /STREAM_NETWORK_ATTEMPTS/);
  assert.match(block, /isYtDlpRecoverableNetworkError\(message\)/);
  assert.match(block, /setTimeout\(resolve, delayMs\)/);
});

test("parses only yt-dlp progress lines and rejects impossible percentages", () => {
  assert.equal(parseYtDlpDownloadProgress("[download]  42.5% of 12.4MiB"), 42.5);
  assert.equal(parseYtDlpDownloadProgress("[download] 1796254477% of 12.4MiB"), null);
  assert.equal(parseYtDlpDownloadProgress("video id 1796254477%"), null);
});
