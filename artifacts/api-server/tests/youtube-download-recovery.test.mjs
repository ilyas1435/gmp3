import assert from "node:assert/strict";
import test from "node:test";
import {
  isYtDlpIncompleteReadError,
  YOUTUBE_INCOMPLETE_READ_FALLBACK_ARGS,
} from "../src/lib/youtube-download-recovery.ts";

test("recognizes yt-dlp short-read download failures", () => {
  assert.equal(
    isYtDlpIncompleteReadError("yt-dlp: Got error: 250213 bytes read, 9837380 more expected. Giving up after 5 retries"),
    true,
  );
  assert.equal(isYtDlpIncompleteReadError("HTTP Error 403: Forbidden"), false);
  assert.equal(isYtDlpIncompleteReadError("This video is unavailable"), false);
});

test("the recovery client excludes the known fragile Android VR stream", () => {
  assert.deepEqual(YOUTUBE_INCOMPLETE_READ_FALLBACK_ARGS, [
    "--extractor-args",
    "youtube:player_client=default,web_embedded,-android_vr",
  ]);
});
