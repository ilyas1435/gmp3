export interface PlaylistRetryParentState {
  completedItems: number[] | null;
  failedItems: Array<{ index: number; url: string; title: string; error: string }>;
}

export interface PlaylistRetryChildState {
  status: string;
  retryOfItemIndex: number | null;
}

// Local copy of the byte-aware truncation in ./filename.ts (kept in sync
// manually): this module is imported directly by tests under
// --experimental-strip-types, which cannot resolve extensionless imports.
const utf8Encoder = new TextEncoder();

function truncateTitleToBytes(value: string, maxBytes: number): string {
  let bytes = 0;
  let units = 0;
  for (const ch of value) {
    const size = utf8Encoder.encode(ch).length;
    if (bytes + size > maxBytes) break;
    bytes += size;
    units += ch.length;
  }
  return value.slice(0, units);
}

export function playlistTrackFilename(
  operationId: number,
  zeroBasedIndex: number,
  sanitizedTitle: string,
): string {
  if (!Number.isInteger(operationId) || operationId < 1) {
    throw new Error("Playlist operation ID must be a positive integer");
  }
  if (!Number.isInteger(zeroBasedIndex) || zeroBasedIndex < 0) {
    throw new Error("Playlist item index must be a non-negative integer");
  }
  const prefix = `${operationId}_${String(zeroBasedIndex + 1).padStart(3, "0")}_`;
  // Keep the whole component within the 255-byte filesystem limit,
  // reserving room for ".mp3" plus ffmpeg's ".part.mp3" intermediate.
  const titleBudget = Math.max(0, 255 - utf8Encoder.encode(prefix).length - ".part.mp3".length);
  return `${prefix}${truncateTitleToBytes(sanitizedTitle, titleBudget)}.mp3`;
}

export function reconcilePlaylistRetryState(
  parent: PlaylistRetryParentState,
  child: PlaylistRetryChildState,
): Pick<PlaylistRetryParentState, "completedItems" | "failedItems"> | null {
  const index = child.retryOfItemIndex;
  if (child.status !== "done" || index === null || !Number.isInteger(index) || index < 0) {
    return null;
  }

  const completedItems = new Set(parent.completedItems ?? []);
  const wasCompleted = completedItems.has(index);
  completedItems.add(index);
  const failedItems = parent.failedItems.filter((item) => item.index !== index);
  if (wasCompleted && failedItems.length === parent.failedItems.length) return null;

  return {
    completedItems: [...completedItems].sort((a, b) => a - b),
    failedItems,
  };
}
