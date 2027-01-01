export const DEFAULT_DOWNLOAD_SETTINGS = {
  // Lower fragment concurrency reduces YouTube throttling on shared Cloud Shell egress.
  youtubeFragmentConcurrency: 6,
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

export const DEFAULT_YOUTUBE_PROXY_SETTINGS = {
  youtubeProxyEnabled: false,
  youtubeProxyUrl: "socks5://127.0.0.1:40000",
} as const;

export const DEFAULT_PLAYLIST_SETTINGS = {
  playlistDownloadMode: "all",
  playlistConcurrency: 7,
  youtubePlaylistConcurrency: 7,
  playlistQueueConcurrency: 1,
  youtubePlaylistQueueConcurrency: 1,
} as const;

export const DEFAULT_UI_SETTINGS = {
  progressUpdatesMode: "low-resource",
  previewsAndStatsEnabled: true,
} as const;

export type ProgressUpdatesMode = "realtime" | "low-resource";
export type UiSettings = {
  progressUpdatesMode: ProgressUpdatesMode;
  previewsAndStatsEnabled: boolean;
};

export function isValidProgressUpdatesMode(value: unknown): value is ProgressUpdatesMode {
  return value === "realtime" || value === "low-resource";
}

export function readUiSettings(values: Record<string, unknown>): UiSettings {
  return {
    progressUpdatesMode: isValidProgressUpdatesMode(values.progressUpdatesMode)
      ? values.progressUpdatesMode
      : DEFAULT_UI_SETTINGS.progressUpdatesMode,
    previewsAndStatsEnabled: typeof values.previewsAndStatsEnabled === "boolean"
      ? values.previewsAndStatsEnabled
      : DEFAULT_UI_SETTINGS.previewsAndStatsEnabled,
  };
}

export const DEFAULT_ARCHIVE_UPLOAD_MODE = "normal" as const;

// Cloud Shell instances used by this app can have as few as two weak vCPUs.
// MP3 encoding with libmp3lame is single-threaded, so real CPU parallelism
// comes from running separate FFmpeg conversions at once (`ffmpegConcurrency`).
// LAME's compression level 9 is fastest (0 is slowest/best algorithm quality;
// bitrate/VBR controls file size and perceived quality). These defaults keep
// the fastest compression level and allow only two FFmpeg processes at once.
// On a powerful host the user can raise ffmpegConcurrency (up to 16) in
// Settings → Performance; on a low-CPU host the defaults stay light so
// conversions never starve downloads or the API.
export const DEFAULT_FFMPEG_SETTINGS = {
  ffmpegCompressionLevel: 9,
  ffmpegConcurrency: 2,
  ffmpegLowCpuMode: true,
} as const;

export const MAX_NETWORK_SETTING = 16;
export const MAX_ARIA2C_SPLITS = 16;
export const MAX_PLAYLIST_CONCURRENCY = 16;
export const MAX_FFMPEG_COMPRESSION_LEVEL = 9;
export const MAX_FFMPEG_CONCURRENCY = 16;

export type PlaylistDownloadMode = "all" | "select";
export type ArchiveUploadMode = "normal" | "playlist";

export type TtsVoice = "auto" | "hamed" | "andrew";

export const DEFAULT_TTS_SETTINGS = {
  ttsTitleMode: "off",
  ttsVoice: "auto",
} as const;

export type FfmpegSettings = {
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

export type YoutubeProxySettings = {
  youtubeProxyEnabled: boolean;
  youtubeProxyUrl: string;
};

export type TtsSettings = {
  ttsTitleMode: "off" | "per-file" | "playlist-only" | "playlist-and-files";
  ttsVoice: TtsVoice;
};

export type PlaylistSettings = {
  playlistDownloadMode: PlaylistDownloadMode;
  playlistConcurrency: number;
  youtubePlaylistConcurrency: number;
  playlistQueueConcurrency: number;
  youtubePlaylistQueueConcurrency: number;
};

export const NETWORK_SETTING_KEYS = Object.keys(DEFAULT_DOWNLOAD_SETTINGS) as (keyof NetworkSettings)[];

export const TTS_VOICES: Record<TtsVoice, { label: string; note: string }> = {
  auto: { label: "تلقائي (عربي / إنجليزي)", note: "يكشف اللغة تلقائياً؛ للنص المختلط يستخدم صوت متعدد اللغات لنطق أوضح" },
  hamed: { label: "Hamed (عربي دائمًا)", note: "صوت عربي ثابت (ar-SA-HamedNeural)" },
  andrew: { label: "Andrew (متعدد اللغات)", note: "صوت متعدد اللغات يقرأ العربية والإنجليزية معًا (en-US-AndrewMultilingualNeural)" },
};

export function isValidTtsVoice(value: unknown): value is TtsVoice {
  return value === "auto" || value === "hamed" || value === "andrew";
}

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

export function readYoutubeProxySettings(values: Record<string, unknown>): YoutubeProxySettings {
  const rawUrl = values.youtubeProxyUrl;
  const youtubeProxyUrl = typeof rawUrl === "string" && rawUrl.trim()
    ? rawUrl.trim()
    : DEFAULT_YOUTUBE_PROXY_SETTINGS.youtubeProxyUrl;
  return {
    youtubeProxyEnabled: typeof values.youtubeProxyEnabled === "boolean"
      ? values.youtubeProxyEnabled
      : DEFAULT_YOUTUBE_PROXY_SETTINGS.youtubeProxyEnabled,
    youtubeProxyUrl,
  };
}

export function readPlaylistSettings(values: Record<string, unknown>): PlaylistSettings {
  const playlistConcurrency = isValidPlaylistConcurrency(values.playlistConcurrency)
    ? values.playlistConcurrency
    : DEFAULT_PLAYLIST_SETTINGS.playlistConcurrency;
  return {
    playlistDownloadMode: isPlaylistDownloadMode(values.playlistDownloadMode)
      ? values.playlistDownloadMode
      : DEFAULT_PLAYLIST_SETTINGS.playlistDownloadMode,
    playlistConcurrency,
    youtubePlaylistConcurrency: isValidPlaylistConcurrency(values.youtubePlaylistConcurrency)
      ? values.youtubePlaylistConcurrency
      : DEFAULT_PLAYLIST_SETTINGS.youtubePlaylistConcurrency,
    playlistQueueConcurrency: isValidPlaylistConcurrency(values.playlistQueueConcurrency)
      ? values.playlistQueueConcurrency
      : DEFAULT_PLAYLIST_SETTINGS.playlistQueueConcurrency,
    youtubePlaylistQueueConcurrency: isValidPlaylistConcurrency(values.youtubePlaylistQueueConcurrency)
      ? values.youtubePlaylistQueueConcurrency
      : DEFAULT_PLAYLIST_SETTINGS.youtubePlaylistQueueConcurrency,
  };
}

export function isValidTtsTitleMode(value: unknown): value is TtsSettings["ttsTitleMode"] {
  return value === "off" || value === "per-file" || value === "playlist-only" || value === "playlist-and-files";
}

export function readTtsSettings(values: Record<string, unknown>): TtsSettings {
  return {
    ttsTitleMode: isValidTtsTitleMode(values.ttsTitleMode) ? values.ttsTitleMode : DEFAULT_TTS_SETTINGS.ttsTitleMode,
    ttsVoice: isValidTtsVoice(values.ttsVoice) ? values.ttsVoice : DEFAULT_TTS_SETTINGS.ttsVoice,
  };
}

export function getSiteDownloadTuning(isYoutube: boolean, settings: NetworkSettings) {
  return {
    // Non-YouTube sites expose a single visible connection setting; keep the
    // legacy otherFragmentConcurrency key readable but derive it here.
    fragmentConcurrency: isYoutube
      ? settings.youtubeFragmentConcurrency
      : settings.otherHttpConnections,
  };
}
