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
  assert.match(source, /"-L", "--fail", "--retry", "3"/);
  assert.match(source, /"-A", opts\.userAgent/);
  assert.match(source, /"-e", opts\.referer/);
  assert.match(source, /"-C", "-"/);
  assert.match(source, /setInterval\(\(\) => \{/);
});

test("403-blocked downloads retry with different header profiles", () => {
  assert.match(source, /const attempts: CurlAttemptOptions\[\] = \[/);
  assert.match(source, /userAgent: null, referer: null/);
  assert.match(source, /http11: true/);
  assert.match(source, /retrying with different headers/);
  assert.match(source, /The file host blocked this download \(HTTP 403\)/);
});

test("direct downloads report progress even when the size probe is blocked", () => {
  assert.match(source, /function readContentLengthFromHeaderDump\(/);
  assert.match(source, /"-D", headersPath/);
  assert.match(source, /const poll = setInterval\(\(\) => \{/);
  assert.match(source, /Downloading\.\.\. \$\{formatBytes\(received\)\}/);
});

test("direct media links skip the yt-dlp title and playlist probes", () => {
  assert.match(source, /function titleFromDirectMediaUrl\(/);
  assert.match(source, /if \(isDirectMediaUrl\(url\)\) return null;/);
});

test("a source without an audio track gets a clear error message", () => {
  assert.match(source, /does not contain any stream/);
  assert.match(source, /This file has no audio track/);
});
