import test from "node:test";
import assert from "node:assert/strict";
import {
  isSoundCloudUrl,
  normalizeSoundCloudPlaylistInfo,
  normalizeSoundCloudText,
  normalizeSoundCloudTitle,
  parseSoundCloudJsonOutput,
} from "../src/lib/soundcloud-metadata.ts";

test("SoundCloud playlist JSON keeps Arabic, emoji, and other Unicode titles intact", () => {
  const data = parseSoundCloudJsonOutput(JSON.stringify({
    title: "قائمة\tصيفية\n🎧",
    entries: [
      {
        id: 123,
        title: "أغنية عربية 🌙",
        webpage_url: "https://soundcloud.com/artist/arabic-song",
      },
      {
        id: "track-jp",
        title: "夜の音楽",
        url: "https://soundcloud.com/artist/japanese-song",
      },
    ],
  }));

  assert.ok(data);
  assert.deepEqual(normalizeSoundCloudPlaylistInfo(data, "https://soundcloud.com/artist/sets/summer"), {
    name: "قائمة صيفية 🎧",
    entries: [
      { id: "123", title: "أغنية عربية 🌙", url: "https://soundcloud.com/artist/arabic-song" },
      { id: "track-jp", title: "夜の音楽", url: "https://soundcloud.com/artist/japanese-song" },
    ],
  });
});

test("missing and placeholder titles become clear names instead of NA or None", () => {
  assert.equal(normalizeSoundCloudTitle({ title: "NA" }), "Untitled SoundCloud track");
  assert.equal(normalizeSoundCloudTitle({ title: "None" }, "SoundCloud track 2"), "SoundCloud track 2");
  assert.equal(normalizeSoundCloudTitle({ title: null, fulltitle: "  Full track name  " }), "Full track name");

  const playlist = normalizeSoundCloudPlaylistInfo({
    title: "None",
    entries: [
      { id: "missing-title", title: "NA", url: "https://soundcloud.com/artist/one" },
      { id: "missing-field", url: "https://soundcloud.com/artist/two" },
    ],
  }, "https://soundcloud.com/artist/sets/missing-names");

  assert.deepEqual(playlist, {
    name: "SoundCloud playlist (2 tracks)",
    entries: [
      { id: "missing-title", title: "SoundCloud track 1", url: "https://soundcloud.com/artist/one" },
      { id: "missing-field", title: "SoundCloud track 2", url: "https://soundcloud.com/artist/two" },
    ],
  });
  assert.ok(!playlist.name.includes("None"));
  assert.ok(playlist.entries.every((entry) => !["NA", "None"].includes(entry.title)));
});

test("title normalization composes Unicode and removes control characters", () => {
  assert.equal(normalizeSoundCloudText("Cafe\u0301\tmix"), "Café mix");
  assert.equal(normalizeSoundCloudText("  n/a  "), undefined);
  assert.equal(normalizeSoundCloudPlaylistInfo({ entries: [] }, "https://soundcloud.com/a/set"), null);
  assert.equal(parseSoundCloudJsonOutput("yt-dlp diagnostic without JSON"), undefined);
});

test("SoundCloud host detection accepts its subdomains but not unrelated sites", () => {
  assert.equal(isSoundCloudUrl("https://soundcloud.com/artist/track"), true);
  assert.equal(isSoundCloudUrl("https://on.soundcloud.com/short-link"), true);
  assert.equal(isSoundCloudUrl("https://snd.sc/short-link"), true);
  assert.equal(isSoundCloudUrl("https://example.com/track"), false);
});
