import type { AudioProfile } from "@workspace/api-client-react";

export const AUDIO_PROFILE_COLORS = [
  "#8b5cf6",
  "#0ea5a4",
  "#f97316",
  "#e11d48",
  "#2563eb",
  "#65a30d",
  "#c026d3",
  "#0891b2",
  "#ca8a04",
  "#4f46e5",
  "#059669",
  "#db2777",
] as const;

export function getAudioProfileColor(profile: Pick<AudioProfile, "name" | "color">): string {
  if (profile.color && /^#[0-9a-fA-F]{6}$/.test(profile.color)) return profile.color;

  // Older profiles have no saved color. Hashing the name keeps their fallback stable
  // across reloads and does not depend on their current position in the list.
  let hash = 2166136261;
  for (const character of profile.name.trim().toLocaleLowerCase()) {
    hash = Math.imul(hash ^ character.charCodeAt(0), 16777619);
  }
  return AUDIO_PROFILE_COLORS[(hash >>> 0) % AUDIO_PROFILE_COLORS.length];
}

export function createAudioProfileColor(existingColors: string[] = []): string {
  const used = new Set(existingColors.map((color) => color.toLocaleLowerCase()));
  const available = AUDIO_PROFILE_COLORS.filter((color) => !used.has(color.toLocaleLowerCase()));
  const choices = available.length > 0 ? available : AUDIO_PROFILE_COLORS;
  return choices[Math.floor(Math.random() * choices.length)];
}
