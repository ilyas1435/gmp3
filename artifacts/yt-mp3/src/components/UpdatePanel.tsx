import { useState } from "react";
import { AlertCircle, Check, Copy, Loader2, RefreshCw, Terminal } from "lucide-react";
import {
  getGetUpdateStatusQueryKey,
  useGetUpdateStatus,
  type UpdateStatus,
} from "@workspace/api-client-react";

const updateCommands = {
  app: "./gmp3 update",
  ytDlp: "./gmp3 update-yt-dlp",
} as const;

export default function UpdatePanel() {
  const updateQuery = useGetUpdateStatus({
    query: {
      queryKey: getGetUpdateStatusQueryKey(),
      enabled: false,
      retry: false,
      refetchOnWindowFocus: false,
    },
  });
  const [copied, setCopied] = useState<keyof typeof updateCommands | null>(null);
  const [copyError, setCopyError] = useState(false);
  const status = updateQuery.data;

  async function copyCommand(kind: keyof typeof updateCommands) {
    setCopied(null);
    setCopyError(false);
    try {
      await navigator.clipboard.writeText(updateCommands[kind]);
      setCopied(kind);
    } catch {
      setCopyError(true);
    }
  }

  return (
    <section
      className="mt-4 rounded-xl border border-border/70 bg-card p-4 shadow-sm sm:p-5"
      aria-labelledby="updates-title"
      data-testid="panel-updates"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Terminal className="h-4 w-4" aria-hidden="true" />
          </span>
          <div>
            <h2 id="updates-title" className="text-sm font-semibold tracking-tight">Updates</h2>
            <p className="text-xs text-muted-foreground">Check app and yt-dlp versions manually.</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void updateQuery.refetch()}
          disabled={updateQuery.isFetching}
          data-testid="button-check-updates"
          className="inline-flex min-h-9 items-center justify-center gap-2 rounded-lg border border-border px-3 py-2 text-xs font-semibold transition-colors hover:bg-muted disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {updateQuery.isFetching
            ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          {updateQuery.isFetching ? "Checking…" : "Check for updates"}
        </button>
      </div>

      {updateQuery.isError && (
        <p role="alert" className="mt-3 flex items-center gap-2 text-xs text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          {updateQuery.error instanceof Error ? updateQuery.error.message : "Update check failed. Try again."}
        </p>
      )}

      <div className="mt-4 grid gap-3 sm:grid-cols-2" aria-live="polite" data-testid="status-update-versions">
        <VersionCard
          title="Application"
          current={status?.appCurrentVersion ?? __APP_VERSION__}
          latest={status?.appLatestVersion ?? null}
          available={status?.appUpdateAvailable ?? null}
          error={status?.appError ?? null}
          updateLabel="Copy app update command"
          command={updateCommands.app}
          copied={copied === "app"}
          onCopy={() => void copyCommand("app")}
          testId="app-update"
        />
        <VersionCard
          title="yt-dlp"
          current={status?.ytDlpCurrentVersion ?? "Not checked"}
          latest={status?.ytDlpLatestVersion ?? null}
          available={status?.ytDlpUpdateAvailable ?? null}
          error={status?.ytDlpError ?? null}
          updateLabel="Copy yt-dlp update command"
          command={updateCommands.ytDlp}
          copied={copied === "ytDlp"}
          onCopy={() => void copyCommand("ytDlp")}
          testId="ytdlp-update"
        />
        {status && (
          <p className="text-[11px] leading-5 text-muted-foreground sm:col-span-2">
            Updates run in the Cloud Shell terminal, not through this page. Stop the app before updating it; the yt-dlp update can run while the app is open. Checked {new Date(status.checkedAt).toLocaleString()}.
          </p>
        )}
      </div>

      {copyError && (
        <p role="status" className="mt-3 text-xs text-muted-foreground">
          Clipboard access is unavailable. Select and copy the command shown above.
        </p>
      )}
      {copied && (
        <p role="status" className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-primary">
          <Check className="h-3.5 w-3.5" aria-hidden="true" />
          Command copied. Run it in the Cloud Shell terminal.
        </p>
      )}
      {!status && !updateQuery.isError && (
        <p className="mt-3 text-xs text-muted-foreground" role="status">
          Version checks only run when you press the button.
        </p>
      )}
    </section>
  );
}

function VersionCard({
  title,
  current,
  latest,
  available,
  error,
  updateLabel,
  command,
  copied,
  onCopy,
  testId,
}: {
  title: string;
  current: string;
  latest: string | null;
  available: boolean | null;
  error: string | null;
  updateLabel: string;
  command: string;
  copied: boolean;
  onCopy: () => void;
  testId: string;
}) {
  const result = updateResultText(available, error);

  return (
    <div className="rounded-lg border border-border/60 bg-background/70 p-3" data-testid={`card-${testId}`}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs font-semibold">{title}</p>
          <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
            Installed: {current} {latest ? `· Latest: ${latest}` : ""}
          </p>
        </div>
        <p className={`shrink-0 text-[11px] font-medium ${available ? "text-primary" : "text-muted-foreground"}`}>
          {result}
        </p>
      </div>
      <div className="mt-3 flex items-center justify-between gap-2 rounded-md bg-muted/60 px-2.5 py-2">
        <code className="min-w-0 select-all truncate font-mono text-[11px]">{command}</code>
        <button
          type="button"
          onClick={onCopy}
          aria-label={updateLabel}
          data-testid={`button-${testId}-command`}
          className="inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-2 text-[11px] font-semibold text-primary hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {copied ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Copy className="h-3.5 w-3.5" aria-hidden="true" />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
    </div>
  );
}

function updateResultText(available: UpdateStatus["appUpdateAvailable"], error: string | null) {
  if (error) return "Check unavailable";
  if (available === null) return "Not checked";
  return available ? "Update available" : "Up to date";
}
