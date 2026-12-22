import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

const execFileAsync = promisify(execFile);

export type TtsTitleMode = "off" | "per-file" | "playlist-only";

export function sanitizeTitle(title: string): string {
  // Strip emojis and most special symbols, keep letters (incl. Arabic), digits, spaces, basic punctuation
  return title
    .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, "")
    .replace(/[^\p{L}\p{N}\s.,!?'"()-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Generate a TTS audio file for the given title using gTTS via a lightweight
 * Node fetch to the Google Translate TTS endpoint, returning the output path.
 * Returns null on failure (never throws) so callers can fail gracefully.
 */
export async function generateTtsAudio(
  title: string,
  outputPath: string,
  lang: "ar" | "en" = "ar",
): Promise<string | null> {
  const sanitized = sanitizeTitle(title);
  if (!sanitized) return null;
  try {
    mkdirSync(path.dirname(outputPath), { recursive: true });
    // Use google-tts-api if available, otherwise fall back to direct endpoint fetch.
    let audio: Buffer;
    try {
      // @ts-ignore - optional dependency
      const mod: any = await import("google-tts-api" as any);
      const url: string = mod.getAudioUrl(sanitized, { lang, slow: false });
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      audio = Buffer.from(await res.arrayBuffer());
    } catch {
      const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(sanitized)}&tl=${lang}&client=tw-ob`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      audio = Buffer.from(await res.arrayBuffer());
    }
    writeFileSync(outputPath, audio);
    return outputPath;
  } catch {
    return null;
  }
}

export async function concatAudioFiles(
  inputs: string[],
  outputPath: string,
): Promise<boolean> {
  if (inputs.length === 0) return false;
  try {
    const listPath = outputPath + ".concat.txt";
    const content = inputs.map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n");
    writeFileSync(listPath, content);
    await execFileAsync("ffmpeg", [
      "-y",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      listPath,
      "-c",
      "copy",
      outputPath,
    ]);
    return true;
  } catch {
    return false;
  }
}
