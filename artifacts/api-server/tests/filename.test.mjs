import assert from "node:assert/strict";
import test from "node:test";

import {
  MAX_SANITIZED_FILENAME_BYTES,
  sanitizeDownloadFilename,
  sanitizeFilename,
  truncateToFilenameBytes,
  utf8ByteLength,
} from "../src/lib/filename.ts";
import { playlistTrackFilename } from "../src/lib/playlist-retry.ts";

const byteLength = (value) => Buffer.byteLength(value, "utf8");

test("sanitizeFilename keeps short ASCII titles unchanged", () => {
  assert.equal(sanitizeFilename('My Song: "Live" / 2024?'), "My_Song_Live_2024");
  assert.equal(sanitizeFilename("a".repeat(200)).length, MAX_SANITIZED_FILENAME_BYTES);
});

test("sanitizeDownloadFilename keeps spaces but still caps by bytes", () => {
  assert.equal(sanitizeDownloadFilename("My Song Title"), "My Song Title");
  assert.equal(byteLength(sanitizeDownloadFilename("ب".repeat(200))), MAX_SANITIZED_FILENAME_BYTES);
});

test("byte truncation never splits a multi-byte character", () => {
  // Arabic = 2 bytes/char, emoji = 4 bytes/char.
  assert.equal(byteLength(sanitizeFilename("ب".repeat(200))), MAX_SANITIZED_FILENAME_BYTES);
  assert.equal([...sanitizeFilename("😀".repeat(100))].length, 45);
  assert.equal(truncateToFilenameBytes("ab😀cd", 5), "ab");
  assert.equal(truncateToFilenameBytes("ab😀cd", 6), "ab😀");
});

test("the Facebook Reels title that failed with ENAMETOOLONG now fits", () => {
  // Regression: job 94's Arabic title produced a 290-byte filename
  // (ffmpeg exit 220, "File name too long"). The final name and ffmpeg's
  // ".part.mp3" intermediate must both stay within the 255-byte limit.
  const title = "68K views · 12K reactions | همّا عشرة؛ الصايع النضيف! مش لازم تبقى ضعيف ولا مظلوم. ممكن تلعب. من غير ما تغلط. حتى لو خسرت. مفيش اعذار. الصايع النضيف. #خالد_حبيب_تفاءل | Khaled Habib";
  const fileName = `94_${sanitizeFilename(title)}.mp3`;
  assert.ok(byteLength(fileName) <= 255, `filename is ${byteLength(fileName)} bytes`);
  assert.ok(byteLength(fileName.replace(/\.mp3$/, ".part.mp3")) <= 255);
});

test("playlistTrackFilename stays within NAME_MAX even for oversized titles", () => {
  const name = playlistTrackFilename(123456, 999, "ب".repeat(300));
  assert.ok(name.endsWith(".mp3"));
  assert.ok(utf8ByteLength(name) <= 255 - ".part".length, `name is ${utf8ByteLength(name)} bytes`);
  assert.equal(playlistTrackFilename(115, 0, "Track_Name"), "115_001_Track_Name.mp3");
});
