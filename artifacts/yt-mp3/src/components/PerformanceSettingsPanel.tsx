import { useEffect, useRef, useState } from "react";
import type { SettingsUpdate } from "@workspace/api-client-react";
import { Check, ChevronDown, Cpu, Loader2, Save, Zap } from "lucide-react";
import { useSaveSettings, useSettings } from "@/hooks/use-conversions";

type PerformanceValues = {
  ffmpegCompressionLevel: number;
  ffmpegConcurrency: number;
  ffmpegLowCpuMode: boolean;
  aria2cEnabled: boolean;
  aria2cSplits: number;
  youtubeProxyEnabled: boolean;
  youtubeProxyUrl: string;
  ttsTitleMode: "off" | "per-file" | "playlist-only" | "playlist-and-files";
  ttsVoice: "auto" | "hamed" | "andrew";
};
type SettingsSnapshot = NonNullable<ReturnType<typeof useSettings>["data"]>;

const DEFAULT_VALUES: PerformanceValues = {
  ffmpegCompressionLevel: 9,
  ffmpegConcurrency: 2,
  ffmpegLowCpuMode: true,
  aria2cEnabled: false,
  aria2cSplits: 4,
  youtubeProxyEnabled: false,
  youtubeProxyUrl: "socks5://127.0.0.1:40000",
  ttsTitleMode: "off",
  ttsVoice: "auto",
};

function getPerformanceValues(settings: SettingsSnapshot): PerformanceValues {
  return {
    ffmpegCompressionLevel: settings.ffmpegCompressionLevel ?? DEFAULT_VALUES.ffmpegCompressionLevel,
    ffmpegConcurrency: settings.ffmpegConcurrency ?? DEFAULT_VALUES.ffmpegConcurrency,
    ffmpegLowCpuMode: settings.ffmpegLowCpuMode ?? DEFAULT_VALUES.ffmpegLowCpuMode,
    aria2cEnabled: settings.aria2cEnabled ?? DEFAULT_VALUES.aria2cEnabled,
    aria2cSplits: settings.aria2cSplits ?? DEFAULT_VALUES.aria2cSplits,
    youtubeProxyEnabled: settings.youtubeProxyEnabled ?? DEFAULT_VALUES.youtubeProxyEnabled,
    youtubeProxyUrl: settings.youtubeProxyUrl ?? DEFAULT_VALUES.youtubeProxyUrl,
    ttsTitleMode: settings.ttsTitleMode ?? DEFAULT_VALUES.ttsTitleMode,
    ttsVoice: settings.ttsVoice ?? DEFAULT_VALUES.ttsVoice,
  };
}

function sameValues(left: PerformanceValues, right: PerformanceValues) {
  return left.ffmpegCompressionLevel === right.ffmpegCompressionLevel
    && left.ffmpegConcurrency === right.ffmpegConcurrency
    && left.ffmpegLowCpuMode === right.ffmpegLowCpuMode
    && left.aria2cEnabled === right.aria2cEnabled
    && left.aria2cSplits === right.aria2cSplits
    && left.youtubeProxyEnabled === right.youtubeProxyEnabled
    && left.youtubeProxyUrl === right.youtubeProxyUrl
    && left.ttsTitleMode === right.ttsTitleMode
    && left.ttsVoice === right.ttsVoice;
}

type PerformancePreset = {
  id: string;
  label: string;
  note: string;
  ffmpegConcurrency: number;
  aria2cEnabled: boolean;
  aria2cSplits: number;
  recommended?: boolean;
};

const PERFORMANCE_PRESETS: PerformancePreset[] = [
  { id: "safe", label: "Safe / Anti-Ban", note: "FFmpeg conversions 1–2, aria2c Off", ffmpegConcurrency: 2, aria2cEnabled: false, aria2cSplits: 4 },
  { id: "balanced", label: "Balanced (Recommended)", note: "FFmpeg conversions 3, aria2c On (4)", ffmpegConcurrency: 3, aria2cEnabled: true, aria2cSplits: 4, recommended: true },
  { id: "fast", label: "Fast (Large Audio/Podcasts)", note: "FFmpeg conversions 3–4, aria2c On (4)", ffmpegConcurrency: 4, aria2cEnabled: true, aria2cSplits: 4 },
];

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

const selectClass =
  "h-10 w-full appearance-none rounded-lg border border-input bg-background px-3 pr-9 text-sm text-foreground outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-50";

export function PerformanceSettingsPanel() {
  const settingsQuery = useSettings();
  const saveMutation = useSaveSettings();
  const initialized = useRef(false);
  const [values, setValues] = useState<PerformanceValues>(DEFAULT_VALUES);
  const [savedValues, setSavedValues] = useState<PerformanceValues | null>(null);
  const [savedMessage, setSavedMessage] = useState(false);
  const [saveError, setSaveError] = useState("");

  useEffect(() => {
    if (!settingsQuery.data) return;
    const next = getPerformanceValues(settingsQuery.data);
    // Sync TTS (mode + voice) from the server value whenever settings change, so
    // edits made on the home page are reflected here too (and vice versa). Only
    // touch TTS fields when they actually differ to avoid write-back loops.
    if (next.ttsTitleMode !== values.ttsTitleMode || next.ttsVoice !== values.ttsVoice) {
      setValues((current) => ({
        ...current,
        ttsTitleMode: next.ttsTitleMode,
        ttsVoice: next.ttsVoice,
      }));
      setSavedValues((prev) =>
        prev ? { ...prev, ttsTitleMode: next.ttsTitleMode, ttsVoice: next.ttsVoice } : prev,
      );
    }
    if (!initialized.current) {
      initialized.current = true;
      setValues(next);
      setSavedValues(next);
    }
  }, [settingsQuery.data]);

  const proxyUrl = values.youtubeProxyUrl.trim();
  const proxyUrlValid = !values.youtubeProxyEnabled || !proxyUrl || /^https?:\/\/|^socks5h?:\/\/|^socks4a?:\/\//i.test(proxyUrl);
  const hasChanges = !!savedValues && !sameValues(values, savedValues);
  const isValid = Number.isInteger(values.ffmpegCompressionLevel) && values.ffmpegCompressionLevel >= 0 && values.ffmpegCompressionLevel <= 9
    && Number.isInteger(values.ffmpegConcurrency) && values.ffmpegConcurrency >= 1 && values.ffmpegConcurrency <= 16
    && Number.isInteger(values.aria2cSplits) && values.aria2cSplits >= 1 && values.aria2cSplits <= 16
    && proxyUrlValid
    && (values.ttsTitleMode === "off" || values.ttsTitleMode === "per-file" || values.ttsTitleMode === "playlist-only" || values.ttsTitleMode === "playlist-and-files")
    && (values.ttsVoice === "auto" || values.ttsVoice === "hamed" || values.ttsVoice === "andrew");

  const updateValue = <K extends keyof PerformanceValues>(
    key: K,
    value: PerformanceValues[K],
  ) => {
    setValues((current) => ({ ...current, [key]: value }));
    setSavedMessage(false);
    setSaveError("");
  };

  const applyPreset = (preset: PerformancePreset) => {
    updateValue("ffmpegConcurrency", preset.ffmpegConcurrency);
    updateValue("aria2cEnabled", preset.aria2cEnabled);
    updateValue("aria2cSplits", preset.aria2cSplits);
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!settingsQuery.data || !isValid || !hasChanges || saveMutation.isPending) return;
    const submitted = { ...values, youtubeProxyUrl: values.youtubeProxyUrl.trim() } as SettingsUpdate & { ttsTitleMode: PerformanceValues["ttsTitleMode"] };
    setSaveError("");
    setSavedMessage(false);
    saveMutation.mutate(
      { data: submitted },
      {
        onSuccess: (settings) => {
          const next = getPerformanceValues(settings);
          setValues(next);
          setSavedValues(next);
          setSavedMessage(true);
        },
        onError: (error) => {
          setSaveError(errorText(error));
          setSavedMessage(false);
        },
      },
    );
  };

  return (
    <div className="space-y-3" data-testid="panel-settings-performance">
      <section className="space-y-1">
        <div className="mb-1 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-primary">
          <Cpu className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Performance</span>
        </div>
        <h2 className="text-lg font-bold tracking-tight">FFmpeg CPU limits</h2>
        <p className="text-xs leading-4 text-muted-foreground">
          The converter defaults to the lightest workload for a two-core Cloud Shell: fastest compression (level 9)
          and two conversion jobs at a time. MP3 encoding with libmp3lame is single-threaded, so
          <span className="font-mono text-xs font-medium">Concurrent conversions</span> (up to 16) is where extra CPU
          cores are actually used. On a low-CPU host keep it low (1–4) and leave Low-CPU FFmpeg mode on so downloads
          and the API are not starved.
        </p>
      </section>

      {settingsQuery.isLoading && !settingsQuery.data && (
        <p className="rounded-xl border border-border/60 bg-card p-3 text-xs text-muted-foreground" role="status" data-testid="status-performance-settings-loading">
          Loading performance settings…
        </p>
      )}
      {settingsQuery.isError && !settingsQuery.data && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-xs" role="alert" data-testid="status-performance-settings-error">
          <span>{errorText(settingsQuery.error)}</span>
          <button type="button" onClick={() => void settingsQuery.refetch()} className="font-semibold underline">
            Try again
          </button>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-3" data-testid="form-performance-settings">
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block min-w-0 space-y-1.5">
            <span className="text-xs font-semibold">MP3 compression level</span>
            <span className="relative block">
              <select
                aria-label="MP3 compression level"
                data-testid="select-ffmpeg-compression-level"
                value={values.ffmpegCompressionLevel}
                onChange={(event) => updateValue("ffmpegCompressionLevel", Number(event.target.value))}
                disabled={!settingsQuery.data || saveMutation.isPending}
                className={selectClass}
              >
                {Array.from({ length: 10 }, (_, level) => (
                  <option key={level} value={level}>
                    {level} — {level === 9 ? "fastest" : level === 0 ? "slowest / best quality" : "balanced"}
                  </option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            </span>
            <span className="block text-[10px] leading-4 text-muted-foreground">
              LAME compression level: 0 = slowest / best quality, 9 = fastest. Bitrate and VBR quality
              control file size and perceived audio quality more than this level.
            </span>
          </label>

          <label className="block min-w-0 space-y-1.5">
            <span className="text-xs font-semibold">Concurrent conversions</span>
            <span className="relative block">
              <select
                aria-label="Concurrent FFmpeg conversions"
                data-testid="select-ffmpeg-concurrency"
                value={values.ffmpegConcurrency}
                onChange={(event) => updateValue("ffmpegConcurrency", Number(event.target.value))}
                disabled={!settingsQuery.data || saveMutation.isPending}
                className={selectClass}
              >
                {[1, 2, 3, 4, 6, 8, 12, 16].map((count) => (
                  <option key={count} value={count}>{count} at a time</option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            </span>
            <span className="block text-[10px] leading-4 text-muted-foreground">
              MP3 encoding is single-threaded, so this is the real CPU parallelism: extra jobs wait in a queue
              instead of competing for the same cores. Raise on powerful hosts; keep low on weak hosts so downloads
              and the API stay responsive.
            </span>
          </label>

          <section className="min-w-0 space-y-1.5" aria-label="Low-CPU FFmpeg mode">
            <span className="block text-xs font-semibold">Low-CPU FFmpeg mode</span>
            <div className="flex items-center justify-between gap-3 rounded-lg border border-border/60 bg-muted/30 px-3 py-2">
              <p className="min-w-0 text-[10px] leading-4 text-muted-foreground">
                Adds <code className="font-mono">-nostats</code>, <code className="font-mono">-loglevel error</code> and{" "}
                <code className="font-mono">-analyzeduration 1000000</code>. Audio-only{" "}
                <code className="font-mono">-vn -sn -dn</code> are always applied.
              </p>
              <button
                type="button"
                role="switch"
                aria-checked={values.ffmpegLowCpuMode}
                aria-label={`Low-CPU FFmpeg mode. ${values.ffmpegLowCpuMode ? "Enabled" : "Disabled"}`}
                data-testid="switch-ffmpeg-low-cpu-mode"
                onClick={() => updateValue("ffmpegLowCpuMode", !values.ffmpegLowCpuMode)}
                disabled={!settingsQuery.data || saveMutation.isPending}
                className={`inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 ${
                  values.ffmpegLowCpuMode ? "text-primary" : "text-muted-foreground"
                }`}
              >
                <span>{values.ffmpegLowCpuMode ? "On" : "Off"}</span>
                <span className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${values.ffmpegLowCpuMode ? "bg-primary" : "bg-muted-foreground/30"}`}>
                  <span className={`inline-block h-3 w-3 rounded-full bg-white shadow transition-transform ${values.ffmpegLowCpuMode ? "translate-x-[1.125rem]" : "translate-x-1"}`} />
                </span>
              </button>
            </div>
          </section>
        </div>

        <section className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3" aria-label="aria2c downloader">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <span className="text-xs font-semibold">aria2c downloader (YouTube)</span>
              <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">
                Use aria2c for YouTube with multiple connections. Off by default — it can be faster on some
                networks, but YouTube may return 403 bot checks when many connections come from one IP.
                The toggle is YouTube-only; Archive.org/direct downloads use aria2c with the
                Other-site HTTP connections setting.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={values.aria2cEnabled}
              aria-label={`aria2c downloader for YouTube. ${values.aria2cEnabled ? "Enabled" : "Disabled"}`}
              data-testid="switch-aria2c-enabled"
              onClick={() => updateValue("aria2cEnabled", !values.aria2cEnabled)}
              disabled={!settingsQuery.data || saveMutation.isPending}
              className={`inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 ${
                values.aria2cEnabled ? "text-primary" : "text-muted-foreground"
              }`}
            >
              <span>{values.aria2cEnabled ? "On" : "Off"}</span>
              <span className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${values.aria2cEnabled ? "bg-primary" : "bg-muted-foreground/30"}`}>
                <span className={`inline-block h-3 w-3 rounded-full bg-white shadow transition-transform ${values.aria2cEnabled ? "translate-x-[1.125rem]" : "translate-x-1"}`} />
              </span>
            </button>
          </div>
          <label className="block min-w-0 space-y-1">
            <span className="text-xs font-semibold">aria2c connections / splits</span>
            <input
              type="number"
              min={1}
              max={16}
              step={1}
              value={values.aria2cSplits}
              onChange={(event) => updateValue("aria2cSplits", Number(event.target.value))}
              disabled={!settingsQuery.data || saveMutation.isPending || !values.aria2cEnabled}
              aria-label="aria2c connections and splits"
              data-testid="input-aria2c-splits"
              className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-50"
            />
            <span className="block text-[10px] leading-4 text-muted-foreground">
              Default 4. Values above 4 give no measured speed gain and increase 403 risk — use 1–4.
            </span>
          </label>
        </section>

        <section className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3" aria-label="YouTube proxy">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <span className="text-xs font-semibold">Use proxy for YouTube</span>
              <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">
                Route YouTube yt-dlp downloads through a proxy. Useful when a default CDN node is unreachable.
                Leave off to connect directly.
              </p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={values.youtubeProxyEnabled}
              aria-label={`Use proxy for YouTube. ${values.youtubeProxyEnabled ? "Enabled" : "Disabled"}`}
              data-testid="switch-youtube-proxy-enabled"
              onClick={() => updateValue("youtubeProxyEnabled", !values.youtubeProxyEnabled)}
              disabled={!settingsQuery.data || saveMutation.isPending}
              className={`inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 ${
                values.youtubeProxyEnabled ? "text-primary" : "text-muted-foreground"
              }`}
            >
              <span>{values.youtubeProxyEnabled ? "On" : "Off"}</span>
              <span className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${values.youtubeProxyEnabled ? "bg-primary" : "bg-muted-foreground/30"}`}>
                <span className={`inline-block h-3 w-3 rounded-full bg-white shadow transition-transform ${values.youtubeProxyEnabled ? "translate-x-[1.125rem]" : "translate-x-1"}`} />
              </span>
            </button>
          </div>
          <label className="block min-w-0 space-y-1">
            <span className="text-xs font-semibold">Proxy URL</span>
            <input
              type="text"
              value={values.youtubeProxyUrl}
              onChange={(event) => updateValue("youtubeProxyUrl", event.target.value)}
              disabled={!settingsQuery.data || saveMutation.isPending || !values.youtubeProxyEnabled}
              aria-label="YouTube proxy URL"
              data-testid="input-youtube-proxy-url"
              placeholder="socks5://127.0.0.1:40000"
              className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-50"
            />
            <span className="block text-[10px] leading-4 text-muted-foreground">
              Supports http/https/socks4/socks5 URLs. Default: <code className="font-mono">socks5://127.0.0.1:40000</code>
            </span>
            {!proxyUrlValid && (
              <span role="alert" className="block text-[10px] leading-4 text-destructive">
                Enter a valid proxy URL (http/https/socks4/socks5) or leave empty.
              </span>
            )}
          </label>
        </section>

        <section className="space-y-2 rounded-lg border border-border/60 bg-muted/20 p-3" aria-label="TTS title announcement">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <span className="text-xs font-semibold">TTS title announcement</span>
              <p className="mt-0.5 text-[10px] leading-4 text-muted-foreground">
                Announce the converted file title with a short voice intro before the audio. Adds extra
                FFmpeg processing per track, so leave off if you want the fastest conversion.
              </p>
            </div>
            <select
              aria-label="TTS title announcement mode"
              data-testid="select-tts-title-mode"
              value={values.ttsTitleMode}
              onChange={(event) => updateValue("ttsTitleMode", event.target.value as PerformanceValues["ttsTitleMode"])}
              disabled={!settingsQuery.data || saveMutation.isPending}
              className="h-10 w-full rounded-lg border border-input bg-background px-3 pr-9 text-sm text-foreground outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-50"
            >
              <option value="off">Off</option>
              <option value="per-file">Per file (announce each title)</option>
              <option value="playlist-only">Playlist only (announce playlist title)</option>
              <option value="playlist-and-files">Playlist + files (playlist title, then each file)</option>
            </select>
          </div>
          <label className="block min-w-0 space-y-1">
            <span className="text-xs font-semibold">Voice</span>
            <select
              aria-label="TTS voice"
              data-testid="select-tts-voice"
              value={values.ttsVoice}
              onChange={(event) => updateValue("ttsVoice", event.target.value as PerformanceValues["ttsVoice"])}
              disabled={!settingsQuery.data || saveMutation.isPending || values.ttsTitleMode === "off"}
              className="h-10 w-full rounded-lg border border-input bg-background px-3 pr-9 text-sm text-foreground outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-50"
            >
              <option value="auto">تلقائي (عربي / إنجليزي)</option>
              <option value="hamed">Hamed (عربي دائمًا)</option>
              <option value="andrew">Andrew (متعدد اللغات)</option>
            </select>
            <span className="block text-[10px] leading-4 text-muted-foreground">
              <strong>تلقائي:</strong> يكتشف اللغة؛ للنص المختلط (عربي/إنجليزي) يختار صوتًا متعدد اللغات لنطق أكثر اتساقًا・<strong>Hamed:</strong> عربي ثابت・<strong>Andrew:</strong> متعدد اللغات.
            </span>
          </label>
        </section>

        <section className="space-y-2" aria-label="Simple performance presets">
          <div className="flex items-center gap-2">
            <Zap className="h-3.5 w-3.5 text-primary" aria-hidden="true" />
            <span className="text-xs font-semibold">Simple performance presets</span>
          </div>
          <p className="text-[10px] leading-4 text-muted-foreground">
            Recommendations for the concurrent conversion limit and the aria2c downloader. They apply to this
            panel only and leave the playlist download concurrency setting untouched.
          </p>
          <div className="grid gap-2 sm:grid-cols-3">
            {PERFORMANCE_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => applyPreset(preset)}
                disabled={saveMutation.isPending}
                data-testid={`preset-${preset.id}`}
                className={`flex min-w-0 flex-col items-start gap-1 rounded-lg border p-2.5 text-left transition-colors hover:border-primary/50 hover:bg-primary/5 disabled:cursor-not-allowed disabled:opacity-50 ${
                  preset.recommended ? "border-primary/50 bg-primary/5" : "border-border/60 bg-card"
                }`}
              >
                <span className="flex items-center gap-1 text-[11px] font-semibold">
                  {preset.recommended && <span className="rounded bg-primary px-1 text-[9px] text-primary-foreground">REC</span>}
                  {preset.label}
                </span>
                <span className="text-[10px] leading-4 text-muted-foreground">{preset.note}</span>
              </button>
            ))}
          </div>
          <p className="text-[10px] leading-4 text-amber-600 dark:text-amber-500" role="note">
            Warning: aria2c values above 4 give no speed gain and increase 403 risk.
          </p>
        </section>

        <div className="flex flex-col gap-2 border-t border-border/60 pt-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-h-5 text-xs" aria-live="polite">
            {saveError && <span role="alert" className="text-destructive" data-testid="status-performance-settings-error-save">{saveError}</span>}
            {savedMessage && !saveMutation.isPending && (
              <span role="status" className="inline-flex items-center gap-1 text-primary" data-testid="status-performance-settings-saved">
                <Check className="h-3.5 w-3.5" aria-hidden="true" /> Performance settings saved
              </span>
            )}
          </div>
          <button
            type="submit"
            disabled={!settingsQuery.data || !hasChanges || !isValid || saveMutation.isPending}
            data-testid="button-save-performance-settings"
            className="inline-flex min-h-9 items-center justify-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {saveMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Save className="h-3.5 w-3.5" aria-hidden="true" />}
            {saveMutation.isPending ? "Saving…" : "Save performance settings"}
          </button>
        </div>
      </form>
    </div>
  );
}
