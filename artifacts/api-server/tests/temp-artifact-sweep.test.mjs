import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, mkdirSync, rmSync, utimesSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MIN_STALE_AGE_MS, sweepTempArtifacts } from "../src/lib/temp-artifact-sweep.ts";

const HOUR = 60 * 60 * 1000;

function makeDir() {
  return mkdtempSync(join(tmpdir(), "gmp3-sweep-"));
}

function touch(dir, name, size, ageMs) {
  const path = join(dir, name);
  writeFileSync(path, Buffer.alloc(size, 1));
  const seconds = (Date.now() - ageMs) / 1000;
  utimesSync(path, seconds, seconds);
  return path;
}

test("removes stale partial downloads and leftover raw sources", () => {
  const dir = makeDir();
  try {
    const part = touch(dir, "12_raw.mp4.part", 2048, 2 * HOUR);
    const headers = touch(dir, "12_raw.mp4.part.headers", 64, 2 * HOUR);
    const raw = touch(dir, "12_raw.mp4", 4096, 2 * HOUR);
    const kept = touch(dir, "12_song.mp3", 1024, 2 * HOUR);

    const result = sweepTempArtifacts([dir], new Set(), Date.now());

    assert.deepEqual(result.removed.sort(), [headers, part, raw].sort());
    assert.equal(result.bytes, 2048 + 64 + 4096);
    assert.equal(existsSync(kept), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("keeps recent artifacts so a resuming download can continue", () => {
  const dir = makeDir();
  try {
    const fresh = touch(dir, "3_raw.webm.part", 512, MIN_STALE_AGE_MS / 2);
    const result = sweepTempArtifacts([dir], new Set(), Date.now());
    assert.deepEqual(result.removed, []);
    assert.equal(existsSync(fresh), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("keeps artifacts that belong to active conversions", () => {
  const dir = makeDir();
  try {
    const active = touch(dir, "7_raw.m4a.part", 1024, 2 * HOUR);
    const orphan = touch(dir, "8_raw.m4a.part", 1024, 2 * HOUR);

    const result = sweepTempArtifacts([dir], new Set([7]), Date.now());

    assert.deepEqual(result.removed, [orphan]);
    assert.equal(existsSync(active), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("sweeps every uploads directory and ignores missing ones", () => {
  const first = makeDir();
  const second = makeDir();
  try {
    const a = touch(first, "1_raw.mp4", 10, 2 * HOUR);
    const b = touch(second, "2_pl1_raw.mp4", 20, 2 * HOUR);

    const result = sweepTempArtifacts([first, join(second, "missing"), second], new Set(), Date.now());

    assert.deepEqual(result.removed.sort(), [a, b].sort());
    assert.equal(result.bytes, 30);
  } finally {
    rmSync(first, { recursive: true, force: true });
    rmSync(second, { recursive: true, force: true });
  }
});

test("leaves finished MP3s and unrelated files untouched", () => {
  const dir = makeDir();
  mkdirSync(join(dir, "nested"), { recursive: true });
  try {
    const mp3 = touch(dir, "5_song.mp3", 100, 5 * HOUR);
    const zip = touch(dir, "6_group.zip", 100, 5 * HOUR);
    touch(join(dir, "nested"), "inner.mp3", 10, 5 * HOUR);

    const result = sweepTempArtifacts([dir], new Set(), Date.now());

    assert.deepEqual(result.removed, []);
    assert.equal(existsSync(mp3), true);
    assert.equal(existsSync(zip), true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
