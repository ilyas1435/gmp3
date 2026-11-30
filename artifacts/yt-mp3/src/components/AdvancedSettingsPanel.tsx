import { useEffect, useRef, useState } from "react";
import type { SettingsUpdate } from "@workspace/api-client-react";
import { Check, ChevronDown, Loader2, Save, Settings2 } from "lucide-react";
import { useSaveSettings, useSettings } from "@/hooks/use-conversions";
import { StorageCleanupPanel } from "@/components/StorageCleanupPanel";

const DOWNLOAD_SERVERS = [
  { value: "best", label: "Automatic" },
  { value: "android_testsuite", label: "Android test" },
  { value: "ios", label: "iPhone / iPad" },
  { value: "android", label: "Android" },
  { value: "mweb", label: "Mobile web" },
  { value: "tv", label: "TV" },
  { value: "direct", label: "Direct" },
] as const;

type AdvancedSettingsValues = {
  downloadServer: NonNullable<SettingsUpdate["downloadServer"]>;
  playlistDownloadMode: NonNullable<SettingsUpdate["playlistDownloadMode"]>;
  playlistConcurrency: number;
};
type SettingsSnapshot = NonNullable<ReturnType<typeof useSettings>["data"]>;

const DEFAULT_VALUES: AdvancedSettingsValues = {
  downloadServer: "best",
  playlistDownloadMode: "all",
  playlistConcurrency: 2,
};

function getAdvancedValues(settings: SettingsSnapshot): AdvancedSettingsValues {
  return {
    downloadServer: (settings.downloadServer ?? "best") as AdvancedSettingsValues["downloadServer"],
    playlistDownloadMode: settings.playlistDownloadMode ?? "all",
    playlistConcurrency: settings.playlistConcurrency ?? 2,
  };
}

function sameValues(left: AdvancedSettingsValues, right: AdvancedSettingsValues) {
  return left.downloadServer === right.downloadServer
    && left.playlistDownloadMode === right.playlistDownloadMode
    && left.playlistConcurrency === right.playlistConcurrency;
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

const selectClass =
  "h-10 w-full appearance-none rounded-lg border border-input bg-background px-3 pr-9 text-sm text-foreground outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-50";

export function AdvancedSettingsPanel() {
  const settingsQuery = useSettings();
  const saveMutation = useSaveSettings();
  const initialized = useRef(false);
  const [values, setValues] = useState<AdvancedSettingsValues>(DEFAULT_VALUES);
  const [savedValues, setSavedValues] = useState<AdvancedSettingsValues | null>(null);
  const [savedMessage, setSavedMessage] = useState(false);
  const [saveError, setSaveError] = useState("");

  useEffect(() => {
    if (!settingsQuery.data || initialized.current) return;
    const next = getAdvancedValues(settingsQuery.data);
    initialized.current = true;
    setValues(next);
    setSavedValues(next);
  }, [settingsQuery.data]);

  const hasChanges = !!savedValues && !sameValues(values, savedValues);
  const validConcurrency = Number.isInteger(values.playlistConcurrency)
    && values.playlistConcurrency >= 1
    && values.playlistConcurrency <= 4;

  const updateValue = <K extends keyof AdvancedSettingsValues>(
    key: K,
    value: AdvancedSettingsValues[K],
  ) => {
    setValues((current) => ({ ...current, [key]: value }));
    setSavedMessage(false);
    setSaveError("");
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!settingsQuery.data || !validConcurrency || !hasChanges || saveMutation.isPending) return;
    const submitted = { ...values };
    setSaveError("");
    setSavedMessage(false);
    saveMutation.mutate(
      { data: submitted },
      {
        onSuccess: (settings) => {
          const next = getAdvancedValues(settings);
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
    <div className="space-y-3" data-testid="panel-settings-advanced">
      <section className="space-y-1">
        <div className="mb-1 flex items-center gap-2 text-[10px] font-semibold uppercase tracking-[0.14em] text-primary">
          <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
          <span>Advanced</span>
        </div>
        <h2 className="text-lg font-bold tracking-tight">Playlist and YouTube settings</h2>
        <p className="text-xs leading-4 text-muted-foreground">
          Choose how playlists are handled and which YouTube download mode to use.
        </p>
      </section>

      {settingsQuery.isLoading && !settingsQuery.data && (
        <p className="rounded-xl border border-border/60 bg-card p-3 text-xs text-muted-foreground" role="status" data-testid="status-advanced-settings-loading">
          Loading advanced settings…
        </p>
      )}
      {settingsQuery.isError && !settingsQuery.data && (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-3 text-xs" role="alert" data-testid="status-advanced-settings-error">
          <span>{errorText(settingsQuery.error)}</span>
          <button type="button" onClick={() => void settingsQuery.refetch()} className="font-semibold underline">
            Try again
          </button>
        </div>
      )}

      <form onSubmit={handleSubmit} className="space-y-3" data-testid="form-advanced-settings">
        <div className="grid gap-2 sm:grid-cols-2">
          <label className="block min-w-0 space-y-1.5">
            <span className="text-xs font-semibold">Playlist download</span>
            <span className="relative block">
              <select
                aria-label="Playlist download mode"
                data-testid="select-playlist-download-mode"
                value={values.playlistDownloadMode}
                onChange={(event) => updateValue("playlistDownloadMode", event.target.value as AdvancedSettingsValues["playlistDownloadMode"])}
                disabled={!settingsQuery.data || saveMutation.isPending}
                className={selectClass}
              >
                <option value="all">Download entire playlist automatically</option>
                <option value="select">Review and select tracks</option>
              </select>
              <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            </span>
          </label>

          <label className="block min-w-0 space-y-1.5">
            <span className="text-xs font-semibold">Parallel playlists</span>
            <span className="relative block">
              <select
                aria-label="Parallel playlists"
                data-testid="select-playlist-concurrency"
                value={values.playlistConcurrency}
                onChange={(event) => updateValue("playlistConcurrency", Number(event.target.value))}
                disabled={!settingsQuery.data || saveMutation.isPending}
                className={selectClass}
              >
                {[1, 2, 3, 4].map((count) => (
                  <option key={count} value={count}>{count} at a time</option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            </span>
            <span className="block text-[10px] leading-4 text-muted-foreground">
              Higher counts use more Cloud Shell CPU, network, and storage.
            </span>
          </label>

          <label className="block min-w-0 space-y-1.5 sm:col-span-2">
            <span className="text-xs font-semibold">YouTube mode</span>
            <span className="relative block">
              <select
                aria-label="Download server"
                data-testid="select-download-server"
                value={values.downloadServer}
                onChange={(event) => updateValue("downloadServer", event.target.value as AdvancedSettingsValues["downloadServer"])}
                disabled={!settingsQuery.data || saveMutation.isPending}
                className={selectClass}
              >
                {DOWNLOAD_SERVERS.map((server) => (
                  <option key={server.value} value={server.value}>{server.label}</option>
                ))}
              </select>
              <ChevronDown className="pointer-events-none absolute right-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
            </span>
          </label>
        </div>

        <div className="flex flex-col gap-2 border-t border-border/60 pt-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-h-5 text-xs" aria-live="polite">
            {saveError && <span role="alert" className="text-destructive" data-testid="status-advanced-settings-error-save">{saveError}</span>}
            {savedMessage && !saveMutation.isPending && (
              <span role="status" className="inline-flex items-center gap-1 text-primary" data-testid="status-advanced-settings-saved">
                <Check className="h-3.5 w-3.5" aria-hidden="true" /> Advanced settings saved
              </span>
            )}
          </div>
          <button
            type="submit"
            disabled={!settingsQuery.data || !hasChanges || !validConcurrency || saveMutation.isPending}
            data-testid="button-save-advanced-settings"
            className="inline-flex min-h-9 items-center justify-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {saveMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Save className="h-3.5 w-3.5" aria-hidden="true" />}
            {saveMutation.isPending ? "Saving…" : "Save advanced settings"}
          </button>
        </div>
      </form>

      <StorageCleanupPanel />
    </div>
  );
}
