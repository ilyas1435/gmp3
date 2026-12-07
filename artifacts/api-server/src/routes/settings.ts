import { Router, type IRouter } from "express";
import { jsonState as db, settingsTable } from "../lib/state-store";
import {
  DEFAULT_PLAYLIST_SETTINGS,
  DEFAULT_ARCHIVE_UPLOAD_MODE,
  isArchiveUploadMode,
  DEFAULT_DOWNLOAD_SETTINGS,
  isNetworkSettingKey,
  isPlaylistDownloadMode,
  isValidPlaylistConcurrency,
  isValidNetworkSetting,
  readPlaylistSettings,
  readNetworkSettings,
} from "../lib/download-settings";
import { GetSettingsResponse, UpdateSettingsBody, UpdateSettingsResponse } from "@workspace/api-zod";
import { logger } from "../lib/logger";
import { setCookiesEnabled, setNetworkSettings, setPlaylistConcurrency } from "./conversions";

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
  "youtubeHttpConnections",
  "otherFragmentConcurrency",
  "otherHttpConnections",
  "playlistDownloadMode",
  "playlistConcurrency",
  "archiveUploadMode",
  "googleShellMode",
]);

async function getAll(): Promise<Record<string, unknown>> {
  const rows = await db.select().from(settingsTable);
  const result: Record<string, unknown> = {
    ...DEFAULT_DOWNLOAD_SETTINGS,
    ...DEFAULT_PLAYLIST_SETTINGS,
    archiveUploadMode: DEFAULT_ARCHIVE_UPLOAD_MODE,
    googleShellMode: false,
  };
  for (const row of rows) {
    result[row.key] = row.value;
  }
  Object.assign(result, readNetworkSettings(result));
  Object.assign(result, readPlaylistSettings(result));
  if (!isArchiveUploadMode(result.archiveUploadMode)) {
    result.archiveUploadMode = DEFAULT_ARCHIVE_UPLOAD_MODE;
  }
  setPlaylistConcurrency((result.playlistConcurrency as number) ?? DEFAULT_PLAYLIST_SETTINGS.playlistConcurrency);
  return result;
}

router.get("/settings", async (_req, res) => {
  try {
    const settings = await getAll();
    res.json(GetSettingsResponse.parse(settings));
  } catch (err: any) {
    logger.error({ err: err?.message }, "Failed to get settings");
    res.status(500).json({ error: "Failed to load settings" });
  }
});

router.put("/settings", async (req, res) => {
  const parsed = UpdateSettingsBody.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: parsed.error.message });
    return;
  }
  const normalizedData = parsed.data.audioProfiles
    ? {
        ...parsed.data,
        audioProfiles: parsed.data.audioProfiles.map((profile) => ({
          ...profile,
          name: profile.name.trim(),
        })),
      }
    : parsed.data;
  const profileNames = normalizedData.audioProfiles?.map((profile) => profile.name.toLowerCase());
  if (profileNames && new Set(profileNames).size !== profileNames.length) {
    res.status(400).json({ error: "Audio profile names must be unique" });
    return;
  }

  const updates = Object.entries(normalizedData);
  const invalidNetworkSetting = updates.find(
    ([key, value]) => isNetworkSettingKey(key) && !isValidNetworkSetting(value),
  );
  if (invalidNetworkSetting) {
    res.status(400).json({
      error: `${invalidNetworkSetting[0]} must be a whole number between 1 and 16`,
    });
    return;
  }

  const invalidPlaylistSetting = updates.find(([key, value]) =>
    (key === "playlistDownloadMode" && !isPlaylistDownloadMode(value))
    || (key === "playlistConcurrency" && !isValidPlaylistConcurrency(value)),
  );
  if (invalidPlaylistSetting) {
    res.status(400).json({
      error: invalidPlaylistSetting[0] === "playlistConcurrency"
        ? "playlistConcurrency must be a whole number between 1 and 4"
        : "playlistDownloadMode must be 'all' or 'select'",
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

  const validUpdates = updates.filter(([key]) => ALLOWED_KEYS.has(key));

  if (validUpdates.length === 0) {
    res.status(400).json({ error: "No valid settings keys provided" });
    return;
  }

  try {
    for (const [key, value] of validUpdates) {
      await db
        .insert(settingsTable)
        .values({ key, value, updatedAt: new Date() })
        .onConflictDoUpdate({
          target: settingsTable.key,
          set: { value, updatedAt: new Date() },
        });
      // Apply in-memory side effects immediately
      if (key === "cookiesEnabled") {
        setCookiesEnabled(value !== false);
      }
    }
    const settings = await getAll();
    setNetworkSettings(readNetworkSettings(settings));
    res.json(UpdateSettingsResponse.parse(settings));
  } catch (err: any) {
    logger.error({ err: err?.message }, "Failed to save settings");
    res.status(500).json({ error: "Failed to save settings" });
  }
});

export default router;
