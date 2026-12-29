import { Check, Loader2 } from "lucide-react";
import { useSaveSettings, useSettings } from "@/hooks/use-conversions";

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

const selectClass =
  "h-9 w-full rounded-lg border border-input bg-background px-2.5 text-xs text-foreground outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-50";

export function GeneralPreferencesPanel() {
  const settingsQuery = useSettings();
  const saveMutation = useSaveSettings();
  const settings = settingsQuery.data;
  const progressUpdatesMode = settings?.progressUpdatesMode ?? "low-resource";
  const previewsAndStatsEnabled = settings?.previewsAndStatsEnabled !== false;

  const update = (data: { progressUpdatesMode?: "realtime" | "low-resource"; previewsAndStatsEnabled?: boolean }) => {
    if (!settings || saveMutation.isPending) return;
    saveMutation.mutate({ data });
  };

  return (
    <section className="rounded-lg border border-border/60 bg-card p-3 space-y-3" aria-label="Progress and preview preferences">
      <div className="flex items-center justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">Progress updates</h2>
          <p className="text-[11px] text-muted-foreground">Realtime refreshes every 2s with speed; low-resource refreshes every 15s.</p>
        </div>
        <select
          aria-label="Progress updates mode"
          data-testid="select-progress-updates-mode"
          value={progressUpdatesMode}
          onChange={(event) => update({ progressUpdatesMode: event.target.value as "realtime" | "low-resource" })}
          disabled={!settings || saveMutation.isPending}
          className={`${selectClass} max-w-[190px]`}
        >
          <option value="realtime">Realtime (every 2s)</option>
          <option value="low-resource">Low resource (every 15s)</option>
        </select>
      </div>

      <div className="flex items-center justify-between gap-3 border-t border-border/50 pt-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">Previews &amp; statistics</h2>
          <p className="text-[11px] text-muted-foreground">Playlist previews and size/time stats. Turn off on weak servers.</p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={previewsAndStatsEnabled}
          aria-label={`Previews and statistics. ${previewsAndStatsEnabled ? "Enabled" : "Disabled"}`}
          data-testid="switch-previews-and-stats"
          onClick={() => update({ previewsAndStatsEnabled: !previewsAndStatsEnabled })}
          disabled={!settings || saveMutation.isPending}
          className={`inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 ${
            previewsAndStatsEnabled ? "text-primary" : "text-muted-foreground"
          }`}
        >
          <span>{saveMutation.isPending ? "Saving…" : previewsAndStatsEnabled ? "Enabled" : "Disabled"}</span>
          <span className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${previewsAndStatsEnabled ? "bg-primary" : "bg-muted-foreground/30"}`}>
            <span className={`inline-block h-3 w-3 rounded-full bg-white shadow transition-transform ${previewsAndStatsEnabled ? "translate-x-[1.125rem]" : "translate-x-1"}`} />
          </span>
        </button>
      </div>

      {saveMutation.isError && (
        <p role="alert" data-testid="status-general-preferences-error" className="text-xs text-destructive">{errorText(saveMutation.error)}</p>
      )}
      {saveMutation.isSuccess && !saveMutation.isPending && (
        <p role="status" data-testid="status-general-preferences-saved" className="inline-flex items-center gap-1 text-xs text-primary">
          <Check className="h-3.5 w-3.5" aria-hidden="true" /> Preferences saved
        </p>
      )}
      {saveMutation.isPending && (
        <p role="status" data-testid="status-general-preferences-saving" className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> Saving…
        </p>
      )}
    </section>
  );
}
