import { Router, type IRouter } from "express";
import { cpus, freemem, platform, totalmem, arch } from "node:os";
import { readdir, readFile } from "node:fs/promises";
import { jsonState as db, settingsTable, conversionsTable, archiveUploadJobsTable, eq } from "../lib/state-store";
import { logger } from "../lib/logger";
import { activeJobs, getActiveJobTitle } from "./conversions";

const router: IRouter = Router();

const MONITORED_PROCESS_NAMES = new Set(["yt-dlp", "ffmpeg", "aria2c"]);

// Clock ticks per second on Linux (standard value; /proc stat uses this unit).
const CLK_TCK = 100;

async function isMonitoringEnabled(): Promise<boolean> {
  try {
    const [row] = await db.select().from(settingsTable).where(eq(settingsTable.key, "monitoringEnabled"));
    return row?.value === true;
  } catch {
    return false;
  }
}

// ─── GET /api/monitoring/system ──────────────────────────────────────────

router.get("/monitoring/system", async (_req, res) => {
  try {
    if (!(await isMonitoringEnabled())) {
      res.status(403).json({ error: "Monitoring is disabled" });
      return;
    }
    const cpusList = cpus();
    res.json({
      cpuCount: cpusList.length,
      cpuModel: cpusList[0]?.model ?? "unknown",
      totalMemoryMB: Math.round(totalmem() / 1024 / 1024),
      freeMemoryMB: Math.round(freemem() / 1024 / 1024),
      platform: platform(),
      arch: arch(),
      node: process.version,
    });
  } catch (err) {
    logger.error({ err: err instanceof Error ? err.message : String(err) }, "Failed to read system info");
    res.status(500).json({ error: "Failed to read system info" });
  }
});

// ─── /proc scanning helpers ─────────────────────────────────────────────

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

function parseProcStat(statText: string): { utime: number; stime: number } | null {
  const closeParen = statText.lastIndexOf(")");
  if (closeParen === -1) return null;
  const after = statText.slice(closeParen + 2).trim().split(/\s+/);
  // After ")": state(0) ppid(1) ... utime(11) stime(12) ...
  try {
    const utime = Number(after[11]);
    const stime = Number(after[12]);
    if (!Number.isFinite(utime) || !Number.isFinite(stime)) return null;
    return { utime, stime };
  } catch {
    return null;
  }
}

function parseProcStatus(statusText: string): { rssMB: number | null } {
  const rssMatch = statusText.match(/VmRSS:\s+(\d+)\s+kB/);
  const rssKB = rssMatch ? Number(rssMatch[1]) : 0;
  return { rssMB: rssKB ? Math.round(rssKB / 1024) : null };
}

async function getProcessCpuPercent(pid: number): Promise<number | null> {
  const statText = await readProcStat(pid);
  if (!statText) return null;
  const parsed = parseProcStat(statText);
  if (!parsed) return null;
  const uptimeText = await readFile("/proc/uptime", "utf8").catch(() => "0");
  const uptimeSeconds = Number(uptimeText.split(" ")[0]);
  if (!uptimeSeconds || uptimeSeconds <= 0) return null;
  const totalSeconds = (parsed.utime + parsed.stime) / CLK_TCK;
  return Math.round((totalSeconds / uptimeSeconds) * 100);
}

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

    const processes: Array<{
      pid: number;
      name: string;
      cpuPercent: number | null;
      memoryMB: number | null;
      cmdline: string;
      conversionTitle: string | null;
      jobId: number | null;
    }> = [];

    try {
      const entries = await readdir("/proc");
      for (const entry of entries) {
        const pid = Number(entry);
        if (!Number.isFinite(pid)) continue;

        const cmdline = await readProcCmdline(pid);
        if (!cmdline) continue;

        const lower = cmdline.toLowerCase();
        let matchedName: string | null = null;
        for (const name of MONITORED_PROCESS_NAMES) {
          if (lower.includes(name)) { matchedName = name; break; }
        }
        if (!matchedName) continue;

        const [statText, statusText] = await Promise.all([
          readProcStat(pid),
          readProcStatus(pid),
        ]);
        const cpuPercent = statText ? await getProcessCpuPercent(pid) : null;
        const memoryMB = statusText ? parseProcStatus(statusText).rssMB : null;

        const jobId = pidToJobId.get(pid) ?? null;
        const conversionTitle = jobId != null ? (jobTitleCache.get(jobId) ?? null) : null;

        processes.push({
          pid,
          name: matchedName,
          cpuPercent,
          memoryMB,
          cmdline,
          conversionTitle,
          jobId,
        });
      }
    } catch (err) {
      logger.warn({ err: err instanceof Error ? err.message : String(err) }, "Failed to scan /proc for processes");
    }

    processes.sort((a, b) => {
      const aCpu = a.cpuPercent ?? 0;
      const bCpu = b.cpuPercent ?? 0;
      return bCpu - aCpu;
    });

    res.json({ processes });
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

    // Active conversions (non-terminal statuses)
    const activeStatuses = new Set(["pending", "downloading", "converting", "zipping"]);
    const conversions = await db.select().from(conversionsTable);
    const activeDownloads = conversions
      .filter((row) => activeStatuses.has(row.status as string))
      .map((row) => ({
        id: row.id,
        title: row.title ?? null,
        status: row.status as string,
        progress: row.progress ?? null,
        speed: row.speed ?? null,
        fileSizeBytes: row.fileSizeBytes ?? null,
        isPlaylist: row.isPlaylist ?? false,
        itemCount: row.itemCount ?? null,
        completedItems: row.completedItems ?? null,
      }))
      .sort((a, b) => (b.progress ?? 0) - (a.progress ?? 0));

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
      const { statfs } = await import("node:fs/promises");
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

    res.json({
      system: {
        cpuCount: cpusList.length,
        cpuModel: cpusList[0]?.model ?? "unknown",
        totalMemoryMB: Math.round(totalmem() / 1024 / 1024),
        freeMemoryMB: Math.round(freemem() / 1024 / 1024),
        platform: platform(),
        arch: arch(),
        node: process.version,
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
