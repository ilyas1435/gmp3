import assert from "node:assert/strict";
import test from "node:test";
import { getAudioProfileColor } from "../src/lib/audio-profile-colors.ts";

test("profile colors reflect quality from green at low bitrate to red at high bitrate", () => {
  assert.equal(getAudioProfileColor({ bitrate: 24 }), "#22c55e");
  assert.equal(getAudioProfileColor({ bitrate: 64 }), "#14b8a6");
  assert.equal(getAudioProfileColor({ bitrate: 128 }), "#3b82f6");
  assert.equal(getAudioProfileColor({ bitrate: 192 }), "#f59e0b");
  assert.equal(getAudioProfileColor({ bitrate: 320 }), "#ef4444");
});

test("stored random colors do not override the bitrate quality color", () => {
  const profile = { bitrate: 128, color: "#ff00ff" };
  assert.equal(getAudioProfileColor(profile), "#3b82f6");
  assert.equal(getAudioProfileColor(JSON.parse(JSON.stringify(profile))), "#3b82f6");
});

test("equal bitrates always use the same color regardless of profile name", () => {
  assert.equal(getAudioProfileColor({ bitrate: 64 }), getAudioProfileColor({ bitrate: 64 }));
  assert.notEqual(getAudioProfileColor({ bitrate: 32 }), getAudioProfileColor({ bitrate: 320 }));
});
