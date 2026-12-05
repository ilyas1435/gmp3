import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { isYouTubeCollectionUrl } from "../src/lib/youtube-channel.ts";

const conversionsRoute = readFileSync(new URL("../src/routes/conversions.ts", import.meta.url), "utf8");

test("recognizes playlist and channel-tab URLs as collection links", () => {
  for (const url of [
    "https://youtube.com/playlist?list=PL1234567890",
    "https://www.youtube.com/@thmanyahPodcasts",
    "https://www.youtube.com/@afikra/podcasts",
  ]) assert.equal(isYouTubeCollectionUrl(url), true, url);
});

test("does not classify individual videos or non-YouTube URLs as collections", () => {
  for (const url of [
    "https://youtu.be/abcdefghijk",
    "https://www.youtube.com/watch?v=abcdefghijk",
    "https://example.com/playlist",
  ]) assert.equal(isYouTubeCollectionUrl(url), false, url);
});

test("the API rejects collection links inside multi-URL jobs before creating them", () => {
  assert.match(conversionsRoute, /normalizedUrls\.length > 1 && normalizedUrls\.some\(isYouTubeCollectionUrl\)/);
  assert.match(conversionsRoute, /Submit YouTube playlists and channel links separately/);
});
