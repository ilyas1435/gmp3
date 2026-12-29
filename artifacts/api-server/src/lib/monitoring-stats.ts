// In-memory runtime stats for active conversion jobs (download speed, ETA,
// encoding speed). Kept out of the JSON state store so frequent progress lines
// never cause disk writes. Cleared when a job finishes.

export type JobStage = "download" | "convert" | null;

export interface JobRuntimeStats {
  speedBps: number | null;
  downloadedBytes: number | null;
  totalBytes: number | null;
  etaSeconds: number | null;
  stage: JobStage;
  encodingSpeed: number | null;
  updatedAt: number;
}

const jobStats = new Map<number, JobRuntimeStats>();

function createStats(): JobRuntimeStats {
  return {
    speedBps: null,
    downloadedBytes: null,
    totalBytes: null,
    etaSeconds: null,
    stage: null,
    encodingSpeed: null,
    updatedAt: Date.now(),
  };
}

function ensure(jobId: number): JobRuntimeStats {
  let stats = jobStats.get(jobId);
  if (!stats) {
    stats = createStats();
    jobStats.set(jobId, stats);
  }
  return stats;
}

function sizeToBytes(value: number, unit: string): number | null {
  if (!Number.isFinite(value)) return null;
  const normalized = unit.toUpperCase();
  const mult: Record<string, number> = {
    B: 1,
    KB: 1024,
    KIB: 1024,
    MB: 1024 ** 2,
    MIB: 1024 ** 2,
    GB: 1024 ** 3,
    GIB: 1024 ** 3,
    TB: 1024 ** 4,
    TIB: 1024 ** 4,
  };
  const m = mult[normalized] ?? mult[normalized.replace(/S$/, "")];
  return m ? value * m : null;
}

export function recordDownloadLine(jobId: number, line: string): void {
  const t = line.trim();
  if (!t) return;
  const stats = ensure(jobId);

  // yt-dlp: "[download]  12.3% of  10.00MiB at  1.23MiB/s ETA 00:07"
  const yt = t.match(
    /^\[download\]\s+(\d+(?:\.\d+)?)%\s+of\s+~?\s*([\d.]+)\s*([KMGTP]?i?B)(?:\s+at\s+([\d.]+)\s*([KMGTP]?i?B)\/s)?(?:\s+ETA\s+(\d+):(\d+))?/i,
  );
  if (yt) {
    const pct = Number(yt[1]);
    const totalBytes = sizeToBytes(Number(yt[2]), yt[3]);
    stats.stage = "download";
    stats.totalBytes = totalBytes;
    stats.downloadedBytes = totalBytes != null && Number.isFinite(pct)
      ? Math.round((pct / 100) * totalBytes)
      : stats.downloadedBytes;
    if (yt[4] != null && yt[5] != null) {
      const speed = sizeToBytes(Number(yt[4]), yt[5]);
      if (speed != null) stats.speedBps = speed;
    }
    if (yt[6] != null && yt[7] != null) {
      stats.etaSeconds = Number(yt[6]) * 60 + Number(yt[7]);
    }
    stats.updatedAt = Date.now();
    return;
  }

  // aria2c: "[#123456 1.2MiB/10MiB(12%) CN:1 DL:1.2MiB ETA:7s]"
  const aria = t.match(
    /^\[#\w+\s+([\d.]+)\s*([KMGTP]?i?B)\/([\d.]+)\s*([KMGTP]?i?B)\((\d+)%\)/i,
  );
  if (aria) {
    stats.stage = "download";
    const downloaded = sizeToBytes(Number(aria[1]), aria[2]);
    const total = sizeToBytes(Number(aria[3]), aria[4]);
    stats.downloadedBytes = downloaded != null ? Math.round(downloaded) : null;
    stats.totalBytes = total != null ? Math.round(total) : null;
    const dl = t.match(/\bDL:\s*([\d.]+)\s*([KMGTP]?i?B)/i);
    if (dl) {
      const speed = sizeToBytes(Number(dl[1]), dl[2]);
      if (speed != null) stats.speedBps = Math.round(speed);
    }
    const eta = t.match(/\bETA:\s*(\d+)([hms])/i);
    if (eta) {
      const n = Number(eta[1]);
      const unit = eta[2].toLowerCase();
      stats.etaSeconds = unit === "h" ? n * 3600 : unit === "m" ? n * 60 : n;
    } else {
      stats.etaSeconds = null;
    }
    stats.updatedAt = Date.now();
  }
}

export function recordConversionStage(jobId: number): void {
  const stats = ensure(jobId);
  stats.stage = "convert";
  stats.speedBps = null;
  stats.etaSeconds = null;
  stats.updatedAt = Date.now();
}

export function recordFfmpegLine(jobId: number, line: string): void {
  const t = line.trim();
  if (!t) return;
  const speedMatch = t.match(/^speed=\s*([\d.]+)x/i);
  if (speedMatch) {
    const stats = ensure(jobId);
    stats.stage = "convert";
    stats.encodingSpeed = Number(speedMatch[1]);
    stats.updatedAt = Date.now();
  }
}

export function getJobStats(jobId: number): JobRuntimeStats | null {
  return jobStats.get(jobId) ?? null;
}

export function clearJobStats(jobId: number): void {
  jobStats.delete(jobId);
}

/** Drop stats for jobs that are no longer active so memory stays bounded. */
export function pruneJobStats(activeJobIds: Set<number>): void {
  for (const jobId of jobStats.keys()) {
    if (!activeJobIds.has(jobId)) jobStats.delete(jobId);
  }
}

/** Sum the latest download speeds for jobs currently reporting an active download. */
export function getAggregateDownloadSpeed(now = Date.now()): number {
  let total = 0;
  for (const stats of jobStats.values()) {
    if (stats.stage !== "download" || stats.speedBps == null) continue;
    if (now - stats.updatedAt > 15_000) continue;
    total += stats.speedBps;
  }
  return Math.round(total);
}
