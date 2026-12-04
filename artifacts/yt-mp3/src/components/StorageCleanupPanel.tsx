import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertCircle, HardDrive, Loader2, RefreshCw, ShieldCheck, Trash2 } from "lucide-react";
import { useState } from "react";

interface CleanupCategory {
  files: number;
  bytes: number;
}

interface CleanupPreview {
  temporary: CleanupCategory;
  empty: CleanupCategory;
  cache: CleanupCategory;
  totalFiles: number;
  totalBytes: number;
  activeConversions: number;
  activeUploads: number;
  blockedByActivity: boolean;
}

interface CleanupResult extends CleanupPreview {
  removedFiles: number;
  removedBytes: number;
  failedFiles: number;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

async function responseError(response: Response): Promise<string> {
  try {
    const body = await response.json();
    return typeof body?.error === "string" ? body.error : "Storage cleanup failed.";
  } catch {
    return "Storage cleanup failed.";
  }
}

export function StorageCleanupPanel() {
  const queryClient = useQueryClient();
  const [result, setResult] = useState<CleanupResult | null>(null);
  const [actionError, setActionError] = useState("");
  const preview = useQuery({
    queryKey: ["storage-cleanup-preview"],
    queryFn: async () => {
      const response = await fetch("/api/storage-cleanup/preview");
      if (!response.ok) throw new Error(await responseError(response));
      return (await response.json()) as CleanupPreview;
    },
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  const cleanup = useMutation({
    mutationFn: async () => {
      const response = await fetch("/api/storage-cleanup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      });
      if (!response.ok) throw new Error(await responseError(response));
      return (await response.json()) as CleanupResult;
    },
    onSuccess: async (data) => {
      setResult(data);
      setActionError("");
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ["disk-space"] }),
        queryClient.invalidateQueries({ queryKey: ["conversions"] }),
        preview.refetch(),
      ]);
    },
    onError: async (error) => {
      setResult(null);
      setActionError(error instanceof Error ? error.message : "Storage cleanup failed.");
      await preview.refetch();
    },
  });

  const runCleanup = () => {
    const data = preview.data;
    if (!data || data.blockedByActivity || cleanup.isPending) return;
    const confirmed = data.totalFiles === 0 || window.confirm(
      `Remove ${data.totalFiles} temporary, empty, or cache file(s) (up to ${formatBytes(data.totalBytes)})? Completed MP3/ZIP files, history, settings, cookies, Archive.org data, yt-dlp, source files, and dependencies will be kept.`,
    );
    if (!confirmed) return;
    setResult(null);
    setActionError("");
    cleanup.mutate();
  };

  const activeCount = (preview.data?.activeConversions ?? 0) + (preview.data?.activeUploads ?? 0);

  return (
    <section
      className="col-span-2 rounded-xl border border-border/60 bg-card/70 p-2.5 sm:col-span-3 lg:col-span-6"
      aria-labelledby="storage-cleanup-title"
      data-testid="panel-storage-cleanup"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <HardDrive className="h-4 w-4" aria-hidden="true" />
          </span>
          <div className="min-w-0">
            <h3 id="storage-cleanup-title" className="text-xs font-semibold">Safe storage cleanup</h3>
            <p className="text-[10px] leading-4 text-muted-foreground">
              Temporary, empty, and app-cache files only.
            </p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void preview.refetch()}
          disabled={preview.isFetching || cleanup.isPending}
          aria-label="Refresh cleanup preview"
          data-testid="button-refresh-cleanup-preview"
          className="rounded-lg p-2 text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-50"
        >
          {preview.isFetching ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
        </button>
      </div>

      {preview.isLoading && (
        <p className="mt-2 text-[11px] text-muted-foreground" role="status" data-testid="status-cleanup-loading">
          Checking safe files…
        </p>
      )}
      {preview.isError && (
        <div className="mt-2 flex items-start gap-1.5 text-[11px] text-destructive" role="alert" data-testid="status-cleanup-preview-error">
          <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{preview.error instanceof Error ? preview.error.message : "Could not check storage."}</span>
        </div>
      )}
      {preview.data && (
        <>
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-muted-foreground" data-testid="text-cleanup-preview">
            <span>{preview.data.totalFiles} files</span>
            <span>Up to {formatBytes(preview.data.totalBytes)}</span>
            <span>Temp {preview.data.temporary.files}</span>
            <span>Empty {preview.data.empty.files}</span>
            <span>Cache {preview.data.cache.files}</span>
          </div>
          {preview.data.blockedByActivity && (
            <p className="mt-1.5 text-[10px] text-amber-600 dark:text-amber-400" role="status" data-testid="status-cleanup-active">
              Wait for {activeCount} active conversion/upload task(s); their files are protected.
            </p>
          )}
        </>
      )}
      {result && (
        <p className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-primary" role="status" data-testid="status-cleanup-result">
          <ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />
          {result.totalFiles === 0 ? "Nothing safe to remove. Completed downloads are kept." : `Removed ${result.removedFiles} file(s), freeing ${formatBytes(result.removedBytes)}`}
          {result.failedFiles > 0 ? `; ${result.failedFiles} could not be removed.` : "."}
        </p>
      )}
      {actionError && (
        <p className="mt-2 text-[11px] text-destructive" role="alert" data-testid="status-cleanup-error">{actionError}</p>
      )}
      <button
        type="button"
        onClick={runCleanup}
        disabled={!preview.data || preview.data.blockedByActivity || cleanup.isPending || preview.isError}
        data-testid="button-safe-storage-cleanup"
        className="mt-2 inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-border/70 px-2.5 py-1.5 text-[11px] font-semibold text-foreground transition-colors hover:bg-muted disabled:cursor-not-allowed disabled:opacity-50"
      >
        {cleanup.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Trash2 className="h-3.5 w-3.5" />}
        {cleanup.isPending ? "Cleaning…" : "Clean safe files"}
      </button>
    </section>
  );
}
