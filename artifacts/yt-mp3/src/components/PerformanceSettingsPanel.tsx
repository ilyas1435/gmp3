import { useEffect, useRef, useState } from "react";
import type { SettingsUpdate } from "@workspace/api-client-react";
import { Check, Loader2, Save } from "lucide-react";
import { useSaveSettings, useSettings } from "@/hooks/use-conversions";

type PerformanceValues = {
  ffmpegCompressionLevel: number;
  ffmpegConcurrency: number;
  ffmpegLowCpuMode: boolean;
  ttsTitleMode: "off" | "per-file" | "playlist-only" | "playlist-and-files";
  ttsVoice: "auto" | "hamed" | "andrew";
};
type SettingsSnapshot = NonNullable<ReturnType<typeof useSettings>["data"]>;

const DEFAULT_VALUES: PerformanceValues = {
  ffmpegCompressionLevel: 9,
  ffmpegConcurrency: 2,
  ffmpegLowCpuMode: true,
  ttsTitleMode: "off",
  ttsVoice: "auto",
};

function getPerformanceValues(settings: SettingsSnapshot): PerformanceValues {
  return {
    ffmpegCompressionLevel: settings.ffmpegCompressionLevel ?? DEFAULT_VALUES.ffmpegCompressionLevel,
    ffmpegConcurrency: settings.ffmpegConcurrency ?? DEFAULT_VALUES.ffmpegConcurrency,
    ffmpegLowCpuMode: settings.ffmpegLowCpuMode ?? DEFAULT_VALUES.ffmpegLowCpuMode,
    ttsTitleMode: settings.ttsTitleMode ?? DEFAULT_VALUES.ttsTitleMode,
    ttsVoice: settings.ttsVoice ?? DEFAULT_VALUES.ttsVoice,
  };
}

function sameValues(left: PerformanceValues, right: PerformanceValues) {
  return left.ffmpegCompressionLevel === right.ffmpegCompressionLevel
    && left.ffmpegConcurrency === right.ffmpegConcurrency
    && left.ffmpegLowCpuMode === right.ffmpegLowCpuMode
    && left.ttsTitleMode === right.ttsTitleMode
    && left.ttsVoice === right.ttsVoice;
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

const selectClass =
  "h-10 w-full appearance-none rounded-lg border border-input bg-background px-3 text-sm text-foreground outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-50";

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
    // Keep TTS fields in sync with home-page edits unless edited locally here.
    const hasLocalTtsEdit = !!savedValues
      && (values.ttsTitleMode !== savedValues.ttsTitleMode || values.ttsVoice !== savedValues.ttsVoice);
    if (!hasLocalTtsEdit && (next.ttsTitleMode !== values.ttsTitleMode || next.ttsVoice !== values.ttsVoice)) {
      setValues((current) => ({ ...current, ttsTitleMode: next.ttsTitleMode, ttsVoice: next.ttsVoice }));
      setSavedValues((prev) => prev ? { ...prev, ttsTitleMode: next.ttsTitleMode, ttsVoice: next.ttsVoice } : prev);
    }
    if (!initialized.current) {
      initialized.current = true;
      setValues(next);
      setSavedValues(next);
    }
  }, [settingsQuery.data]);

  const hasChanges = !!savedValues && !sameValues(values, savedValues);
  const isValid = Number.isInteger(values.ffmpegCompressionLevel) && values.ffmpegCompressionLevel >= 0 && values.ffmpegCompressionLevel <= 9
    && Number.isInteger(values.ffmpegConcurrency) && values.ffmpegConcurrency >= 1 && values.ffmpegConcurrency <= 16
    && (values.ttsTitleMode === "off" || values.ttsTitleMode === "per-file" || values.ttsTitleMode === "playlist-only" || values.ttsTitleMode === "playlist-and-files")
    && (values.ttsVoice === "auto" || values.ttsVoice === "hamed" || values.ttsVoice === "andrew");

  const updateValue = <K extends keyof PerformanceValues>(key: K, value: PerformanceValues[K]) => {
    setValues((current) => ({ ...current, [key]: value }));
    setSavedMessage(false);
    setSaveError("");
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!settingsQuery.data || !isValid || !hasChanges || saveMutation.isPending) return;
    const submitted: Record<string, unknown> = { ...values };
    // Only send TTS fields when edited here so stale state cannot overwrite home-page saves.
    if (savedValues) {
      if (values.ttsTitleMode === savedValues.ttsTitleMode) delete submitted.ttsTitleMode;
      if (values.ttsVoice === savedValues.ttsVoice) delete submitted.ttsVoice;
    }
    setSaveError("");
    setSavedMessage(false);
    saveMutation.mutate(
      { data: submitted as unknown as SettingsUpdate & { ttsTitleMode: PerformanceValues["ttsTitleMode"] } },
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

  const compressionLabel = values.ffmpegCompressionLevel === 9 ? "fastest" : values.ffmpegCompressionLevel === 0 ? "slowest / best quality" : `level ${values.ffmpegCompressionLevel}`;

  return (
    <div className="space-y-3" data-testid="panel-settings-performance">
      <section className="space-y-1">
        <h2 className="text-base font-bold tracking-tight">Conversion</h2>
        <p className="text-[11px] leading-4 text-muted-foreground">MP3 encoding speed/CPU use and title narration (TTS).</p>
      </section>

      <form onSubmit={handleSubmit} className="space-y-3" data-testid="form-performance-settings">
        <section className="rounded-lg border border-border/60 bg-card p-3 space-y-3" aria-label="FFmpeg settings">
          <div>
            <h3 className="text-sm font-semibold">FFmpeg MP3 conversion</h3>
            <p className="text-[11px] text-muted-foreground">libmp3lame is single-threaded; concurrency runs separate conversions.</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-xs font-semibold">Compression level</span>
              <select
                aria-label="FFmpeg compression level"
                data-testid="select-ffmpeg-compression-level"
                value={values.ffmpegCompressionLevel}
                onChange={(event) => updateValue("ffmpegCompressionLevel", Number(event.target.value))}
                disabled={!settingsQuery.data || saveMutation.isPending}
                className={selectClass}
              >
                {Array.from({ length: 10 }, (_, level) => (
                  <option key={level} value={level}>
                    {level} — {level === 9 ? "fastest" : level === 0 ? "slowest / best quality" : `level ${level}`}
                  </option>
                ))}
              </select>
              <span className="block text-[10px] leading-4 text-muted-foreground">0 = slowest / best quality, 9 = fastest.</span>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-semibold">Concurrent conversions</span>
              <select
                aria-label="FFmpeg concurrency"
                data-testid="select-ffmpeg-concurrency"
                value={values.ffmpegConcurrency}
                onChange={(event) => updateValue("ffmpegConcurrency", Number(event.target.value))}
                disabled={!settingsQuery.data || saveMutation.isPending}
                className={selectClass}
              >
                {Array.from({ length: 16 }, (_, i) => i + 1).map((count) => (
                  <option key={count} value={count}>{count} at a time</option>
                ))}
              </select>
              <span className="block text-[10px] leading-4 text-muted-foreground">Current: {compressionLabel}.</span>
            </label>
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-border/50 pt-3">
            <div>
              <h3 className="text-sm font-semibold">Low-CPU mode</h3>
              <p className="text-[11px] text-muted-foreground">Fewer FFmpeg status logs for weak hosts.</p>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={values.ffmpegLowCpuMode}
              aria-label={`Low-CPU FFmpeg mode. ${values.ffmpegLowCpuMode ? "Enabled" : "Disabled"}`}
              data-testid="switch-ffmpeg-low-cpu-mode"
              onClick={() => updateValue("ffmpegLowCpuMode", !values.ffmpegLowCpuMode)}
              disabled={!settingsQuery.data || saveMutation.isPending}
              className={`inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 ${values.ffmpegLowCpuMode ? "text-primary" : "text-muted-foreground"}`}
            >
              <span>{values.ffmpegLowCpuMode ? "Enabled" : "Disabled"}</span>
              <span className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${values.ffmpegLowCpuMode ? "bg-primary" : "bg-muted-foreground/30"}`}>
                <span className={`inline-block h-3 w-3 rounded-full bg-white shadow transition-transform ${values.ffmpegLowCpuMode ? "translate-x-[1.125rem]" : "translate-x-1"}`} />
              </span>
            </button>
          </div>
        </section>

        <section className="rounded-lg border border-border/60 bg-card p-3 space-y-3" aria-label="TTS title settings">
          <div>
            <h3 className="text-sm font-semibold">Title narration (TTS)</h3>
            <p className="text-[11px] text-muted-foreground">Speak titles before or between tracks.</p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="block space-y-1">
              <span className="text-xs font-semibold">Mode</span>
              <select
                aria-label="TTS title mode"
                data-testid="select-tts-title-mode"
                value={values.ttsTitleMode}
                onChange={(event) => updateValue("ttsTitleMode", event.target.value as PerformanceValues["ttsTitleMode"])}
                disabled={!settingsQuery.data || saveMutation.isPending}
                className={selectClass}
              >
                <option value="off">Off</option>
                <option value="per-file">Per file</option>
                <option value="playlist-only">Playlist only</option>
                <option value="playlist-and-files">Playlist + files</option>
              </select>
            </label>
            <label className="block space-y-1">
              <span className="text-xs font-semibold">Voice</span>
              <select
                aria-label="TTS voice"
                data-testid="select-tts-voice"
                value={values.ttsVoice}
                onChange={(event) => updateValue("ttsVoice", event.target.value as PerformanceValues["ttsVoice"])}
                disabled={!settingsQuery.data || saveMutation.isPending || values.ttsTitleMode === "off"}
                className={selectClass}
              >
                <option value="auto">تلقائي (عربي / إنجليزي)</option>
                <option value="hamed">Hamed (عربي دائمًا)</option>
                <option value="andrew">Andrew (متعدد اللغات)</option>
              </select>
            </label>
          </div>
        </section>

        <div className="flex flex-col gap-2 border-t border-border/60 pt-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-h-5 text-xs" aria-live="polite">
            {saveError && <span role="alert" className="text-destructive" data-testid="status-performance-settings-error-save">{saveError}</span>}
            {savedMessage && !saveMutation.isPending && (
              <span role="status" className="inline-flex items-center gap-1 text-primary" data-testid="status-performance-settings-saved">
                <Check className="h-3.5 w-3.5" aria-hidden="true" /> Conversion settings saved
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
            {saveMutation.isPending ? "Saving…" : "Save conversion settings"}
          </button>
        </div>
      </form>
    </div>
  );
}
