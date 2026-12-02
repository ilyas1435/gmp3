export interface PlaylistRetryParentState {
  completedItems: number[] | null;
  failedItems: Array<{ index: number; url: string; title: string; error: string }>;
}

export interface PlaylistRetryChildState {
  status: string;
  retryOfItemIndex: number | null;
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
  return `${operationId}_${String(zeroBasedIndex + 1).padStart(3, "0")}_${sanitizedTitle}.mp3`;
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
