import { Router, type IRouter } from "express";
import { join } from "node:path";
import {
  archiveUploadJobsTable,
  conversionsTable,
  jsonState,
} from "../lib/state-store";
import { createStorageCleanupService } from "../lib/storage-cleanup";
import {
  finishStorageCleanup,
  tryStartStorageCleanup,
} from "../lib/storage-cleanup-lock";
import { logger } from "../lib/logger";
import { invalidateDiskSpaceCache } from "./conversions";

const router: IRouter = Router();
const cleanup = createStorageCleanupService({
  workingDirectory: process.cwd(),
  uploadsDirectory: join(process.cwd(), "uploads"),
});

async function getStateSnapshot() {
  const [conversions, archiveJobs] = await Promise.all([
    jsonState.select().from(conversionsTable),
    jsonState.select().from(archiveUploadJobsTable),
  ]);
  return { conversions, archiveJobs };
}

router.get("/storage-cleanup/preview", async (_req, res) => {
  try {
    const { conversions, archiveJobs } = await getStateSnapshot();
    res.json(cleanup.preview(conversions, archiveJobs));
  } catch (error) {
    logger.error({ error }, "Safe storage cleanup preview failed");
    res.status(500).json({ error: "Could not inspect safe temporary files." });
  }
});

router.post("/storage-cleanup", async (req, res) => {
  if (req.body?.confirm !== true) {
    res.status(400).json({ error: "Confirm the safe cleanup before running it." });
    return;
  }
  if (!tryStartStorageCleanup()) {
    res.status(409).json({ error: "A storage cleanup is already running. Try again shortly." });
    return;
  }

  try {
    const { conversions, archiveJobs } = await getStateSnapshot();
    const preview = cleanup.preview(conversions, archiveJobs);
    if (preview.blockedByActivity) {
      res.status(409).json({
        error: "Wait for active conversions and Archive.org uploads to finish before cleaning temporary files.",
        preview,
      });
      return;
    }
    const result = cleanup.clean(conversions, archiveJobs);
    invalidateDiskSpaceCache();
    res.json(result);
  } catch (error) {
    logger.error({ error }, "Safe storage cleanup failed");
    res.status(500).json({ error: "Safe cleanup failed; completed downloads and settings were not targeted." });
  } finally {
    finishStorageCleanup();
  }
});

export default router;
