import { Router, type IRouter } from "express";
import { arch, availableParallelism, cpus, freemem, platform, totalmem } from "node:os";
import { jsonState as db, settingsTable, upsertSettings } from "../lib/state-store";
import {
  DEFAULT_ARIA2C_SETTINGS,
  DEFAULT_ARCHIVE_UPLOAD_MODE,
  DEFAULT_DOWNLOAD_SETTINGS,
  DEFAULT_FFMPEG_SETTINGS,
  DEFAULT_PLAYLIST_SETTINGS,
  DEFAULT_TTS_SETTINGS,
  DEFAULT_UI_SETTINGS,
  DEFAULT_YOUTUBE_PROXY_SETTINGS,
  isArchiveUploadMode,
  isNetworkSettingKey,
  isPlaylistDownloadMode,
  isValidAria2cSplits,
  isValidFfmpegCompressionLevel,
  isValidFfmpegConcurrency,
  isValidPlaylistConcurrency,
  isValidNetworkSetting,
  isValidTtsVoice,
  isValidProgressUpdatesMode,
  readUiSettings,
  readAria2cSettings,
  readPlaylistSettings,
  readNetworkSettings,
  readFfmpegSettings,
  readTtsSettings,
  readYoutubeProxySettings,
} from "../lib/download-settings";
import { GetSettingsResponse, UpdateSettingsBody, UpdateSettingsResponse } from "@workspace/api-zod";
import { logger } from "../lib/logger";
import { setAria2cSettings, setCookiesEnabled, setFfmpegSettings, setNetworkSettings, setPlaylistConcurrency, setPlaylistQueueConcurrency, setYoutubeProxySettings } from "./conversions";

const router: IRouter = Router();

const ALLOWED_KEYS = new Set([
  "bitrate",
  "bitrateType",
  "sampleRate",
  "channels",
  "speed",
  "downloadServer",
  "cookiesEnabled",
  "audioLanguage",
  "audioProfiles",
  "youtubeFragmentConcurrency",
  "otherFragmentConcurrency",
  "otherHttpConnections",
  "aria2cEnabled",
  "aria2cSplits",
  "youtubeProxyEnabled",
  "youtubeProxyUrl",
  "playlistDownloadMode",
  "playlistConcurrency",
  "youtubePlaylistConcurrency",
  "playlistQueueConcurrency",
  "youtubePlaylistQueueConcurrency",
  "ffmpegCompressionLevel",
  "ffmpegConcurrency",
  "ffmpegLowCpuMode",
  "archiveUploadMode",
  "googleShellMode",
  "monitoringEnabled",
  "ttsTitleMode",
  "ttsVoice",
  "originalQuality",
  "progressUpdatesMode",
  "previewsAndStatsEnabled",
]);

async function getAll(): Promise<Record<string, unknown>> {
  const rows = await db.select().from(settingsTable);
  const result: Record<string, unknown> = {
    ...DEFAULT_DOWNLOAD_SETTINGS,
    ...DEFAULT_PLAYLIST_SETTINGS,
    ...DEFAULT_FFMPEG_SETTINGS,
    ...DEFAULT_ARIA2C_SETTINGS,
    ...DEFAULT_YOUTUBE_PROXY_SETTINGS,
    ...DEFAULT_UI_SETTINGS,
    archiveUploadMode: DEFAULT_ARCHIVE_UPLOAD_MODE,
    googleShellMode: false,
    monitoringEnabled: false,
    ttsTitleMode: "off",
    ttsVoice: DEFAULT_TTS_SETTINGS.ttsVoice,
    originalQuality: false,
  };
  for (const row of rows) {
    // Drop the legacy setting permanently; libmp3lame is single-threaded so
    // per-conversion thread counts never had an effect on MP3 encoding.
    if (row.key === "ffmpegThreads") continue;
    result[row.key] = row.value;
  }
  delete result.ffmpegThreads;
  Object.assign(result, readNetworkSettings(result));
  Object.assign(result, readPlaylistSettings(result));
  Object.assign(result, readFfmpegSettings(result));
  Object.assign(result, readAria2cSettings(result));
  Object.assign(result, readTtsSettings(result));
  Object.assign(result, readYoutubeProxySettings(result));
  Object.assign(result, readUiSettings(result));
  // TTS title settings are standalone (not part of audio profiles). Drop any
  // legacy ttsTitleMode stored inside saved profiles so old profiles can never
  // override the standalone value.
  if (Array.isArray(result.audioProfiles)) {
    result.audioProfiles = (result.audioProfiles as unknown[]).map((profile) => {
      if (!profile || typeof profile !== "object") return profile;
      const { ttsTitleMode: _legacyTts, ...rest } = profile as Record<string, unknown>;
      return rest;
    });
  }
  if (!isArchiveUploadMode(result.archiveUploadMode)) {
    result.archiveUploadMode = DEFAULT_ARCHIVE_UPLOAD_MODE;
  }
  const playlistSettings = readPlaylistSettings(result);
  setPlaylistConcurrency(playlistSettings.playlistConcurrency, playlistSettings.youtubePlaylistConcurrency);
  setPlaylistQueueConcurrency(playlistSettings.playlistQueueConcurrency, playlistSettings.youtubePlaylistQueueConcurrency);
  setFfmpegSettings(readFfmpegSettings(result));
  setAria2cSettings(readAria2cSettings(result));
  setYoutubeProxySettings(readYoutubeProxySettings(result));
  return result;
}

router.get("/settings", async (_req, res) => {
  try {
    const settings = await getAll();
    res.json(settings);
  } catch (err: any) {
    logger.error({ err: err?.message }, "Failed to get settings");
    res.status(500).json({ error: "Failed to load settings" });
  }
});

router.get("/system", (_req, res) => {
  try {
    const cpusList = cpus();
    res.json({
      cpuCount: availableParallelism(),
      cpuModel: cpusList[0]?.model ?? "unknown",
      totalMemoryMB: Math.round(totalmem() / 1024 / 1024),
      freememMB: Math.round(freemem() / 1024 / 1024),
      platform: platform(),
      arch: arch(),
      node: process.version,
    });
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, "Failed to read system info");
    res.status(500).json({ error: "Failed to read system info" });
  }
});

router.put("/settings", async (req, res) => {
  const rawBody = req.body && typeof req.body === "object" && !Array.isArray(req.body)
    ? req.body as Record<string, unknown>
    : null;
  if (rawBody
    && Object.prototype.hasOwnProperty.call(rawBody, "ffmpegThreads")
    && Object.keys(rawBody).every((key) => key === "ffmpegThreads")) {
    res.status(400).json({
      error: "ffmpegThreads was removed: MP3 encoding (libmp3lame) is single-threaded, so threads per conversion have no effect. Use ffmpegConcurrency to run more conversions at once.",
    });
    return;
  }
  // ttsTitleMode is not in the generated zod schema yet; validate manually.
  const bodyForParse = { ...(req.body || {}) } as Record<string, unknown>;
  let ttsTitleModeOverride: string | undefined;
  if (Object.prototype.hasOwnProperty.call(bodyForParse, "ttsTitleMode")) {
    const v = bodyForParse.ttsTitleMode;
    if (v !== "off" && v !== "per-file" && v !== "playlist-only" && v !== "playlist-and-files") {
      res.status(400).json({ error: "ttsTitleMode must be 'off', 'per-file', 'playlist-only', or 'playlist-and-files'" });
      return;
    }
    ttsTitleModeOverride = v as string;
    delete bodyForParse.ttsTitleMode;
  }
  let ttsVoiceOverride: string | undefined;
  if (Object.prototype.hasOwnProperty.call(bodyForParse, "ttsVoice")) {
    const v = bodyForParse.ttsVoice;
    if (!isValidTtsVoice(v)) {
      res.status(400).json({ error: "ttsVoice must be 'auto', 'hamed', or 'andrew'" });
      return;
    }
    ttsVoiceOverride = v as string;
    delete bodyForParse.ttsVoice;
  }
  let originalQualityOverride: boolean | undefined;
  if (Object.prototype.hasOwnProperty.call(bodyForParse, "originalQuality")) {
    const v = bodyForParse.originalQuality;
    if (typeof v !== "boolean") {
      res.status(400).json({ error: "originalQuality must be true or false" });
      return;
    }
    originalQualityOverride = v;
    delete bodyForParse.originalQuality;
  }
  const parsed = UpdateSettingsBody.safeParse(bodyForParse);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const normalizedData = parsed.data.audioProfiles
    ? {
        ...parsed.data,
        audioProfiles: parsed.data.audioProfiles.map((profile) => {
          const { ttsTitleMode: _legacyTts, ...rest } = profile as typeof profile & { ttsTitleMode?: unknown };
          return { ...rest, name: profile.name.trim() };
        }),
      }
    : parsed.data;
  const profileNames = normalizedData.audioProfiles?.map((profile) => profile.name.toLowerCase());
  if (profileNames && new Set(profileNames).size !== profileNames.length) {
    res.status(400).json({ error: "Audio profile names must be unique" });
    return;
  }

  const updates = Object.entries(normalizedData);
  if (ttsTitleModeOverride !== undefined) updates.push(["ttsTitleMode", ttsTitleModeOverride]);
  if (ttsVoiceOverride !== undefined) updates.push(["ttsVoice", ttsVoiceOverride]);
  if (originalQualityOverride !== undefined) updates.push(["originalQuality", originalQualityOverride]);
  const invalidNetworkSetting = updates.find(
    ([key, value]) => isNetworkSettingKey(key) && !isValidNetworkSetting(value),
  );
  if (invalidNetworkSetting) {
    res.status(400).json({
      error: `${invalidNetworkSetting[0]} must be a whole number between 1 and 16`,
    });
    return;
  }

  const playlistConcurrencyKeys = new Set([
    "playlistConcurrency",
    "youtubePlaylistConcurrency",
    "playlistQueueConcurrency",
    "youtubePlaylistQueueConcurrency",
  ]);
  const invalidPlaylistSetting = updates.find(([key, value]) =>
    (key === "playlistDownloadMode" && !isPlaylistDownloadMode(value))
    || (playlistConcurrencyKeys.has(key) && !isValidPlaylistConcurrency(value)),
  );
  if (invalidPlaylistSetting) {
    res.status(400).json({
      error: playlistConcurrencyKeys.has(invalidPlaylistSetting[0])
        ? `${invalidPlaylistSetting[0]} must be a whole number between 1 and 16`
        : "playlistDownloadMode must be 'all' or 'select'",
    });
    return;
  }
  const invalidFfmpegSetting = updates.find(([key, value]) =>
    (key === "ffmpegCompressionLevel" && !isValidFfmpegCompressionLevel(value))
    || (key === "ffmpegConcurrency" && !isValidFfmpegConcurrency(value))
    || (key === "ffmpegLowCpuMode" && typeof value !== "boolean"),
  );
  if (invalidFfmpegSetting) {
    res.status(400).json({
      error: invalidFfmpegSetting[0] === "ffmpegCompressionLevel"
        ? "ffmpegCompressionLevel must be a whole number between 0 and 9"
        : invalidFfmpegSetting[0] === "ffmpegConcurrency"
          ? "ffmpegConcurrency must be a whole number between 1 and 16"
          : "ffmpegLowCpuMode must be true or false",
    });
    return;
  }
  const invalidAria2cSetting = updates.find(([key, value]) =>
    (key === "aria2cEnabled" && typeof value !== "boolean")
    || (key === "aria2cSplits" && !isValidAria2cSplits(value)),
  );
  if (invalidAria2cSetting) {
    res.status(400).json({
      error: invalidAria2cSetting[0] === "aria2cSplits"
        ? "aria2cSplits must be a whole number between 1 and 16"
        : "aria2cEnabled must be true or false",
    });
    return;
  }
  const invalidYoutubeProxySetting = updates.find(([key, value]) =>
    (key === "youtubeProxyEnabled" && typeof value !== "boolean")
    || (key === "youtubeProxyUrl" && (typeof value !== "string" || (value.trim() && !/^https?:\/\/|^socks5h?:\/\/|^socks4a?:\/\//i.test(value.trim())))),
  );
  if (invalidYoutubeProxySetting) {
    res.status(400).json({
      error: invalidYoutubeProxySetting[0] === "youtubeProxyUrl"
        ? "youtubeProxyUrl must be a valid proxy URL (http/https/socks4/socks5) or empty"
        : "youtubeProxyEnabled must be true or false",
    });
    return;
  }
  const invalidArchiveUploadMode = updates.find(
    ([key, value]) => key === "archiveUploadMode" && !isArchiveUploadMode(value),
  );
  if (invalidArchiveUploadMode) {
    res.status(400).json({ error: "archiveUploadMode must be 'normal' or 'playlist'" });
    return;
  }
  const invalidGoogleShellMode = updates.find(
    ([key, value]) => key === "googleShellMode" && typeof value !== "boolean",
  );
  if (invalidGoogleShellMode) {
    res.status(400).json({ error: "googleShellMode must be true or false" });
    return;
  }
  const invalidUiSetting = updates.find(([key, value]) =>
    (key === "progressUpdatesMode" && !isValidProgressUpdatesMode(value))
    || (key === "previewsAndStatsEnabled" && typeof value !== "boolean"),
  );
  if (invalidUiSetting) {
    res.status(400).json({
      error: invalidUiSetting[0] === "progressUpdatesMode"
        ? "progressUpdatesMode must be 'realtime' or 'low-resource'"
        : "previewsAndStatsEnabled must be true or false",
    });
    return;
  }

  const validUpdates = updates.filter(([key]) => ALLOWED_KEYS.has(key));

  if (validUpdates.length === 0) {
    res.status(400).json({ error: "No valid settings keys provided" });
    return;
  }

  try {
    // Persist all changed keys in one state write. The JSON store rewrites and
    // fsyncs the whole file per update, so per-key upserts multiplied I/O.
    await upsertSettings(validUpdates.map(([key, value]) => ({ key, value })));
    const cookiesUpdate = validUpdates.find(([key]) => key === "cookiesEnabled");
    if (cookiesUpdate) {
      setCookiesEnabled(cookiesUpdate[1] !== false);
    }
    const settings = await getAll();
    setNetworkSettings(readNetworkSettings(settings));
    const playlistSettings = readPlaylistSettings(settings);
    setPlaylistConcurrency(playlistSettings.playlistConcurrency, playlistSettings.youtubePlaylistConcurrency);
    setPlaylistQueueConcurrency(playlistSettings.playlistQueueConcurrency, playlistSettings.youtubePlaylistQueueConcurrency);
    setFfmpegSettings(readFfmpegSettings(settings));
    setAria2cSettings(readAria2cSettings(settings));
    setYoutubeProxySettings(readYoutubeProxySettings(settings));
    res.json(UpdateSettingsResponse.parse(settings));
  } catch (err: any) {
    logger.error({ err: err?.message }, "Failed to save settings");
    res.status(500).json({ error: "Failed to save settings" });
  }
});

export default router;
