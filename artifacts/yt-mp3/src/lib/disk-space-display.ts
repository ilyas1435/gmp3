export interface DiskSpaceDisplayInput {
  freeBytes?: number | null;
  totalBytes?: number | null;
  usedBytes?: number | null;
  uploadsDirBytes?: number | null;
  storageScope?: "cloud-shell-home" | "filesystem" | null;
}

export interface DiskSpaceDisplay {
  freeBytes: number | null;
  totalBytes: number | null;
  usedBytes: number | null;
  uploadsDirBytes: number | null;
  usagePercent: number | null;
  storageScope: "cloud-shell-home" | "filesystem" | null;
}

function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function getDiskSpaceDisplay(
  space: DiskSpaceDisplayInput | null | undefined,
): DiskSpaceDisplay | null {
  if (!space) return null;

  const totalIsValid =
    typeof space.totalBytes === "number" &&
    Number.isFinite(space.totalBytes) &&
    space.totalBytes > 0;
  const usedIsValid = totalIsValid && isFiniteNonNegative(space.usedBytes);
  const freeIsValid =
    isFiniteNonNegative(space.freeBytes) &&
    (totalIsValid ? space.freeBytes <= space.totalBytes! : space.freeBytes > 0);

  const freeBytes = freeIsValid ? space.freeBytes! : null;
  const usedBytes = usedIsValid ? space.usedBytes! : null;
  // Keep zero: "0 B in temp files" is meaningful and proves nothing is stuck.
  const uploadsDirBytes = isFiniteNonNegative(space.uploadsDirBytes)
    ? space.uploadsDirBytes
    : null;
  const usagePercent = usedIsValid
    ? Math.min(100, Math.round((space.usedBytes! / space.totalBytes!) * 100))
    : null;

  if (freeBytes === null && usedBytes === null && uploadsDirBytes === null) {
    return null;
  }

  return {
    freeBytes,
    totalBytes: totalIsValid ? space.totalBytes! : null,
    usedBytes,
    uploadsDirBytes,
    usagePercent,
    storageScope: space.storageScope ?? null,
  };
}
