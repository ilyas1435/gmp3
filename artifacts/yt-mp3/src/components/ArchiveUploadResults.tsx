import type { ArchiveJobStatus } from "@/hooks/use-conversions";
import { ExternalLink, X } from "lucide-react";

function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return "";
  if (bytesPerSecond < 1024) return `${Math.round(bytesPerSecond)} B/s`;
  if (bytesPerSecond < 1024 * 1024) return `${(bytesPerSecond / 1024).toFixed(1)} KB/s`;
  return `${(bytesPerSecond / (1024 * 1024)).toFixed(2)} MB/s`;
}

export function ArchiveUploadResults({ job, onDismiss }: {
  job?: ArchiveJobStatus | null;
  onDismiss: () => void;
}) {
  if (!job) return null;
  return (
    <section aria-label="Archive.org upload results" className="my-3 min-w-0 rounded-xl border border-border/60 bg-card p-3 text-xs">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-semibold">Archive.org · {job.completed}/{job.total} uploaded</h2>
          <a href={job.iaPageUrl} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-primary hover:underline">
            Open item <ExternalLink className="h-3 w-3" />
          </a>
        </div>
        {job.status !== "uploading" && (
          <button type="button" aria-label="Dismiss upload results" onClick={onDismiss} className="rounded p-1 hover:bg-muted">
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
      {job.status === "uploading" && (
        <p role="status" className="mt-2 break-words text-muted-foreground">
          {job.activity ?? "Connecting to Archive.org"}
          {job.currentFileNumber != null && ` · File ${job.currentFileNumber}/${job.total} · ${job.currentFilePercent ?? 0}%`}
          {job.uploadSpeedBps != null && job.uploadSpeedBps > 0 && ` · ${formatSpeed(job.uploadSpeedBps)}`}
        </p>
      )}
      {job.error && <p className="mt-2 break-words text-destructive">{job.error}</p>}
      <ul className="mt-2 max-h-48 space-y-1 overflow-y-auto" aria-label="Uploaded files">
        {job.results.map((result, index) => (
          <li key={`${result.id}-${result.trackIndex ?? index}`} className="flex min-w-0 items-start gap-2 border-t border-border/40 pt-1">
            {result.trackIndex != null && <span className="shrink-0 tabular-nums text-muted-foreground">{String(result.trackIndex).padStart(3, "0")}</span>}
            <div className="min-w-0 flex-1">
              {result.url
                ? <a dir="auto" href={result.url} target="_blank" rel="noopener noreferrer" className="block break-words text-primary hover:underline">{result.title}</a>
                : <span dir="auto" className="block break-words">{result.title}</span>}
              {result.error && <span className="block break-words text-[11px] text-destructive">{result.error}</span>}
            </div>
            <span className={result.error ? "shrink-0 text-destructive" : "shrink-0 text-emerald-500"}>{result.error ? "Failed" : "Uploaded"}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
