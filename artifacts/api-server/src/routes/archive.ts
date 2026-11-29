import { Router, type IRouter } from "express";
import { existsSync, readFileSync, writeFileSync, statSync, unlinkSync } from "fs";
import { join } from "path";
import {
  jsonState as db,
  conversionsTable,
  archiveUploadJobsTable,
  eq,
  inArray,
  type ArchiveMultipartSession,
  type ArchiveUploadJob,
  type ArchiveUploadResult,
} from "../lib/state-store";
import {
  uploadArchiveFile,
  abortArchiveMultipartUpload,
  type ArchiveUploadCredentials,
} from "../lib/archive-uploader";
import { logger } from "../lib/logger";
import { isStorageCleanupRunning } from "../lib/storage-cleanup-lock";
import { CancelArchiveUploadParams, CancelArchiveUploadResponse } from "@workspace/api-zod";

const router: IRouter = Router();

const CREDS_FILE = join(process.cwd(), "ia-credentials.json");

type IACredentials = ArchiveUploadCredentials;

function loadCredentials(): IACredentials | null {
  try {
    if (!existsSync(CREDS_FILE)) return null;
    const raw = readFileSync(CREDS_FILE, "utf-8");
    const parsed = JSON.parse(raw);
    if (parsed?.access && parsed?.secret) return parsed as IACredentials;
    return null;
  } catch {
    return null;
  }
}

function saveCredentials(creds: IACredentials): void {
  writeFileSync(CREDS_FILE, JSON.stringify(creds, null, 2), { mode: 0o600 });
}

// Progress and attempt counts are durable; active requests and cancellation
// signals are process-local so an upload can be interrupted immediately.
const activeUploadJobs = new Set<string>();
const activeUploadControllers = new Map<string, AbortController>();
const cancelledArchiveJobs = new Set<string>();
const finishingArchiveJobs = new Set<string>();
const MAX_ARCHIVE_UPLOAD_ATTEMPTS = 3;
const ARCHIVE_UPLOAD_CANCELLED = "Upload cancelled by user";

function randomHex(n: number): string {
  return [...Array(n)].map(() => Math.floor(Math.random() * 16).toString(16)).join("");
}

// ─── Credentials routes ───────────────────────────────────────────────────────

router.get("/archive/credentials", (_req, res) => {
  const creds = loadCredentials();
  res.json({ configured: !!creds });
});

router.post("/archive/credentials", (req, res) => {
  const { access, secret } = req.body ?? {};
  if (!access || !secret) {
    res.status(400).json({ error: "access and secret are required" });
    return;
  }
  saveCredentials({ access: String(access).trim(), secret: String(secret).trim() });
  res.json({ configured: true });
});

router.delete("/archive/credentials", (_req, res) => {
  try {
    if (existsSync(CREDS_FILE)) unlinkSync(CREDS_FILE);
  } catch {}
  res.json({ configured: false });
});

// ─── Status poll ─────────────────────────────────────────────────────────────

router.get("/archive/status/:jobId", async (req, res) => {
  const [job] = await db.select().from(archiveUploadJobsTable)
    .where(eq(archiveUploadJobsTable.id, req.params.jobId ?? ""));
  if (!job) {
    res.status(404).json({ error: "Upload job not found" });
    return;
  }

  res.json(toArchiveUploadStatus(job));
});

router.post("/archive/cancel/:jobId", async (req, res): Promise<void> => {
  const parsedParams = CancelArchiveUploadParams.safeParse(req.params);
  if (!parsedParams.success) {
    res.status(400).json({ error: "Invalid upload job id" });
    return;
  }

  const jobId = parsedParams.data.jobId;
  const [job] = await db.select().from(archiveUploadJobsTable)
    .where(eq(archiveUploadJobsTable.id, jobId));
  if (!job) {
    res.status(404).json({ error: "Upload job not found" });
    return;
  }
  if (finishingArchiveJobs.has(jobId)) {
    res.status(409).json({ error: "This upload is already finishing" });
    return;
  }
  if (job.status !== "uploading") {
    res.status(409).json({ error: "This upload is not active" });
    return;
  }

  cancelledArchiveJobs.add(jobId);
  await db.update(archiveUploadJobsTable)
    .set({
      status: "cancelled",
      error: ARCHIVE_UPLOAD_CANCELLED,
      currentFileId: null,
      currentFileFraction: 0,
      completedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(archiveUploadJobsTable.id, jobId));
  activeUploadControllers.get(jobId)?.abort();

  res.json(CancelArchiveUploadResponse.parse({
    cancelled: true,
    status: "cancelled",
    attemptsRemaining: Math.max(0, MAX_ARCHIVE_UPLOAD_ATTEMPTS - (job.attempts ?? 0)),
  }));
});

/** Sanitize a title for use as a remote filename — keeps spaces, removes illegal chars */
function safeRemoteName(title: string, ext: string): string {
  const clean = title
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180) || "audio";
  return `${clean}${ext}`;
}

function toArchiveUploadStatus(job: ArchiveUploadJob) {
  const doneFraction = job.total > 0 ? (job.completed + job.failed) / job.total : 0;
  const inFlightFraction = job.total > 0 ? job.currentFileFraction / job.total : 0;
  return {
    status: job.status,
    attempts: job.attempts ?? 0,
    maxAttempts: MAX_ARCHIVE_UPLOAD_ATTEMPTS,
    total: job.total,
    completed: job.completed,
    failed: job.failed,
    percent: job.status === "done" ? 100 : Math.min(99, Math.round((doneFraction + inFlightFraction) * 100)),
    results: job.results,
    iaPageUrl: job.iaPageUrl,
    identifier: job.identifier,
    error: job.error ?? undefined,
  };
}

async function runArchiveUploadJob(jobId: string): Promise<void> {
  if (activeUploadJobs.has(jobId)) return;
  activeUploadJobs.add(jobId);
  try {
    const [job] = await db.select().from(archiveUploadJobsTable)
      .where(eq(archiveUploadJobsTable.id, jobId));
    if (!job || job.status !== "uploading" || cancelledArchiveJobs.has(jobId)) return;

    const previousAttempts = job.attempts ?? 0;
    if (previousAttempts >= MAX_ARCHIVE_UPLOAD_ATTEMPTS) {
      await db.update(archiveUploadJobsTable)
        .set({
          status: "error",
          error: "Upload attempt limit reached. No additional attempt was started.",
          currentFileId: null,
          currentFileFraction: 0,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(archiveUploadJobsTable.id, jobId));
      return;
    }
    const attempts = previousAttempts + 1;

    const creds = loadCredentials();
    if (!creds) {
      await db.update(archiveUploadJobsTable)
        .set({
          status: "error",
          attempts,
          error: "Archive.org credentials are not configured. Configure credentials before starting an upload.",
          currentFileId: null,
          currentFileFraction: 0,
          updatedAt: new Date(),
          completedAt: new Date(),
        })
        .where(eq(archiveUploadJobsTable.id, jobId));
      return;
    }

    const conversionRows = job.conversionIds.length > 0
      ? await db.select().from(conversionsTable).where(inArray(conversionsTable.id, job.conversionIds))
      : [];
    const conversionById = new Map(conversionRows.map((row) => [row.id, row]));
    // Keep successful results. Any failed file remains failed; a terminal job
    // is never replayed by the UI or after a server restart.
    let results: ArchiveUploadResult[] = (job.results ?? []).filter((result: ArchiveUploadResult) => Boolean(result.url) && !result.error);
    let multipartSessions: ArchiveMultipartSession[] = (job.multipartSessions ?? []).map((session: ArchiveMultipartSession) => ({
      ...session,
      parts: [...session.parts],
    }));
    let completed = results.length;
    await db.update(archiveUploadJobsTable)
      .set({
        attempts,
        results,
        completed,
        failed: 0,
        currentFileId: null,
        currentFileFraction: 0,
        error: null,
        completedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(archiveUploadJobsTable.id, jobId));

    let cancelled = false;
    for (const conversionId of job.conversionIds) {
      if (cancelledArchiveJobs.has(jobId)) {
        cancelled = true;
        break;
      }
      if (results.some((result) => result.id === conversionId && result.url && !result.error)) continue;
      const conversion = conversionById.get(conversionId);
      const title = conversion?.title ?? `audio_${conversionId}`;
      const result: ArchiveUploadResult = {
        id: conversionId,
        title,
        url: "",
      };
      let lastSavedPercent = -1;
      let progressTail = Promise.resolve();
      let checkpointTail: Promise<void> = Promise.resolve();
      const persistCheckpoint = (checkpoint: ArchiveMultipartSession | null): Promise<void> => {
        multipartSessions = checkpoint
          ? [
              ...multipartSessions.filter((session: ArchiveMultipartSession) => session.conversionId !== conversionId),
              { ...checkpoint, parts: checkpoint.parts.map((part) => ({ ...part })) },
            ]
          : multipartSessions.filter((session: ArchiveMultipartSession) => session.conversionId !== conversionId);
        const snapshot = multipartSessions.map((session) => ({
          ...session,
          parts: session.parts.map((part) => ({ ...part })),
        }));
        checkpointTail = checkpointTail.then(async () => {
          await db.update(archiveUploadJobsTable)
            .set({ multipartSessions: snapshot, updatedAt: new Date() })
            .where(eq(archiveUploadJobsTable.id, jobId));
        });
        return checkpointTail;
      };
      const controller = new AbortController();
      activeUploadControllers.set(jobId, controller);

      await db.update(archiveUploadJobsTable)
        .set({
          currentFileId: conversionId,
          currentFileFraction: 0,
          completed,
          failed: results.filter((item) => Boolean(item.error)).length,
          updatedAt: new Date(),
        })
        .where(eq(archiveUploadJobsTable.id, jobId));

      try {
        if (!conversion || conversion.status !== "done") {
          throw new Error("Completed conversion is no longer available");
        }
        const filePath = conversion.isPlaylist ? conversion.zipPath : conversion.outputPath;
        if (!filePath || !existsSync(filePath) || !statSync(filePath).isFile() || statSync(filePath).size === 0) {
          throw new Error("Completed file is missing or empty");
        }

        const ext = conversion.isPlaylist ? ".zip" : ".mp3";
        const fileTitle = conversion.title ?? `audio_${conversion.id}`;
        const remoteFilename = safeRemoteName(fileTitle, ext);
        const mimeType = conversion.isPlaylist ? "application/zip" : "audio/mpeg";
        const url = await uploadArchiveFile({
          filePath,
          conversionId,
          identifier: job.identifier,
          remoteFilename,
          title: fileTitle,
          credentials: creds,
          mimeType,
          signal: controller.signal,
          checkpoint: multipartSessions.find((session: ArchiveMultipartSession) => session.conversionId === conversionId) ?? null,
          onCheckpoint: persistCheckpoint,
          onProgress: (fraction) => {
            const percent = Math.floor(Math.min(1, Math.max(0, fraction)) * 100);
            if (percent === lastSavedPercent || (percent % 2 !== 0 && percent !== 100)) return;
            lastSavedPercent = percent;
            progressTail = progressTail.then(async () => {
              if (cancelledArchiveJobs.has(jobId)) return;
              await db.update(archiveUploadJobsTable)
                .set({
                  currentFileFraction: Math.min(1, Math.max(0, fraction)),
                  updatedAt: new Date(),
                })
                .where(eq(archiveUploadJobsTable.id, jobId));
            }).catch((err) => {
              logger.warn({ jobId, err: (err as Error).message }, "Could not persist Archive.org upload progress");
            });
          },
        });
        result.url = url;
        completed++;
        logger.info({ uploadJobId: jobId, conversionId, identifier: job.identifier }, "Uploaded to Archive.org");
      } catch (err) {
        if (controller.signal.aborted || cancelledArchiveJobs.has(jobId)) {
          cancelled = true;
        } else {
          result.error = err instanceof Error ? err.message : "Upload failed";
          logger.error({ uploadJobId: jobId, conversionId, err: result.error }, "Archive.org upload failed");
        }
      } finally {
        if (activeUploadControllers.get(jobId) === controller) {
          activeUploadControllers.delete(jobId);
        }
      }

      await progressTail;
      await checkpointTail.catch((err) => {
        logger.warn({ jobId, err: (err as Error).message }, "Could not persist Archive.org multipart checkpoint");
      });
      if (result.url || result.error) {
        results = [...results.filter((item) => item.id !== conversionId), result];
      }
      cancelled ||= cancelledArchiveJobs.has(jobId);
      const failed = results.filter((item) => Boolean(item.error)).length;
      await db.update(archiveUploadJobsTable)
        .set({
          status: cancelled ? "cancelled" : "uploading",
          results,
          completed,
          failed,
          currentFileId: null,
          currentFileFraction: 0,
          error: cancelled ? ARCHIVE_UPLOAD_CANCELLED : null,
          completedAt: cancelled ? new Date() : null,
          updatedAt: new Date(),
        })
        .where(eq(archiveUploadJobsTable.id, jobId));
      if (cancelled) break;
    }

    const failed = results.filter((result) => Boolean(result.error)).length;
    if (cancelled || cancelledArchiveJobs.has(jobId)) {
      const finalStatus = completed >= job.total && failed === 0 ? "done" : "cancelled";
      await db.update(archiveUploadJobsTable)
        .set({
          status: finalStatus,
          results,
          completed,
          failed,
          currentFileId: null,
          currentFileFraction: 0,
          error: finalStatus === "cancelled" ? ARCHIVE_UPLOAD_CANCELLED : null,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(archiveUploadJobsTable.id, jobId));
      logger.info({ uploadJobId: jobId, completed, failed, status: finalStatus }, "Archive.org upload stopped");
      return;
    }
    const status = completed === 0 && failed > 0 ? "error" : "done";
    finishingArchiveJobs.add(jobId);
    try {
      await db.update(archiveUploadJobsTable)
        .set({
          status,
          results,
          completed,
          failed,
          currentFileId: null,
          currentFileFraction: 0,
          error: failed > 0 ? `${failed} of ${job.total} file(s) failed. Failed files were not retried.` : null,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(archiveUploadJobsTable.id, jobId));
    } finally {
      finishingArchiveJobs.delete(jobId);
    }
    logger.info({ uploadJobId: jobId, identifier: job.identifier, completed, failed }, "Archive.org upload batch complete");
  } catch (err) {
    if (cancelledArchiveJobs.has(jobId)) {
      await db.update(archiveUploadJobsTable)
        .set({
          status: "cancelled",
          error: ARCHIVE_UPLOAD_CANCELLED,
          currentFileId: null,
          currentFileFraction: 0,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(archiveUploadJobsTable.id, jobId))
        .catch(() => {});
      return;
    }
    const error = err instanceof Error ? err.message : "Unexpected Archive.org upload error";
    logger.error({ uploadJobId: jobId, err: error }, "Unexpected error in Archive.org upload job");
    await db.update(archiveUploadJobsTable)
      .set({
        status: "error",
        error,
        currentFileId: null,
        currentFileFraction: 0,
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(archiveUploadJobsTable.id, jobId))
      .catch(() => {});
  } finally {
    activeUploadControllers.delete(jobId);
    finishingArchiveJobs.delete(jobId);
    activeUploadJobs.delete(jobId);
    cancelledArchiveJobs.delete(jobId);
  }
}

export async function finalizeInterruptedArchiveUploadJobs(): Promise<void> {
  const pending = await db.select()
    .from(archiveUploadJobsTable)
    .where(eq(archiveUploadJobsTable.status, "uploading"));
  const credentials = loadCredentials();
  for (const job of pending) {
    if (credentials) {
      for (const session of job.multipartSessions ?? []) {
        try {
          await abortArchiveMultipartUpload(
            credentials,
            job.identifier,
            session.remoteFilename,
            session.uploadId,
          );
        } catch (err) {
          logger.warn(
            { uploadJobId: job.id, err: err instanceof Error ? err.message : String(err) },
            "Could not abort an interrupted Archive.org multipart upload",
          );
        }
      }
    }
    const conversionRows = job.conversionIds.length > 0
      ? await db.select().from(conversionsTable).where(inArray(conversionsTable.id, job.conversionIds))
      : [];
    const titleById = new Map(conversionRows.map((row) => [row.id, row.title]));
    const resultById = new Map<number, ArchiveUploadResult>(
      (job.results ?? []).map((result: ArchiveUploadResult) => [result.id, result]),
    );
    for (const conversionId of job.conversionIds) {
      const result = resultById.get(conversionId);
      if (result?.url && !result.error) continue;
      resultById.set(conversionId, result?.error
        ? result
        : {
            id: conversionId,
            title: titleById.get(conversionId) ?? `audio_${conversionId}`,
            url: "",
            error: "Upload was interrupted by a server restart and was not retried.",
          });
    }
    const results = [...resultById.values()];
    const completed = results.filter((result) => Boolean(result.url) && !result.error).length;
    const failed = results.filter((result) => Boolean(result.error)).length;
    await db.update(archiveUploadJobsTable)
      .set({
        status: "error",
        results,
        completed,
        failed,
        currentFileId: null,
        currentFileFraction: 0,
        multipartSessions: [],
        error: "Upload was interrupted by a server restart. Automatic retries are disabled.",
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(archiveUploadJobsTable.id, job.id));
  }
  if (pending.length > 0) {
    logger.info({ count: pending.length }, "Marked interrupted Archive.org uploads as failed without retrying");
  }
}

// ─── Upload route ─────────────────────────────────────────────────────────────

// POST /api/archive/upload  { ids: number[] }  — starts background job, returns jobId immediately
router.post("/archive/upload", async (req, res) => {
  if (isStorageCleanupRunning()) {
    res.status(409).json({ error: "Safe storage cleanup is running. Try again when it finishes." });
    return;
  }
  const creds = loadCredentials();
  if (!creds) {
    res.status(401).json({
      error: "Archive.org credentials not configured. Add them in the Archive.org settings panel.",
    });
    return;
  }

  const ids: number[] = Array.isArray(req.body?.ids)
    ? [...new Set((req.body.ids as unknown[]).filter((x): x is number => typeof x === "number" && Number.isInteger(x) && x > 0))]
    : [];

  if (ids.length === 0) {
    res.status(400).json({ error: "ids required" });
    return;
  }

  const rows = await db.select().from(conversionsTable).where(inArray(conversionsTable.id, ids));
  const rowById = new Map(rows.map((row) => [row.id, row]));
  const uploadable = ids.map((id) => rowById.get(id)).filter((row) => row?.status === "done");

  if (uploadable.length === 0) {
    res.status(404).json({ error: "No completed conversions found for the given ids" });
    return;
  }

  if (isStorageCleanupRunning()) {
    res.status(409).json({ error: "Safe storage cleanup is running. Try again when it finishes." });
    return;
  }
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const identifier = `yt-mp3-${date}-${randomHex(6)}`;
  // Note: Archive.org items typically take 2–5 minutes to become publicly visible after first upload.
  const iaPageUrl = `https://archive.org/details/${identifier}`;
  const jobId = `${date}-${randomHex(8)}`;

  await db.insert(archiveUploadJobsTable).values({
    id: jobId,
    status: "uploading",
    conversionIds: uploadable.map((row) => row!.id),
    total: uploadable.length,
    completed: 0,
    failed: 0,
    attempts: 0,
    currentFileFraction: 0,
    multipartSessions: [],
    results: [],
    iaPageUrl,
    identifier,
  });

  // Return immediately — upload runs in background
  res.json({ jobId, iaPageUrl, identifier, total: uploadable.length });
  setImmediate(() => {
    void runArchiveUploadJob(jobId);
  });
});

export default router;
