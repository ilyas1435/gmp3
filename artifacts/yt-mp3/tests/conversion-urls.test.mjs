import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { isYouTubeCollectionUrl, parseConversionUrls } from "../src/lib/conversion-urls.ts";

const homeSource = await readFile(new URL("../src/pages/home.tsx", import.meta.url), "utf8");

test("keeps commas inside a direct HLS URL", () => {
  const hlsUrl = "https://media.example.test/hls/track_,l,n,.urlset/master.m3u8?token=fake&audio=1";
  assert.deepEqual(parseConversionUrls(hlsUrl), [hlsUrl]);
});

test("splits multiple HTTP links at a comma separator", () => {
  assert.deepEqual(
    parseConversionUrls("https://one.example/video, https://two.example/watch"),
    ["https://one.example/video", "https://two.example/watch"],
  );
});

test("splits newline-separated links and preserves query commas", () => {
  assert.deepEqual(
    parseConversionUrls("https://one.example/watch?tracks=a,b\nhttps://two.example/live.m3u8"),
    ["https://one.example/watch?tracks=a,b", "https://two.example/live.m3u8"],
  );
});

test("ignores empty entries around link separators", () => {
  assert.deepEqual(parseConversionUrls("  \nhttps://one.example/a,\n,https://two.example/b  "), [
    "https://one.example/a",
    "https://two.example/b",
  ]);
});

test("submission and visible link count share the comma-safe parser", () => {
  assert.match(homeSource, /new Set\(parseConversionUrls\(url\)\)/);
  assert.match(homeSource, /submittedUrlCount = parseConversionUrls\(url\)/);
  assert.equal(homeSource.includes('url.split(",")'), false);
});

test("mixed URL batches reject YouTube playlists and channel tabs before starting a job", () => {
  assert.match(homeSource, /urls\.some\(isYouTubeCollectionUrl\)/);
  assert.match(homeSource, /Submit each collection on its own/);
  for (const url of [
    "https://youtube.com/playlist?list=PL1234567890",
    "https://www.youtube.com/@thmanyahPodcasts",
    "https://www.youtube.com/@afikra/podcasts",
  ]) assert.equal(isYouTubeCollectionUrl(url), true, url);
  for (const url of [
    "https://youtu.be/abcdefghijk",
    "https://www.youtube.com/watch?v=abcdefghijk",
    "https://example.com/playlist",
  ]) assert.equal(isYouTubeCollectionUrl(url), false, url);
});
