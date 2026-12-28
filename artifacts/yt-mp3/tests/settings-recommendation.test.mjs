import assert from "node:assert/strict";
import test from "node:test";
import { recommendSettings } from "../src/lib/settings-recommendation.ts";

test("16-core / 12 GB host recommendation maximizes CPU and RAM safely", () => {
  const { values, rationale, notes } = recommendSettings({ cpuCount: 16, totalMemoryMB: 11951 });
  assert.equal(values.ffmpegConcurrency, 16);
  assert.equal(values.playlistConcurrency, 16);
  assert.equal(values.ffmpegCompressionLevel, 9);
  assert.equal(values.ffmpegLowCpuMode, false);
  assert.equal(values.aria2cEnabled, false);
  assert.equal(values.aria2cSplits, 4);
  assert.equal(values.youtubeFragmentConcurrency, 6);
  assert.equal("otherFragmentConcurrency" in values, false);
  assert.equal(values.otherHttpConnections, 6);
  assert.equal("ffmpegThreads" in values, false);
  assert.match(rationale, /16 CPU core\(s\)/);
  assert.match(rationale, /11\.7 GB RAM/);
  assert.match(rationale, /16 concurrent MP3 conversions/);
  assert.match(rationale, /single-threaded/i);
  assert.match(rationale, /Low-CPU mode off/);
  assert.equal(notes.some((note) => /single-threaded/i.test(note)), true);
});

test("RAM limits concurrent conversions while playlist concurrency stays at the safe cap", () => {
  const { values, notes } = recommendSettings({ cpuCount: 16, totalMemoryMB: 3000 });
  assert.equal(values.ffmpegConcurrency, 6);
  assert.equal(values.playlistConcurrency, 7);
  assert.equal(values.ffmpegLowCpuMode, false);
  assert.equal(values.aria2cEnabled, false);
  assert.equal(notes.some((note) => /RAM-limited/i.test(note)), true);
});

test("two-core / 2 GB host stays low-CPU with limited parallelism", () => {
  const { values } = recommendSettings({ cpuCount: 2, totalMemoryMB: 2048 });
  assert.equal(values.ffmpegConcurrency, 2);
  assert.equal(values.playlistConcurrency, 2);
  assert.equal(values.ffmpegCompressionLevel, 9);
  assert.equal(values.ffmpegLowCpuMode, true);
  assert.equal(values.aria2cEnabled, false);
  assert.equal(values.aria2cSplits, 4);
  assert.equal(values.youtubeFragmentConcurrency, 4);
  assert.equal("otherFragmentConcurrency" in values, false);
  assert.equal(values.otherHttpConnections, 4);
  assert.equal("ffmpegThreads" in values, false);
});

test("single-core / 1 GB host disables aria2c and stays single-job", () => {
  const { values } = recommendSettings({ cpuCount: 1, totalMemoryMB: 1024 });
  assert.equal(values.ffmpegConcurrency, 1);
  assert.equal(values.playlistConcurrency, 1);
  assert.equal(values.ffmpegCompressionLevel, 9);
  assert.equal(values.ffmpegLowCpuMode, true);
  assert.equal(values.aria2cEnabled, false);
  assert.equal(values.aria2cSplits, 4);
  assert.equal(values.youtubeFragmentConcurrency, 4);
  assert.equal("ffmpegThreads" in values, false);
});

test("missing or invalid machine values fall back safely", () => {
  for (const machine of [
    { cpuCount: 0, totalMemoryMB: 0 },
    { cpuCount: -4, totalMemoryMB: -100 },
    { cpuCount: Number.NaN, totalMemoryMB: undefined },
    { cpuCount: 16, totalMemoryMB: 1 },
  ]) {
    const { values, rationale } = recommendSettings(machine);
    assert.equal(Number.isFinite(values.ffmpegConcurrency), true);
    assert.equal(Number.isFinite(values.playlistConcurrency), true);
    assert.ok(values.ffmpegConcurrency >= 1 && values.ffmpegConcurrency <= 16);
    assert.ok(values.playlistConcurrency >= 1 && values.playlistConcurrency <= 16);
    assert.equal(values.ffmpegCompressionLevel, 9);
    assert.equal("ffmpegThreads" in values, false);
    assert.doesNotMatch(rationale, /NaN|undefined/);
  }
});

test("recommendations stay within API limits for varied machines", () => {
  for (const cores of [1, 2, 3, 4, 8, 16, 32, 64]) {
    for (const ramMB of [512, 1024, 2048, 3000, 4096, 8192, 11951, 65536]) {
      const { values } = recommendSettings({ cpuCount: cores, totalMemoryMB: ramMB });
      assert.ok(Number.isInteger(values.ffmpegConcurrency) && values.ffmpegConcurrency >= 1 && values.ffmpegConcurrency <= 16);
      assert.ok(Number.isInteger(values.playlistConcurrency) && values.playlistConcurrency >= 1 && values.playlistConcurrency <= 16);
      assert.ok(Number.isInteger(values.ffmpegCompressionLevel) && values.ffmpegCompressionLevel >= 0 && values.ffmpegCompressionLevel <= 9);
      assert.ok(Number.isInteger(values.aria2cSplits) && values.aria2cSplits >= 1 && values.aria2cSplits <= 16);
      assert.equal("otherFragmentConcurrency" in values, false);
      for (const key of ["youtubeFragmentConcurrency", "otherHttpConnections"]) {
        assert.ok(Number.isInteger(values[key]) && values[key] >= 1 && values[key] <= 16);
      }
      assert.equal(typeof values.ffmpegLowCpuMode, "boolean");
      assert.equal(typeof values.aria2cEnabled, "boolean");
      assert.equal("ffmpegThreads" in values, false);
      assert.equal(values.ffmpegConcurrency <= Math.max(1, Math.floor(cores)), true);
    }
  }
});
