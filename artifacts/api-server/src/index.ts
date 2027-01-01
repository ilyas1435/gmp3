import app from "./app";
import { logger } from "./lib/logger";
import { readFfmpegSettings, readNetworkSettings, readPlaylistSettings } from "./lib/download-settings";
import { jsonState as db, conversionsTable, settingsTable, eq, inArray } from "./lib/state-store";
import { pruneOldConversions, runConversion, setCookiesEnabled, setFfmpegSettings, setNetworkSettings, setPlaylistConcurrency, setPlaylistQueueConcurrency } from "./routes/conversions";
import { finalizeInterruptedArchiveUploadJobs } from "./routes/archive";
import { join } from "node:path";
import { removeGroupArchiveFiles, sanitizeGroupZipName } from "./lib/group-archive-files";
import { uploadsDirectories } from "./lib/storage-mode";
import { sweepTempArtifacts } from "./lib/temp-artifact-sweep";

// Defaults match the local/Cloud Shell launch scripts (8080). Containers and
// cloud platforms can override PORT (and optionally HOST) without code changes.
const rawPort = process.env["PORT"]?.trim() || process.env["GMP3_WEB_PORT"]?.trim() || "8080";
const port = Number(rawPort);

if (!Number.isInteger(port) || port <= 0 || port > 65535) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

// Bind on all interfaces by default so the app is reachable inside containers
// and behind cloud load balancers. Local users can still set HOST=127.0.0.1.
const host = process.env["HOST"]?.trim() || "0.0.0.0";

async function applySettings() {
  try {
    const rows = await db.select().from(settingsTable);
    const values = Object.fromEntries(rows.map((row) => [row.key, row.value]));
    setNetworkSettings(readNetworkSettings(values));
    const playlistSettings = readPlaylistSettings(values);
    setPlaylistConcurrency(playlistSettings.playlistConcurrency, playlistSettings.youtubePlaylistConcurrency);
    setPlaylistQueueConcurrency(playlistSettings.playlistQueueConcurrency, playlistSettings.youtubePlaylistQueueConcurrency);
    setFfmpegSettings(readFfmpegSettings(values));
    for (const row of rows) {
      if (row.key === "cookiesEnabled") {
        setCookiesEnabled(row.value !== false);
      }
    }
  } catch (err) {
    logger.warn({ err }, "Failed to load settings on startup");
  }
}

async function sweepStaleTempArtifacts() {
  try {
    const activeRows = await db
      .select()
      .from(conversionsTable)
      .where(inArray(conversionsTable.status, ["pending", "downloading", "converting", "zipping"]));
    const result = sweepTempArtifacts(
      uploadsDirectories(),
      new Set(activeRows.map((row) => row.id)),
    );
    if (result.removed.length > 0) {
      logger.info(
        { files: result.removed.length, bytes: result.bytes },
        "Removed abandoned temporary files",
      );
    }
  } catch (err) {
    logger.warn({ err }, "Failed to sweep abandoned temporary files");
  }
}

async function resumePendingJobs() {
  try {
    const stuckJobs = await db
      .select()
      .from(conversionsTable)
      .where(inArray(conversionsTable.status, ["pending", "downloading", "converting", "zipping"]));

    if (stuckJobs.length > 0) {
      logger.info({ count: stuckJobs.length }, "Resuming interrupted conversion jobs");
      for (const job of stuckJobs) {
        if (job.youtubeUrl.startsWith("group-archive://")) {
          const interruptedZip = join(process.cwd(), "uploads", `${job.id}_${sanitizeGroupZipName(job.title ?? "group")}`);
          try { removeGroupArchiveFiles(interruptedZip); } catch (err) {
            logger.warn({ jobId: job.id, err }, "Could not remove interrupted group ZIP output");
          }
          await db.update(conversionsTable)
            .set({
              status: "error",
              statusLabel: "ZIP interrupted by restart; original files were kept",
              progress: null,
              bundleSourceIds: null,
              error: "The app restarted before group ZIP validation completed. Original files are still in the group.",
              completedAt: new Date(),
            })
            .where(eq(conversionsTable.id, job.id));
          continue;
        }
        await db
          .update(conversionsTable)
          .set({ status: "pending", statusLabel: "Resuming after server restart..." })
          .where(eq(conversionsTable.id, job.id));
        setImmediate(() => {
          runConversion(job.id, job.downloadServer, job.audioLanguage).catch((err: unknown) => {
            logger.error({ jobId: job.id, err }, "Unhandled error resuming job");
          });
        });
      }
    }
  } catch (err) {
    logger.error({ err }, "Failed to resume pending jobs");
  }
}

const server = app.listen(port, host, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port, host }, "Server listening");
  void (async () => {
    await applySettings();
    await sweepStaleTempArtifacts();
    await resumePendingJobs();
    await pruneOldConversions();
    await finalizeInterruptedArchiveUploadJobs().catch((err: unknown) => {
      logger.error({ err }, "Failed to finalize interrupted Archive.org uploads");
    });
  })();
});

// Disable HTTP timeouts so long-running conversions and big playlist scans
// (which can stream/spawn for many minutes) are never cut off mid-flight.
server.requestTimeout = 0;
server.headersTimeout = 0;
server.timeout = 0;
server.keepAliveTimeout = 120_000;
