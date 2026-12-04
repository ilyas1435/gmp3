const LANGUAGE_TAG = /^[a-z]{2,3}(?:-[a-z0-9]{2,8})*$/i;

function audioChoices(filter: string, preference: "worstaudio" | "bestaudio"): string[] {
  const constraint = filter ? `[${filter}]` : "";
  if (preference === "bestaudio") return [`bestaudio${constraint}`];
  return [
    `139${constraint}`,
    `233${constraint}`,
    `worstaudio[ext=m4a]${constraint}`,
    `worstaudio${constraint}`,
  ];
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
  if (requested === "original") {
    return [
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

/** Separate processes prevent yt-dlp from silently skipping a low-size transfer. */
export function buildYouTubeSmallAudioAttempts(language: string | null | undefined): Array<{ label: string; format: string }> {
  const choices = buildYouTubeAudioFormat(language).split("/");
  return [
    ...["139", "233"].map((id) => ({
      label: `audio ${id}`,
      format: choices.filter((choice) => choice === id || choice.startsWith(`${id}[`)).join("/"),
    })),
    {
      label: "smallest remaining audio",
      format: choices
        .filter((choice) => choice.startsWith("worstaudio"))
        .map((choice) => `${choice}[format_id!^=139][format_id!^=233]`)
        .join("/"),
    },
  ];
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
