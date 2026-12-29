import { Router, type IRouter } from "express";
import { existsSync, readFileSync, writeFileSync, statSync, unlinkSync } from "fs";
import { join } from "path";
import {
  jsonState as db,
  conversionsTable,
  archiveUploadJobsTable,
  settingsTable,
  eq,
  inArray,
  type ArchiveMultipartSession,
  type ArchivePlaylistMetadata,
  type ArchiveUploadJob,
  type ArchiveUploadResult,
} from "../lib/state-store";
import {
  DEFAULT_ARCHIVE_UPLOAD_MODE,
  isArchiveUploadMode,
} from "../lib/download-settings";
import {
  createPlaylistExtractionDirectory,
  cleanupInterruptedPlaylistExtractions,
  extractPlaylistZipTrack,
  getPlaylistExtractionBudget,
  listPlaylistZipTracks,
  removePlaylistExtractionDirectory,
} from "../lib/archive-playlist-zip";
import {
  uploadArchiveFile,
  abortArchiveMultipartUpload,
  checkArchiveUploadLimit,
  type ArchiveUploadCredentials,
} from "../lib/archive-uploader";
import { logger } from "../lib/logger";
import { truncateToFilenameBytes } from "../lib/filename";
import { isStorageCleanupRunning } from "../lib/storage-cleanup-lock";
import {
  StartArchiveUploadBody,
  StartArchiveUploadResponse,
  CancelArchiveUploadParams,
  CancelArchiveUploadResponse,
} from "@workspace/api-zod";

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
const activeUploadSpeeds = new Map<string, { sampleBytes: number; sampleAt: number; bps: number }>();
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
  const clean = truncateToFilenameBytes(title
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\s+/g, " ")
    .trim()) || "audio";
  return `${clean}${ext}`;
}

function normalizePlaylistMetadata(value: unknown): ArchivePlaylistMetadata | null {
  if (!value || typeof value !== "object") return null;
  const input = value as Record<string, unknown>;
  const title = typeof input.title === "string" ? input.title.trim() : "";
  const creator = typeof input.creator === "string" ? input.creator.trim() : "";
  const description = typeof input.description === "string" ? input.description.trim() : "";
  if (!title || title.length > 180 || creator.length > 300 || description.length > 2000) {
    return null;
  }
  return { title, creator, description };
}

function isArchiveRateLimitError(message: string): boolean {
  return /HTTP\s+(?:4\d\d|5\d\d)|SlowDown|TooManyRequests|rate.?limit|service unavailable|timed out|ENOTFOUND|EAI_AGAIN|ECONN|ETIMEDOUT|EHOSTUNREACH|certificate|socket hang up|connection closed/i.test(message);
}

function updateUploadSpeed(jobId: string, filePath: string, fraction: number): void {
  let totalBytes = 0;
  try { totalBytes = statSync(filePath).size; } catch { return; }
  if (totalBytes <= 0) return;
  const bytes = Math.min(totalBytes, Math.max(0, fraction) * totalBytes);
  const now = Date.now();
  const previous = activeUploadSpeeds.get(jobId);
  if (!previous) {
    activeUploadSpeeds.set(jobId, { sampleBytes: bytes, sampleAt: now, bps: 0 });
    return;
  }
  const elapsedSeconds = (now - previous.sampleAt) / 1000;
  const deltaBytes = bytes - previous.sampleBytes;
  if (deltaBytes < 0) {
    activeUploadSpeeds.set(jobId, { sampleBytes: bytes, sampleAt: now, bps: previous.bps });
    return;
  }
  if (elapsedSeconds <= 0) return;
  const instantBps = deltaBytes / elapsedSeconds;
  const bps = previous.bps > 0 ? previous.bps * 0.6 + instantBps * 0.4 : instantBps;
  activeUploadSpeeds.set(jobId, { sampleBytes: bytes, sampleAt: now, bps });
}

function clearUploadSpeed(jobId: string): void {
  activeUploadSpeeds.delete(jobId);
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
    percent: job.status === "done" ? 100 : Math.min(99.9, Math.round((doneFraction + inFlightFraction) * 1000) / 10),
    currentFilePercent: Math.round(job.currentFileFraction * 100),
    currentFileNumber: job.currentFileId === null ? null : Math.min(job.total, job.completed + job.failed + 1),
    uploadSpeedBps: job.status === "uploading" ? (activeUploadSpeeds.get(job.id)?.bps ?? null) : null,
    activity: job.status !== "uploading" ? null
      : job.currentFileId === null ? "Checking Archive.org limits and preparing playlist ZIP"
      : job.currentFileFraction >= 1 ? "Waiting for Archive.org confirmation"
      : "Preparing or uploading the current file",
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
            updateUploadSpeed(jobId, filePath, fraction);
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
    clearUploadSpeed(jobId);
    activeUploadControllers.delete(jobId);
    finishingArchiveJobs.delete(jobId);
    activeUploadJobs.delete(jobId);
    cancelledArchiveJobs.delete(jobId);
  }
}

async function runPlaylistArchiveUploadJob(jobId: string): Promise<void> {
  if (activeUploadJobs.has(jobId)) return;
  activeUploadJobs.add(jobId);
  let extractionDirectory: string | undefined;
  let total = 0;
  try {
    const [job] = await db.select().from(archiveUploadJobsTable)
      .where(eq(archiveUploadJobsTable.id, jobId));
    if (!job || job.status !== "uploading" || cancelledArchiveJobs.has(jobId)) return;

    const conversionId = job.conversionIds[0];
    const [conversion] = conversionId
      ? await db.select().from(conversionsTable).where(eq(conversionsTable.id, conversionId))
      : [];
    if (job.conversionIds.length !== 1 || !conversion?.isPlaylist || !conversion.zipPath) {
      throw new Error("Playlist upload mode needs exactly one completed playlist ZIP.");
    }
    if (conversion.status !== "done" || !existsSync(conversion.zipPath) || !statSync(conversion.zipPath).isFile()) {
      throw new Error("The completed playlist ZIP is missing.");
    }
    if (!job.metadata) throw new Error("Playlist title and details are required.");

    const previousAttempts = job.attempts ?? 0;
    if (previousAttempts >= MAX_ARCHIVE_UPLOAD_ATTEMPTS) {
      throw new Error("Upload attempt limit reached. No additional attempt was started.");
    }
    const creds = loadCredentials();
    if (!creds) throw new Error("Archive.org credentials are not configured.");

    const preparationController = new AbortController();
    activeUploadControllers.set(jobId, preparationController);
    await checkArchiveUploadLimit(creds, job.identifier, preparationController.signal);
    const tracks = await listPlaylistZipTracks(conversion.zipPath, conversion.id);
    total = tracks.length;
    extractionDirectory = await createPlaylistExtractionDirectory();
    const extractionBudget = await getPlaylistExtractionBudget(extractionDirectory);
    if (extractionBudget <= 0) {
      throw new Error("There is not enough free disk space to safely prepare playlist tracks.");
    }

    let extractedBytes = 0;
    let completed = 0;
    let failed = 0;
    let rateLimited = false;
    let cancelled = false;
    let multipartSession: ArchiveMultipartSession | null = null;
    let results: ArchiveUploadResult[] = [];
    await db.update(archiveUploadJobsTable)
      .set({
        attempts: previousAttempts + 1,
        total,
        completed,
        failed,
        results,
        currentFileId: null,
        currentFileFraction: 0,
        error: null,
        completedAt: null,
        updatedAt: new Date(),
      })
      .where(eq(archiveUploadJobsTable.id, jobId));

    for (const track of tracks) {
      if (cancelledArchiveJobs.has(jobId)) {
        cancelled = true;
        break;
      }

      const result: ArchiveUploadResult = {
        id: conversion.id,
        title: track.title,
        url: "",
        trackIndex: track.order,
      };
      const filePath = join(extractionDirectory, `${String(track.order).padStart(4, "0")}.mp3`);
      const remoteFilename = safeRemoteName(
        `${String(track.order).padStart(Math.max(3, String(total).length), "0")} - ${track.title}`,
        ".mp3",
      );
      const controller = new AbortController();
      activeUploadControllers.set(jobId, controller);
      let lastSavedPercent = -1;
      let progressTail = Promise.resolve();
      const persistCheckpoint = async (checkpoint: ArchiveMultipartSession | null) => {
        multipartSession = checkpoint
          ? { ...checkpoint, parts: checkpoint.parts.map((part) => ({ ...part })) }
          : null;
        await db.update(archiveUploadJobsTable)
          .set({
            multipartSessions: multipartSession ? [multipartSession] : [],
            updatedAt: new Date(),
          })
          .where(eq(archiveUploadJobsTable.id, jobId));
      };

      await db.update(archiveUploadJobsTable)
        .set({
          currentFileId: conversion.id,
          currentFileFraction: 0,
          completed,
          failed,
          updatedAt: new Date(),
        })
        .where(eq(archiveUploadJobsTable.id, jobId));

      try {
        const remainingBudget = extractionBudget - extractedBytes;
        const fileBytes = await extractPlaylistZipTrack(
          conversion.zipPath,
          track,
          filePath,
          remainingBudget,
          controller.signal,
        );
        extractedBytes += fileBytes;
        const url = await uploadArchiveFile({
          filePath,
          conversionId: conversion.id,
          identifier: job.identifier,
          remoteFilename,
          title: job.metadata.title,
          itemMetadata: job.metadata,
          queueDerive: track.order === total,
          credentials: creds,
          mimeType: "audio/mpeg",
          signal: controller.signal,
          checkpoint: multipartSession,
          onCheckpoint: persistCheckpoint,
          onProgress: (fraction) => {
            updateUploadSpeed(jobId, filePath, fraction);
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
              logger.warn({ jobId, err: (err as Error).message }, "Could not persist Archive.org playlist progress");
            });
          },
        });
        result.url = url;
        completed++;
        logger.info({
          uploadJobId: jobId,
          conversionId: conversion.id,
          trackIndex: track.order,
          identifier: job.identifier,
        }, "Uploaded playlist MP3 to Archive.org");
      } catch (err) {
        if (controller.signal.aborted || cancelledArchiveJobs.has(jobId)) {
          cancelled = true;
        } else {
          result.error = err instanceof Error ? err.message : "Upload failed";
          rateLimited = isArchiveRateLimitError(result.error);
          failed++;
          logger.error({
            uploadJobId: jobId,
            conversionId: conversion.id,
            trackIndex: track.order,
            err: result.error,
          }, "Archive.org playlist track failed");
        }
      } finally {
        if (activeUploadControllers.get(jobId) === controller) activeUploadControllers.delete(jobId);
        try { unlinkSync(filePath); } catch {}
      }

      await progressTail;
      const unfinishedSession = multipartSession as ArchiveMultipartSession | null;
      if (unfinishedSession) {
        try {
          await abortArchiveMultipartUpload(
            creds,
            job.identifier,
            unfinishedSession.remoteFilename,
            unfinishedSession.uploadId,
          );
        } catch (err) {
          logger.warn({
            uploadJobId: jobId,
            trackIndex: track.order,
            err: err instanceof Error ? err.message : String(err),
          }, "Could not abort a partial Archive.org playlist upload");
        }
        multipartSession = null;
        await db.update(archiveUploadJobsTable)
          .set({ multipartSessions: [], updatedAt: new Date() })
          .where(eq(archiveUploadJobsTable.id, jobId));
      }

      if (result.url || result.error) results = [...results, result];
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
      if (cancelled || rateLimited) break;
    }

    cancelled ||= cancelledArchiveJobs.has(jobId);
    if (rateLimited) {
      const processed = new Set(results.map((result) => result.trackIndex));
      for (const track of tracks) {
        if (processed.has(track.order)) continue;
        results.push({
          id: conversion.id,
          title: track.title,
          trackIndex: track.order,
          url: "",
          error: "Not uploaded: the upload stopped after a service, connection or authorization failure. No retry was started.",
        });
      }
      failed = Math.max(failed, total - completed);
    }
    const status = cancelled
      ? "cancelled"
      : completed === 0 && failed > 0
        ? "error"
        : "done";
    const error = cancelled
      ? ARCHIVE_UPLOAD_CANCELLED
      : rateLimited
        ? `${results.find((result) => result.error)?.error ?? "Archive.org rejected this upload."} Remaining tracks were stopped; no retry was made.`
        : failed > 0
          ? `${failed} of ${total} playlist track(s) failed. Failed tracks were not retried.`
          : null;
    if (!cancelled) finishingArchiveJobs.add(jobId);
    try {
      await db.update(archiveUploadJobsTable)
        .set({
          status,
          results,
          completed,
          failed,
          currentFileId: null,
          currentFileFraction: 0,
          multipartSessions: [],
          error,
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(archiveUploadJobsTable.id, jobId));
    } finally {
      finishingArchiveJobs.delete(jobId);
    }
    logger.info({ uploadJobId: jobId, completed, failed, status }, "Archive.org playlist upload finished");
  } catch (err) {
    if (cancelledArchiveJobs.has(jobId)) {
      await db.update(archiveUploadJobsTable)
        .set({
          status: "cancelled",
          error: ARCHIVE_UPLOAD_CANCELLED,
          currentFileId: null,
          currentFileFraction: 0,
          multipartSessions: [],
          completedAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(archiveUploadJobsTable.id, jobId))
        .catch(() => {});
      return;
    }
    const error = err instanceof Error ? err.message : "Unexpected Archive.org playlist upload error";
    logger.error({ uploadJobId: jobId, err: error }, "Unexpected error in Archive.org playlist upload");
    const [currentJob] = await db.select().from(archiveUploadJobsTable)
      .where(eq(archiveUploadJobsTable.id, jobId)).catch(() => []);
    await db.update(archiveUploadJobsTable)
      .set({
        status: "error",
        failed: Math.max(1, (currentJob?.total ?? total) - (currentJob?.completed ?? 0)),
        error,
        currentFileId: null,
        currentFileFraction: 0,
        multipartSessions: [],
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(archiveUploadJobsTable.id, jobId))
      .catch(() => {});
  } finally {
    await removePlaylistExtractionDirectory(extractionDirectory).catch((error) => {
      logger.error({ uploadJobId: jobId, err: error instanceof Error ? error.message : String(error) }, "Could not remove temporary playlist extraction files");
    });
    clearUploadSpeed(jobId);
    activeUploadControllers.delete(jobId);
    finishingArchiveJobs.delete(jobId);
    activeUploadJobs.delete(jobId);
    cancelledArchiveJobs.delete(jobId);
  }
}

export async function finalizeInterruptedArchiveUploadJobs(): Promise<void> {
  await cleanupInterruptedPlaylistExtractions();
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
    let results: ArchiveUploadResult[];
    if (job.uploadMode === "playlist" && job.conversionIds.length === 1) {
      const conversionId = job.conversionIds[0];
      const resultByTrack = new Map<number, ArchiveUploadResult>(
        (job.results ?? [])
          .filter((result: ArchiveUploadResult) => Number.isSafeInteger(result.trackIndex))
          .map((result: ArchiveUploadResult) => [result.trackIndex!, result]),
      );
      for (let trackIndex = 1; trackIndex <= Math.max(1, job.total); trackIndex++) {
        if (resultByTrack.has(trackIndex)) continue;
        resultByTrack.set(trackIndex, {
          id: conversionId,
          title: `Track ${trackIndex}`,
          url: "",
          trackIndex,
          error: "Upload was interrupted by a server restart and was not retried.",
        });
      }
      results = [...resultByTrack.values()];
    } else {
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
      results = [...resultById.values()];
    }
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

  const parsedBody = StartArchiveUploadBody.safeParse(req.body);
  if (!parsedBody.success) {
    res.status(400).json({ error: parsedBody.error.message });
    return;
  }
  const ids = [...new Set(parsedBody.data.ids)];
  if (ids.some((id) => !Number.isSafeInteger(id))) {
    res.status(400).json({ error: "Conversion IDs must be positive whole numbers." });
    return;
  }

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

  const [savedMode] = await db.select().from(settingsTable)
    .where(eq(settingsTable.key, "archiveUploadMode"));
  const uploadMode = isArchiveUploadMode(savedMode?.value)
    ? savedMode.value
    : DEFAULT_ARCHIVE_UPLOAD_MODE;
  const metadata = uploadMode === "playlist"
    ? normalizePlaylistMetadata(parsedBody.data.metadata)
    : null;
  if (uploadMode === "playlist") {
    if (!metadata) {
      res.status(400).json({ error: "A playlist title is required; check the description and creator lengths." });
      return;
    }
    if (
      ids.length !== 1
      || uploadable.length !== 1
      || !uploadable[0]!.isPlaylist
      || !uploadable[0]!.zipPath
    ) {
      res.status(409).json({ error: "Playlist upload mode requires exactly one completed playlist ZIP." });
      return;
    }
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
    uploadMode,
    metadata,
    conversionIds: uploadable.map((row) => row!.id),
    total: uploadMode === "playlist"
      ? Math.max(1, uploadable[0]!.itemCount ?? 1)
      : uploadable.length,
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
  const total = uploadMode === "playlist"
    ? Math.max(1, uploadable[0]!.itemCount ?? 1)
    : uploadable.length;
  res.json(StartArchiveUploadResponse.parse({ jobId, iaPageUrl, identifier, total }));
  setImmediate(() => {
    void (uploadMode === "playlist"
      ? runPlaylistArchiveUploadJob(jobId)
      : runArchiveUploadJob(jobId));
  });
});

export default router;
