export interface SourceSample {
  fileName: string;
  sourceSizeBytes: number;
  formatId?: string;
  codec?: string;
  bitrateKbps?: number;
  sampleRateHz?: number;
}

export interface ProcessingStats {
  startedAt: number;
  sources: Record<string, number>;
  firstAudioSample?: SourceSample | null;
}

export function parseSourceFormatLine(line: string): Omit<SourceSample, "fileName" | "sourceSizeBytes"> | null {
  const match = line.match(/^FORMAT_SAMPLE:([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)$/);
  if (!match) return null;
  const numberOrUndefined = (value: string) => {
    const parsed = Number(value);
    return value && value !== "NA" && Number.isFinite(parsed) ? parsed : undefined;
  };
  return {
    ...(match[1] && match[1] !== "NA" ? { formatId: match[1] } : {}),
    ...(match[2] && match[2] !== "NA" ? { codec: match[2] } : {}),
    ...(numberOrUndefined(match[3]) !== undefined ? { bitrateKbps: numberOrUndefined(match[3]) } : {}),
    ...(numberOrUndefined(match[4]) !== undefined ? { sampleRateHz: numberOrUndefined(match[4]) } : {}),
  };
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
    firstAudioSample: stats?.firstAudioSample ?? null,
  };
}
