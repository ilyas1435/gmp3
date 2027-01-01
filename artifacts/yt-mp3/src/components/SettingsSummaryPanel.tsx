import { useEffect, useState } from "react";
import { Cpu, HardDrive, Loader2 } from "lucide-react";
import type { Settings } from "@workspace/api-client-react";
import { useSettings } from "@/hooks/use-conversions";
import type { MachineInfo } from "@/lib/settings-recommendation";

const onOff = (value: boolean | undefined) => (value ? "On" : "Off");

function buildSummary(settings: Settings): { label: string; value: string }[] {
  return [
    { label: "Playlist mode", value: settings.playlistDownloadMode ?? "all" },
    { label: "Other playlists at once", value: String(settings.playlistQueueConcurrency ?? 1) },
    { label: "YouTube playlists at once", value: String(settings.youtubePlaylistQueueConcurrency ?? 1) },
    { label: "Other items per playlist", value: String(settings.playlistConcurrency ?? 7) },
    { label: "YouTube items per playlist", value: String(settings.youtubePlaylistConcurrency ?? settings.playlistConcurrency ?? 7) },
    { label: "YouTube fragments", value: String(settings.youtubeFragmentConcurrency ?? 6) },
    { label: "Other connections", value: String(settings.otherHttpConnections ?? 8) },
    { label: "aria2c other sites", value: onOff(settings.aria2cEnabled) },
    { label: "Proxy", value: onOff(settings.youtubeProxyEnabled) },
    { label: "MP3 compression", value: String(settings.ffmpegCompressionLevel ?? 9) },
    { label: "Concurrent conversions", value: String(settings.ffmpegConcurrency ?? 2) },
    { label: "Low-CPU mode", value: onOff(settings.ffmpegLowCpuMode) },
    { label: "TTS", value: settings.ttsTitleMode === "off" || !settings.ttsTitleMode ? "Off" : settings.ttsTitleMode },
    { label: "Archive upload", value: settings.archiveUploadMode ?? "normal" },
    { label: "Google Shell Mode", value: onOff(settings.googleShellMode) },
  ];
}

export function SettingsSummaryPanel() {
  const settingsQuery = useSettings();
  const [system, setSystem] = useState<MachineInfo | null>(null);
  const [systemError, setSystemError] = useState("");

  useEffect(() => {
    let alive = true;
    fetch("/api/system")
      .then((response) => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return response.json() as Promise<MachineInfo>;
      })
      .then((data) => { if (alive) setSystem(data); })
      .catch((err: unknown) => { if (alive) setSystemError(err instanceof Error ? err.message : "Failed to read system info"); });
    return () => { alive = false; };
  }, []);

  const summary = settingsQuery.data ? buildSummary(settingsQuery.data) : [];

  return (
    <div className="space-y-3" data-testid="panel-settings-summary">
      <section className="rounded-lg border border-border/60 bg-card p-3" aria-label="Current settings summary">
        <div className="flex items-center gap-2 text-xs font-semibold">
          <Cpu className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          Current settings
        </div>
        {summary.length > 0 ? (
          <dl className="mt-2 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] sm:grid-cols-3">
            {summary.map((row) => (
              <div key={row.label} className="min-w-0">
                <dt className="truncate text-muted-foreground">{row.label}</dt>
                <dd className="truncate font-medium text-foreground">{row.value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="mt-1 text-[11px] text-muted-foreground">Loading…</p>
        )}
        <p className="mt-2 text-[10px] text-muted-foreground">
          MP3 compression: 0 = slowest/best quality, 9 = fastest. Concurrent conversions run separate FFmpeg jobs.
        </p>
      </section>

      <section className="rounded-lg border border-border/60 bg-card p-3" aria-label="This machine">
        <div className="flex items-center gap-2 text-xs font-semibold">
          <HardDrive className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
          This machine
        </div>
        {system ? (
          <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-muted-foreground sm:grid-cols-4">
            <div><dt className="font-medium text-foreground">CPU</dt><dd>{system.cpuCount} core(s)</dd></div>
            <div><dt className="font-medium text-foreground">RAM</dt><dd>{Math.round(system.totalMemoryMB / 1024)} GB total</dd></div>
            <div><dt className="font-medium text-foreground">OS</dt><dd>{system.platform} / {system.arch}</dd></div>
            <div><dt className="font-medium text-foreground">Node</dt><dd>{system.node ?? "—"}</dd></div>
          </dl>
        ) : (
          <p className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground" role="status">
            <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> Detecting CPU and RAM…
          </p>
        )}
        {systemError && <p className="mt-1 text-[11px] text-destructive">{systemError}</p>}
      </section>
    </div>
  );
}
