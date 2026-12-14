// Filesystems cap a single filename component at 255 BYTES (NAME_MAX),
// not characters. Arabic text costs 2 bytes per character, CJK 3, and
// emoji 4, so a 180-character cap happily produced 280+ byte names that
// ffmpeg rejected with "Error opening output files: File name too long"
// (exit code 220). Truncate by UTF-8 bytes instead — never splitting a
// multi-byte character — leaving headroom for the `${jobId}_` prefix and
// the `.part.mp3` suffix ffmpeg writes to during conversion.
export const MAX_SANITIZED_FILENAME_BYTES = 180;

const utf8Encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).length;
}

export function truncateToFilenameBytes(
  value: string,
  maxBytes: number = MAX_SANITIZED_FILENAME_BYTES,
): string {
  if (maxBytes <= 0) return "";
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

export function sanitizeFilename(name: string): string {
  return truncateToFilenameBytes(
    name
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "")
      .replace(/\s+/g, "_"),
  ).trim() || "audio";
}

export function sanitizeDownloadFilename(name: string): string {
  return truncateToFilenameBytes(
    name
      .replace(/[<>:"/\\|?*\x00-\x1f]/g, "")
      .replace(/\s+/g, " "),
  ).trim() || "audio";
}
