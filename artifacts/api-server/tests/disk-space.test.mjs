import assert from "node:assert/strict";
import test from "node:test";
import {
  CLOUD_SHELL_HOME_CAPACITY_BYTES,
  getDiskSpaceMetrics,
  getFilesystemDiskSpaceMetrics,
} from "../src/lib/disk-space.ts";

test("Cloud Shell usage is measured against its persistent 5 GB home storage", () => {
  const homeUsedBytes = 2 * 1024 * 1024 * 1024;
  assert.deepEqual(
    getDiskSpaceMetrics({
      cloudShell: true,
      homeUsedBytes,
      filesystemTotalBytes: 500 * 1024 ** 3,
      filesystemUsedBytes: 100 * 1024 ** 3,
      filesystemFreeBytes: 400 * 1024 ** 3,
      uploadsDirBytes: 128 * 1024 * 1024,
    }),
    {
      totalBytes: CLOUD_SHELL_HOME_CAPACITY_BYTES,
      usedBytes: homeUsedBytes,
      freeBytes: CLOUD_SHELL_HOME_CAPACITY_BYTES - homeUsedBytes,
      uploadsDirBytes: 128 * 1024 * 1024,
      storageScope: "cloud-shell-home",
    },
  );
});

test("non-Cloud-Shell environments report the filesystem containing uploads", () => {
  assert.deepEqual(
    getDiskSpaceMetrics({
      cloudShell: false,
      homeUsedBytes: 4 * 1024 ** 3,
      filesystemTotalBytes: 100 * 1024 ** 3,
      filesystemUsedBytes: 25 * 1024 ** 3,
      filesystemFreeBytes: 75 * 1024 ** 3,
      uploadsDirBytes: 512,
    }),
    {
      totalBytes: 100 * 1024 ** 3,
      usedBytes: 25 * 1024 ** 3,
      freeBytes: 75 * 1024 ** 3,
      uploadsDirBytes: 512,
      storageScope: "filesystem",
    },
  );
});

test("ephemeral /tmp storage reports its own filesystem instead of the home quota", () => {
  assert.deepEqual(
    getFilesystemDiskSpaceMetrics(8 * 1024 ** 3, 3 * 1024 ** 3, 5 * 1024 ** 3, 1024),
    {
      totalBytes: 8 * 1024 ** 3,
      usedBytes: 3 * 1024 ** 3,
      freeBytes: 5 * 1024 ** 3,
      uploadsDirBytes: 1024,
      storageScope: "filesystem",
    },
  );
});

test("Cloud Shell usage never reports negative free space", () => {
  const result = getDiskSpaceMetrics({
    cloudShell: true,
    homeUsedBytes: CLOUD_SHELL_HOME_CAPACITY_BYTES + 1,
    filesystemTotalBytes: 1,
    filesystemUsedBytes: 1,
    filesystemFreeBytes: 0,
    uploadsDirBytes: 0,
  });
  assert.equal(result.freeBytes, 0);
  assert.equal(result.usedBytes, CLOUD_SHELL_HOME_CAPACITY_BYTES + 1);
});
