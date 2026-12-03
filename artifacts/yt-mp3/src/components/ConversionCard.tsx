import { useRef, useState } from "react";
import type { Conversion } from "@workspace/api-client-react";
import { FileAudio, Download, AlertCircle, CheckCircle2, Loader2, Activity, HardDrive, Archive, ListMusic, CheckCheck, X, Ban, Trash2, Pencil, Check, RotateCw, ChevronRight, Unlink } from "lucide-react";
import { formatDistanceToNow } from "date-fns";

interface ConversionCardProps {
  conversion: Conversion;
  isDownloaded?: boolean;
  onDownload?: () => void;
  onCancel?: () => void;
  isCancelling?: boolean;
  onRetry?: () => void;
  isRetrying?: boolean;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  onDelete?: () => void;
  isDeleting?: boolean;
  onRename?: (newTitle: string) => void;
  isRenaming?: boolean;
  onRetryItem?: (index: number) => void;
  retryingItemIndex?: number;
  itemRetries?: Conversion[];
  onRemoveFromGroup?: () => void;
  isRemovingFromGroup?: boolean;
}

export function ConversionCard({
  conversion, isDownloaded = false, onDownload, onCancel, isCancelling = false,
  onRetry, isRetrying = false,
  onRetryItem, retryingItemIndex, itemRetries = [],
  selectable = false, selected = false, onToggleSelect, onDelete, isDeleting = false,
  onRename, isRenaming = false, onRemoveFromGroup, isRemovingFromGroup = false,
}: ConversionCardProps) {
  const isActive = ["pending", "downloading", "converting", "zipping"].includes(conversion.status);
  const isDone = conversion.status === "done";
  const isError = conversion.status === "error";
  const isCancelled = conversion.status === "cancelled";
  const isGroupArchive = conversion.youtubeUrl.startsWith("group-archive://");
  const isPartialDone = isDone
    && (conversion.itemCount ?? 0) > 0
    && Array.isArray(conversion.completedItems)
    && conversion.completedItems.length < (conversion.itemCount ?? 0);
  const canRetry = !isGroupArchive && (isError || isCancelled || isPartialDone);

  const [editing, setEditing] = useState(false);
  const [showFailures, setShowFailures] = useState(false);
  const failuresId = `failures-${conversion.id}`;
  const failedCount = conversion.failedItems?.length
    || (isPartialDone ? (conversion.itemCount ?? 0) - (conversion.completedItems?.length ?? 0) : 0);
  const hasMissingPlaylistZipItems = conversion.isPlaylist
    && !conversion.youtubeUrl.startsWith("group-archive://")
    && isDone
    && failedCount > 0;
  const playlistTotalCount = conversion.itemCount ?? 0;
  const playlistCompletedCount = Math.min(
    playlistTotalCount,
    Math.max(0, conversion.completedItems?.length ?? playlistTotalCount - failedCount),
  );
  const hasFailureDetails = !hasMissingPlaylistZipItems && (isError || failedCount > 0 || Boolean(conversion.error));
  const failureSummary = conversion.status === "done" && conversion.error
    ? "ZIP ready · cleanup warning"
    : isError
      ? (failedCount > 0 ? `Failed · ${failedCount} failed` : "Failed")
      : `${failedCount} failed`;
  const [editValue, setEditValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const displayTitle = conversion.title || conversion.youtubeUrl;
  const rawProgress = conversion.progress ?? 0;
  const displayProgress = Math.round(
    Math.min(99, Math.max(0, Number.isFinite(rawProgress) ? rawProgress : 0)),
  );
  const displayStatusLabel = (conversion.statusLabel || "Processing...").replace(
    /(\d+(?:\.\d+)?)%/g,
    (_match, value: string) => {
      const progress = Number(value);
      return Number.isFinite(progress) && progress >= 0 && progress <= 100
        ? `${Math.round(progress)}%`
        : "";
    },
  ).trim();

  const startEditing = () => {
    setEditValue(conversion.title || "");
    setEditing(true);
    setTimeout(() => inputRef.current?.select(), 0);
  };

  const commitEdit = () => {
    const trimmed = editValue.trim();
    if (trimmed && trimmed !== conversion.title && onRename) {
      onRename(trimmed);
    }
    setEditing(false);
  };

  const cancelEdit = () => setEditing(false);

  function formatBytes(bytes: number | null | undefined) {
    if (!bytes) return "--";
    const k = 1024;
    const sizes = ["B", "KB", "MB", "GB"];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + " " + sizes[i];
  }

  const bitrateLabel = conversion.bitrateType?.toUpperCase() ?? "ABR";
  const channelLabel = conversion.channels === 1 ? "Mono" : "Stereo";

  const cardClass = (isDone && isDownloaded) || isCancelled
    ? "bg-card rounded-2xl p-4 sm:p-5 border border-border/40 opacity-70"
    : "bg-card rounded-2xl p-4 sm:p-5 border border-border/60";

  const iconBg = isDone
    ? isDownloaded
      ? "bg-muted text-muted-foreground"
      : "bg-emerald-50 text-emerald-600 dark:bg-emerald-500/10 dark:text-emerald-400"
    : isError
    ? "bg-destructive/10 text-destructive"
    : isCancelled
    ? "bg-muted text-muted-foreground"
    : "bg-primary/10 text-primary";

  const titleClass = (isDone && isDownloaded) || isCancelled
    ? "text-base font-semibold text-muted-foreground"
    : "text-base font-semibold text-foreground";

  const showCheckbox = selectable && (isDone || isError || isCancelled);
  // Allow rename while active (to pre-set the output filename) or when done
  const canRename = (isDone || isActive) && !!onRename;

  return (
    <div className={cardClass} data-testid={`conversion-card-${conversion.id}`}>
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">

        <div className="flex items-start gap-4 flex-1 min-w-0">
          {showCheckbox && (
            <label className="flex items-center justify-center pt-3 cursor-pointer flex-shrink-0" title={selected ? "Deselect" : "Select"}>
              <input
                type="checkbox"
                checked={selected}
                onChange={onToggleSelect}
                data-testid={`checkbox-select-conversion-${conversion.id}`}
                className="w-5 h-5 rounded-md border-2 border-border accent-primary cursor-pointer"
              />
            </label>
          )}
          <div className={`p-2.5 rounded-xl flex-shrink-0 ${iconBg}`} aria-hidden="true">
            {isDone
              ? (isDownloaded
                  ? <CheckCheck className="w-5 h-5" />
                  : conversion.isPlaylist
                  ? <Archive className="w-5 h-5" />
                  : <CheckCircle2 className="w-5 h-5" />)
              : isError
              ? <AlertCircle className="w-5 h-5" />
              : isCancelled
              ? <Ban className="w-5 h-5" />
              : <Loader2 className="w-5 h-5 animate-spin" />}
          </div>

          <div className="flex-1 min-w-0 pt-0.5">
            <div className="flex items-center gap-2 flex-wrap">
              {editing ? (
                <div className="flex items-center gap-1.5 flex-1 min-w-0">
                  <input
                    ref={inputRef}
                    data-testid={`input-rename-conversion-${conversion.id}`}
                    value={editValue}
                    onChange={(e) => setEditValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitEdit();
                      if (e.key === "Escape") cancelEdit();
                    }}
                    onBlur={commitEdit}
                    autoFocus
                    className="flex-1 min-w-0 px-2 py-0.5 text-base font-semibold rounded-md bg-background border border-primary focus:outline-none focus:ring-2 focus:ring-primary/30 text-foreground"
                  />
                  <button onClick={commitEdit} disabled={isRenaming} title="Save" aria-label={`Save name for ${displayTitle}`} data-testid={`button-save-name-${conversion.id}`} className="text-primary hover:text-primary/80 flex-shrink-0">
                    {isRenaming ? <Loader2 className="w-4 h-4 animate-spin" /> : <Check className="w-4 h-4" />}
                  </button>
                  <button onClick={cancelEdit} title="Cancel" aria-label={`Cancel renaming ${displayTitle}`} data-testid={`button-cancel-rename-${conversion.id}`} className="text-muted-foreground hover:text-foreground flex-shrink-0">
                    <X className="w-4 h-4" />
                  </button>
                </div>
              ) : (
                <div className="flex items-center gap-1.5 min-w-0">
                  <h3 className={`${titleClass} text-sm sm:text-base truncate`} title={displayTitle}>
                    {displayTitle}
                  </h3>
                  {canRename && !isRenaming && (
                    <button
                      onClick={startEditing}
                      title="Rename file"
                      aria-label={`Rename ${displayTitle}`}
                      data-testid={`button-rename-conversion-${conversion.id}`}
                      className="flex-shrink-0 p-0.5 rounded text-muted-foreground/60 hover:text-primary transition-colors"
                    >
                      <Pencil className="w-3.5 h-3.5" />
                    </button>
                  )}
                  {isRenaming && <Loader2 className="w-3.5 h-3.5 animate-spin text-primary flex-shrink-0" />}
                </div>
              )}

              {conversion.isPlaylist && !editing && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-primary/10 text-primary text-xs font-semibold flex-shrink-0">
                  {isGroupArchive ? <Archive className="w-3 h-3" /> : <ListMusic className="w-3 h-3" />}
                  {isGroupArchive ? "Group ZIP" : "Playlist"}{conversion.itemCount != null
                    ? hasMissingPlaylistZipItems
                      ? ` · ${playlistCompletedCount}/${conversion.itemCount}`
                      : ` · ${conversion.itemCount}`
                    : ""}
                </span>
              )}
              {isDone && isDownloaded && !editing && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-muted text-muted-foreground text-xs font-medium flex-shrink-0">
                  Downloaded
                </span>
              )}
              {isCancelled && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-muted text-muted-foreground text-xs font-medium flex-shrink-0">
                  Cancelled
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5 mt-2 text-xs sm:text-sm text-muted-foreground">
              <span className="flex items-center gap-1.5" title="Bitrate">
                <FileAudio className="w-3.5 h-3.5" />
                {conversion.bitrate} kbps ({bitrateLabel})
              </span>
              <span className="flex items-center gap-1.5" title="Sample Rate">
                {conversion.sampleRate} Hz
              </span>
              <span className="flex items-center gap-1.5" title="Channels">
                <Activity className="w-3.5 h-3.5" />
                {channelLabel}
              </span>
              {isDone && conversion.fileSizeBytes != null && (
                <span className="flex items-center gap-1.5 font-medium text-foreground/70" title="File Size">
                  <HardDrive className="w-3.5 h-3.5" />
                  {formatBytes(conversion.fileSizeBytes)}
                </span>
              )}
              <span className="text-xs text-muted-foreground/60">
                {formatDistanceToNow(new Date(conversion.createdAt), { addSuffix: true })}
              </span>
            </div>
            {hasMissingPlaylistZipItems && (
              <div className="mt-1">
                <button
                  type="button"
                  onClick={() => setShowFailures((visible) => !visible)}
                  aria-expanded={showFailures}
                  aria-controls={failuresId}
                  data-testid={`button-toggle-missing-files-${conversion.id}`}
                  className="inline-flex items-center gap-1 text-[10px] leading-4 text-muted-foreground/80 transition-colors hover:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
                >
                  <ChevronRight className={`h-3 w-3 transition-transform ${showFailures ? "rotate-90" : ""}`} aria-hidden="true" />
                  Missing files ({failedCount})
                </button>
                {showFailures && (
                  <ul
                    id={failuresId}
                    data-testid={`list-missing-files-${conversion.id}`}
                    className="mt-1 max-h-28 space-y-0.5 overflow-y-auto pl-4 text-[10px] leading-4 text-muted-foreground/80"
                  >
                    {(conversion.failedItems ?? []).length > 0
                      ? [...(conversion.failedItems ?? [])]
                        .sort((first, second) => first.index - second.index)
                        .map((item) => (
                          <li key={item.index} className="break-all">
                            {playlistMissingFilename(conversion.id, item.index, item.title)}
                          </li>
                        ))
                      : <li>Missing filenames were not recorded.</li>}
                    {(conversion.failedItems?.length ?? 0) < failedCount && (
                      <li>{failedCount - (conversion.failedItems?.length ?? 0)} more missing filename(s) were not recorded.</li>
                    )}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 flex-shrink-0 w-full sm:w-auto sm:flex-nowrap sm:justify-end">
          {isDone && (
            <a
              href={`/api/conversions/${conversion.id}/download`}
              data-testid={`link-download-conversion-${conversion.id}`}
              download
              onClick={onDownload}
              title={isDownloaded ? "Download again" : conversion.isPlaylist ? "Download ZIP" : "Download MP3"}
              className={`flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                isDownloaded
                  ? "bg-muted text-muted-foreground hover:bg-muted/80 border border-border/60"
                  : "bg-primary text-primary-foreground hover:bg-primary/90"
              }`}
            >
              <Download className="w-3.5 h-3.5" />
              {conversion.isPlaylist ? "ZIP" : "MP3"}
            </a>
          )}

          {isActive && onCancel && (
            <button
              onClick={onCancel}
              data-testid={`button-cancel-conversion-${conversion.id}`}
              disabled={isCancelling}
              title="Cancel conversion"
              className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-border/60 text-muted-foreground hover:text-destructive hover:border-destructive/40 hover:bg-destructive/5 disabled:opacity-50 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {isCancelling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <X className="w-3.5 h-3.5" />}
              Cancel
            </button>
          )}

          {canRetry && onRetry && (
            <button
              onClick={onRetry}
              data-testid={`button-retry-conversion-${conversion.id}`}
              disabled={isRetrying}
              title={isPartialDone ? "Retry unfinished items" : "Retry conversion"}
              className="flex-1 sm:flex-none inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-lg border border-border/60 text-primary hover:bg-primary/5 disabled:opacity-50 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {isRetrying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RotateCw className="w-3.5 h-3.5" />}
              Retry
            </button>
          )}

          {onRemoveFromGroup && (
            <button
              onClick={onRemoveFromGroup}
              data-testid={`button-remove-from-group-${conversion.id}`}
              disabled={isRemovingFromGroup}
              title="Remove from group. File is kept."
              aria-label="Remove from group, file kept"
              className="flex-1 sm:flex-none inline-flex items-center justify-center px-3 py-2 rounded-lg border border-border/60 text-muted-foreground hover:text-foreground hover:bg-muted/60 disabled:opacity-50 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {isRemovingFromGroup ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Unlink className="w-3.5 h-3.5" />}
            </button>
          )}

          {!isActive && onDelete && (
            <button
              onClick={onDelete}
              data-testid={`button-delete-conversion-${conversion.id}`}
              disabled={isDeleting}
              title="Delete this file"
              aria-label="Delete"
              className="flex-1 sm:flex-none inline-flex items-center justify-center px-3 py-2 rounded-lg border border-border/60 text-muted-foreground hover:text-destructive hover:border-destructive/40 hover:bg-destructive/5 disabled:opacity-50 disabled:cursor-not-allowed transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {isDeleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
            </button>
          )}
        </div>
      </div>

      {isActive && (
        <div className="mt-4">
          <div className="flex justify-between items-end mb-2">
            <span className="text-sm font-medium text-foreground">
              {displayStatusLabel}
            </span>
            <span className="text-sm font-bold text-primary tabular-nums">
              {displayProgress}%
            </span>
          </div>
          <div
            className="h-2 w-full bg-secondary rounded-full overflow-hidden"
            role="progressbar"
            aria-label={`Conversion progress for ${displayTitle}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={displayProgress}
            data-testid={`progress-conversion-${conversion.id}`}
          >
            <div
              className="h-full bg-primary transition-all duration-500 ease-out"
              style={{ width: `${Math.max(displayProgress, 1)}%` }}
            />
          </div>
        </div>
      )}

      {hasFailureDetails && (
        <div className="mt-3">
          <button
            type="button"
            onClick={() => setShowFailures(v => !v)}
            aria-expanded={showFailures}
            aria-controls={failuresId}
            data-testid={`button-toggle-failures-${conversion.id}`}
            className={`flex items-center gap-1.5 rounded-lg py-1.5 pr-2 text-sm font-semibold focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${isError ? "text-destructive" : "text-amber-700 dark:text-amber-300"}`}
          >
            <ChevronRight className={`w-4 h-4 transition-transform ${showFailures ? "rotate-90" : ""}`} aria-hidden="true" />
            <AlertCircle className="w-4 h-4" aria-hidden="true" />
            {failureSummary}
          </button>
          {showFailures && (
            <div id={failuresId} className="mt-2 space-y-2">
              {(conversion.error || isError) && (
                <pre className="max-h-40 overflow-auto whitespace-pre-wrap break-words rounded-lg bg-destructive/5 border border-destructive/20 p-3 text-xs text-destructive">
                  {conversion.error || "An unknown error occurred."}
                </pre>
              )}
              {isPartialDone && !conversion.failedItems?.length && (
                <p className="text-sm text-muted-foreground">
                  {conversion.completedItems?.length ?? 0} of {conversion.itemCount} completed. Use Retry to continue with unfinished audio.
                </p>
              )}
              {conversion.failedItems?.map((item) => {
                const retry = itemRetries.find((child) => child.retryOfItemIndex === item.index
                  && !["error", "cancelled"].includes(child.status));
                const busy = retryingItemIndex === item.index || (!!retry && retry.status !== "done");
                return (
                  <div key={item.index} className="flex items-start gap-3 rounded-lg border border-border/50 p-3">
                    <div className="min-w-0 flex-1">
                      <p className="break-words text-sm font-medium">{item.title}</p>
                      <p className="mt-1 break-words text-xs text-muted-foreground">{item.error}</p>
                    </div>
                    {retry?.status === "done" ? (
                      <a href={`/api/conversions/${retry.id}/download`} data-testid={`link-download-item-retry-${retry.id}`} className="shrink-0 rounded-lg bg-primary px-3 py-2 text-xs text-primary-foreground">
                        MP3
                      </a>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onRetryItem?.(item.index)}
                        disabled={busy || !onRetryItem}
                        aria-label={`Retry ${item.title}`}
                        data-testid={`button-retry-item-${conversion.id}-${item.index}`}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-border px-3 py-2 text-xs font-medium text-primary disabled:opacity-50"
                      >
                        {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : <RotateCw className="h-3 w-3" />}
                        {busy ? "Retrying" : "Retry"}
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function playlistMissingFilename(operationId: number, index: number, title: string): string {
  const sanitizedTitle = title
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "")
    .replace(/\s+/g, "_")
    .slice(0, 180)
    .trim() || "audio";
  return `${operationId}_${String(index + 1).padStart(3, "0")}_${sanitizedTitle}.mp3`;
}
