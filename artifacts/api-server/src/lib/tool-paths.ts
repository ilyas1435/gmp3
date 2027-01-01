import { existsSync } from "node:fs";
import { join, resolve } from "node:path";

/**
 * Resolve an optional binary override from the environment.
 * Relative paths are resolved against the current working directory so they
 * behave the same locally and inside a container.
 */
function envBinary(name: string): string | undefined {
  const value = process.env[name]?.trim();
  return value ? resolve(value) : undefined;
}

/**
 * Locate yt-dlp. Precedence:
 * 1. GMP3_YTDLP_BIN (explicit override, useful in containers)
 * 2. The workspace-local bin/yt-dlp used by setup.sh / update-yt-dlp.sh
 * 3. `yt-dlp` resolved from PATH (system package or container install)
 */
export function getYtDlpBinary(): string {
  const override = envBinary("GMP3_YTDLP_BIN");
  if (override) return override;

  const candidates = [
    join(process.cwd(), "bin", "yt-dlp"),
    join(process.cwd(), "artifacts", "api-server", "bin", "yt-dlp"),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return "yt-dlp";
}

/** External command helpers. Defaults rely on PATH so both local setups and
 *  Linux containers work without OS-specific absolute paths. */
export function getFfmpegBinary(): string {
  return envBinary("GMP3_FFMPEG_BIN") ?? "ffmpeg";
}

export function getFfprobeBinary(): string {
  return envBinary("GMP3_FFPROBE_BIN") ?? "ffprobe";
}

export function getPythonBinary(): string {
  return envBinary("GMP3_PYTHON_BIN") ?? "python3";
}

export function getAria2cBinary(): string {
  return envBinary("GMP3_ARIA2C_BIN") ?? "aria2c";
}

export function getCurlBinary(): string {
  return envBinary("GMP3_CURL_BIN") ?? "curl";
}

export function getUnzipBinary(): string {
  return envBinary("GMP3_UNZIP_BIN") ?? "unzip";
}

export function getDuBinary(): string {
  return envBinary("GMP3_DU_BIN") ?? "du";
}

export function getCpBinary(): string {
  return envBinary("GMP3_CP_BIN") ?? "cp";
}
