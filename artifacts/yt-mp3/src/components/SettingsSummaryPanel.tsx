import { useEffect, useState } from "react";
import { Check, Cpu, HardDrive, Loader2 } from "lucide-react";
import type { Settings } from "@workspace/api-client-react";
import { useSaveSettings, useSettings } from "@/hooks/use-conversions";
import { recommendSettings, type MachineInfo } from "@/lib/settings-recommendation";

type Row = { label: string; value: string; range: string; note: string };

const onOff = (value: boolean | undefined) => (value ? "On" : "Off");

function buildRows(settings: Settings): Row[] {
  return [
    { label: "Bitrate", value: `${settings.bitrate ?? 24} kbps (${settings.bitrateType ?? "vbr"})`, range: "8–320 kbps · abr/vbr/cbr", note: "Audio quality and file size." },
    { label: "Sample rate", value: `${settings.sampleRate ?? 11025} Hz`, range: "8000–48000 Hz", note: "Sampling frequency of the output." },
    { label: "Channels", value: settings.channels === 1 ? "Mono" : settings.channels === 2 ? "Stereo" : "Default", range: "1 (mono) / 2 (stereo)", note: "Output channel layout." },
    { label: "Playback speed", value: `${settings.speed ?? 1}x`, range: "1–3x", note: "Output playback speed (not download speed)." },
    { label: "YouTube mode", value: "Automatic (best)", range: "Automatic", note: "yt-dlp picks the best player client; the app does not force one." },
    { label: "Use cookies", value: onOff(settings.cookiesEnabled), range: "On / Off", note: "Use saved YouTube cookies (may require sign-in)." },
    { label: "Audio language", value: settings.audioLanguage || "default/original", range: "language tag or default", note: "Preferred audio language." },
    { label: "Google Shell Mode", value: onOff(settings.googleShellMode), range: "On / Off", note: "Store new downloads in ephemeral /tmp; move completed files later." },
    { label: "Playlist mode", value: settings.playlistDownloadMode ?? "all", range: "all / select", note: "Download all tracks or let the user choose." },
    { label: "Parallel items/tracks", value: String(settings.playlistConcurrency ?? 7), range: "1–7", note: "How many playlist items/tracks download at once. Not connections per file." },
    { label: "YouTube fragments", value: String(settings.youtubeFragmentConcurrency ?? 6), range: "1–16", note: "yt-dlp -N only helps fragmented/HLS/live YouTube streams; normal audio is a single file. With aria2c on, aria2c splits set parallel connections. Not video count." },
    { label: "Other-site fragments/HTTP", value: `${settings.otherFragmentConcurrency ?? 8} / ${settings.otherHttpConnections ?? 8}`, range: "1–16 each", note: "yt-dlp -N for fragmented/HLS other sites; HTTP = aria2c splits (-x/-s) for Archive.org/direct downloads. Not the number of videos." },
    { label: "MP3 compression", value: String(settings.ffmpegCompressionLevel ?? 9), range: "0–9", note: "0 = slowest/best quality, 9 = fastest. Bitrate and VBR quality control size/quality." },
    { label: "Concurrent conversions", value: String(settings.ffmpegConcurrency ?? 2), range: "1–16", note: "How many separate MP3 conversions run at once — the real CPU parallelism because libmp3lame is single-threaded." },
    { label: "Low-CPU FFmpeg mode", value: onOff(settings.ffmpegLowCpuMode), range: "On / Off", note: "Adds -nostats, -loglevel error and -analyzeduration 1000000; audio-only flags are always applied. Keep on for weak hosts." },
    { label: "aria2c downloader", value: onOff(settings.aria2cEnabled), range: "On / Off", note: "Toggle applies to YouTube. Archive.org/direct use the other-site HTTP setting for aria2c. Off by default; 403 risk when enabled." },
    { label: "aria2c splits", value: String(settings.aria2cSplits ?? 4), range: "1–16 (useful ≤4)", note: "Splits per YouTube download. Archive.org/direct use the other-site HTTP setting. >4: no speed gain, more 403 risk." },
    { label: "Archive upload mode", value: settings.archiveUploadMode ?? "normal", range: "normal / playlist", note: "How completed files are uploaded to Archive.org." },
  ];
}

export function SettingsSummaryPanel() {
  const settingsQuery = useSettings();
  const saveMutation = useSaveSettings();
  const [system, setSystem] = useState<MachineInfo | null>(null);
  const [systemError, setSystemError] = useState("");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");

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

  const recommendation = system ? recommendSettings(system) : null;
  const rows = settingsQuery.data ? buildRows(settingsQuery.data) : [];

  const applyRecommended = () => {
    if (!recommendation || saveMutation.isPending) return;
    setError("");
    setSaved(false);
    saveMutation.mutate(
      { data: recommendation.values },
      {
        onSuccess: () => {
          setSaved(true);
          void settingsQuery.refetch();
        },
        onError: (err: unknown) => setError(err instanceof Error ? err.message : "Failed to apply recommended settings"),
      },
    );
  };

  return (
    <div className="space-y-3" data-testid="panel-settings-summary">
      <section className="space-y-1">
        <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-primary">
          <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Summary</span>
        </div>
        <h2 className="text-lg font-bold tracking-tight">All settings in one place</h2>
        <p className="text-xs leading-4 text-muted-foreground">
          Current values, valid ranges, and what each setting actually changes. Use <strong>Apply recommended for this machine</strong> to tune the whole set to this VM's CPU and RAM.
        </p>
      </section>

      <section className="rounded-lg border border-border/60 bg-card p-3" aria-label="This machine">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs font-semibold">
              <HardDrive className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
              This machine
            </div>
            {system ? (
              <dl className="mt-1 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-muted-foreground sm:grid-cols-4">
                <div><dt className="font-medium text-foreground">CPU</dt><dd>{system.cpuCount} core(s){system.cpuModel ? ` · ${system.cpuModel}` : ""}</dd></div>
                <div><dt className="font-medium text-foreground">RAM</dt><dd>{Math.round(system.totalMemoryMB / 1024)} GB total · {Math.round((system.freememMB ?? 0) / 1024)} GB free</dd></div>
                <div><dt className="font-medium text-foreground">OS</dt><dd>{system.platform} / {system.arch}</dd></div>
                <div><dt className="font-medium text-foreground">Node</dt><dd>{system.node ?? "—"}</dd></div>
              </dl>
            ) : (
              <p className="mt-1 flex items-center gap-2 text-[11px] text-muted-foreground" role="status">
                <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" /> Detecting CPU and RAM…
              </p>
            )}
            {systemError && <p className="mt-1 text-[11px] text-destructive">{systemError}</p>}
          </div>
        </div>
      </section>

      {recommendation && (
        <section className="rounded-lg border border-primary/30 bg-primary/5 p-3" aria-label="Recommended for this machine">
          <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs font-semibold">
                <Check className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
                Recommended for this machine
              </div>
              <p className="mt-1 text-[11px] leading-4 text-muted-foreground">{recommendation.rationale}</p>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 text-[11px] leading-4 text-muted-foreground">
                {recommendation.notes.map((note) => <li key={note}>{note}</li>)}
              </ul>
            </div>
            <button
              type="button"
              onClick={applyRecommended}
              disabled={saveMutation.isPending}
              data-testid="button-apply-recommended-settings"
              className="inline-flex min-h-9 shrink-0 items-center justify-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-45"
            >
              {saveMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Check className="h-3.5 w-3.5" aria-hidden="true" />}
              {saveMutation.isPending ? "Applying…" : "Apply recommended"}
            </button>
          </div>
          {saved && <p role="status" className="mt-2 text-[11px] text-primary">Recommended settings applied and saved.</p>}
          {error && <p role="alert" className="mt-2 text-[11px] text-destructive">{error}</p>}
        </section>
      )}

      <section className="space-y-1.5" aria-label="Setting reference">
        <div className="flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-primary">
          <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Current settings</span>
        </div>
        <div className="overflow-x-auto rounded-lg border border-border/60 bg-card">
          <table className="w-full min-w-[640px] border-collapse text-[11px]">
            <thead>
              <tr className="border-b border-border/60 text-left text-[10px] uppercase tracking-wider text-muted-foreground">
                <th className="px-2.5 py-1.5 font-semibold">Setting</th>
                <th className="px-2.5 py-1.5 font-semibold">Current</th>
                <th className="px-2.5 py-1.5 font-semibold">Valid range</th>
                <th className="px-2.5 py-1.5 font-semibold">What it changes</th>
              </tr>
            </thead>
            <tbody>
              {rows.length
                ? rows.map((row) => (
                    <tr key={row.label} className="border-b border-border/40 last:border-0">
                      <td className="px-2.5 py-1.5 font-medium align-top">{row.label}</td>
                      <td className="px-2.5 py-1.5 font-mono align-top">{row.value}</td>
                      <td className="px-2.5 py-1.5 align-top text-muted-foreground">{row.range}</td>
                      <td className="px-2.5 py-1.5 align-top text-muted-foreground">{row.note}</td>
                    </tr>
                  ))
                : (
                  <tr><td colSpan={4} className="px-2.5 py-3 text-center text-muted-foreground">Loading settings…</td></tr>
                )}
            </tbody>
          </table>
        </div>
        <p className="text-[10px] leading-4 text-muted-foreground">
          Three different “concurrency” ideas: <strong>parallel items/tracks</strong> = playlist concurrency;
          <strong> per-file fragments/connections</strong> = YouTube/other fragment concurrency and aria2c splits (max 16, not item count);
          <strong> parallel conversions</strong> = FFmpeg concurrency. Changing one does not change the others.
        </p>
      </section>
    </div>
  );
}