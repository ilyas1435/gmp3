import type { SettingsUpdate } from "@workspace/api-client-react";

export type MachineInfo = {
  cpuCount: number;
  cpuModel?: string;
  totalMemoryMB: number;
  freememMB?: number;
  platform?: string;
  arch?: string;
  node?: string;
};

export type RecommendedSettings = {
  values: Partial<SettingsUpdate>;
  rationale: string;
  notes: string[];
};

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/**
 * Suggest settings that actually use the machine. Rules keep every value inside
 * the API's valid ranges and avoid the known traps:
 * - playlistConcurrency = how many playlist items/tracks run at once (1–7).
 * - ffmpegConcurrency = how many FFmpeg conversions run at once (1–16).
 * - youtube/other fragment/http = connections per single file (1–16), not item count.
 * - aria2c splits > 4 add no speed and raise 403 risk, so we cap at 4.
 */
export function recommendSettings(machine: MachineInfo): RecommendedSettings {
  const cores = Math.max(1, Math.floor(machine.cpuCount || 1));
  const ramMB = Math.max(1, Math.floor(machine.totalMemoryMB || 0));
  const ramGB = ramMB / 1024;

  // Rough per-item memory headroom for a yt-dlp+ffmpeg track, and for an FFmpeg encode.
  const trackRamMB = 400;
  const convRamMB = 450;

  const byCores = Math.max(1, cores);
  const byRamTracks = Math.max(1, Math.floor(ramMB / trackRamMB));
  const byRamConv = Math.max(1, Math.floor(ramMB / convRamMB));

  const playlistConcurrency = clamp(Math.min(byCores, byRamTracks), 1, 7);
  const ffmpegConcurrency = clamp(Math.min(Math.max(1, Math.floor(cores / 2)), byRamConv), 1, 8);
  const ffmpegThreads = cores >= 8 ? 2 : 1;
  const perDownload = cores >= 4 ? 6 : 4;
  const aria2cEnabled = cores >= 2 && ramMB >= 2048;

  const values: Partial<SettingsUpdate> = {
    ffmpegThreads,
    ffmpegCompressionLevel: 0,
    ffmpegConcurrency,
    ffmpegLowCpuMode: cores <= 2 || ramMB < 2048,
    youtubeFragmentConcurrency: perDownload,
    youtubeHttpConnections: perDownload,
    otherFragmentConcurrency: perDownload,
    otherHttpConnections: perDownload,
    playlistConcurrency,
    aria2cEnabled,
    aria2cSplits: 4,
  };

  const rationale = `${cores} CPU core(s) and ${ramGB.toFixed(1)} GB RAM → ${playlistConcurrency} parallel downloads, ${ffmpegConcurrency} FFmpeg conversion(s) at once, ${ffmpegThreads} thread(s) per conversion.`;

  const notes: string[] = [];
  if (aria2cEnabled) notes.push("aria2c on with 4 splits — the useful maximum; more adds no speed and raises 403 risk.");
  else notes.push("aria2c left off (low CPU/RAM or to avoid 403s); native yt-dlp is safest.");
  if (values.ffmpegLowCpuMode) notes.push("Low-CPU FFmpeg mode enabled.");
  if (ffmpegThreads > 1) notes.push("2 FFmpeg threads per conversion (many cores).");

  return { values, rationale, notes };
}