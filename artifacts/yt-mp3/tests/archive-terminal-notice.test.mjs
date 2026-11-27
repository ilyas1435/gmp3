import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { shouldNotifyArchiveTerminalStatus } from "../src/lib/archive-terminal-notice.ts";

test("restored terminal Archive.org jobs are silently cleared after refresh", () => {
  for (const status of ["done", "error", "cancelled"]) {
    assert.equal(shouldNotifyArchiveTerminalStatus(status, false), false);
  }
});

test("a terminal Archive.org result is announced once in the page that observed the upload", () => {
  for (const status of ["done", "error", "cancelled"]) {
    assert.equal(shouldNotifyArchiveTerminalStatus(status, true), true);
  }
});

test("active Archive.org uploads do not produce terminal notifications", () => {
  assert.equal(shouldNotifyArchiveTerminalStatus("uploading", true), false);
});

test("the Archive.org controls no longer offer a retry action", async () => {
  const home = await readFile(new URL("../src/pages/home.tsx", import.meta.url), "utf8");
  const conversionsHook = await readFile(new URL("../src/hooks/use-conversions.ts", import.meta.url), "utf8");
  assert.doesNotMatch(home, /button-retry-archive-upload|handleRetryArchiveUpload|Retry the failed files to continue/);
  assert.doesNotMatch(conversionsHook, /\/api\/archive\/retry\//);
});
