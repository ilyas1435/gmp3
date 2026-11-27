import { Router, type IRouter } from "express";
import { existsSync, readFileSync, writeFileSync, statSync, createReadStream, unlinkSync } from "fs";
import { join } from "path";
import https from "https";
import {
  jsonState as db,
  conversionsTable,
  archiveUploadJobsTable,
  eq,
  inArray,
  type ArchiveUploadJob,
  type ArchiveUploadResult,
} from "../lib/state-store";
import { logger } from "../lib/logger";

const router: IRouter = Router();

const CREDS_FILE = join(process.cwd(), "ia-credentials.json");

interface IACredentials {
  access: string;
  secret: string;
}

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

// Only the execution lock is process-local. JSON state keeps upload progress
// available so the API can resume an upload after a restart.
const activeUploadJobs = new Set<string>();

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

// ─── Upload helper ────────────────────────────────────────────────────────────

function uploadFileToIA(
  filePath: string,
  identifier: string,
  remoteFilename: string,
  title: string,
  creds: IACredentials,
  mimeType = "audio/mpeg",
  onProgress?: (fraction: number) => void,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const stat = statSync(filePath);
    const totalBytes = stat.size;
    let bytesSent = 0;

    const req = https.request(
      {
        hostname: "s3.us.archive.org",
        path: `/${encodeURIComponent(identifier)}/${encodeURIComponent(remoteFilename)}`,
        method: "PUT",
        headers: {
          "Authorization": `LOW ${creds.access}:${creds.secret}`,
          "x-amz-auto-make-bucket": "1",
          "x-archive-meta-mediatype": "audio",
          // Archive.org reads header bytes as UTF-8; Node.js requires Latin-1 headers,
          // so we re-encode the UTF-8 bytes as Latin-1 (same trick used by the
          // official internetarchive Python library).
          "x-archive-meta-title": Buffer.from(title, "utf-8").toString("latin1"),
          "x-archive-meta-description": `Uploaded by yt-mp3-converter`,
          "x-archive-queue-derive": "0",
          "x-archive-size-hint": totalBytes.toString(),
          "Content-Type": mimeType,
          "Content-Length": totalBytes.toString(),
        },
      },
      (iaRes) => {
        let body = "";
        iaRes.on("data", (d: Buffer) => (body += d.toString()));
        iaRes.on("end", () => {
          if (iaRes.statusCode && iaRes.statusCode < 300) {
            onProgress?.(1);
            resolve(`https://archive.org/download/${identifier}/${encodeURIComponent(remoteFilename)}`);
          } else {
            reject(
              new Error(
                `Archive.org returned HTTP ${iaRes.statusCode}. ` +
                  (body.includes("<Message>")
                    ? body.match(/<Message>(.+?)<\/Message>/)?.[1] ?? body.slice(0, 200)
                    : body.slice(0, 200)),
              ),
            );
          }
        });
      },
    );

    req.on("error", reject);

    // Set a 20-minute timeout for very large files
    req.setTimeout(20 * 60 * 1000, () => {
      req.destroy(new Error("Upload timed out after 20 minutes"));
    });

    // Track byte-level progress
    const fileStream = createReadStream(filePath);
    fileStream.on("data", (chunk: Buffer) => {
      bytesSent += chunk.length;
      if (totalBytes > 0) {
        onProgress?.(bytesSent / totalBytes);
      }
    });
    fileStream.on("error", reject);
    fileStream.pipe(req);
  });
}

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
    if (!job) return;

    const creds = loadCredentials();
    if (!creds) {
      await db.update(archiveUploadJobsTable)
        .set({
          status: "error",
          error: "Archive.org credentials are not configured. Add credentials and retry this upload.",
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
    // A repeated PUT uses the same archive identifier and filename, so it is
    // safe to retry. Keep successful results and retry only unfinished/failed
    // files; the in-flight file is restarted from byte zero after a process
    // restart because Archive.org's single PUT endpoint is not resumable.
    let results: ArchiveUploadResult[] = (job.results ?? []).filter((result: ArchiveUploadResult) => Boolean(result.url) && !result.error);
    let completed = results.length;
    await db.update(archiveUploadJobsTable)
      .set({
        status: "uploading",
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

    for (const conversionId of job.conversionIds) {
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

      await db.update(archiveUploadJobsTable)
        .set({
          status: "uploading",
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
        const url = await uploadFileToIA(
          filePath,
          job.identifier,
          remoteFilename,
          fileTitle,
          creds,
          mimeType,
          (fraction) => {
            const percent = Math.floor(Math.min(1, Math.max(0, fraction)) * 100);
            if (percent === lastSavedPercent || (percent % 2 !== 0 && percent !== 100)) return;
            lastSavedPercent = percent;
            progressTail = progressTail.then(async () => {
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
        );
        result.url = url;
        completed++;
        logger.info({ uploadJobId: jobId, conversionId, identifier: job.identifier }, "Uploaded to Archive.org");
      } catch (err) {
        result.error = err instanceof Error ? err.message : "Upload failed";
        logger.error({ uploadJobId: jobId, conversionId, err: result.error }, "Archive.org upload failed");
      }

      await progressTail;
      results = [...results.filter((item) => item.id !== conversionId), result];
      const failed = results.filter((item) => Boolean(item.error)).length;
      await db.update(archiveUploadJobsTable)
        .set({
          results,
          completed,
          failed,
          currentFileId: null,
          currentFileFraction: 0,
          updatedAt: new Date(),
        })
        .where(eq(archiveUploadJobsTable.id, jobId));
    }

    const failed = results.filter((result) => Boolean(result.error)).length;
    const status = completed === 0 && failed > 0 ? "error" : "done";
    await db.update(archiveUploadJobsTable)
      .set({
        status,
        results,
        completed,
        failed,
        currentFileId: null,
        currentFileFraction: 0,
        error: failed > 0 ? `${failed} of ${job.total} file(s) failed. Retry failed uploads to continue.` : null,
        completedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(eq(archiveUploadJobsTable.id, jobId));
    logger.info({ uploadJobId: jobId, identifier: job.identifier, completed, failed }, "Archive.org upload batch complete");
  } catch (err) {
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
    activeUploadJobs.delete(jobId);
  }
}

export async function resumeArchiveUploadJobs(): Promise<void> {
  const pending = await db.select({ id: archiveUploadJobsTable.id })
    .from(archiveUploadJobsTable)
    .where(eq(archiveUploadJobsTable.status, "uploading"));
  for (const job of pending) {
    setImmediate(() => {
      void runArchiveUploadJob(job.id);
    });
  }
  if (pending.length > 0) {
    logger.info({ count: pending.length }, "Resuming interrupted Archive.org uploads");
  }
}

// ─── Upload route ─────────────────────────────────────────────────────────────

// POST /api/archive/upload  { ids: number[] }  — starts background job, returns jobId immediately
router.post("/archive/upload", async (req, res) => {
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
    currentFileFraction: 0,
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

router.post("/archive/retry/:jobId", async (req, res) => {
  const jobId = req.params.jobId ?? "";
  const [job] = await db.select().from(archiveUploadJobsTable)
    .where(eq(archiveUploadJobsTable.id, jobId));
  if (!job) {
    res.status(404).json({ error: "Upload job not found" });
    return;
  }
  if (activeUploadJobs.has(jobId)) {
    res.status(409).json({ error: "This upload is already running" });
    return;
  }
  if (!loadCredentials()) {
    res.status(401).json({ error: "Archive.org credentials are not configured. Add credentials and retry." });
    return;
  }
  if (job.failed === 0 && job.status !== "error" && job.results.length >= job.total) {
    res.status(400).json({ error: "This upload has no failed files to retry" });
    return;
  }

  await db.update(archiveUploadJobsTable)
    .set({
      status: "uploading",
      failed: 0,
      currentFileId: null,
      currentFileFraction: 0,
      error: null,
      completedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(archiveUploadJobsTable.id, jobId));
  res.json({ jobId, iaPageUrl: job.iaPageUrl, identifier: job.identifier, total: job.total });
  setImmediate(() => {
    void runArchiveUploadJob(jobId);
  });
});

export default router;
