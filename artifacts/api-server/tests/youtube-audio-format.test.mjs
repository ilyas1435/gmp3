import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import test from "node:test";
import {
  buildYouTubeAudioFormat,
  buildYouTubeVideoAudioFormat,
} from "../src/lib/youtube-audio-format.ts";

const bundledPython = new URL("../../../.venv/bin/python", import.meta.url);
const pythonBin = existsSync(bundledPython) ? bundledPython.pathname : "python3";

const selectWithBundledYtDlp = (selector, formats) => JSON.parse(execFileSync(
  pythonBin,
  ["-c", `
import glob
import json
import os
import sys
for candidate in ["bin/yt-dlp", *glob.glob("../../.venv/lib/python*/site-packages")]:
    if os.path.isdir(candidate):
        sys.path.insert(0, candidate)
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

test("YouTube never pins a player client just because cookies are configured", () => {
  const source = readFileSync(new URL("../src/routes/conversions.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /youtubeCookieClientArgs|player_client=/);
  assert.match(source, /jsRuntimeArgs[\s\S]*?--js-runtimes[\s\S]*?node/);
});

test("YouTube uses one native smallest-audio attempt without guest or larger-source retries", () => {
  const source = readFileSync(new URL("../src/routes/conversions.ts", import.meta.url), "utf8");
  const path = source.slice(source.indexOf("async function downloadYouTubeBestEffort("), source.indexOf("async function convertToMp3("));
  assert.equal((path.match(/await downloadSingle\(/g) || []).length, 1);
  assert.doesNotMatch(path, /--no-cookies|bestaudio|buildYouTubeVideoAudioFormat|runYouTubeAudioAttempts|downloadWithIncompleteReadFallback/);
  // Prioritizes 139 (48k AAC), then yt-dlp's worstaudio chain (no forced 140)
  assert.match(buildYouTubeAudioFormat("original"), /^139\/worstaudio\[language_preference=10\]\//);
});

test("YouTube audio downloads to a temp source, then encodes from a seekable file", () => {
  const source = readFileSync(new URL("../src/routes/conversions.ts", import.meta.url), "utf8");
  const start = source.indexOf("async function streamYtDlpToMp3Attempt(");
  const end = source.indexOf("// ─── Archive URL detection", start);
  assert.ok(start >= 0 && end > start);
  const block = source.slice(start, end);
  assert.match(block, /const rawTemplate = `\$\{partialOutput\}\.src\.%\(ext\)s`/);
  assert.match(block, /"-o", rawTemplate/);
  assert.match(block, /"-i", rawFile/);
  // The MP3 must go to the seekable .part file, never to a pipe: a pipe
  // can't seek back, so the muxer never writes the Xing header and
  // players that don't rescan the file (stock phone players) can't seek.
  assert.match(block, /"-y", partialOutput/);
  assert.doesNotMatch(block, /"pipe:1"/);
  assert.doesNotMatch(block, /"pipe:0"/);
  assert.doesNotMatch(block, /"-o", "-"/);
  assert.doesNotMatch(block, /pipeline\(ff\.stdout/);
  assert.match(block, /spawnFfmpegLimited\(jobId, ffArgs, scope\)/);
  assert.match(block, /safeUnlink\(rawFile\)/);
  // Try anonymously first (139 is hidden when an account session is used),
  // then retry with cookies only when the video needs a signed-in session.
  assert.match(block, /"--no-cookies"/);
  assert.match(block, /shouldRetryYouTubeWithCookies/);
  assert.match(block, /canUseCookies[\s\S]*?\{ format: audioFormat, useCookies: true \}[\s\S]*?\{ format: fallbackFormat, useCookies: true \}/);
  assert.match(block, /:\s*\[[\s\S]*?\{ format: audioFormat, useCookies: false \}[\s\S]*?\{ format: fallbackFormat, useCookies: false \}/);
  assert.match(block, /onProgress, useCookies, useAria2c, scope, onActivity/);
});

test("size-first sorting picks tiny audio rather than a larger high-quality stream", () => {
  const selected = JSON.parse(execFileSync(pythonBin, ["-c", `
import glob, json, os, sys
for candidate in ["bin/yt-dlp", *glob.glob("../../.venv/lib/python*/site-packages")]:
    if os.path.isdir(candidate):
        sys.path.insert(0, candidate)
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

test("every selected-language selector keeps m4a priority and original-only fallback", () => {
  const selector = buildYouTubeAudioFormat("ar");
  assert.equal(
    selector,
    "139[language^=ar]/worstaudio[language^=ar]/worstaudio[language_preference=10]",
  );
  // A bare 139 would override the requested language with the original track.
  assert.doesNotMatch(selector, /(?:^|\/)139(?:\/|$)/);
  assert.doesNotMatch(selector, /(?:^|\/)best(?:\[|$)/);
  assert.doesNotMatch(selector, /language_preference[><]0/);
});

test("Original mode alone has a final fallback for unlabeled YouTube audio formats", () => {
  assert.equal(
    buildYouTubeAudioFormat("original"),
    "139/worstaudio[language_preference=10]/worstaudio[language_preference=5]/worstaudio",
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

test("higher-quality audio recovery explicitly uses bestaudio with m4a priority for original", () => {
  // For bestaudio with "original", we prioritize format 140 (m4a/AAC 130k) over other codecs because
  // AAC decodes faster in FFmpeg than Opus, and the final MP3 re-encode makes
  // source quality differences negligible at our target bitrates.
  // For specific language requests, m4a formats stay language-filtered so the
  // requested dub is never replaced by the original track.
  assert.equal(buildYouTubeAudioFormat("ar", "bestaudio"), "140[language^=ar]/bestaudio[language^=ar]/bestaudio[language_preference=10]");
  assert.equal(buildYouTubeAudioFormat("original", "bestaudio"), "140/bestaudio[language_preference=10]/bestaudio[language_preference=5]/bestaudio");
});
