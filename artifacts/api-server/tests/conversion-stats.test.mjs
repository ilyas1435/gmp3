import assert from "node:assert/strict";
import test from "node:test";
import { parseSourceFormatLine, summarizeConversionStats } from "../src/lib/conversion-stats.ts";
import { shouldTryLargerYouTubeSource } from "../src/lib/youtube-download-recovery.ts";
import { createStorageCleanupService } from "../src/lib/storage-cleanup.ts";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

test("statistics sum successful sources and preserve missing historical measurements", () => {
  assert.deepEqual(summarizeConversionStats({
    processingStats: { startedAt: 1000, sources: { "001.mp3": 100, "002.mp3": 200 } },
    fileSizeBytes: 80, completedAt: new Date(4500),
  }), { sourceSizeBytes: 300, outputSizeBytes: 80, elapsedSeconds: 3.5, firstAudioSample: null });
  const firstAudioSample = {
    fileName: "001_track.mp3", sourceSizeBytes: 100, formatId: "251",
    codec: "opus", bitrateKbps: 32, sampleRateHz: 48000,
  };
  assert.deepEqual(summarizeConversionStats({
    processingStats: { startedAt: 1000, sources: {}, firstAudioSample },
    fileSizeBytes: 80, completedAt: new Date(4500),
  }).firstAudioSample, firstAudioSample);
  assert.deepEqual(summarizeConversionStats({ fileSizeBytes: 99, completedAt: new Date() }),
    { sourceSizeBytes: null, outputSizeBytes: 99, elapsedSeconds: null, firstAudioSample: null });
});

test("larger YouTube sources are restricted to recoverable source failures", () => {
  for (const message of [
    "RemoteDisconnected",
    "HTTP Error 403: Forbidden",
    "Requested format is not available",
    "YouTube did not expose a downloadable audio format; the requested format is not available",
  ]) {
    assert.equal(shouldTryLargerYouTubeSource(message), true, message);
  }
  for (const message of ["Sign in to confirm", "No space left on device", "Permission denied", "Unknown extraction error", "HTTP Error 403: cookies required"]) {
    assert.equal(shouldTryLargerYouTubeSource(message), false, message);
  }
});

test("the first source sample parses yt-dlp format, codec, bitrate, and sample rate", () => {
  assert.deepEqual(parseSourceFormatLine("FORMAT_SAMPLE:251|opus|32|48000"), {
    formatId: "251", codec: "opus", bitrateKbps: 32, sampleRateHz: 48000,
  });
  assert.deepEqual(parseSourceFormatLine("FORMAT_SAMPLE:NA|NA|NA|NA"), {});
  assert.equal(parseSourceFormatLine("not a format record"), null);
});

test("cleanup removes raw and partial audio, never completed or active files", () => {
  const root = mkdtempSync(join(tmpdir(), "gmp3-safe-"));
  try {
    const uploads = join(root, "uploads");
    mkdirSync(uploads);
    const removable = ["1_raw.webm", "2_item0_raw.m4a", "3_song.part.mp3", "4_raw.mp3", "8_multi0_raw.f140.m4a", "empty"];
    const retained = ["5_finished.mp3", "6_finished.zip", "7_raw.mp3"];
    for (const name of [...removable, ...retained]) writeFileSync(join(uploads, name), name === "empty" ? "" : "test audio");
    const service = createStorageCleanupService({ workingDirectory: root });
    const rows = [{ id: 7, status: "done", outputPath: join(uploads, "7_raw.mp3") }];
    assert.equal(service.clean([...rows, { id: 1, status: "downloading" }]).removedFiles, 0);
    const preview = service.preview(rows);
    assert.equal(preview.totalFiles, removable.length);
    const result = service.clean(rows);
    assert.equal(result.removedFiles, removable.length);
    for (const name of removable) assert.equal(existsSync(join(uploads, name)), false, name);
    for (const name of retained) assert.equal(existsSync(join(uploads, name)), true, name);
    assert.equal(service.preview(rows).totalFiles, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
