let cleanupRunning = false;

export function isStorageCleanupRunning(): boolean {
  return cleanupRunning;
}

export function tryStartStorageCleanup(): boolean {
  if (cleanupRunning) return false;
  cleanupRunning = true;
  return true;
}

export function finishStorageCleanup(): void {
  cleanupRunning = false;
}
