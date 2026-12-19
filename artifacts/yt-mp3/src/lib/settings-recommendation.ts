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
const TRACK_RAM_MB = 400;
const CONVERSION_RAM_MB = 450;
const MAX_PLAYLIST_CONCURRENCY = 7;
const MAX_FFMPEG_CONCURRENCY = 16;

/**
 * Suggest settings that use the machine's CPU and RAM without exceeding the
 * API's valid ranges (1–16 FFmpeg conversions, 1–7 playlist items, 1–16
 * per-download connections).
 *
 * MP3 encoding with libmp3lame is single-threaded, so there is no per-job
 * thread count to tune: CPU parallelism comes from separate FFmpeg conversions
 * (`ffmpegConcurrency`). Each conversion uses one core up to 16, capped by a
 * ~450 MB RAM budget per job. Playlist downloads use 1–7 parallel items
 * (~400 MB each). Fragment/aria2c connection counts are per-download network
 * settings, not CPU/RAM parallelism, and stay conservative (6, or 4 on tiny
 * hosts).
 */
export function recommendSettings(machine: MachineInfo): RecommendedSettings {
  const cores = Math.max(1, Math.floor(Number.isFinite(machine.cpuCount) ? machine.cpuCount : 1));
  const totalMemory = Number.isFinite(machine.totalMemoryMB) ? machine.totalMemoryMB : 0;
  const ramMB = Math.max(1, Math.floor(totalMemory));
  const ramGB = ramMB / 1024;

  const byCores = cores;
  const byRamTracks = Math.max(1, Math.floor(ramMB / TRACK_RAM_MB));
  const byRamConversions = Math.max(1, Math.floor(ramMB / CONVERSION_RAM_MB));

  const playlistConcurrency = clamp(Math.min(byCores, byRamTracks), 1, MAX_PLAYLIST_CONCURRENCY);
  const ffmpegConcurrency = clamp(Math.min(byCores, byRamConversions), 1, MAX_FFMPEG_CONCURRENCY);
  const ffmpegCompressionLevel = 9; // Fastest libmp3lame algorithm quality
  const ffmpegLowCpuMode = cores <= 2 || ramMB < 2048;
  const aria2cEnabled = cores >= 2 && ramMB >= 2048;
  const aria2cSplits = 4;
  const perDownload = cores >= 4 ? 6 : 4;

  const values: Partial<SettingsUpdate> = {
    ffmpegCompressionLevel,
    ffmpegConcurrency,
    ffmpegLowCpuMode,
    youtubeFragmentConcurrency: perDownload,
    otherFragmentConcurrency: perDownload,
    otherHttpConnections: perDownload,
    playlistConcurrency,
    aria2cEnabled,
    aria2cSplits,
  };

  const conversionBudget = ffmpegConcurrency >= byCores
    ? "one per core"
    : `RAM-limited to ${ffmpegConcurrency} (${CONVERSION_RAM_MB} MB each)`;
  const rationale = `${cores} CPU core(s) and ${ramGB.toFixed(1)} GB RAM → ${playlistConcurrency} parallel playlist downloads, ${ffmpegConcurrency} concurrent MP3 conversions (${conversionBudget}; libmp3lame is single-threaded), compression level ${ffmpegCompressionLevel} (fastest), Low-CPU mode ${ffmpegLowCpuMode ? "on" : "off"}.`;

  const notes: string[] = [];
  if (aria2cEnabled) notes.push("aria2c on with 4 splits — the useful maximum; more adds no speed and raises 403 risk.");
  else notes.push("aria2c left off (low CPU/RAM or to avoid 403s); native yt-dlp is safest.");
  if (ffmpegLowCpuMode) notes.push("Low-CPU FFmpeg mode enabled for this host.");
  else notes.push("MP3 encoding (libmp3lame) is single-threaded; concurrent conversion processes are the real CPU parallelism, so the limit scales up to 16.");
  if (ffmpegConcurrency < byCores) {
    notes.push(`FFmpeg concurrency is RAM-limited to ${ffmpegConcurrency} (about ${CONVERSION_RAM_MB} MB per conversion).`);
  }
  if (playlistConcurrency >= MAX_PLAYLIST_CONCURRENCY) {
    notes.push("Playlist concurrency is at the safe maximum of 7 to avoid YouTube throttling.");
  } else if (byRamTracks < byCores) {
    notes.push(`Playlist concurrency is RAM-limited to ${playlistConcurrency} (about ${TRACK_RAM_MB} MB per download).`);
  }

  return { values, rationale, notes };
}
