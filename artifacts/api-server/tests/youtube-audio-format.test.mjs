import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import test from "node:test";
import {
  buildYouTubeAudioFormat,
  buildYouTubeSmallAudioAttempts,
  buildYouTubeVideoAudioFormat,
} from "../src/lib/youtube-audio-format.ts";

const selectWithBundledYtDlp = (selector, formats) => JSON.parse(execFileSync(
  "python3",
  ["-c", `
import json
import sys
sys.path.insert(0, "bin/yt-dlp")
from yt_dlp import YoutubeDL

ydl = YoutubeDL({"quiet": True, "no_warnings": True})
selector = ydl.build_format_selector(sys.argv[1])
formats = json.load(sys.stdin)
selected = list(selector({
    "formats": formats,
    "incomplete_formats": False,
    "has_merged_format": True,
}))
print(json.dumps([fmt["format_id"] for fmt in selected]))
`, selector],
  { input: JSON.stringify(formats), encoding: "utf8" },
));

const audio = (format_id, language, language_preference) => ({
  format_id, ext: "m4a", acodec: "mp4a.40.2", vcodec: "none",
  url: `https://example.test/${format_id}`,
  language, language_preference, abr: 24, filesize: 2400,
});

test("separate attempts exhaust 139 across eligible tiers before 233 or dynamic 140", () => {
  const attempts = buildYouTubeSmallAudioAttempts("original");
  assert.deepEqual(attempts.map((attempt) => attempt.label), ["audio 139", "audio 233", "smallest remaining audio"]);
  assert.deepEqual(selectWithBundledYtDlp(attempts[0].format, [
    audio("139", "ar", -1), audio("140", "ar", 10),
  ]), ["139"]);
  assert.deepEqual(selectWithBundledYtDlp(attempts[1].format, [
    audio("233", "ar", -1), audio("140", "ar", 10),
  ]), ["233"]);
  assert.deepEqual(selectWithBundledYtDlp(attempts[2].format, [
    audio("139", "ar", 10), audio("233", "ar", 10), audio("140", "ar", 10),
  ]), ["140"]);
});

test("separate fixed candidates retain requested-language and original-only fallback filters", () => {
  for (const attempt of buildYouTubeSmallAudioAttempts("ar")) {
    assert.deepEqual(selectWithBundledYtDlp(attempt.format, [
      audio("139", "fr", -1), audio("233", "fr", -1), audio("140", "fr", -1),
    ]), []);
  }
  assert.deepEqual(selectWithBundledYtDlp(buildYouTubeSmallAudioAttempts("ar")[0].format, [
    audio("139", "ar-EG", -1), audio("140", "en", 10),
  ]), ["139"]);
});

test("size-first sorting picks tiny audio rather than a larger high-quality stream", () => {
  const selected = JSON.parse(execFileSync("python3", ["-c", `
import json, sys
sys.path.insert(0, "bin/yt-dlp")
from yt_dlp import YoutubeDL
ydl = YoutubeDL({"quiet": True, "no_warnings": True, "format_sort_force": True, "format_sort": ["size", "abr", "asr", "tbr"]})
info = {"formats": json.load(sys.stdin)}
ydl.sort_formats(info)
pick = ydl.build_format_selector(sys.argv[1])
print(json.dumps([f["format_id"] for f in pick({"formats": info["formats"], "incomplete_formats": False, "has_merged_format": True})]))
`, buildYouTubeAudioFormat("original")], {
    input: JSON.stringify([
      { ...audio("large-webm", "ar", 10), ext: "webm", acodec: "opus", abr: 32, filesize: 16000 },
      { ...audio("small-m4a", "ar", 10), abr: 128, filesize: 4000 },
    ]), encoding: "utf8",
  }));
  assert.deepEqual(selected, ["small-m4a"]);
});

test("format 139 wins before larger dynamic audio when it is available", () => {
  const formats = [
    { ...audio("251", "en", 10), ext: "webm", acodec: "opus", filesize: 32000000 },
    { ...audio("140", "en", 10), filesize: 26000000 },
    { ...audio("139", "en", 10), filesize: 14000000 },
  ];
  assert.deepEqual(selectWithBundledYtDlp(buildYouTubeAudioFormat("original"), formats), ["139"]);
});

test("format 233 is the second fixed low-size fallback when 139 is missing", () => {
  const formats = [
    { ...audio("251", "en", 10), ext: "webm", acodec: "opus", filesize: 32000000 },
    { ...audio("233", "en", 10), filesize: 18000000 },
  ];
  assert.deepEqual(selectWithBundledYtDlp(buildYouTubeAudioFormat("original"), formats), ["233"]);
});
const combined = (format_id, language, language_preference) => ({
  format_id, ext: "mp4", acodec: "mp4a.40.2", vcodec: "avc1",
  url: `https://example.test/${format_id}`,
  language, language_preference, abr: 24, filesize: 2400,
});
const video = (format_id) => ({
  format_id, ext: "mp4", acodec: "none", vcodec: "avc1", height: 720, filesize: 4000,
  url: `https://example.test/${format_id}`,
});

test("requested language is selected before the original and all other dubs", () => {
  const formats = [
    audio("french", "fr", -1),
    audio("original", "en", 10),
    audio("arabic", "ar", -1),
  ];
  assert.deepEqual(selectWithBundledYtDlp(buildYouTubeAudioFormat("ar"), formats), ["arabic"]);
});

test("regional variants of the requested language match the selected base language", () => {
  const formats = [
    audio("original", "en", 10),
    audio("arabic-eg", "ar-EG", -1),
    audio("french", "fr", -1),
  ];
  assert.deepEqual(selectWithBundledYtDlp(buildYouTubeAudioFormat("ar"), formats), ["arabic-eg"]);
});

test("missing requested language falls back to explicitly marked original audio only", () => {
  const formats = [
    audio("french", "fr", -1),
    audio("default-german", "de", 5),
    audio("dubbed-english", "en", -1),
    audio("original", "en", 10),
  ];
  assert.deepEqual(selectWithBundledYtDlp(buildYouTubeAudioFormat("ar"), formats), ["original"]);
});

test("audio-only selection never accepts a combined audio/video format", () => {
  assert.deepEqual(
    selectWithBundledYtDlp(buildYouTubeAudioFormat("ar"), [
      combined("original-combined", "en", 10),
      combined("arabic-combined", "ar-EG", -1),
    ]),
    [],
  );
  assert.deepEqual(
    selectWithBundledYtDlp(buildYouTubeAudioFormat("ar"), [audio("arabic-audio", "ar", -1), combined("combined", "ar", -1)]),
    ["arabic-audio"],
  );
});

test("it fails closed when neither the requested language nor original is identifiable", () => {
  const formats = [
    audio("french", "fr", -1),
    audio("unknown", undefined, undefined),
    audio("default-german", "de", 5),
  ];
  assert.deepEqual(selectWithBundledYtDlp(buildYouTubeAudioFormat("ar"), formats), []);
});

test("original mode prefers marked tracks then supports an unmarked single-language source", () => {
  const defaultOnly = [
    audio("french", "fr", -1),
    audio("default", "ar", 5),
  ];
  assert.deepEqual(selectWithBundledYtDlp(buildYouTubeAudioFormat("original"), defaultOnly), ["default"]);

  const formats = [
    audio("unmarked-arabic", "ar", -1),
    audio("unmarked-arabic-alt", "ar", undefined),
  ];
  assert.equal(selectWithBundledYtDlp(buildYouTubeAudioFormat("original"), formats).length, 1);

  assert.deepEqual(
    selectWithBundledYtDlp(buildYouTubeAudioFormat("original"), [audio("default", "ar", 5), audio("original", "en", 10)]),
    ["original"],
  );
});

test("a requested dub still refuses an unmarked source when its language is missing", () => {
  assert.deepEqual(
    selectWithBundledYtDlp(buildYouTubeAudioFormat("en"), [
      audio("unmarked-arabic", "ar", -1),
      audio("default-arabic", "ar", 5),
    ]),
    [],
  );
});

test("every selected-language selector ends in original-only filters with no global fallback", () => {
  const selector = buildYouTubeAudioFormat("ar");
  assert.equal(
    selector,
    "139[language^=ar]/233[language^=ar]/worstaudio[ext=m4a][language^=ar]/worstaudio[language^=ar]/139[language_preference=10]/233[language_preference=10]/worstaudio[ext=m4a][language_preference=10]/worstaudio[language_preference=10]",
  );
  assert.doesNotMatch(selector, /(?:^|\/)(?:139|233)(?:\/|$)/);
  assert.doesNotMatch(selector, /(?:^|\/)best(?:\[|$)/);
  assert.doesNotMatch(selector, /language_preference[><]0/);
});

test("Original mode alone has a final fallback for unlabeled YouTube audio formats", () => {
  assert.equal(
    buildYouTubeAudioFormat("original"),
    "139[language_preference=10]/233[language_preference=10]/worstaudio[ext=m4a][language_preference=10]/worstaudio[language_preference=10]/139[language_preference=5]/233[language_preference=5]/worstaudio[ext=m4a][language_preference=5]/worstaudio[language_preference=5]/139/233/worstaudio[ext=m4a]/worstaudio",
  );
});

test("combined formats are eligible only in the explicit video/audio fallback", () => {
  assert.deepEqual(
    selectWithBundledYtDlp(buildYouTubeVideoAudioFormat("original"), [combined("format18", "en", 10)]),
    ["format18"],
  );
});

test("the video-plus-audio fallback keeps the requested language filters", () => {
  const selector = buildYouTubeVideoAudioFormat("ar");
  assert.equal(
    selector,
    "bestvideo+bestaudio[language^=ar]/best[language^=ar]/bestvideo+bestaudio[language_preference=10]/best[language_preference=10]",
  );
  assert.doesNotMatch(selector, /\/(?:bestvideo\+bestaudio|best)(?:\/|$)/);
});

test("the video-plus-audio fallback allows the marked original in Original mode", () => {
  assert.equal(
    buildYouTubeVideoAudioFormat("original"),
    "bestvideo+bestaudio[language_preference=10]/best[language_preference=10]/bestvideo+bestaudio[language_preference=5]/best[language_preference=5]/bestvideo+bestaudio/best",
  );
  const selected = selectWithBundledYtDlp(buildYouTubeVideoAudioFormat("original"), [
    video("720p"),
    audio("dub", "ar", -1),
    audio("original", "en", 10),
  ]);
  assert.deepEqual(selected, ["720p+original"]);
});

test("invalid language values are rejected rather than interpolated into yt-dlp selectors", () => {
  assert.throws(() => buildYouTubeAudioFormat("ar]/best"), /Unsupported YouTube audio language/);
});

test("higher-quality audio recovery explicitly uses bestaudio without combined formats", () => {
  assert.equal(buildYouTubeAudioFormat("ar", "bestaudio"), "bestaudio[language^=ar]/bestaudio[language_preference=10]");
  assert.equal(buildYouTubeAudioFormat("original", "bestaudio"), "bestaudio[language_preference=10]/bestaudio[language_preference=5]/bestaudio");
});
