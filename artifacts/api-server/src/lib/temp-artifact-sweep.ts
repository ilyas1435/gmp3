import { readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

/** Incomplete download/convert artifacts that should never be kept long-term. */
const TEMP_ARTIFACT = /\.(?:part(?:\.[^.]+)*|headers|tmp|temp|ytdl|aria2)$/i;
/** Raw source media left behind when a conversion did not finish. */
const RAW_SOURCE = /^\d+_(?:raw|(?:pl|url|item|multi)\d+_raw)\..+$/i;

/**
 * Files younger than this may belong to a job that is about to resume, so they
 * are left alone. Anything older is an orphan and safe to delete.
 */
export const MIN_STALE_AGE_MS = 60 * 60 * 1000;

export interface SweepResult {
  removed: string[];
  bytes: number;
}

function conversionIdFromName(name: string): number | undefined {
  const match = name.match(/^(\d+)[_-]/);
  if (!match) return undefined;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) ? id : undefined;
}

/**
 * Removes leftover temporary artifacts (`*.part`, `*.headers`, `*_raw.*`, ...)
 * from the uploads directories so persistent storage never fills up with
 * abandoned downloads. Files belonging to jobs that are still active, or that
 * changed recently enough to be a resumable download, are kept.
 */
export function sweepTempArtifacts(
  directories: readonly string[],
  activeConversionIds: ReadonlySet<number> = new Set(),
  now: number = Date.now(),
): SweepResult {
  const removed: string[] = [];
  let bytes = 0;

  for (const directory of directories) {
    let entries;
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const name = entry.name;
      if (!TEMP_ARTIFACT.test(name) && !RAW_SOURCE.test(name)) continue;

      const conversionId = conversionIdFromName(name);
      if (conversionId !== undefined && activeConversionIds.has(conversionId)) continue;

      const path = join(directory, name);
      let size: number;
      let modifiedAt: number;
      try {
        const metadata = statSync(path);
        size = metadata.size;
        modifiedAt = metadata.mtimeMs;
      } catch {
        continue;
      }
      if (now - modifiedAt < MIN_STALE_AGE_MS) continue;

      try {
        unlinkSync(path);
      } catch {
        continue;
      }
      removed.push(path);
      bytes += size;
    }
  }

  return { removed, bytes };
}
