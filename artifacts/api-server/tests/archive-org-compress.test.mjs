import assert from "node:assert/strict";
import test from "node:test";
import {
  archiveOrgMemberTarget,
  parseArchiveOrgCompressUrl,
  selectArchiveOrgCompressFiles,
} from "../src/lib/archive-org-compress.ts";

test("parseArchiveOrgCompressUrl extracts identifier and requested formats", () => {
  const parsed = parseArchiveOrgCompressUrl(
    "https://archive.org/compress/Sharh_Ma3arij_al-Qaboul/formats=VBR%20MP3&file=/Sharh_Ma3arij_al-Qaboul.zip",
  );
  assert.deepEqual(parsed, { identifier: "Sharh_Ma3arij_al-Qaboul", formats: ["VBR MP3"] });
});

test("parseArchiveOrgCompressUrl rejects non-compress and non-archive URLs", () => {
  assert.equal(parseArchiveOrgCompressUrl("https://archive.org/download/foo/foo.zip"), null);
  assert.equal(parseArchiveOrgCompressUrl("https://example.com/compress/foo/formats=MP3"), null);
  assert.equal(parseArchiveOrgCompressUrl("not a url"), null);
});

test("selectArchiveOrgCompressFiles picks matching media files and builds download URLs", () => {
  const files = [
    { name: "002.mp3", format: "VBR MP3", size: "9516458", md5: "FF4696F24606AADE708AEF965B65EA04" },
    { name: "001.mp3", format: "VBR MP3", size: "10799282", md5: "b528dd612356aa0b2e9e056ce29d18ce" },
    { name: "cover.jpg", format: "JPEG", size: "1234", md5: "00000000000000000000000000000000" },
    { name: "notes.txt", format: "Text", size: "10" },
    { name: "001.mp3", format: "VBR MP3", size: "1" },
  ];
  const selected = selectArchiveOrgCompressFiles("item", files, ["VBR MP3"]);
  assert.deepEqual(selected, [
    {
      name: "001.mp3",
      url: "https://archive.org/download/item/001.mp3",
      sizeBytes: 10799282,
      md5: "b528dd612356aa0b2e9e056ce29d18ce",
    },
    {
      name: "002.mp3",
      url: "https://archive.org/download/item/002.mp3",
      sizeBytes: 9516458,
      md5: "ff4696f24606aade708aef965b65ea04",
    },
  ]);
});

test("archiveOrgMemberTarget rejects unsafe member names and keeps nested paths", () => {
  const dir = "/tmp/gmp3-extract";
  assert.equal(archiveOrgMemberTarget(dir, "001.mp3"), "/tmp/gmp3-extract/001.mp3");
  assert.equal(archiveOrgMemberTarget(dir, "cd1/001.mp3"), "/tmp/gmp3-extract/cd1/001.mp3");
  assert.equal(archiveOrgMemberTarget(dir, "../evil.mp3"), null);
  assert.equal(archiveOrgMemberTarget(dir, "/etc/passwd"), null);
});
