export const DEFAULT_DOWNLOAD_SETTINGS = {
  // Lower fragment concurrency reduces YouTube throttling on shared Cloud Shell egress.
  youtubeFragmentConcurrency: 6,
  youtubeHttpConnections: 6,
  otherFragmentConcurrency: 8,
  otherHttpConnections: 8,
} as const;

// aria2c is off by default: it is a faster optional accelerator, but YouTube
// returns 403 when a single IP pulls too many connections. The toggle lets the
// user opt in explicitly with a split count of 1–16 (4 by default).
export const DEFAULT_ARIA2C_SETTINGS = {
  aria2cEnabled: false,
  aria2cSplits: 4,
} as const;

export const DEFAULT_PLAYLIST_SETTINGS = {
  playlistDownloadMode: "all",
  playlistConcurrency: 7,
} as const;

export const DEFAULT_ARCHIVE_UPLOAD_MODE = "normal" as const;

// Cloud Shell instances used by this app can have as few as two weak vCPUs.
// These defaults keep a single FFmpeg thread per job, use libmp3lame's fastest
// compression level, and allow only two FFmpeg processes at once. On a powerful
// host the user can raise ffmpegConcurrency (up to 16) in Settings →
// Performance; on a low-CPU host the defaults stay light so conversions never
// starve downloads or the API.
export const DEFAULT_FFMPEG_SETTINGS = {
  ffmpegThreads: 1,
  ffmpegCompressionLevel: 0,
  ffmpegConcurrency: 2,
  ffmpegLowCpuMode: true,
} as const;

export const MAX_NETWORK_SETTING = 16;
export const MAX_ARIA2C_SPLITS = 16;
export const MAX_PLAYLIST_CONCURRENCY = 7;
export const MAX_FFMPEG_THREADS = 16;
export const MAX_FFMPEG_COMPRESSION_LEVEL = 9;
export const MAX_FFMPEG_CONCURRENCY = 16;

export type PlaylistDownloadMode = "all" | "select";
export type ArchiveUploadMode = "normal" | "playlist";

export type FfmpegSettings = {
  ffmpegThreads: number;
  ffmpegCompressionLevel: number;
  ffmpegConcurrency: number;
  ffmpegLowCpuMode: boolean;
};

export type NetworkSettings = {
  -readonly [Key in keyof typeof DEFAULT_DOWNLOAD_SETTINGS]: number;
};

export type Aria2cSettings = {
  aria2cEnabled: boolean;
  aria2cSplits: number;
};

export type PlaylistSettings = {
  playlistDownloadMode: PlaylistDownloadMode;
  playlistConcurrency: number;
};

export const NETWORK_SETTING_KEYS = Object.keys(DEFAULT_DOWNLOAD_SETTINGS) as (keyof NetworkSettings)[];

export function isNetworkSettingKey(key: string): key is keyof NetworkSettings {
  return NETWORK_SETTING_KEYS.includes(key as keyof NetworkSettings);
}

export function isPlaylistDownloadMode(value: unknown): value is PlaylistDownloadMode {
  return value === "all" || value === "select";
}

export function isArchiveUploadMode(value: unknown): value is ArchiveUploadMode {
  return value === "normal" || value === "playlist";
}

export function isValidPlaylistConcurrency(value: unknown): value is number {
  return typeof value === "number"
    && Number.isInteger(value)
    && value >= 1
    && value <= MAX_PLAYLIST_CONCURRENCY;
}

export function isValidNetworkSetting(value: unknown): value is number {
  return typeof value === "number"
    && Number.isInteger(value)
    && value >= 1
    && value <= MAX_NETWORK_SETTING;
}

export function isValidAria2cSplits(value: unknown): value is number {
  return typeof value === "number"
    && Number.isInteger(value)
    && value >= 1
    && value <= MAX_ARIA2C_SPLITS;
}

export function isValidFfmpegThreads(value: unknown): value is number {
  return typeof value === "number"
    && Number.isInteger(value)
    && value >= 1
    && value <= MAX_FFMPEG_THREADS;
}

export function isValidFfmpegCompressionLevel(value: unknown): value is number {
  return typeof value === "number"
    && Number.isInteger(value)
    && value >= 0
    && value <= MAX_FFMPEG_COMPRESSION_LEVEL;
}

export function isValidFfmpegConcurrency(value: unknown): value is number {
  return typeof value === "number"
    && Number.isInteger(value)
    && value >= 1
    && value <= MAX_FFMPEG_CONCURRENCY;
}

export function readFfmpegSettings(values: Record<string, unknown>): FfmpegSettings {
  return {
    ffmpegThreads: isValidFfmpegThreads(values.ffmpegThreads)
      ? values.ffmpegThreads
      : DEFAULT_FFMPEG_SETTINGS.ffmpegThreads,
    ffmpegCompressionLevel: isValidFfmpegCompressionLevel(values.ffmpegCompressionLevel)
      ? values.ffmpegCompressionLevel
      : DEFAULT_FFMPEG_SETTINGS.ffmpegCompressionLevel,
    ffmpegConcurrency: isValidFfmpegConcurrency(values.ffmpegConcurrency)
      ? values.ffmpegConcurrency
      : DEFAULT_FFMPEG_SETTINGS.ffmpegConcurrency,
    ffmpegLowCpuMode: typeof values.ffmpegLowCpuMode === "boolean"
      ? values.ffmpegLowCpuMode
      : DEFAULT_FFMPEG_SETTINGS.ffmpegLowCpuMode,
  };
}

export function readNetworkSettings(values: Record<string, unknown>): NetworkSettings {
  const settings: NetworkSettings = { ...DEFAULT_DOWNLOAD_SETTINGS };
  for (const key of NETWORK_SETTING_KEYS) {
    const value = values[key];
    if (isValidNetworkSetting(value)) settings[key] = value;
  }
  return settings;
}

export function readAria2cSettings(values: Record<string, unknown>): Aria2cSettings {
  return {
    aria2cEnabled: typeof values.aria2cEnabled === "boolean" ? values.aria2cEnabled : DEFAULT_ARIA2C_SETTINGS.aria2cEnabled,
    aria2cSplits: isValidAria2cSplits(values.aria2cSplits) ? values.aria2cSplits : DEFAULT_ARIA2C_SETTINGS.aria2cSplits,
  };
}

export function readPlaylistSettings(values: Record<string, unknown>): PlaylistSettings {
  return {
    playlistDownloadMode: isPlaylistDownloadMode(values.playlistDownloadMode)
      ? values.playlistDownloadMode
      : DEFAULT_PLAYLIST_SETTINGS.playlistDownloadMode,
    playlistConcurrency: isValidPlaylistConcurrency(values.playlistConcurrency)
      ? values.playlistConcurrency
      : DEFAULT_PLAYLIST_SETTINGS.playlistConcurrency,
  };
}

export function getSiteDownloadTuning(isYoutube: boolean, settings: NetworkSettings) {
  return isYoutube
    ? {
        fragmentConcurrency: settings.youtubeFragmentConcurrency,
        httpConnections: settings.youtubeHttpConnections,
      }
    : {
        fragmentConcurrency: settings.otherFragmentConcurrency,
        httpConnections: settings.otherHttpConnections,
      };
}
