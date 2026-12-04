export interface ProcessingStats {
  startedAt: number;
  sources: Record<string, number>;
}

export function summarizeConversionStats(row: {
  processingStats?: ProcessingStats | null;
  fileSizeBytes: number | null;
  completedAt: Date | string | null;
  isPlaylist?: boolean;
  completedItems?: number[] | null;
}) {
  const stats = row.processingStats;
  const values = Object.values(stats?.sources ?? {});
  const end = row.completedAt ? new Date(row.completedAt).getTime() : null;
  return {
    sourceSizeBytes: values.length && (!row.isPlaylist || values.length >= (row.completedItems?.length ?? 0))
      ? values.reduce((sum, bytes) => sum + bytes, 0) : null,
    outputSizeBytes: row.fileSizeBytes,
    elapsedSeconds: stats && end !== null
      ? Math.max(0, (end - stats.startedAt) / 1000)
      : null,
  };
}
