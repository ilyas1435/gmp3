import { useState } from "react";
import { getGetConversionStatsQueryKey, useGetConversionStats } from "@workspace/api-client-react";
import { BarChart3, Loader2 } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogTitle, DialogTrigger } from "@/components/ui/dialog";

function bytes(value: number | null | undefined) {
  if (value == null) return "Not recorded";
  if (value < 1024) return `${value} B`;
  return value < 1024 ** 2 ? `${(value / 1024).toFixed(1)} KB`
    : value < 1024 ** 3 ? `${(value / 1024 ** 2).toFixed(2)} MB`
      : `${(value / 1024 ** 3).toFixed(2)} GB`;
}

export function ConversionStatsDialog({ id, title }: { id: number; title: string }) {
  const [open, setOpen] = useState(false);
  const stats = useGetConversionStats(id, {
    query: { queryKey: getGetConversionStatsQueryKey(id), enabled: open, staleTime: 0, refetchOnWindowFocus: false, retry: false },
  });
  const data = stats.data;
  const seconds = data?.elapsedSeconds;
  const duration = seconds == null ? "Not recorded"
    : seconds < 60 ? `${seconds.toFixed(1)} s`
      : `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`;
  const reduction = data?.sourceSizeBytes && data.outputSizeBytes != null
    ? (1 - data.outputSizeBytes / data.sourceSizeBytes) * 100 : null;

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <button type="button" aria-label={`File statistics for ${title}`} title="Size & time"
          data-testid={`button-file-stats-${id}`}
          className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground">
          <BarChart3 className="h-3.5 w-3.5" />
        </button>
      </DialogTrigger>
      <DialogContent disableAnimation className="min-w-0 w-[calc(100%_-_2rem)] max-w-xs overflow-hidden rounded-xl p-4">
        <DialogTitle className="pr-5 text-sm">Size & time</DialogTitle>
        <DialogDescription className="min-w-0 max-w-full truncate text-xs" title={title}>{title}</DialogDescription>
        {stats.isLoading ? <Loader2 aria-label="Loading statistics" className="h-4 w-4 animate-spin" />
          : stats.isError ? <div role="alert" className="text-xs">
            Could not load statistics. <button className="underline" onClick={() => void stats.refetch()}>Try again</button>
          </div> : (
            <dl className="space-y-2 text-xs">
              {[["Downloaded source", bytes(data?.sourceSizeBytes)], ["Final MP3 / ZIP", bytes(data?.outputSizeBytes)], ["Total elapsed", duration]].map(([label, value]) => (
                <div key={label} className="flex justify-between gap-3"><dt className="text-muted-foreground">{label}</dt><dd className="text-right tabular-nums">{value}</dd></div>
              ))}
              {reduction != null && <div className="border-t pt-2 text-muted-foreground">
                {reduction >= 0 ? `${reduction.toFixed(1)}% smaller` : `${(-reduction).toFixed(1)}% larger`}
              </div>}
            </dl>
          )}
        {data?.firstAudioSample && (
          <div className="min-w-0 max-w-full overflow-hidden border-t pt-2 text-xs" data-testid="text-first-audio-sample">
            <div className="font-semibold">First audio sample</div>
            <div className="block min-w-0 max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-muted-foreground" title={data.firstAudioSample.fileName}>{data.firstAudioSample.fileName}</div>
            <div className="mt-1 flex flex-wrap gap-x-2 text-muted-foreground">
              <span>{bytes(data.firstAudioSample.sourceSizeBytes)}</span>
              {data.firstAudioSample.formatId && <span>Format {data.firstAudioSample.formatId}</span>}
              {data.firstAudioSample.codec && <span>{data.firstAudioSample.codec}</span>}
              {data.firstAudioSample.bitrateKbps != null && <span>{data.firstAudioSample.bitrateKbps} kbps</span>}
              {data.firstAudioSample.sampleRateHz != null && <span>{data.firstAudioSample.sampleRateHz} Hz</span>}
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
