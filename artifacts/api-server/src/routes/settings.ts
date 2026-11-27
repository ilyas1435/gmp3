import { Router, type IRouter } from "express";
import { jsonState as db, settingsTable } from "../lib/state-store";
import { DEFAULT_DOWNLOAD_SETTINGS, readNetworkSettings } from "../lib/download-settings";
import { GetSettingsResponse, UpdateSettingsBody, UpdateSettingsResponse } from "@workspace/api-zod";
import { logger } from "../lib/logger";
import { setCookiesEnabled, setNetworkSettings } from "./conversions";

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
  "youtubeFragmentConcurrency",
  "youtubeHttpConnections",
  "otherFragmentConcurrency",
  "otherHttpConnections",
]);

async function getAll(): Promise<Record<string, unknown>> {
  const rows = await db.select().from(settingsTable);
  const result: Record<string, unknown> = { ...DEFAULT_DOWNLOAD_SETTINGS };
  for (const row of rows) {
    result[row.key] = row.value;
  }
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
  const updates = Object.entries(parsed.data);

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
