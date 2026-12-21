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
 * For the low-bitrate profile (worstaudio), prioritize format 139 (m4a/AAC 48k)
 * because it's the smallest AAC stream, decodes fast, and re-encodes cleanly to
 * the app's low-bitrate MP3. If 139 is unavailable, use yt-dlp's normal
 * worstaudio chain (sorted by size/bitrate via -S size,abr,asr,tbr) so the
 * smallest available stream is chosen instead of forcing a larger one.
 */
export function buildYouTubeAudioFormat(language: string | null | undefined, preference: "worstaudio" | "bestaudio" = "worstaudio"): string {
  const requested = language?.trim().toLowerCase() || "original";
  const originalOnly = audioChoices("language_preference=10", preference);

  // For low-bitrate profile: 139 (48k AAC) first, then standard worst-audio chain.
  // For high-bitrate profile: 140 first (better source quality), then standard chain.
  const m4aPriority = preference === "worstaudio" ? ["139"] : ["140"];

  if (requested === "original") {
    return [
      ...m4aPriority,
      ...originalOnly,
      ...audioChoices("language_preference=5", preference),
      ...audioChoices("", preference),
    ].join("/");
  }
  if (!LANGUAGE_TAG.test(requested)) {
    throw new Error(`Unsupported YouTube audio language: ${language}`);
  }
  // Keep the small m4a formats reachable for a requested dub, but only when
  // the stream actually carries that language tag. A bare `139` would silently
  // override the user's language choice with the original track.
  return [
    ...m4aPriority.map((id) => `${id}[language^=${requested}]`),
    ...audioChoices(`language^=${requested}`, preference),
    ...originalOnly,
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