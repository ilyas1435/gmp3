import { useState } from "react";
import { AlertCircle, Check, Copy, Loader2, RefreshCw, Terminal } from "lucide-react";
import {
  getGetUpdateStatusQueryKey,
  useGetUpdateStatus,
  type UpdateStatus,
} from "@workspace/api-client-react";

const updateCommands = {
  app: "gmp3 update",
  ytDlp: "gmp3 update-yt-dlp",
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
      className="min-w-0 w-full rounded-lg border border-border/70 bg-card p-2.5 shadow-sm sm:p-3"
      aria-labelledby="updates-title"
      data-testid="panel-updates"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
            <Terminal className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
          <div>
            <h2 id="updates-title" className="text-xs font-semibold tracking-tight">Updates</h2>
            <p className="text-[10px] text-muted-foreground">Check app and yt-dlp versions manually.</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void updateQuery.refetch()}
          disabled={updateQuery.isFetching}
          data-testid="button-check-updates"
          className="inline-flex min-h-8 shrink-0 items-center justify-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-[11px] font-semibold transition-colors hover:bg-muted disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {updateQuery.isFetching
            ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            : <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />}
          {updateQuery.isFetching ? "Checking…" : "Check for updates"}
        </button>
      </div>

      {updateQuery.isError && (
        <p role="alert" className="mt-2 flex min-w-0 items-start gap-1.5 text-[11px] text-destructive">
          <AlertCircle className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words [overflow-wrap:anywhere]">
            {updateQuery.error instanceof Error ? updateQuery.error.message : "Update check failed. Try again."}
          </span>
        </p>
      )}

      <div className="mt-2 grid min-w-0 gap-1.5 sm:grid-cols-2" aria-live="polite" data-testid="status-update-versions">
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
          <p className="min-w-0 break-words text-[10px] leading-4 text-muted-foreground [overflow-wrap:anywhere] sm:col-span-2">
            Updates run in the Cloud Shell terminal, not through this page. Stop the app before updating it; the yt-dlp update can run while the app is open. Checked {new Date(status.checkedAt).toLocaleString()}.
          </p>
        )}
      </div>

      {copyError && (
        <p role="status" className="mt-2 text-[11px] text-muted-foreground">
          Clipboard access is unavailable. Select and copy the command shown above.
        </p>
      )}
      {copied && (
        <p role="status" className="mt-2 inline-flex items-center gap-1.5 text-[11px] font-medium text-primary">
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
    <div className="min-w-0 rounded-md border border-border/60 bg-background/70 p-1.5" data-testid={`card-${testId}`}>
      <div className="min-w-0">
        <p className="text-[11px] font-semibold">{title}</p>
        <div className="mt-0.5 grid min-w-0 gap-0.5 font-mono text-[10px] leading-4 text-muted-foreground">
          <p className="break-words [overflow-wrap:anywhere]">Installed: {current}</p>
          {latest && <p className="break-words [overflow-wrap:anywhere]">Latest: {latest}</p>}
        </div>
        <p className={`mt-0.5 break-words text-[10px] font-medium [overflow-wrap:anywhere] ${available ? "text-primary" : "text-muted-foreground"}`}>
          {result}
        </p>
      </div>
      <div className="mt-1.5 flex min-w-0 items-center justify-between gap-1.5 rounded-md bg-muted/60 px-2 py-1.5">
        <code className="min-w-0 select-all truncate font-mono text-[10px]">{command}</code>
        <button
          type="button"
          onClick={onCopy}
          aria-label={updateLabel}
          data-testid={`button-${testId}-command`}
          className="inline-flex min-h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-[10px] font-semibold text-primary hover:bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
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
