import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/routes/conversions.ts", import.meta.url), "utf8");

test("archive downloads use aria2c with parallel range connections", () => {
  assert.match(source, /function runAria2cDownload\(/);
  assert.match(source, /const httpConnections = networkSettings\.otherHttpConnections;/);
  assert.match(source, /`-x\$\{httpConnections\}`/);
  assert.match(source, /`-s\$\{httpConnections\}`/);
  assert.match(source, /"--file-allocation=none"/);
  assert.match(source, /"-d", dirname\(targetPath\)/);
  assert.match(source, /"-o", basename\(targetPath\)/);
});

test("archive downloads still fall back to the single-stream fetch path", () => {
  assert.match(source, /type ArchiveAriaOutcome = "ok" \| "unavailable" \| "failed"/);
  assert.match(source, /if \(ariaOutcome === "ok"\)/);
  assert.match(source, /if \(ariaOutcome !== "unavailable" \|\| existsSync\(ariaControlPath\)\)/);
  assert.match(source, /Range: `bytes=\$\{existingBytes\}-`/);
});

test("aria2c partial state is cleared before a sequential fallback", () => {
  assert.match(source, /const ariaControlPath = `\$\{partialPath\}\.aria2`/);
  assert.match(source, /safeUnlink\(ariaControlPath\)/);
});

test("archive progress only writes when the percentage changes", () => {
  assert.match(source, /if \(clamped === lastPct\.value\) return;/);
  assert.match(source, /function reportArchiveDownloadProgress\(/);
  assert.match(source, /\.coalesce\(`conversion:\$\{jobId\}`\)/);
});

test("aria2c cancellation is treated as a cancelled job, not a fallback", () => {
  assert.match(source, /if \(activeJobs\.get\(jobId\)\?\.cancelled\) \{\s*reject\(new Error\("Cancelled"\)\);/);
  assert.match(source, /if \(activeJobs\.get\(jobId\)\?\.cancelled\) return Promise\.reject\(new Error\("Cancelled"\)\);/);
});
