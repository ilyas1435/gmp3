import { spawn, type ChildProcess } from "child_process";
import { createWriteStream, existsSync, renameSync, rmSync, statSync } from "fs";
import { homedir } from "os";
import { join } from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";

const PROBE_JAR = join(
  process.env.GMP3_CACHE_DIR || join(homedir(), ".cache", "gmp3"),
  "newpipe-audio-probe.jar",
);
const NEWPIPE_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:153.0) Gecko/20100101 Firefox/153.0";
const ALLOWED_AUDIO_EXTENSIONS = new Set(["m4a", "webm", "opus", "ogg", "mp3", "aac"]);
const MAX_PROBE_OUTPUT_BYTES = 2 * 1024 * 1024;

export type NewPipeAudioStream = {
  url: string;
  format: string;
  codec: string;
  bitrate: number;
  itag: number;
  language: string;
  trackType: string;
};

type ProbeResult = {
  durationSeconds: number;
  streams: NewPipeAudioStream[];
};

type NewPipeDownloadOptions = {
  url: string;
  outputTemplate: string;
  cookiesFile?: string;
  audioLanguage?: string;
  signal: AbortSignal;
  onProgress?: (percent: number) => void;
  registerProcess: (process: ChildProcess) => void;
};

export type NewPipeSourceFormat = {
  formatId?: string;
  codec?: string;
  bitrateKbps?: number;
};

function bitrateInBitsPerSecond(value: number): number | undefined {
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return value >= 10_000 ? value : value * 1000;
}

function supportedExtension(format: string): string | undefined {
  const normalized = format.trim().toLowerCase().replace(/^\./, "");
  return ALLOWED_AUDIO_EXTENSIONS.has(normalized) ? normalized : undefined;
}

function languageMatches(trackLanguage: string, requestedLanguage: string): boolean {
  const normalizedTrack = trackLanguage.trim().toLowerCase().replaceAll("_", "-");
  const normalizedRequest = requestedLanguage.trim().toLowerCase().replaceAll("_", "-");
  return normalizedTrack === normalizedRequest
    || normalizedTrack.startsWith(`${normalizedRequest}-`)
    || normalizedRequest.startsWith(`${normalizedTrack}-`);
}

export function selectSmallestNewPipeAudio(
  streams: NewPipeAudioStream[],
  audioLanguage: string | undefined,
): NewPipeAudioStream | undefined {
  const supported = streams.filter((stream) =>
    stream.url.startsWith("https://")
    && !!supportedExtension(stream.format)
    && Number.isFinite(stream.bitrate)
    && stream.bitrate > 0,
  );
  if (supported.length === 0) return undefined;

  const requestedLanguage = audioLanguage?.trim().toLowerCase() || "original";
  let candidates: NewPipeAudioStream[];
  if (requestedLanguage === "original") {
    candidates = supported.filter((stream) => stream.trackType === "ORIGINAL");
    if (candidates.length === 0) {
      candidates = supported.filter((stream) => !stream.trackType);
    }
  } else {
    candidates = supported.filter((stream) => languageMatches(stream.language, requestedLanguage));
    if (candidates.length === 0) {
      candidates = supported.filter((stream) => stream.trackType === "ORIGINAL");
    }
  }

  return candidates
    .slice()
    .sort((left, right) => {
      const bitrateDifference = left.bitrate - right.bitrate;
      if (bitrateDifference !== 0) return bitrateDifference;
      const leftM4a = left.format.toLowerCase() === "m4a" ? 0 : 1;
      const rightM4a = right.format.toLowerCase() === "m4a" ? 0 : 1;
      return leftM4a - rightM4a || left.itag - right.itag;
    })[0];
}

async function extractStreams(
  url: string,
  cookiesFile: string | undefined,
  signal: AbortSignal,
  registerProcess: (process: ChildProcess) => void,
): Promise<ProbeResult> {
  if (!existsSync(PROBE_JAR)) {
    throw new Error("NewPipe helper is not installed.");
  }

  const args = ["-Xms16m", "-Xmx192m", "-jar", PROBE_JAR, url];
  if (cookiesFile && existsSync(cookiesFile)) args.push(cookiesFile);
  const process = spawn("java", args, { stdio: ["ignore", "pipe", "pipe"] });
  registerProcess(process);

  return new Promise((resolve, reject) => {
    const stdout: Buffer[] = [];
    const stderr: Buffer[] = [];
    let outputBytes = 0;
    let stderrBytes = 0;
    const timeout = setTimeout(() => process.kill("SIGTERM"), 25_000);
    const stop = () => process.kill("SIGTERM");
    signal.addEventListener("abort", stop, { once: true });
    process.stdout?.on("data", (chunk: Buffer) => {
      outputBytes += chunk.length;
      if (outputBytes > MAX_PROBE_OUTPUT_BYTES) {
        process.kill("SIGKILL");
        reject(new Error("NewPipe returned an unexpectedly large response."));
        return;
      }
      stdout.push(Buffer.from(chunk));
    });
    process.stderr?.on("data", (chunk: Buffer) => {
      if (stderrBytes < 4096) {
        const retained = Buffer.from(chunk).subarray(0, 4096 - stderrBytes);
        stderr.push(retained);
        stderrBytes += retained.length;
      }
    });
    process.once("error", (error) => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", stop);
      reject(error);
    });
    process.once("close", (code) => {
      clearTimeout(timeout);
      signal.removeEventListener("abort", stop);
      if (code === null && !signal.aborted) {
        reject(new Error("NewPipe audio extraction timed out."));
        return;
      }
      if (signal.aborted) {
        reject(new Error("Cancelled"));
        return;
      }
      if (code !== 0) {
        const message = Buffer.concat(stderr).toString("utf8").trim();
        reject(new Error(message || `NewPipe extraction exited with code ${code ?? "unknown"}.`));
        return;
      }
      try {
        const result = JSON.parse(Buffer.concat(stdout).toString("utf8")) as ProbeResult;
        if (!Array.isArray(result.streams)) {
          throw new Error("NewPipe returned no audio stream list.");
        }
        resolve(result);
      } catch {
        reject(new Error("NewPipe returned invalid audio metadata."));
      }
    });
  });
}

function allowedMediaUrl(rawUrl: string): URL {
  const parsed = new URL(rawUrl);
  if (
    parsed.protocol !== "https:"
    || !(parsed.hostname === "googlevideo.com" || parsed.hostname.endsWith(".googlevideo.com"))
  ) {
    throw new Error("NewPipe returned an unsupported audio host.");
  }
  return parsed;
}

function getOutputBase(template: string): string {
  if (!template.endsWith(".%(ext)s")) {
    throw new Error("NewPipe received an unsupported output filename.");
  }
  return template.slice(0, -".%(ext)s".length);
}

async function downloadStream(
  stream: NewPipeAudioStream,
  durationSeconds: number,
  outputTemplate: string,
  signal: AbortSignal,
  onProgress?: (percent: number) => void,
): Promise<{ filePath: string; bytes: number }> {
  const mediaUrl = allowedMediaUrl(stream.url);
  const extension = supportedExtension(stream.format);
  if (!extension) throw new Error("NewPipe returned an unsupported audio format.");

  const outputBase = getOutputBase(outputTemplate);
  const outputPath = `${outputBase}.${extension}`;
  const partialPath = `${outputBase}.newpipe.part.${extension}`;
  const estimatedBitrate = bitrateInBitsPerSecond(stream.bitrate);
  const estimatedBytes = estimatedBitrate && durationSeconds > 0
    ? Math.round((estimatedBitrate * durationSeconds) / 8)
    : 0;

  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (signal.aborted) throw new Error("Cancelled");
    let offset = existsSync(partialPath) ? statSync(partialPath).size : 0;
    const headers: Record<string, string> = {
      "User-Agent": NEWPIPE_USER_AGENT,
      Accept: "*/*",
      "Accept-Encoding": "identity",
      Referer: "https://www.youtube.com/",
    };
    if (offset > 0) headers.Range = `bytes=${offset}-`;

    try {
      let requestUrl = mediaUrl;
      let response: Response | undefined;
      for (let redirectCount = 0; redirectCount <= 5; redirectCount++) {
        response = await fetch(requestUrl, { headers, signal, redirect: "manual" });
        if (![301, 302, 303, 307, 308].includes(response.status)) break;
        const location = response.headers.get("location");
        if (!location || redirectCount === 5) {
          throw new Error("NewPipe audio server returned an invalid redirect.");
        }
        await response.body?.cancel();
        requestUrl = allowedMediaUrl(new URL(location, requestUrl).toString());
      }
      if (!response) throw new Error("NewPipe audio server returned no response.");
      if (offset > 0 && response.status === 200) {
        rmSync(partialPath, { force: true });
        offset = 0;
      } else if (response.status !== 200 && response.status !== 206) {
        throw new Error(`NewPipe audio server returned HTTP ${response.status}.`);
      }
      if (!response.body) throw new Error("NewPipe audio response was empty.");

      const contentRange = response.headers.get("content-range");
      const rangeStart = contentRange?.match(/^bytes\s+(\d+)-/i)?.[1];
      if (response.status === 206 && rangeStart !== undefined && Number(rangeStart) !== offset) {
        throw new Error("NewPipe audio server returned an unexpected byte range.");
      }
      const rangeTotal = contentRange?.match(/\/(\d+)$/)?.[1];
      const contentLength = Number(response.headers.get("content-length"));
      const advertisedTotalBytes = rangeTotal ? Number(rangeTotal)
        : Number.isFinite(contentLength) && contentLength > 0 ? contentLength + offset
          : 0;
      const progressTotalBytes = advertisedTotalBytes || estimatedBytes;
      let received = offset;
      let lastPercent = -1;
      const body = Readable.fromWeb(response.body as never);
      body.on("data", (chunk: Buffer | string) => {
        received += Buffer.byteLength(chunk);
        if (onProgress && progressTotalBytes > 0) {
          const percent = Math.min(99, Math.floor((received / progressTotalBytes) * 100));
          if (percent !== lastPercent) {
            lastPercent = percent;
            onProgress(percent);
          }
        }
      });

      await pipeline(
        body,
        createWriteStream(partialPath, { flags: offset > 0 ? "a" : "w" }),
        { signal },
      );

      const bytes = statSync(partialPath).size;
      if (advertisedTotalBytes > 0 && bytes < advertisedTotalBytes) {
        throw new Error("NewPipe audio transfer ended before the full file arrived.");
      }
      if (bytes <= 0) throw new Error("NewPipe downloaded an empty audio file.");
      renameSync(partialPath, outputPath);
      onProgress?.(100);
      return { filePath: outputPath, bytes };
    } catch (error) {
      if (signal.aborted) {
        rmSync(partialPath, { force: true });
        throw new Error("Cancelled");
      }
      lastError = error;
    }
  }

  rmSync(partialPath, { force: true });
  throw lastError instanceof Error ? lastError : new Error("NewPipe audio download failed.");
}

export async function downloadWithNewPipe({
  url,
  outputTemplate,
  cookiesFile,
  audioLanguage,
  signal,
  onProgress,
  registerProcess,
}: NewPipeDownloadOptions): Promise<{
  filePath: string;
  sourceFormat: NewPipeSourceFormat;
}> {
  const result = await extractStreams(url, cookiesFile, signal, registerProcess);
  const stream = selectSmallestNewPipeAudio(result.streams, audioLanguage);
  if (!stream) throw new Error("NewPipe did not return a compatible original-language audio stream.");

  const mediaUrl = allowedMediaUrl(stream.url);
  const safeStream = { ...stream, url: mediaUrl.toString() };
  const downloaded = await downloadStream(
    safeStream,
    result.durationSeconds,
    outputTemplate,
    signal,
    onProgress,
  );
  const bitrate = bitrateInBitsPerSecond(stream.bitrate);
  return {
    filePath: downloaded.filePath,
    sourceFormat: {
      formatId: String(stream.itag),
      codec: stream.codec || undefined,
      bitrateKbps: bitrate ? bitrate / 1000 : undefined,
    },
  };
}
