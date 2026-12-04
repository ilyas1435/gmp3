import test from "node:test";
import assert from "node:assert/strict";
import { selectSmallestNewPipeAudio } from "../src/lib/youtube-newpipe.ts";

const audio = (overrides = {}) => ({
  url: "https://rr1---sn.example.googlevideo.com/audio",
  format: "webm",
  codec: "opus",
  bitrate: 128_000,
  itag: 251,
  language: "en",
  trackType: "ORIGINAL",
  ...overrides,
});

test("selects the lowest-bitrate original audio regardless of codec", () => {
  const selected = selectSmallestNewPipeAudio([
    audio(),
    audio({ format: "m4a", codec: "mp4a.40.5", bitrate: 48_000, itag: 139 }),
    audio({ format: "m4a", bitrate: 32_000, language: "ar", trackType: "DUBBED", itag: 140 }),
  ], "original");
  assert.equal(selected?.itag, 139);
});

test("prefers the requested language and falls back only to original", () => {
  const streams = [
    audio({ itag: 139, language: "en", bitrate: 48_000 }),
    audio({ itag: 140, language: "ar", trackType: "DUBBED", bitrate: 96_000 }),
    audio({ itag: 141, language: "fr", trackType: "DUBBED", bitrate: 32_000 }),
  ];
  assert.equal(selectSmallestNewPipeAudio(streams, "ar-EG")?.itag, 140);
  assert.equal(selectSmallestNewPipeAudio(streams, "de")?.itag, 139);
});

test("uses M4A for equal bitrates and ignores unsupported streams", () => {
  const selected = selectSmallestNewPipeAudio([
    audio({ format: "flac", bitrate: 32_000, itag: 999 }),
    audio({ format: "webm", bitrate: 48_000, itag: 251 }),
    audio({ format: "m4a", codec: "mp4a.40.5", bitrate: 48_000, itag: 139 }),
  ], "original");
  assert.equal(selected?.itag, 139);
  assert.equal(selectSmallestNewPipeAudio([audio({ bitrate: -1 })], "original"), undefined);
});
