import { useEffect, useRef, useState, useCallback } from "react";
import {
  Activity,
  CircleAlert,
  ClipboardCopy,
  Cpu,
  HardDrive,
  Loader2,
  Network,
} from "lucide-react";
import { useSettings, useSaveSettings } from "@/hooks/use-conversions";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";

interface SystemStats {
  cpuCount: number;
  cpuModel: string;
  totalMemoryMB: number;
  freeMemoryMB: number;
  platform: string;
  arch: string;
  node: string;
}

interface MonitoringDownload {
  id: number;
  title: string | null;
  status: string;
  progress: number | null;
  speed: number | null;
  fileSizeBytes: number | null;
  isPlaylist: boolean;
  itemCount: number | null;
  completedItems: number[] | null;
}

interface MonitoringProcess {
  pid: number;
  name: string;
  cpuPercent: number | null;
  memoryMB: number | null;
  cmdline: string;
  conversionTitle: string | null;
  jobId: number | null;
}

interface RecentError {
  id: number;
  title: string | null;
  error: string;
  status: string;
  updatedAt: string;
  createdAt: string;
}

interface MonitoringOverview {
  system: SystemStats;
  downloads: MonitoringDownload[];
  archiveJobs: Array<unknown>;
  diskSpace: { freeBytes: number; totalBytes: number; usedBytes: number; uploadsDirBytes: number; storageScope: string } | null;
  recentErrors: RecentError[];
  monitoringEnabled: boolean;
}

const POLL_ACTIVE_MS = 1_000;
const POLL_IDLE_MS = 10_000;

function formatBytes(bytes: number | null): string {
  if (bytes == null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatSpeed(bps: number | null): string {
  if (bps == null || bps <= 0) return "—";
  if (bps < 1024) return `${bps.toFixed(0)} B/s`;
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(1)} KB/s`;
  if (bps < 1024 * 1024 * 1024) return `${(bps / 1024 / 1024).toFixed(1)} MB/s`;
  return `${(bps / 1024 / 1024 / 1024).toFixed(2)} GB/s`;
}

function statusTextColor(status: string): string {
  switch (status) {
    case "downloading": return "text-primary";
    case "converting": return "text-accent";
    case "zipping": return "text-accent";
    case "pending": return "text-muted-foreground";
    case "error": return "text-destructive";
    default: return "text-muted-foreground";
  }
}

export default function MonitoringPanel() {
  const settingsQuery = useSettings();
  const { toast } = useToast();

  const monitoringEnabled = settingsQuery.data?.monitoringEnabled ?? false;
  const [isEnabled, setIsEnabled] = useState(monitoringEnabled);
  const [toggling, setToggling] = useState(false);
  const [overview, setOverview] = useState<MonitoringOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);

  const toggleMonitoring = useCallback(async () => {
    if (toggling) return;
    setToggling(true);
    try {
      const res = await fetch("/api/settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ monitoringEnabled: !isEnabled }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(data.error || `HTTP ${res.status}`);
      }
      await res.json();
      // Sync React Query cache so settingsQuery.data reflects the new value.
      await settingsQuery.refetch();
      setIsEnabled((prev: boolean) => !prev);
      toast({
        title: "Monitoring",
        description: `Monitoring ${!isEnabled ? "enabled" : "disabled"}`,
      });
    } catch (err) {
      toast({
        title: "Monitoring",
        description: err instanceof Error ? err.message : "Failed to toggle monitoring",
        variant: "destructive",
      });
    } finally {
      setToggling(false);
    }
  }, [isEnabled, toggling, toast]);

  const fetchOverview = useCallback(async () => {
    if (!mounted.current || !isEnabled) return;
    setLoading(true);
    setError("");
    try {
      const res = await fetch("/api/monitoring/overview");
      if (!res.ok) {
        if (res.status === 403) {
          setIsEnabled(false);
          return;
        }
        throw new Error("Failed to fetch monitoring data");
      }
      const data = (await res.json()) as MonitoringOverview;
      setOverview(data);
      // Schedule next poll based on whether there are active downloads:
      // fast (1s) when jobs are running, slow (10s) when idle.
      const hasActive = data.downloads.some(
        (d) => ["pending", "downloading", "converting", "zipping"].includes(d.status),
      );
      const delay = hasActive ? POLL_ACTIVE_MS : POLL_IDLE_MS;
      if (pollTimer.current) clearTimeout(pollTimer.current);
      pollTimer.current = setTimeout(() => {
        void fetchOverview();
      }, delay);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to fetch monitoring data");
      // Retry after the idle interval on error.
      if (pollTimer.current) clearTimeout(pollTimer.current);
      pollTimer.current = setTimeout(() => {
        void fetchOverview();
      }, POLL_IDLE_MS);
    } finally {
      setLoading(false);
    }
  }, [isEnabled]);

  useEffect(() => {
    mounted.current = true;
    if (isEnabled) {
      void fetchOverview();
    } else {
      if (pollTimer.current) clearTimeout(pollTimer.current);
      pollTimer.current = null;
    }
    return () => {
      mounted.current = false;
      if (pollTimer.current) clearTimeout(pollTimer.current);
    };
  }, [isEnabled, fetchOverview]);

  useEffect(() => {
    if (settingsQuery.data?.monitoringEnabled !== undefined) {
      setIsEnabled(settingsQuery.data.monitoringEnabled);
    }
  }, [settingsQuery.data]);

  const copyLogs = useCallback(() => {
    if (!overview?.recentErrors.length) return;
    const lines = overview.recentErrors.map((e) => {
      const time = new Date(e.updatedAt).toLocaleTimeString();
      return `[${time}] Conversion #${e.id} "${e.title ?? "Untitled"}": ${e.error}`;
    });
    const text = `Recent Errors (${overview.recentErrors.length})\n${lines.join("\n")}`;
    void navigator.clipboard.writeText(text).then(() => {
      toast({
        title: "Logs copied",
        description: "Recent error log copied to clipboard",
      });
    });
  }, [overview, toast]);

  if (!settingsQuery.data) {
    return (
      <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
        Loading monitoring…
      </div>
    );
  }

  return (
    <section className="space-y-2">
      <div className="border-b border-border/60 pb-2 pt-0.5">
        <div className="mb-0.5 flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-[0.12em] text-primary">
          <Activity className="h-3 w-3" aria-hidden="true" />
          <span>System Monitoring & Diagnostics</span>
        </div>
        <h2 className="text-base font-bold leading-tight tracking-tight">Live system visibility</h2>
        <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
          Observe active downloads, running processes, and system resources in real time.
        </p>
      </div>

      {/* Enable/Disable toggle */}
      <section className="rounded-lg border border-border/60 bg-card px-2.5 py-2">
        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-start gap-2">
            <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
              <Activity className="h-4 w-4" aria-hidden="true" />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold tracking-tight">Monitoring enabled</h3>
              <p className="text-[11px] leading-4 text-muted-foreground">
                When on, the app polls for live system and process data. Turn off to avoid any CPU overhead.
              </p>
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={isEnabled}
            aria-label={`Monitoring. ${isEnabled ? "Enabled" : "Disabled"}`}
            data-testid="switch-monitoring-enabled"
            onClick={toggleMonitoring}
            disabled={toggling}
            className={`inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 ${
              isEnabled ? "text-primary" : "text-muted-foreground"
            }`}
          >
            <span>{toggling ? "Saving…" : isEnabled ? "Enabled" : "Disabled"}</span>
            <span className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${isEnabled ? "bg-primary" : "bg-muted-foreground/30"}`}>
              <span className={`inline-block h-3 w-3 rounded-full bg-white shadow transition-transform ${isEnabled ? "translate-x-[1.125rem]" : "translate-x-1"}`} />
            </span>
          </button>
        </div>
        {error && <p role="alert" className="mt-1.5 text-xs text-destructive">{error}</p>}
      </section>

      {!isEnabled && (
        <p className="text-[11px] text-muted-foreground">
          Monitoring is disabled. Enable it above to see live system and process data.
        </p>
      )}

      {isEnabled && (
        <>
          {/* Network & Downloads */}
          <section className="rounded-lg border border-border/60 bg-card px-2.5 py-2">
            <div className="flex items-center gap-1.5 mb-2">
              <Network className="h-3 w-3" aria-hidden="true" />
              <h3 className="text-sm font-semibold">Network & Downloads</h3>
            </div>
            {loading && (
              <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                Fetching…
              </div>
            )}
            {!loading && overview?.downloads?.length === 0 && (
              <p className="text-[11px] text-muted-foreground px-2 py-3">No active downloads.</p>
            )}
            {!loading && (overview?.downloads?.length ?? 0) > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-[10px]">
                  <thead>
                    <tr className="border-b border-border/60 text-left text-muted-foreground">
                      <th className="pb-1 font-normal">Title</th>
                      <th className="pb-1 font-normal text-right">Status</th>
                      <th className="pb-1 font-normal text-right">Progress</th>
                      <th className="pb-1 font-normal text-right">Speed</th>
                      <th className="pb-1 font-normal text-right">Size</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview?.downloads.map((d) => (
                      <tr key={d.id} className="border-b border-border/50 hover:bg-muted/30">
                        <td className="px-2 py-1 truncate max-w-[200px]">{d.title ?? "Untitled"}</td>
                        <td className={`px-2 py-1 text-right font-mono ${statusTextColor(d.status)}`}>{d.status}</td>
                        <td className="px-2 py-1 text-right font-mono">{d.progress != null ? `${d.progress}%` : "—"}</td>
                        <td className="px-2 py-1 text-right font-mono">{formatSpeed(d.speed)}</td>
                        <td className="px-2 py-1 text-right font-mono">{formatBytes(d.fileSizeBytes)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Process Activity */}
          <section className="rounded-lg border border-border/60 bg-card px-2.5 py-2">
            <div className="flex items-center gap-1.5 mb-2">
              <Cpu className="h-3 w-3" aria-hidden="true" />
              <h3 className="text-sm font-semibold">Process Activity</h3>
            </div>
            {!loading && overview?.downloads.length === 0 && (
              <p className="text-[11px] text-muted-foreground px-2 py-3">No active processes detected.</p>
            )}
            {!loading && (
              <div className="overflow-x-auto">
                <table className="w-full text-[10px]">
                  <thead>
                    <tr className="border-b border-border/60 text-left text-muted-foreground">
                      <th className="pb-1 font-normal">Process</th>
                      <th className="pb-1 font-normal text-right">PID</th>
                      <th className="pb-1 font-normal text-right">CPU</th>
                      <th className="pb-1 font-normal text-right">RAM</th>
                      <th className="pb-1 font-normal">Conversion / Job</th>
                      <th className="pb-1 font-normal text-right">Command</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview?.downloads.map((d) => (
                      <tr key={d.id} className="border-b border-border/50 hover:bg-muted/30">
                        <td className="px-2 py-1 font-mono">{d.status}</td>
                        <td className="px-2 py-1 text-right font-mono">#{d.id}</td>
                        <td className="px-2 py-1 text-right font-mono">—</td>
                        <td className="px-2 py-1 text-right font-mono">{formatBytes(d.fileSizeBytes)}</td>
                        <td className="px-2 py-1 truncate max-w-[200px]">{d.title ?? "Untitled"}</td>
                        <td className="px-2 py-1 text-right font-mono text-muted-foreground">{d.status}</td>
                      </tr>
                    ))}
                    {overview?.downloads?.length === 0 && (
                      <tr>
                        <td colSpan={6} className="px-2 py-3 text-[11px] text-muted-foreground text-center">
                          No active processes.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-1 text-[10px] text-muted-foreground">
              Process-level CPU/RAM (yt-dlp, ffmpeg, aria2c) data is available via the{" "}
              <code className="font-mono">/api/monitoring/processes</code> endpoint when monitoring is enabled.
            </p>
          </section>

          {/* System Resources */}
          <section className="rounded-lg border border-border/60 bg-card px-2.5 py-2">
            <div className="flex items-center gap-1.5 mb-2">
              <HardDrive className="h-3 w-3" aria-hidden="true" />
              <h3 className="text-sm font-semibold">System Resources</h3>
            </div>
            {!loading && overview?.system && (
              <div className="grid gap-1 text-[10px]">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">CPU model</span>
                  <span className="font-mono">{overview.system.cpuModel}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">CPU count</span>
                  <span className="font-mono">{overview.system.cpuCount}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Memory</span>
                  <span className="font-mono">
                    {formatBytes(overview.system.freeMemoryMB * 1024 * 1024)} free / {formatBytes(overview.system.totalMemoryMB * 1024 * 1024)} total
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Platform</span>
                  <span className="font-mono">{overview.system.platform} ({overview.system.arch})</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Node</span>
                  <span className="font-mono">{overview.system.node}</span>
                </div>
              </div>
            )}
            {overview?.diskSpace && (
              <div className="mt-2 grid gap-1 text-[10px] border-t border-border/50 pt-2">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Disk free</span>
                  <span className="font-mono">{formatBytes(overview.diskSpace.freeBytes)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Disk total</span>
                  <span className="font-mono">{formatBytes(overview.diskSpace.totalBytes)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Uploads dir</span>
                  <span className="font-mono">{formatBytes(overview.diskSpace.uploadsDirBytes)}</span>
                </div>
              </div>
            )}
          </section>

          {/* Recent Errors */}
          <section className="rounded-lg border border-border/60 bg-card px-2.5 py-2">
            <div className="flex items-center justify-between gap-1.5 mb-2">
              <div className="flex items-center gap-1.5">
                <CircleAlert className="h-3 w-3 text-destructive" aria-hidden="true" />
                <h3 className="text-sm font-semibold">Recent Errors</h3>
              </div>
              <button
                type="button"
                onClick={copyLogs}
                disabled={!overview?.recentErrors.length}
                data-testid="button-copy-logs"
                className="inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs font-semibold hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-45"
              >
                <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                Copy Logs
              </button>
            </div>
            {!loading && overview?.recentErrors?.length === 0 && (
              <p className="text-[11px] text-muted-foreground px-2 py-3">No recent errors.</p>
            )}
            {!loading && (overview?.recentErrors?.length ?? 0) > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-[10px]">
                  <thead>
                    <tr className="border-b border-border/60 text-left text-muted-foreground">
                      <th className="pb-1 font-normal">Time</th>
                      <th className="pb-1 font-normal">Conversion</th>
                      <th className="pb-1 font-normal">Error</th>
                    </tr>
                  </thead>
                  <tbody>
                    {overview?.recentErrors?.map((e) => (
                      <tr key={e.id} className="border-b border-border/50">
                        <td className="px-2 py-1 font-mono">{new Date(e.updatedAt).toLocaleTimeString()}</td>
                        <td className="px-2 py-1 truncate max-w-[150px]">#{e.id} {e.title ?? "Untitled"}</td>
                        <td className="px-2 py-1 text-destructive truncate max-w-[300px]">{e.error}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </section>
  );
}
