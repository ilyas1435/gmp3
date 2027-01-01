interface SizedMember {
  fileSizeBytes?: number | null;
}

export function getGroupTotalSizeLabel(members: readonly SizedMember[]): string | null {
  let totalBytes = 0;
  let hasKnownSize = false;
  for (const member of members) {
    const size = member.fileSizeBytes;
    if (typeof size === "number" && Number.isFinite(size) && size >= 0) {
      totalBytes += size;
      hasKnownSize = true;
    }
  }
  if (!hasKnownSize) return null;
  if (totalBytes === 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  const unitIndex = Math.min(Math.floor(Math.log(totalBytes) / Math.log(1024)), units.length - 1);
  const value = parseFloat((totalBytes / Math.pow(1024, unitIndex)).toFixed(2));
  return `${value} ${units[unitIndex]}`;
}
