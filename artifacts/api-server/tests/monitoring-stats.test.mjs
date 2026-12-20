import assert from "node:assert/strict";
import { test } from "node:test";
import {
  clearJobStats,
  getJobStats,
  pruneJobStats,
  recordConversionStage,
  recordDownloadLine,
  recordFfmpegLine,
} from "../src/lib/monitoring-stats.ts";

test("parses yt-dlp progress line into speed, size and ETA", () => {
  recordDownloadLine(101, "[download]  12.3% of  10.00MiB at  1.50MiB/s ETA 00:07");
  const stats = getJobStats(101);
  assert.ok(stats);
  assert.strictEqual(stats.stage, "download");
  assert.strictEqual(stats.totalBytes, 10 * 1024 * 1024);
  assert.strictEqual(stats.speedBps, 1.5 * 1024 * 1024);
  assert.strictEqual(stats.etaSeconds, 7);
  assert.ok(stats.downloadedBytes > 0);
});

test("parses aria2c progress line into speed and downloaded bytes", () => {
  recordDownloadLine(102, "[#123456 1.2MiB/10MiB(12%) CN:1 DL:1.2MiB ETA:7s]");
  const stats = getJobStats(102);
  assert.ok(stats);
  assert.strictEqual(stats.stage, "download");
  assert.strictEqual(stats.totalBytes, 10 * 1024 * 1024);
  assert.strictEqual(stats.downloadedBytes, Math.round(1.2 * 1024 * 1024));
  assert.strictEqual(stats.speedBps, Math.round(1.2 * 1024 * 1024));
  assert.strictEqual(stats.etaSeconds, 7);
});

test("records ffmpeg encoding speed and stage", () => {
  recordConversionStage(103);
  recordFfmpegLine(103, "speed=1.75x");
  const stats = getJobStats(103);
  assert.ok(stats);
  assert.strictEqual(stats.stage, "convert");
  assert.strictEqual(stats.encodingSpeed, 1.75);
  assert.strictEqual(stats.speedBps, null);
});

test("clears and prunes inactive job stats", () => {
  recordDownloadLine(104, "[download] 50.0% of 2.00MiB at 512.00KiB/s ETA 00:02");
  assert.ok(getJobStats(104));
  pruneJobStats(new Set([105]));
  assert.strictEqual(getJobStats(104), null);

  recordDownloadLine(105, "[download] 10.0% of 2.00MiB at 512.00KiB/s ETA 00:04");
  clearJobStats(105);
  assert.strictEqual(getJobStats(105), null);
});
