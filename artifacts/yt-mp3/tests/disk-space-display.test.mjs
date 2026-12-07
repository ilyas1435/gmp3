import assert from "node:assert/strict";
import test from "node:test";
import { getDiskSpaceDisplay } from "../src/lib/disk-space-display.ts";

test("calculates a rounded percentage from used and total bytes", () => {
  assert.equal(
    getDiskSpaceDisplay({ totalBytes: 1000, usedBytes: 375, freeBytes: 625 })?.usagePercent,
    38,
  );
});

test("represents an empty and a full disk without dividing by zero", () => {
  assert.equal(
    getDiskSpaceDisplay({ totalBytes: 1000, usedBytes: 0, freeBytes: 1000 })?.usagePercent,
    0,
  );
  assert.equal(
    getDiskSpaceDisplay({ totalBytes: 1000, usedBytes: 1000, freeBytes: 0 })?.usagePercent,
    100,
  );
  assert.equal(
    getDiskSpaceDisplay({ totalBytes: 0, usedBytes: 0, freeBytes: 0 }),
    null,
  );
});

test("omits the percentage for missing or invalid disk metrics", () => {
  assert.equal(getDiskSpaceDisplay(undefined), null);
  assert.equal(getDiskSpaceDisplay({ freeBytes: 0 }), null);
  assert.deepEqual(
    getDiskSpaceDisplay({ freeBytes: 0, uploadsDirBytes: 0 }),
    {
      freeBytes: null,
      totalBytes: null,
      usedBytes: null,
      uploadsDirBytes: 0,
      usagePercent: null,
      storageScope: null,
    },
  );
  assert.equal(
    getDiskSpaceDisplay({ totalBytes: 1000, usedBytes: -1, freeBytes: 1000 })?.usagePercent,
    null,
  );
  assert.equal(
    getDiskSpaceDisplay({ totalBytes: 1000, usedBytes: 1200, freeBytes: 0 })?.usagePercent,
    100,
  );
  assert.equal(
    getDiskSpaceDisplay({ totalBytes: Number.POSITIVE_INFINITY, usedBytes: 1, freeBytes: 0 }),
    null,
  );
});

test("keeps valid free space and converted-file size when total-disk data is absent", () => {
  assert.deepEqual(
    getDiskSpaceDisplay({ freeBytes: 2048, uploadsDirBytes: 512 }),
    {
      freeBytes: 2048,
      totalBytes: null,
      usedBytes: null,
      uploadsDirBytes: 512,
      usagePercent: null,
      storageScope: null,
    },
  );
});

test("shows a full bar if measured home usage exceeds the stated quota", () => {
  const display = getDiskSpaceDisplay({
    totalBytes: 100,
    usedBytes: 101,
    freeBytes: 0,
    storageScope: "cloud-shell-home",
  });
  assert.equal(display?.usagePercent, 100);
  assert.equal(display?.usedBytes, 101);
  assert.equal(display?.totalBytes, 100);
});
