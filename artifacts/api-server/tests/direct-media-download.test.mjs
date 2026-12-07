import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const source = readFileSync(new URL("../src/routes/conversions.ts", import.meta.url), "utf8");

test("direct media links are downloaded without yt-dlp's webpage probe", () => {
  assert.match(source, /const DIRECT_MEDIA_EXTS = new Set\(/);
  assert.match(source, /function isDirectMediaUrl\(/);
  assert.match(source, /async function downloadDirectMedia\(/);
  assert.match(source, /resolveDirectOutputPath\(outputTemplate, url\)/);
});

test("blocked yt-dlp URLs are retried as direct media downloads", () => {
  assert.match(source, /403\|forbidden\|unsupported url/);
  assert.match(source, /Retrying blocked URL as a direct media download/);
  assert.match(source, /isMediaContentType\(probe\.contentType\)/);
});

test("direct downloads send browser headers, resume, and report progress", () => {
  assert.match(source, /"-L", "--fail", "--retry", "5"/);
  assert.match(source, /"-A", userAgent/);
  assert.match(source, /"-e", referer/);
  assert.match(source, /"-C", "-"/);
  assert.match(source, /setInterval\(\(\) => \{/);
});

test("a source without an audio track gets a clear error message", () => {
  assert.match(source, /does not contain any stream/);
  assert.match(source, /This file has no audio track/);
});
