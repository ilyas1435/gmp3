import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdirSync, writeFileSync, unlinkSync } from "node:fs";
import path from "node:path";
import { getCpBinary, getFfmpegBinary, getFfprobeBinary } from "./tool-paths";

const execFileAsync = promisify(execFile);

export type TtsTitleMode = "off" | "per-file" | "playlist-only" | "playlist-and-files";
export type TtsVoice = "auto" | "hamed" | "andrew";

const TTS_VOICES: Record<TtsVoice, string> = {
  auto: "",   // auto-detect below
  hamed: "ar-SA-HamedNeural",
  andrew: "en-US-AndrewMultilingualNeural",
};

function normalizeTitleForSpeech(title: string): string {
  return title
    .replace(/https?:\/\/\S+/g, " ")
    .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, " ")
    .replace(/[_./\\|]+/g, " ")
    .replace(/([A-Za-z])([\u0600-\u06FF])/gu, "$1 $2")
    .replace(/([\u0600-\u06FF])([A-Za-z])/gu, "$1 $2")
    .replace(/([\p{L}])(\d)/gu, "$1 $2")
    .replace(/(\d)([\p{L}])/gu, "$1 $2")
    .replace(/[^\p{L}\p{N}\s.,!?'"():\u002D]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function sanitizeTitle(title: string): string {
  return normalizeTitleForSpeech(title);
}

function pickAutoVoice(sanitized: string): string {
  const hasArabic = /[\u0600-\u06FF]/.test(sanitized);
  const hasLatin = /[A-Za-z]/.test(sanitized);
  // Mixed Arabic/English: use multilingual neural voice for consistent pronunciation.
  if (hasArabic && hasLatin) return "en-US-AndrewMultilingualNeural";
  if (hasArabic) return "ar-EG-ShakirNeural";
  return "en-US-GuyNeural";
}

export async function generateTtsAudio(
  title: string,
  outputPath: string,
  lang: "ar" | "en" = "ar",
  voice: TtsVoice = "auto",
): Promise<string | null> {
  let resolvedTitle = title;
  if (!resolvedTitle || !resolvedTitle.trim()) {
    const base = path.basename(outputPath, path.extname(outputPath));
    resolvedTitle = base.replace(/^\d+(?:_\d+)?_/, "").replace(/\.tts$/i, "").replace(/[_-]+/g, " ").replace(/\btts\b/gi, " ").trim();
  }
  const sanitized = sanitizeTitle(resolvedTitle).slice(0, 280);
  if (!sanitized) return null;
  console.log("[TTS] generateTtsAudio called", { title: sanitized, outputPath, lang, voice });
  try {
    mkdirSync(path.dirname(outputPath), { recursive: true });
    const hasArabic = /[\u0600-\u06FF]/.test(sanitized);
    const hasLatin = /[A-Za-z]/.test(sanitized);
    const isMixed = hasArabic && hasLatin;
    const selectedVoice = voice === "auto" ? pickAutoVoice(sanitized) : TTS_VOICES[voice];
    // For mixed/Andrew use 'en' locale hint (multilingual voice reads both scripts).
    // For explicit Arabic voice keep 'ar'; for auto Arabic-only keep 'ar'.
    const effectiveLang = (voice === "andrew" || (voice === "auto" && isMixed))
      ? "en"
      : (voice === "hamed" ? "ar" : (hasArabic ? "ar" : "en"));
    try {
      // @ts-ignore
      const { EdgeTTS } = await import("node-edge-tts");
      const tts = new EdgeTTS({ voice: selectedVoice, lang: effectiveLang, outputFormat: "audio-24khz-48kbitrate-mono-mp3" });
      await tts.ttsPromise(sanitized, outputPath);
      return outputPath;
    } catch (edgeErr: any) {
      console.warn("[TTS] Edge TTS failed, falling back to Google", edgeErr?.message);
      // Google TTS is single-language; for mixed content prefer 'en' when Latin dominates, else 'ar'.
      const latinCount = (sanitized.match(/[A-Za-z]/g) || []).length;
      const arabicCount = (sanitized.match(/[\u0600-\u06FF]/g) || []).length;
      const fallbackTl = isMixed ? (latinCount >= arabicCount ? "en" : "ar") : (hasArabic ? "ar" : (lang || "en"));
      const url = `https://translate.google.com/translate_tts?ie=UTF-8&q=${encodeURIComponent(sanitized)}&tl=${fallbackTl}&client=tw-ob`;
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const audio = Buffer.from(await res.arrayBuffer());
      const tmpPath = outputPath + ".raw.mp3";
      writeFileSync(tmpPath, audio);
      await execFileAsync(getFfmpegBinary(), [
        "-y",
        "-i", tmpPath,
        "-af", "atempo=1.0",
        "-codec:a", "libmp3lame",
        "-q:a", "4",
        outputPath,
      ]);
      try { unlinkSync(tmpPath); } catch {}
      return outputPath;
    }
  } catch (e: any) {
    console.error("[TTS] generateTtsAudio failed", e?.message);
    return null;
  }
}

async function probeAudio(filePath: string): Promise<{ codec: string; sampleRate: number; channels: number; bitRate: number }> {
  const { stdout } = await execFileAsync(getFfprobeBinary(), [
    "-v", "error",
    "-select_streams", "a:0",
    "-show_entries", "stream=codec_name,sample_rate,channels,bit_rate",
    "-of", "json",
    filePath,
  ]);
  const j = JSON.parse(stdout);
  const s = j.streams[0];
  return { codec: s.codec_name, sampleRate: Number(s.sample_rate), channels: Number(s.channels), bitRate: Number(s.bit_rate) || 0 };
}

export async function concatAudioFiles(
  inputs: string[],
  outputPath: string,
): Promise<boolean> {
  if (inputs.length === 0) return false;
  try {
    if (inputs.length === 1) {
      // single file, just copy
      await execFileAsync(getCpBinary(), [inputs[0], outputPath]);
      return true;
    }
    const mainFile = inputs[inputs.length - 1];
    const ttsFile = inputs[0];
    const info = await probeAudio(mainFile);
    const ttsAligned = outputPath + ".ttsaligned.mp3";
    const args = [
      "-y",
      "-i",
      ttsFile,
      "-af", "aresample=async=1:first_pts=0",
      "-ar", String(info.sampleRate),
      "-ac", String(info.channels),
      "-c:a", info.codec === "mp3" ? "libmp3lame" : info.codec,
    ];
    if (info.bitRate > 0) args.push("-b:a", String(info.bitRate));
    args.push(ttsAligned);
    await execFileAsync(getFfmpegBinary(), args);
    const listPath = outputPath + ".concat.txt";
    const content = [ttsAligned, mainFile].map((f) => `file '${f.replace(/'/g, "'\\''")}'`).join("\n");
    writeFileSync(listPath, content);
    await execFileAsync(getFfmpegBinary(), [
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
    try { unlinkSync(ttsAligned); } catch {}
    return true;
  } catch (e: any) {
    console.error("[TTS] concatAudioFiles failed", e?.message);
    return false;
  }
}
