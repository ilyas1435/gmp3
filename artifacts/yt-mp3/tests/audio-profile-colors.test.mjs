import assert from "node:assert/strict";
import test from "node:test";
import {
  AUDIO_PROFILE_COLORS,
  createAudioProfileColor,
  getAudioProfileColor,
} from "../src/lib/audio-profile-colors.ts";

test("a saved profile color takes precedence and survives a reload-shaped copy", () => {
  const saved = { name: "Music", color: "#2563eb" };
  const reloaded = JSON.parse(JSON.stringify(saved));
  assert.equal(getAudioProfileColor(reloaded), saved.color);
});

test("older profiles receive a stable name-based fallback color", () => {
  const oldProfile = { name: "Voice" };
  const restored = JSON.parse(JSON.stringify(oldProfile));
  assert.equal(getAudioProfileColor(oldProfile), getAudioProfileColor(restored));
  assert.ok(AUDIO_PROFILE_COLORS.includes(getAudioProfileColor(oldProfile)));
});

test("new colors are chosen from unused palette colors when possible", () => {
  const usedColors = AUDIO_PROFILE_COLORS.slice(0, 3);
  const nextColor = createAudioProfileColor([...usedColors]);
  assert.ok(AUDIO_PROFILE_COLORS.includes(nextColor));
  assert.ok(!usedColors.includes(nextColor));
});

test("palette colors remain available after the full palette is used", () => {
  assert.ok(AUDIO_PROFILE_COLORS.includes(createAudioProfileColor([...AUDIO_PROFILE_COLORS])));
});
