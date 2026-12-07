import { Router, type ErrorRequestHandler, type IRouter } from "express";
import { statSync } from "node:fs";
import { join, resolve } from "node:path";
import { CreateConversionGroupBody, UpdateConversionGroupBody } from "@workspace/api-zod";
import { eq, jsonState, conversionsTable, type Conversion } from "../lib/state-store";
import { historyGroups, HistoryGroupError } from "../lib/history-groups";
import { createConversionAssetDeleter, deleteConversionAssets } from "../lib/conversion-files";
import { logger } from "../lib/logger";
import { isStorageCleanupRunning } from "../lib/storage-cleanup-lock";
import {
  TEMPORARY_UPLOADS_DIR,
  currentStorageMode,
  ensureUploadsDir,
} from "../lib/storage-mode";
import {
  collectGroupArchivePlan,
  createGroupArchiveZip,
  getAvailableBytes,
  removeGroupArchiveFiles,
  sanitizeGroupZipName,
  verifyGroupArchive,
  type GroupArchivePlan,
} from "../lib/group-archive-files";

export interface ConversionGroupArchiveOptions {
  uploadsDirectory?: string;
  temporaryUploadsDirectory?: string;
  getAvailableBytes?: (directory: string) => number;
  createZip?: typeof createGroupArchiveZip;
  verifyZip?: typeof verifyGroupArchive;
  removeArchiveFiles?: typeof removeGroupArchiveFiles;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function createConversionGroupsRouter(
  assetDeleter?: typeof deleteConversionAssets,
  archiveOptions: ConversionGroupArchiveOptions = {},
): IRouter {
  const router: IRouter = Router();
  const uploadsDirectory = resolve(archiveOptions.uploadsDirectory ?? join(process.cwd(), "uploads"));
  const temporaryUploadsDirectory = ensureUploadsDir(
    resolve(archiveOptions.temporaryUploadsDirectory ?? TEMPORARY_UPLOADS_DIR),
  );
  const sourceUploadsDirectories = [uploadsDirectory, temporaryUploadsDirectory];
  const deleteAssets = assetDeleter ?? createConversionAssetDeleter(sourceUploadsDirectories);
  const availableBytes = archiveOptions.getAvailableBytes ?? getAvailableBytes;
  const createZip = archiveOptions.createZip ?? createGroupArchiveZip;
  const verifyZip = archiveOptions.verifyZip ?? verifyGroupArchive;
  const removeArchiveFiles = archiveOptions.removeArchiveFiles ?? removeGroupArchiveFiles;

  const runArchiveJob = async (
    groupId: string,
    archiveId: number,
    groupName: string,
    sourceIds: number[],
    sourceConversions: Conversion[],
    plan: GroupArchivePlan,
    zipPath: string,
  ): Promise<void> => {
    let committed = false;
    try {
      await createZip(zipPath, plan.files, (bytesWritten) => {
        const percent = Math.min(95, Math.max(1, Math.floor((bytesWritten / Math.max(plan.sourceBytes, 1)) * 95)));
        void jsonState.update(conversionsTable)
          .set({ progress: percent, statusLabel: `Creating ${groupName} ZIP... ${percent}%` })
          .where(eq(conversionsTable.id, archiveId))
          .catch((error: unknown) => logger.warn({ archiveId, error }, "Could not update group ZIP progress"));
      });
      if (!verifyZip(zipPath)) throw new Error("The ZIP did not pass its integrity check.");

      const zipSizeBytes = statSync(zipPath).size;
      if (zipSizeBytes <= 0) throw new Error("The ZIP file is empty.");
      await historyGroups.completeArchive(groupId, archiveId, sourceIds, zipPath, zipSizeBytes);
      committed = true;
      let cleanupFailed = false;
      for (const source of sourceConversions) {
        try {
          const result = deleteAssets(source);
          if (result.error) cleanupFailed = true;
        } catch {
          cleanupFailed = true;
        }
      }
      if (cleanupFailed) {
        await historyGroups.reportArchiveCleanupIssue(archiveId);
        logger.warn({ archiveId }, "Could not remove all source files after group ZIP");
      }
      logger.info({ groupId, archiveId, fileCount: plan.files.length, zipSizeBytes }, "Group ZIP completed");
    } catch (error) {
      if (!committed) {
        try { removeArchiveFiles(zipPath); } catch (cleanupError) {
          logger.warn({ archiveId, cleanupError }, "Could not remove failed group ZIP output");
        }
        const message = error instanceof Error
          ? error.message
          : "The ZIP could not be created. Original files were kept.";
        await historyGroups.failArchive(archiveId, message).catch((stateError: unknown) => {
          logger.error({ groupId, archiveId, stateError }, "Could not record failed group ZIP");
        });
        logger.error({ groupId, archiveId, error }, "Group ZIP failed; source records were preserved");
      } else {
        await historyGroups.reportArchiveCleanupIssue(archiveId).catch((stateError: unknown) => {
          logger.error({ groupId, archiveId, stateError }, "Could not record group ZIP cleanup warning");
        });
        logger.warn({ groupId, archiveId, error }, "Group ZIP is valid, but source cleanup needs attention");
      }
    }
  };

  router.get("/conversion-groups", async (_req, res) => {
    res.json(await historyGroups.list());
  });
  router.post("/conversion-groups", async (req, res) => {
    const parsed = CreateConversionGroupBody.strict().safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: "Provide a name, a hex color and completed conversion IDs." });
      return;
    }
    res.status(201).json(await historyGroups.create(parsed.data));
  });
  router.patch("/conversion-groups/:id", async (req, res) => {
    const parsed = UpdateConversionGroupBody.strict().safeParse(req.body);
    if (!parsed.success || !Object.keys(parsed.data).length
      || parsed.data.removeConversionIds?.some((id) => !Number.isSafeInteger(id))) {
      res.status(400).json({ error: "Provide a valid group name, color or membership change." });
      return;
    }
    res.json(await historyGroups.update(String(req.params.id), parsed.data));
  });
  router.post("/conversion-groups/:id/archive", async (req, res): Promise<void> => {
    if (isStorageCleanupRunning()) {
      res.status(409).json({ error: "Safe storage cleanup is running. Try again when it finishes." });
      return;
    }
    const groupId = String(req.params.id);
    const snapshot = await historyGroups.archiveSnapshot(groupId);
    let plan: GroupArchivePlan;
    try {
      plan = collectGroupArchivePlan(snapshot.members, sourceUploadsDirectories);
    } catch (error) {
      res.status(409).json({ error: error instanceof Error ? error.message : "A group file is not ready to archive." });
      return;
    }

    const storageMode = await currentStorageMode();
    const archiveDirectory = ensureUploadsDir(
      storageMode === "temporary" ? temporaryUploadsDirectory : uploadsDirectory,
    );
    let freeBytes: number;
    try {
      freeBytes = availableBytes(archiveDirectory);
    } catch {
      res.status(503).json({ error: "Could not check free storage space. Original files were not changed." });
      return;
    }
    if (freeBytes < plan.requiredBytes) {
      res.status(507).json({
        error: `Not enough free space to create this ZIP safely. It needs about ${formatBytes(plan.requiredBytes)}; only ${formatBytes(freeBytes)} is available. Original files were not changed.`,
        requiredBytes: plan.requiredBytes,
        availableBytes: freeBytes,
      });
      return;
    }

    if (isStorageCleanupRunning()) {
      res.status(409).json({ error: "Safe storage cleanup is running. Try again when it finishes." });
      return;
    }
    const sourceIds = snapshot.members.map((member) => member.id);
    const started = await historyGroups.beginArchive(groupId, sourceIds, storageMode);
    const zipPath = join(archiveDirectory, `${started.archive.id}_${sanitizeGroupZipName(started.group.name)}`);
    res.status(202).json({
      conversion: started.archive,
      archivedCount: plan.files.length,
      requiredBytes: plan.requiredBytes,
    });
    setImmediate(() => {
      void runArchiveJob(groupId, started.archive.id, started.group.name, sourceIds, snapshot.members, plan, zipPath);
    });
  });
  router.delete("/conversion-groups/:id/contents", async (req, res) => {
    res.json(await historyGroups.deleteContents(String(req.params.id), deleteAssets));
  });
  router.delete("/conversion-groups/:id", async (req, res) => {
    res.json(await historyGroups.remove(String(req.params.id)));
  });
  const groupErrors: ErrorRequestHandler = (error, _req, res, next) => {
    if (error instanceof HistoryGroupError) {
      res.status(error.status).json({ error: error.message });
    } else {
      next(error);
    }
  };
  router.use(groupErrors);
  return router;
}

export default createConversionGroupsRouter();
