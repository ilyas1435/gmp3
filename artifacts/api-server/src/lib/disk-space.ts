export const CLOUD_SHELL_HOME_CAPACITY_BYTES = 5 * 1024 * 1024 * 1024;

export interface DiskSpaceMetricsInput {
  cloudShell: boolean;
  homeUsedBytes?: number | null;
  filesystemTotalBytes: number;
  filesystemUsedBytes: number;
  filesystemFreeBytes: number;
  uploadsDirBytes: number;
}

export interface DiskSpaceMetrics {
  freeBytes: number;
  totalBytes: number;
  usedBytes: number;
  uploadsDirBytes: number;
  storageScope: "cloud-shell-home" | "filesystem";
}

function isValidByteCount(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function getDiskSpaceMetrics(input: DiskSpaceMetricsInput): DiskSpaceMetrics {
  if (input.cloudShell && isValidByteCount(input.homeUsedBytes)) {
    const totalBytes = CLOUD_SHELL_HOME_CAPACITY_BYTES;
    const usedBytes = input.homeUsedBytes;
    return {
      totalBytes,
      usedBytes,
      freeBytes: Math.max(0, totalBytes - usedBytes),
      uploadsDirBytes: isValidByteCount(input.uploadsDirBytes) ? input.uploadsDirBytes : 0,
      storageScope: "cloud-shell-home",
    };
  }

  return {
    totalBytes: isValidByteCount(input.filesystemTotalBytes) ? input.filesystemTotalBytes : 0,
    usedBytes: isValidByteCount(input.filesystemUsedBytes) ? input.filesystemUsedBytes : 0,
    freeBytes: isValidByteCount(input.filesystemFreeBytes) ? input.filesystemFreeBytes : 0,
    uploadsDirBytes: isValidByteCount(input.uploadsDirBytes) ? input.uploadsDirBytes : 0,
    storageScope: "filesystem",
  };
}

/**
 * Metrics for a dedicated directory that is not the Cloud Shell home quota,
 * such as the ephemeral `/tmp` filesystem used by Google Shell Mode.
 */
export function getFilesystemDiskSpaceMetrics(
  filesystemTotalBytes: number,
  filesystemUsedBytes: number,
  filesystemFreeBytes: number,
  uploadsDirBytes: number,
): DiskSpaceMetrics {
  return getDiskSpaceMetrics({
    cloudShell: false,
    filesystemTotalBytes,
    filesystemUsedBytes,
    filesystemFreeBytes,
    uploadsDirBytes,
  });
}
