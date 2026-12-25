import type { AudioProfile } from "@workspace/api-client-react";

export const ORIGINAL_QUALITY_PROFILE_NAME = "الجودة الأصلية (original 💿)";

export const ORIGINAL_QUALITY_PROFILE = {
  name: ORIGINAL_QUALITY_PROFILE_NAME,
  bitrate: 320,
  bitrateType: "vbr",
  sampleRate: 48000,
  channels: 2,
  speed: 1,
  audioLanguage: "original",
  color: "#ef4444",
} as AudioProfile;

export function isOriginalQualityProfile(
  value: Pick<AudioProfile, "name"> | string | null | undefined,
): boolean {
  const name = typeof value === "string" ? value : value?.name;
  return typeof name === "string"
    && name.trim().toLocaleLowerCase() === ORIGINAL_QUALITY_PROFILE_NAME.toLocaleLowerCase();
}

export function withOriginalQualityProfile(profiles: AudioProfile[]): AudioProfile[] {
  return [
    ORIGINAL_QUALITY_PROFILE,
    ...profiles.filter((profile) => !isOriginalQualityProfile(profile)),
  ];
}
