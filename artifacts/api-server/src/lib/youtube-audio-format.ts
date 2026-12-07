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
 */
export function buildYouTubeAudioFormat(language: string | null | undefined, preference: "worstaudio" | "bestaudio" = "worstaudio"): string {
  const requested = language?.trim().toLowerCase() || "original";
  const originalOnly = audioChoices("language_preference=10", preference);
  // Prioritize m4a/aac (format 140) over webm/opus because AAC decoding in FFmpeg
  // is faster and lighter on CPU than Opus; format 140 is the most common YouTube
  // m4a/AAC audio-only stream and is available on nearly all videos.
  const m4aPriority = preference === "worstaudio" ? "140" : "";
  if (requested === "original") {
    return [
      ...(m4aPriority ? [m4aPriority] : []),
      ...originalOnly,
      ...audioChoices("language_preference=5", preference),
      ...audioChoices("", preference),
    ].join("/");
  }
  if (!LANGUAGE_TAG.test(requested)) {
    throw new Error(`Unsupported YouTube audio language: ${language}`);
  }
  return [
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
