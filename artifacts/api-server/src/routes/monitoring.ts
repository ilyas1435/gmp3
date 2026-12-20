import { Router, type IRouter } from "express";
import { cpus, freemem, platform, totalmem, arch, loadavg, uptime } from "node:os";
import { readdir, readFile, statfs } from "node:fs/promises";
import { jsonState as db, settingsTable, conversionsTable, archiveUploadJobsTable, eq } from "../lib/state-store";
import { logger } from "../lib/logger";
import { activeJobs, getActiveJobTitle } from "./conversions";
import { getJobStats, pruneJobStats } from "../lib/monitoring-stats";

const router: IRouter = Router();

const MONITORED_PROCESS_NAMES = ["yt-dlp", "ffmpeg", "aria2c"] as const;

// Clock ticks per second on Linux (standard value; /proc stat uses this unit).
const CLK_TCK = 100;

const ACTIVE_STATUSES = new Set(["pending", "downloading", "converting", "zipping"]);

async function isMonitoringEnabled(): Promise<boolean> {
  try {
    const [row] = await db.select().from(settingsTable).where(eq(settingsTable.key, "monitoringEnabled"));
    return row?.value === true;
  } catch {
    return false;
  }
}

// ─── CPU / network sampling state (deltas between requests) ───────────────

type ProcCpuSample = { ticks: number; at: number };
const procCpuSamples = new Map<number, ProcCpuSample>();

type CpuSample = { total: number; idle: number; at: number };
let lastSystemCpuSample: CpuSample | null = null;

type NetSample = { rx: number; tx: number; at: number };
let lastNetSample: NetSample | null = null;

async function readProcStat(pid: number): Promise<string | null> {
  try {
    return await readFile(`/proc/${pid}/stat`, "utf8");
  } catch {
    return null;
  }
}

async function readProcStatus(pid: number): Promise<string | null> {
  try {
    return await readFile(`/proc/${pid}/status`, "utf8");
  } catch {
    return null;
  }
}

async function readProcCmdline(pid: number): Promise<string | null> {
  try {
    const buf = await readFile(`/proc/${pid}/cmdline`);
    return buf.toString("utf8").replace(/\0/g, " ").trim();
  } catch {
    return null;
  }
}

function parseProcStat(statText: string): {
  utime: number;
  stime: number;
  startTicks: number;
  threads: number;
} | null {
  const closeParen = statText.lastIndexOf(")");
  if (closeParen === -1) return null;
  const after = statText.slice(closeParen + 2).trim().split(/\s+/);
  // After ")": state(0) ppid(1) ... utime(11) stime(12) ... threads(17) ... starttime(19)
  try {
    const utime = Number(after[11]);
    const stime = Number(after[12]);
    const threads = Number(after[17]);
    const startTicks = Number(after[19]);
    return {
      utime: Number.isFinite(utime) ? utime : 0,
      stime: Number.isFinite(stime) ? stime : 0,
      threads: Number.isFinite(threads) ? threads : 1,
      startTicks: Number.isFinite(startTicks) ? startTicks : 0,
    };
  } catch {
    return null;
  }
}

function parseProcStatus(statusText: string): { rssMB: number | null; threads: number | null } {
  const rssMatch = statusText.match(/VmRSS:\s+(\d+)\s+kB/);
  const rssKB = rssMatch ? Number(rssMatch[1]) : 0;
  const threadsMatch = statusText.match(/Threads:\s+(\d+)/);
  return {
    rssMB: rssKB ? Math.round(rssKB / 1024) : null,
    threads: threadsMatch ? Number(threadsMatch[1]) : null,
  };
}

/** CPU% for a process over the interval since the previous sample. */
function sampleProcessCpu(pid: number, ticks: number): number | null {
  const now = Date.now();
  const prev = procCpuSamples.get(pid);
  procCpuSamples.set(pid, { ticks, at: now });
  if (!prev) return null;
  const elapsedSec = (now - prev.at) / 1000;
  if (elapsedSec <= 0) return null;
  const deltaTicks = Math.max(0, ticks - prev.ticks);
  const percent = (deltaTicks / CLK_TCK / elapsedSec) * 100;
  return Math.round(percent * 10) / 10;
}

function parseProcStatCpu(text: string): { total: number; idle: number } | null {
  const line = text.split("\n").find((l) => l.startsWith("cpu "));
  if (!line) return null;
  const parts = line.trim().split(/\s+/).slice(1).map(Number);
  if (parts.length < 4) return null;
  const total = parts.reduce((a, b) => a + (Number.isFinite(b) ? b : 0), 0);
  const idle = (parts[3] ?? 0) + (parts[4] ?? 0);
  return { total, idle };
}

async function sampleSystemCpu(): Promise<number | null> {
  try {
    const text = await readFile("/proc/stat", "utf8");
    const parsed = parseProcStatCpu(text);
    if (!parsed) return null;
    const now = Date.now();
    const prev = lastSystemCpuSample;
    lastSystemCpuSample = { ...parsed, at: now };
    if (!prev) return null;
    const dTotal = parsed.total - prev.total;
    const dIdle = parsed.idle - prev.idle;
    if (dTotal <= 0) return null;
    return Math.round((1 - dIdle / dTotal) * 1000) / 10;
  } catch {
    return null;
  }
}

type NetworkTotals = { rx: number; tx: number };

function parseNetDev(text: string): NetworkTotals {
  let rx = 0;
  let tx = 0;
  for (const line of text.split("\n")) {
    const match = line.match(/^\s*([^:]+):\s*(.*)$/);
    if (!match) continue;
    const iface = match[1].trim();
    if (iface === "lo") continue;
    const cols = match[2].trim().split(/\s+/).map(Number);
    rx += cols[0] ?? 0;
    tx += cols[8] ?? 0;
  }
  return { rx, tx };
}

async function sampleNetwork(): Promise<{
  rxBps: number | null;
  txBps: number | null;
  rxTotalBytes: number;
  txTotalBytes: number;
}> {
  try {
    const text = await readFile("/proc/net/dev", "utf8");
    const totals = parseNetDev(text);
    const now = Date.now();
    const prev = lastNetSample;
    lastNetSample = { ...totals, at: now };
    if (!prev) {
      return { rxBps: null, txBps: null, rxTotalBytes: totals.rx, txTotalBytes: totals.tx };
    }
    const elapsedSec = (now - prev.at) / 1000;
    if (elapsedSec <= 0) {
      return { rxBps: 0, txBps: 0, rxTotalBytes: totals.rx, txTotalBytes: totals.tx };
    }
    return {
      rxBps: Math.max(0, Math.round((totals.rx - prev.rx) / elapsedSec)),
      txBps: Math.max(0, Math.round((totals.tx - prev.tx) / elapsedSec)),
      rxTotalBytes: totals.rx,
      txTotalBytes: totals.tx,
    };
  } catch {
    return { rxBps: null, txBps: null, rxTotalBytes: 0, txTotalBytes: 0 };
  }
}

async function readAppRuntime(): Promise<{ memoryMB: number; threads: number; pid: number }> {
  const memoryMB = Math.round(process.memoryUsage().rss / 1024 / 1024);
  let threads = 1;
  try {
    const status = await readFile("/proc/self/status", "utf8");
    threads = parseProcStatus(status).threads ?? 1;
  } catch {
    // non-Linux or /proc unavailable
  }
  return { memoryMB, threads, pid: process.pid };
}

function detectMonitoredName(cmdline: string, pid: number): string | null {
  if (pid === process.pid) return null;
  const args = cmdline.split(/\s+/).filter(Boolean);
  // Only inspect the executed binary (and the script path for interpreter
  // invocations such as `python3 .../yt-dlp`). Scanning every argument caused
  // false positives from shells whose command text merely mentioned ffmpeg.
  for (const arg of args.slice(0, 2)) {
    const base = arg.split("/").pop()?.toLowerCase() ?? "";
    for (const name of MONITORED_PROCESS_NAMES) {
      if (base === name || base === `${name}.exe`) return name;
    }
  }
  return null;
}

// ─── GET /api/monitoring/system ──────────────────────────────────────────

router.get("/monitoring/system", async (_req, res) => {
  try {
    if (!(await isMonitoringEnabled())) {
      res.status(403).json({ error: "Monitoring is disabled" });
      return;
    }
    const cpusList = cpus();
    const totalMemoryMB = Math.round(totalmem() / 1024 / 1024);
    const freeMemoryMB = Math.round(freemem() / 1024 / 1024);
    const [cpuUsagePercent, network, app] = await Promise.all([
      sampleSystemCpu(),
      sampleNetwork(),
      readAppRuntime(),
    ]);
    res.json({
      cpuCount: cpusList.length,
      cpuModel: cpusList[0]?.model ?? "unknown",
      cpuUsagePercent,
      totalMemoryMB,
      freeMemoryMB,
      usedMemoryMB: totalMemoryMB - freeMemoryMB,
      memoryUsagePercent: totalMemoryMB > 0
        ? Math.round(((totalMemoryMB - freeMemoryMB) / totalMemoryMB) * 1000) / 10
        : 0,
      platform: platform(),
      arch: arch(),
      node: process.version,
      loadAverage: loadavg(),
      uptimeSeconds: Math.round(uptime()),
      network,
      app,
    });
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, "Failed to read system info");
    res.status(500).json({ error: "Failed to read system info" });
  }
});

// ─── GET /api/monitoring/processes ───────────────────────────────────────

router.get("/monitoring/processes", async (_req, res) => {
  try {
    if (!(await isMonitoringEnabled())) {
      res.status(403).json({ error: "Monitoring is disabled" });
      return;
    }

    // Build a map of spawned process PID -> job id from activeJobs.
    const pidToJobId = new Map<number, number>();
    for (const [jobId, job] of activeJobs.entries()) {
      for (const proc of job.procs) {
        const pid = proc.pid;
        if (pid != null) pidToJobId.set(pid, jobId);
      }
    }

    // Preload titles for active job ids.
    const jobTitleCache = new Map<number, string | null>();
    for (const jobId of pidToJobId.values()) {
      if (!jobTitleCache.has(jobId)) {
        jobTitleCache.set(jobId, await getActiveJobTitle(jobId));
      }
    }

    const uptimeSeconds = uptime();
    const processes: Array<{
      pid: number;
      name: string;
      cpuPercent: number | null;
      memoryMB: number | null;
      threads: number | null;
      elapsedSeconds: number | null;
      cmdline: string;
      conversionTitle: string | null;
      jobId: number | null;
    }> = [];
    const seenPids = new Set<number>();

    try {
      const entries = await readdir("/proc");
      for (const entry of entries) {
        const pid = Number(entry);
        if (!Number.isInteger(pid) || pid <= 0) continue;
        if (pid === process.pid) continue;

        const cmdline = await readProcCmdline(pid);
        if (!cmdline) continue;

        const matchedName = detectMonitoredName(cmdline, pid);
        if (!matchedName) continue;

        seenPids.add(pid);
        const [statText, statusText] = await Promise.all([
          readProcStat(pid),
          readProcStatus(pid),
        ]);
        const stat = statText ? parseProcStat(statText) : null;
        const status = statusText ? parseProcStatus(statusText) : { rssMB: null, threads: null };
        const cpuPercent = stat ? sampleProcessCpu(pid, stat.utime + stat.stime) : null;
        const elapsedSeconds = stat && stat.startTicks > 0
          ? Math.max(0, Math.round(uptimeSeconds - stat.startTicks / CLK_TCK))
          : null;

        const jobId = pidToJobId.get(pid) ?? null;
        const conversionTitle = jobId != null ? (jobTitleCache.get(jobId) ?? null) : null;

        processes.push({
          pid,
          name: matchedName,
          cpuPercent,
          memoryMB: status.rssMB,
          threads: status.threads ?? stat?.threads ?? null,
          elapsedSeconds,
          cmdline: cmdline.length > 400 ? `${cmdline.slice(0, 400)}…` : cmdline,
          conversionTitle,
          jobId,
        });
      }
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "Failed to scan /proc for processes");
    }

    // Drop CPU samples for processes that disappeared.
    for (const pid of procCpuSamples.keys()) {
      if (!seenPids.has(pid)) procCpuSamples.delete(pid);
    }

    processes.sort((a, b) => {
      const aCpu = a.cpuPercent ?? 0;
      const bCpu = b.cpuPercent ?? 0;
      if (bCpu !== aCpu) return bCpu - aCpu;
      return (b.memoryMB ?? 0) - (a.memoryMB ?? 0);
    });

    const summary = {
      processCount: processes.length,
      threadCount: processes.reduce((sum, p) => sum + (p.threads ?? 0), 0),
      totalCpuPercent: Math.round(
        processes.reduce((sum, p) => sum + (p.cpuPercent ?? 0), 0) * 10,
      ) / 10,
      totalMemoryMB: processes.reduce((sum, p) => sum + (p.memoryMB ?? 0), 0),
    };

    res.json({ processes, summary });
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, "Failed to read processes");
    res.status(500).json({ error: "Failed to read processes" });
  }
});

// ─── GET /api/monitoring/overview ────────────────────────────────────────

router.get("/monitoring/overview", async (_req, res) => {
  try {
    if (!(await isMonitoringEnabled())) {
      res.status(403).json({ error: "Monitoring is disabled" });
      return;
    }

    const cpusList = cpus();
    const totalMemoryMB = Math.round(totalmem() / 1024 / 1024);
    const freeMemoryMB = Math.round(freemem() / 1024 / 1024);

    // Active conversions (non-terminal statuses)
    const conversions = await db.select().from(conversionsTable);
    const activeDownloads = conversions
      .filter((row) => ACTIVE_STATUSES.has(row.status as string))
      .map((row) => {
        const stats = getJobStats(row.id);
        return {
          id: row.id,
          title: row.title ?? null,
          status: row.status as string,
          statusLabel: row.statusLabel ?? null,
          progress: row.progress ?? null,
          speedBps: stats?.speedBps ?? null,
          downloadedBytes: stats?.downloadedBytes ?? null,
          totalBytes: stats?.totalBytes ?? null,
          etaSeconds: stats?.etaSeconds ?? null,
          stage: stats?.stage ?? null,
          encodingSpeed: stats?.encodingSpeed ?? null,
          fileSizeBytes: row.fileSizeBytes ?? null,
          isPlaylist: row.isPlaylist ?? false,
          itemCount: row.itemCount ?? null,
          completedItems: row.completedItems ?? null,
          updatedAt: stats ? new Date(stats.updatedAt).toISOString() : null,
        };
      })
      .sort((a, b) => (b.progress ?? 0) - (a.progress ?? 0));

    // Keep in-memory runtime stats bounded to active jobs.
    const activeIds = new Set<number>(activeDownloads.map((d) => d.id));
    for (const jobId of activeJobs.keys()) activeIds.add(jobId);
    pruneJobStats(activeIds);

    // Archive upload jobs
    const archiveJobs = await db.select().from(archiveUploadJobsTable);

    // Recent errors (last 20 conversions with status "error")
    const recentErrors = conversions
      .filter((row) => row.status === "error")
      .sort((a, b) => {
        const aTime = new Date(a.updatedAt ?? a.createdAt).getTime();
        const bTime = new Date(b.updatedAt ?? b.createdAt).getTime();
        return bTime - aTime;
      })
      .slice(0, 20)
      .map((row) => ({
        id: row.id,
        title: row.title ?? null,
        error: row.error ?? "Unknown error",
        status: row.status,
        updatedAt: row.updatedAt,
        createdAt: row.createdAt,
      }));

    // Disk space (best-effort; reuse the same metrics the disk-space endpoint uses)
    let diskSpace = null;
    try {
      const { getFilesystemDiskSpaceMetrics } = await import("../lib/disk-space");
      const fsStat = await statfs(process.cwd());
      diskSpace = getFilesystemDiskSpaceMetrics(
        Number(fsStat.blocks) * Number(fsStat.bsize),
        (Number(fsStat.blocks) - Number(fsStat.bfree)) * Number(fsStat.bsize),
        Number(fsStat.bfree) * Number(fsStat.bsize),
        0,
      );
    } catch {
      diskSpace = null;
    }

    const [cpuUsagePercent, network, app] = await Promise.all([
      sampleSystemCpu(),
      sampleNetwork(),
      readAppRuntime(),
    ]);

    res.json({
      system: {
        cpuCount: cpusList.length,
        cpuModel: cpusList[0]?.model ?? "unknown",
        cpuUsagePercent,
        totalMemoryMB,
        freeMemoryMB,
        usedMemoryMB: totalMemoryMB - freeMemoryMB,
        memoryUsagePercent: totalMemoryMB > 0
          ? Math.round(((totalMemoryMB - freeMemoryMB) / totalMemoryMB) * 1000) / 10
          : 0,
        platform: platform(),
        arch: arch(),
        node: process.version,
        loadAverage: loadavg(),
        uptimeSeconds: Math.round(uptime()),
        network,
        app,
      },
      downloads: activeDownloads,
      archiveJobs,
      diskSpace,
      recentErrors,
      monitoringEnabled: true,
    });
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, "Failed to read monitoring overview");
    res.status(500).json({ error: "Failed to read monitoring overview" });
  }
});

export default router;
