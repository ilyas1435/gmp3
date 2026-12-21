const LANGUAGE_TAG = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;

function audioChoices(filter: string, preference: "worstaudio" | "bestaudio"): string[] {
  const constraint = filter ? `[${filter}]` : "";
  if (preference === "bestaudio") return [`bestaudio${constraint}`];
  return [`worstaudio${constraint}`];
}

function videoAudioChoices(filter: string): string[] {
  const constraint = filter ? `[${filter}]` : "";
  return [`bestvideo+bestaudio${constraint}`, `best${constraint}`];
}

/**
 * Choose a requested YouTube dub first and the explicitly marked original
 * track second. For an explicit Original selection, accept YouTube's marked
 * default track and then yt-dlp's ordinary audio choice when YouTube omits
 * track labels. A specific dub request never gets an unfiltered fallback.
 *
 * Prefer format 140 (m4a/AAC) then 251 (opus), then bestaudio fallbacks.
 * Avoid format 139 which can stall on some videos.
 */
export function buildYouTubeAudioFormat(language: string | null | undefined, preference: "worstaudio" | "bestaudio" = "worstaudio"): string {
  const requested = language?.trim().toLowerCase() || "original";

  // Prefer stable m4a/opus formats; avoid 139 which can stall on some videos.
  const m4aPriority = ["140", "251"];

  if (requested === "original") {
    return [
      ...m4aPriority,
      "bestaudio[language_preference=10]",
      "bestaudio[language_preference=5]",
      "bestaudio",
    ].join("/");
  }
  if (!LANGUAGE_TAG.test(requested)) {
    throw new Error(`Unsupported YouTube audio language: ${language}`);
  }
  // Keep the preferred formats reachable for a requested dub, but only when
  // the stream actually carries that language tag. A bare format ID would
  // silently override the user's language choice with the original track.
  return [
    ...m4aPriority.map((id) => `${id}[language^=${requested}]`),
    ...audioChoices(`language^=${requested}`, "bestaudio"),
    "bestaudio[language_preference=10]",
    "bestaudio[language_preference=5]",
    "bestaudio",
  ].join("/");
}

/**
 * Last-resort source selector: download a separate video and audio stream, or
 * yt-dlp's best combined stream, then let FFmpeg extract the audio.
 * Preserve the same requested-language/original fallback rules as audio-only.
 */
export function buildYouTubeVideoAudioFormat(language: string | null | undefined): string {
  const requested = language?.trim().toLowerCase() || "original";
  const originalOnly = videoAudioChoices("language_preference=10");
  if (requested === "original") {
    return [
      ...originalOnly,
      ...videoAudioChoices("language_preference=5"),
      ...videoAudioChoices(""),
    ].join("/");
  }
  if (!LANGUAGE_TAG.test(requested)) {
    throw new Error(`Unsupported YouTube audio language: ${language}`);
  }
  return [
    ...videoAudioChoices(`language^=${requested}`),
    ...originalOnly,
  ].join("/");
}