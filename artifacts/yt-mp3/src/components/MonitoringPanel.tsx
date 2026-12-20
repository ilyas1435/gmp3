import { useEffect, useRef, useState, useCallback } from "react";
import {
  Activity,
  CircleAlert,
  ClipboardCopy,
  Cpu,
  HardDrive,
  Loader2,
  Network,
  RefreshCw,
  Terminal,
} from "lucide-react";
import { useSettings } from "@/hooks/use-conversions";
import { useToast } from "@/hooks/use-toast";

interface SystemNetworkStats {
  rxBps: number | null;
  txBps: number | null;
  rxTotalBytes: number;
  txTotalBytes: number;
}

interface AppRuntimeStats {
  memoryMB: number;
  threads: number;
  pid: number;
}

interface SystemStats {
  cpuCount: number;
  cpuModel: string;
  cpuUsagePercent: number | null;
  totalMemoryMB: number;
  freeMemoryMB: number;
  usedMemoryMB: number;
  memoryUsagePercent: number;
  platform: string;
  arch: string;
  node: string;
  loadAverage: number[];
  uptimeSeconds: number;
  network: SystemNetworkStats;
  app: AppRuntimeStats;
}

interface MonitoringDownload {
  id: number;
  title: string | null;
  status: string;
  statusLabel: string | null;
  progress: number | null;
  speedBps: number | null;
  downloadedBytes: number | null;
  totalBytes: number | null;
  etaSeconds: number | null;
  stage: "download" | "convert" | null;
  encodingSpeed: number | null;
  fileSizeBytes: number | null;
  isPlaylist: boolean;
  itemCount: number | null;
  completedItems: number[] | null;
  updatedAt: string | null;
}

interface MonitoringProcess {
  pid: number;
  name: string;
  cpuPercent: number | null;
  memoryMB: number | null;
  threads: number | null;
  elapsedSeconds: number | null;
  cmdline: string;
  conversionTitle: string | null;
  jobId: number | null;
}

interface ProcessSummary {
  processCount: number;
  threadCount: number;
  totalCpuPercent: number;
  totalMemoryMB: number;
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
  diskSpace: {
    freeBytes: number;
    totalBytes: number;
    usedBytes: number;
    uploadsDirBytes: number;
    storageScope: string;
  } | null;
  recentErrors: RecentError[];
  monitoringEnabled: boolean;
}

const POLL_ACTIVE_MS = 2_000;
const POLL_IDLE_MS = 10_000;

function formatBytes(bytes: number | null): string {
  if (bytes == null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${(bytes / 1024 / 1024 / 1024).toFixed(2)} GB`;
}

function formatSpeed(bps: number | null): string {
  if (bps == null) return "—";
  if (bps <= 0) return "0 B/s";
  if (bps < 1024) return `${bps.toFixed(0)} B/s`;
  if (bps < 1024 * 1024) return `${(bps / 1024).toFixed(1)} KB/s`;
  if (bps < 1024 * 1024 * 1024) return `${(bps / 1024 / 1024).toFixed(1)} MB/s`;
  return `${(bps / 1024 / 1024 / 1024).toFixed(2)} GB/s`;
}

function formatEta(seconds: number | null): string {
  if (seconds == null || seconds < 0) return "—";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  if (minutes < 60) return `${minutes}m ${secs < 10 ? "0" : ""}${secs}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

function formatDuration(seconds: number | null): string {
  if (seconds == null) return "—";
  if (seconds < 60) return `${Math.round(seconds)}s`;
  const minutes = Math.floor(seconds / 60);
  const secs = Math.round(seconds % 60);
  if (minutes < 60) return `${minutes}m ${secs < 10 ? "0" : ""}${secs}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}

function formatPercent(value: number | null): string {
  if (value == null) return "—";
  return `${value.toFixed(1)}%`;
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

function processBadgeColor(name: string): string {
  switch (name) {
    case "ffmpeg": return "bg-accent/15 text-accent";
    case "yt-dlp": return "bg-primary/15 text-primary";
    case "aria2c": return "bg-primary/10 text-primary";
    default: return "bg-muted text-muted-foreground";
  }
}

function progressBarColor(status: string): string {
  switch (status) {
    case "downloading": return "bg-primary";
    case "converting": return "bg-accent";
    case "zipping": return "bg-accent";
    default: return "bg-muted-foreground";
  }
}

function Metric({
  label,
  value,
  hint,
}: {
  label: string;
  value: string;
  hint?: string;
}) {
  return (
    <div className="rounded-md border border-border/50 bg-background/40 px-2 py-1.5">
      <div className="text-[9px] font-medium uppercase tracking-wide text-muted-foreground">{label}</div>
      <div className="truncate font-mono text-xs font-semibold" title={hint ?? value}>{value}</div>
    </div>
  );
}

export default function MonitoringPanel() {
  const settingsQuery = useSettings();
  const { toast } = useToast();

  const [isEnabled, setIsEnabled] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [overview, setOverview] = useState<MonitoringOverview | null>(null);
  const [processes, setProcesses] = useState<MonitoringProcess[]>([]);
  const [processSummary, setProcessSummary] = useState<ProcessSummary | null>(null);
  const [initialLoading, setInitialLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [error, setError] = useState("");
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inFlight = useRef(false);
  const mounted = useRef(true);
  const enabledRef = useRef(false);

  // Initialise from persisted setting once settings load.
  useEffect(() => {
    const enabled = settingsQuery.data?.monitoringEnabled;
    if (enabled !== undefined) setIsEnabled(enabled);
  }, [settingsQuery.data?.monitoringEnabled]);

  useEffect(() => {
    enabledRef.current = isEnabled;
    if (!isEnabled) {
      if (pollTimer.current) clearTimeout(pollTimer.current);
      pollTimer.current = null;
      inFlight.current = false;
    }
  }, [isEnabled]);

  const stopPolling = useCallback(() => {
    if (pollTimer.current) clearTimeout(pollTimer.current);
    pollTimer.current = null;
  }, []);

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
      const saved = (await res.json().catch(() => ({}))) as { monitoringEnabled?: boolean };
      await settingsQuery.refetch();
      const next = typeof saved.monitoringEnabled === "boolean" ? saved.monitoringEnabled : !isEnabled;
      setIsEnabled(next);
      if (!next) {
        stopPolling();
        setOverview(null);
        setProcesses([]);
        setProcessSummary(null);
        setLastUpdatedAt(null);
      }
      toast({
        title: "Monitoring",
        description: `Monitoring ${next ? "enabled" : "disabled"}`,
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
  }, [isEnabled, toggling, toast, settingsQuery, stopPolling]);

  const fetchAll = useCallback(async () => {
    if (!mounted.current || !enabledRef.current) return;
    if (inFlight.current) return;
    inFlight.current = true;
    setRefreshing(true);
    setError("");
    try {
      const [overviewRes, processesRes] = await Promise.all([
        fetch("/api/monitoring/overview"),
        fetch("/api/monitoring/processes"),
      ]);

      if (overviewRes.status === 403 || processesRes.status === 403) {
        stopPolling();
        setIsEnabled(false);
        return;
      }
      if (!overviewRes.ok) throw new Error(`Overview request failed (HTTP ${overviewRes.status})`);
      if (!processesRes.ok) throw new Error(`Processes request failed (HTTP ${processesRes.status})`);

      const overviewData = (await overviewRes.json()) as MonitoringOverview;
      const processesData = (await processesRes.json()) as {
        processes: MonitoringProcess[];
        summary: ProcessSummary;
      };

      if (!mounted.current || !enabledRef.current) return;
      setOverview(overviewData);
      setProcesses(processesData.processes ?? []);
      setProcessSummary(processesData.summary ?? null);
      setLastUpdatedAt(Date.now());

      const hasActive = overviewData.downloads.some((d) =>
        ["pending", "downloading", "converting", "zipping"].includes(d.status),
      ) || (processesData.processes?.length ?? 0) > 0;
      const delay = hasActive ? POLL_ACTIVE_MS : POLL_IDLE_MS;
      stopPolling();
      if (enabledRef.current) {
        pollTimer.current = setTimeout(() => {
          void fetchAll();
        }, delay);
      }
    } catch (err) {
      if (!mounted.current) return;
      setError(err instanceof Error ? err.message : "Failed to fetch monitoring data");
      stopPolling();
      if (enabledRef.current) {
        pollTimer.current = setTimeout(() => {
          void fetchAll();
        }, POLL_IDLE_MS);
      }
    } finally {
      inFlight.current = false;
      if (mounted.current) {
        setRefreshing(false);
        setInitialLoading(false);
      }
    }
  }, [stopPolling]);

  useEffect(() => {
    mounted.current = true;
    if (isEnabled) {
      if (!overview) setInitialLoading(true);
      void fetchAll();
    } else {
      stopPolling();
    }
    return () => {
      mounted.current = false;
      stopPolling();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isEnabled, fetchAll]);

  const copyLogs = useCallback(() => {
    const lines: string[] = [];
    lines.push(`mp3Coffee/gmp3 diagnostics — ${new Date().toISOString()}`);
    if (overview?.system) {
      const s = overview.system;
      lines.push(
        `System: CPU ${formatPercent(s.cpuUsagePercent)} (${s.cpuModel} x${s.cpuCount}), ` +
        `RAM ${formatBytes(s.usedMemoryMB * 1024 * 1024)} / ${formatBytes(s.totalMemoryMB * 1024 * 1024)}, ` +
        `load ${s.loadAverage.map((n) => n.toFixed(2)).join(" ")}`,
      );
      lines.push(
        `Network: down ${formatSpeed(s.network.rxBps)}, up ${formatSpeed(s.network.txBps)} | ` +
        `App: ${s.app.memoryMB} MB, ${s.app.threads} threads, pid ${s.app.pid}`,
      );
    }
    if (processSummary) {
      lines.push(
        `Processes: ${processSummary.processCount} tracked, ${processSummary.threadCount} threads, ` +
        `${processSummary.totalCpuPercent.toFixed(1)}% CPU, ${processSummary.totalMemoryMB} MB`,
      );
    }
    for (const p of processes) {
      lines.push(
        `  pid=${p.pid} ${p.name} cpu=${formatPercent(p.cpuPercent)} ram=${p.memoryMB ?? "?"}MB ` +
        `threads=${p.threads ?? "?"} job=${p.jobId ?? "-"} ${p.conversionTitle ?? ""} :: ${p.cmdline}`,
      );
    }
    if (overview?.recentErrors.length) {
      lines.push("", `Recent Errors (${overview.recentErrors.length})`);
      for (const e of overview.recentErrors) {
        const time = new Date(e.updatedAt).toLocaleString();
        lines.push(`[${time}] Conversion #${e.id} "${e.title ?? "Untitled"}": ${e.error}`);
      }
    } else {
      lines.push("", "Recent Errors: none");
    }
    void navigator.clipboard.writeText(lines.join("\n")).then(() => {
      toast({
        title: "Logs copied",
        description: "Diagnostics and error log copied to clipboard",
      });
    });
  }, [overview, processes, processSummary, toast]);

  const canRender = isEnabled && overview !== null;
  const system = overview?.system;

  return (
    <section className="space-y-2">
      <div className="border-b border-border/60 pb-2 pt-0.5">
        <div className="mb-0.5 flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-[0.12em] text-primary">
          <Activity className="h-3 w-3" aria-hidden="true" />
          <span>System Monitoring & Diagnostics</span>
        </div>
        <h2 className="text-base font-bold leading-tight tracking-tight">Live system visibility</h2>
        <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">
          Live download speeds, child processes (yt-dlp / ffmpeg / aria2c), threads, CPU/RAM and diagnostics.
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
                When on, the app samples system and process metrics. Turn off to stop all polling and scanning.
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
        {isEnabled && (
          <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-border/50 pt-1.5 text-[10px] text-muted-foreground">
            <span className="inline-flex items-center gap-1">
              {refreshing && <RefreshCw className="h-2.5 w-2.5 animate-spin" aria-hidden="true" />}
              {lastUpdatedAt ? `Updated ${new Date(lastUpdatedAt).toLocaleTimeString()}` : "Waiting for first sample…"}
            </span>
            <span>
              Auto-refresh: {(overview?.downloads.length ?? 0) > 0 || processes.length > 0 ? "2s (active)" : "10s (idle)"}
            </span>
          </div>
        )}
      </section>

      {!isEnabled && (
        <p className="text-[11px] text-muted-foreground">
          Monitoring is disabled. Enable it above to see live system and process data.
        </p>
      )}

      {isEnabled && initialLoading && !canRender && (
        <div className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
          Loading monitoring data…
        </div>
      )}

      {canRender && system && (
        <>
          {/* Top-level metrics */}
          <section className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 lg:grid-cols-6">
            <Metric label="CPU load" value={formatPercent(system.cpuUsagePercent)} hint={`${system.cpuCount} cores`} />
            <Metric
              label="Memory"
              value={formatPercent(system.memoryUsagePercent)}
              hint={`${formatBytes(system.usedMemoryMB * 1024 * 1024)} / ${formatBytes(system.totalMemoryMB * 1024 * 1024)}`}
            />
            <Metric
              label="Network ↓"
              value={formatSpeed(system.network.rxBps)}
              hint={`Total received ${formatBytes(system.network.rxTotalBytes)}`}
            />
            <Metric
              label="Network ↑"
              value={formatSpeed(system.network.txBps)}
              hint={`Total sent ${formatBytes(system.network.txTotalBytes)}`}
            />
            <Metric
              label="Active downloads"
              value={String(overview?.downloads.length ?? 0)}
              hint={overview?.downloads.map((d) => d.title ?? `#${d.id}`).join(", ")}
            />
            <Metric
              label="Child processes"
              value={processSummary ? `${processSummary.processCount} / ${processSummary.threadCount}t` : String(processes.length)}
              hint={processSummary ? `${processSummary.totalMemoryMB} MB total` : undefined}
            />
          </section>

          {/* Active Downloads */}
          <section className="rounded-lg border border-border/60 bg-card px-2.5 py-2">
            <div className="mb-2 flex items-center gap-1.5">
              <Network className="h-3 w-3" aria-hidden="true" />
              <h3 className="text-sm font-semibold">Active Downloads &amp; Conversions</h3>
            </div>
            {overview && overview.downloads.length === 0 ? (
              <p className="px-2 py-3 text-[11px] text-muted-foreground">No active downloads.</p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[10px]">
                  <thead>
                    <tr className="border-b border-border/60 text-left text-muted-foreground">
                      <th className="pb-1 font-normal">Title</th>
                      <th className="pb-1 font-normal">Status</th>
                      <th className="pb-1 font-normal">Progress</th>
                      <th className="pb-1 font-normal text-right">Speed</th>
                      <th className="pb-1 font-normal text-right">Transferred</th>
                      <th className="pb-1 font-normal text-right">ETA</th>
                      <th className="pb-1 font-normal text-right">Encoder</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(overview?.downloads ?? []).map((d) => {
                      const pct = d.progress != null ? Math.max(0, Math.min(100, d.progress)) : null;
                      return (
                        <tr key={d.id} className="border-b border-border/50 hover:bg-muted/30">
                          <td className="max-w-[200px] truncate px-2 py-1" title={d.title ?? undefined}>
                            #{d.id} {d.title ?? "Untitled"}
                          </td>
                          <td className={`px-2 py-1 font-mono ${statusTextColor(d.status)}`}>
                            {d.statusLabel || d.status}
                          </td>
                          <td className="px-2 py-1">
                            <div className="flex items-center gap-1.5">
                              <div className="h-1.5 w-16 overflow-hidden rounded-full bg-muted">
                                <div
                                  className={`h-full ${progressBarColor(d.status)}`}
                                  style={{ width: `${pct ?? 0}%` }}
                                />
                              </div>
                              <span className="font-mono">{pct != null ? `${pct}%` : "—"}</span>
                            </div>
                          </td>
                          <td className="px-2 py-1 text-right font-mono">
                            {d.stage === "convert"
                              ? (d.encodingSpeed != null ? `${d.encodingSpeed.toFixed(2)}x` : "—")
                              : formatSpeed(d.speedBps)}
                          </td>
                          <td className="px-2 py-1 text-right font-mono">
                            {d.downloadedBytes != null || d.totalBytes != null
                              ? `${formatBytes(d.downloadedBytes)} / ${formatBytes(d.totalBytes)}`
                              : formatBytes(d.fileSizeBytes)}
                          </td>
                          <td className="px-2 py-1 text-right font-mono">{formatEta(d.etaSeconds)}</td>
                          <td className="px-2 py-1 text-right font-mono text-muted-foreground">
                            {d.stage === "convert"
                              ? "ffmpeg"
                              : d.stage === "download"
                                ? "download"
                                : "—"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* Process Activity */}
          <section className="rounded-lg border border-border/60 bg-card px-2.5 py-2">
            <div className="mb-2 flex flex-wrap items-center gap-1.5">
              <Cpu className="h-3 w-3" aria-hidden="true" />
              <h3 className="text-sm font-semibold">Process Activity</h3>
              {processSummary && (
                <span className="ml-auto font-mono text-[10px] text-muted-foreground">
                  {processSummary.processCount} procs · {processSummary.threadCount} threads ·{" "}
                  {formatPercent(processSummary.totalCpuPercent)} CPU · {processSummary.totalMemoryMB} MB
                </span>
              )}
            </div>
            {processes.length === 0 ? (
              <p className="px-2 py-3 text-[11px] text-muted-foreground">
                No yt-dlp, ffmpeg or aria2c processes running.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-[10px]">
                  <thead>
                    <tr className="border-b border-border/60 text-left text-muted-foreground">
                      <th className="pb-1 font-normal">Process</th>
                      <th className="pb-1 font-normal text-right">PID</th>
                      <th className="pb-1 font-normal text-right">CPU</th>
                      <th className="pb-1 font-normal text-right">RAM</th>
                      <th className="pb-1 font-normal text-right">Threads</th>
                      <th className="pb-1 font-normal text-right">Elapsed</th>
                      <th className="pb-1 font-normal">Job / Title</th>
                      <th className="pb-1 font-normal">Command</th>
                    </tr>
                  </thead>
                  <tbody>
                    {processes.map((p) => (
                      <tr key={p.pid} className="border-b border-border/50 hover:bg-muted/30">
                        <td className="px-2 py-1">
                          <span className={`inline-flex items-center rounded px-1.5 py-0.5 font-mono text-[9px] font-semibold ${processBadgeColor(p.name)}`}>
                            {p.name}
                          </span>
                        </td>
                        <td className="px-2 py-1 text-right font-mono">{p.pid}</td>
                        <td className="px-2 py-1 text-right font-mono">{formatPercent(p.cpuPercent)}</td>
                        <td className="px-2 py-1 text-right font-mono">
                          {p.memoryMB != null ? `${p.memoryMB} MB` : "—"}
                        </td>
                        <td className="px-2 py-1 text-right font-mono">{p.threads ?? "—"}</td>
                        <td className="px-2 py-1 text-right font-mono">{formatDuration(p.elapsedSeconds)}</td>
                        <td className="max-w-[160px] truncate px-2 py-1" title={p.conversionTitle ?? undefined}>
                          {p.jobId != null ? `#${p.jobId} ${p.conversionTitle ?? ""}`.trim() : "—"}
                        </td>
                        <td className="max-w-[280px] truncate px-2 py-1 font-mono text-muted-foreground" title={p.cmdline}>
                          {p.cmdline}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          {/* System Resources */}
          <section className="rounded-lg border border-border/60 bg-card px-2.5 py-2">
            <div className="mb-2 flex items-center gap-1.5">
              <HardDrive className="h-3 w-3" aria-hidden="true" />
              <h3 className="text-sm font-semibold">System Resources</h3>
            </div>
            <div className="grid gap-1 text-[10px]">
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">CPU</span>
                <span className="truncate font-mono" title={system.cpuModel}>
                  {formatPercent(system.cpuUsagePercent)} · {system.cpuCount} cores · {system.cpuModel}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Memory</span>
                <span className="font-mono">
                  {formatBytes(system.usedMemoryMB * 1024 * 1024)} used / {formatBytes(system.totalMemoryMB * 1024 * 1024)} total ({formatPercent(system.memoryUsagePercent)})
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Load average</span>
                <span className="font-mono">{system.loadAverage.map((n) => n.toFixed(2)).join("  ")}</span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Network totals</span>
                <span className="font-mono">
                  ↓ {formatBytes(system.network.rxTotalBytes)} · ↑ {formatBytes(system.network.txTotalBytes)}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">App process</span>
                <span className="font-mono">
                  pid {system.app.pid} · {system.app.memoryMB} MB · {system.app.threads} threads
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-muted-foreground">Host</span>
                <span className="font-mono">
                  {system.platform} ({system.arch}) · up {formatDuration(system.uptimeSeconds)} · Node {system.node}
                </span>
              </div>
            </div>
            {overview?.diskSpace && (
              <div className="mt-2 grid gap-1 border-t border-border/50 pt-2 text-[10px]">
                <div className="flex justify-between gap-2">
                  <span className="text-muted-foreground">Disk</span>
                  <span className="font-mono">
                    {formatBytes(overview.diskSpace.usedBytes)} used / {formatBytes(overview.diskSpace.totalBytes)} total ·{" "}
                    {formatBytes(overview.diskSpace.freeBytes)} free
                  </span>
                </div>
              </div>
            )}
          </section>

          {/* Recent Errors */}
          <section className="rounded-lg border border-border/60 bg-card px-2.5 py-2">
            <div className="mb-2 flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5">
                <CircleAlert className="h-3 w-3 text-destructive" aria-hidden="true" />
                <h3 className="text-sm font-semibold">Recent Errors</h3>
              </div>
              <button
                type="button"
                onClick={copyLogs}
                data-testid="button-copy-logs"
                className="inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md border border-border px-2.5 py-1 text-xs font-semibold hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <ClipboardCopy className="h-3.5 w-3.5" aria-hidden="true" />
                Copy Logs
              </button>
            </div>
            {overview && overview.recentErrors.length === 0 ? (
              <p className="px-2 py-3 text-[11px] text-muted-foreground">No recent errors.</p>
            ) : (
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
                    {(overview?.recentErrors ?? []).map((e) => (
                      <tr key={e.id} className="border-b border-border/50">
                        <td className="px-2 py-1 font-mono">{new Date(e.updatedAt).toLocaleTimeString()}</td>
                        <td className="max-w-[150px] truncate px-2 py-1">
                          #{e.id} {e.title ?? "Untitled"}
                        </td>
                        <td className="max-w-[300px] truncate px-2 py-1 text-destructive" title={e.error}>
                          {e.error}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="mt-1.5 inline-flex items-center gap-1 text-[10px] text-muted-foreground">
              <Terminal className="h-2.5 w-2.5" aria-hidden="true" />
              Copy Logs includes system snapshot, process list and recent errors.
            </p>
          </section>
        </>
      )}
    </section>
  );
}
