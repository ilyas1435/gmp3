import { extname, isAbsolute, relative, resolve } from "node:path";

/** Audio/video file extensions that can be converted to MP3. */
export const ARCHIVE_MEDIA_EXTS = new Set([
  // Audio formats
  ".mp3", ".flac", ".wav", ".ogg", ".m4a", ".aac", ".opus", ".wma", ".aiff", ".ape", ".wv", ".dsf", ".dts",
  // Video formats (extracted to audio via ffmpeg)
  ".mp4", ".m4v", ".avi", ".mkv", ".mov", ".qt", ".webm", ".flv", ".f4v", ".wmv", ".mpg", ".mpeg", ".ts", ".vob", ".3gp", ".ogv", ".divx", ".xvid", ".rm", ".rmvb", ".asf", ".dv",
]);

export interface ArchiveOrgCompressSource {
  identifier: string;
  formats: string[];
}

export interface ArchiveOrgCompressFile {
  name: string;
  url: string;
  sizeBytes: number | null;
  md5: string | null;
}

const ARCHIVE_ORG_HOSTS = new Set(["archive.org", "www.archive.org"]);

/**
 * Parse an Archive.org `/compress/<identifier>/formats=...&file=...zip` URL.
 *
 * That endpoint builds a ZIP on the fly, and each request produces a
 * different byte layout (file order and timestamps vary), so it cannot be
 * range-downloaded. The identifier and requested formats let the caller fetch
 * the underlying static files instead.
 */
export function parseArchiveOrgCompressUrl(url: string): ArchiveOrgCompressSource | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return null;
    if (!ARCHIVE_ORG_HOSTS.has(parsed.hostname.toLowerCase())) return null;
    const match = parsed.pathname.match(/^\/compress\/([^/]+)(?:\/(.*))?$/);
    if (!match) return null;
    const identifier = decodeURIComponent(match[1] ?? "").trim();
    if (!identifier) return null;

    const params = new URLSearchParams(match[2] ?? "");
    for (const [key, value] of parsed.searchParams) params.append(key, value);
    const formats = [...new Set(
      params.getAll("formats")
        .flatMap((value) => value.split(","))
        .map((value) => value.trim())
        .filter(Boolean),
    )];
    return { identifier, formats };
  } catch {
    return null;
  }
}

/**
 * Select the media files requested by an Archive.org compress URL from the
 * item's metadata response. Returns an empty list when the metadata has no
 * usable files so the caller can fall back to the ZIP endpoint.
 */
export function selectArchiveOrgCompressFiles(
  identifier: string,
  files: unknown,
  formats: readonly string[],
): ArchiveOrgCompressFile[] {
  if (!Array.isArray(files)) return [];
  const wanted = formats.map((format) => format.trim().toLowerCase()).filter(Boolean);
  const matchesFormat = (format: string): boolean => {
    if (wanted.length === 0) return true;
    const lower = format.toLowerCase();
    return wanted.some((entry) => lower === entry || lower.endsWith(` ${entry}`) || entry.endsWith(` ${lower}`));
  };

  const seen = new Set<string>();
  const selected: ArchiveOrgCompressFile[] = [];
  for (const raw of files) {
    if (!raw || typeof raw !== "object") continue;
    const entry = raw as Record<string, unknown>;
    const name = typeof entry.name === "string" ? entry.name.trim() : "";
    if (!name || seen.has(name)) continue;
    if (!ARCHIVE_MEDIA_EXTS.has(extname(name).toLowerCase())) continue;
    const format = typeof entry.format === "string" ? entry.format : "";
    if (!matchesFormat(format)) continue;

    const size = Number(entry.size);
    const md5 = typeof entry.md5 === "string" ? entry.md5.trim().toLowerCase() : "";
    seen.add(name);
    selected.push({
      name,
      url: `https://archive.org/download/${encodeURIComponent(identifier)}/${name.split("/").map((segment) => encodeURIComponent(segment)).join("/")}`,
      sizeBytes: Number.isFinite(size) && size > 0 ? size : null,
      md5: /^[0-9a-f]{32}$/.test(md5) ? md5 : null,
    });
  }
  return selected.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
}

/**
 * Resolve a member name from Archive.org metadata into a path inside the
 * extraction directory, rejecting traversal and absolute paths.
 */
export function archiveOrgMemberTarget(extractDir: string, name: string): string | null {
  if (/^[\\/]/.test(name)) return null;
  const segments = name.split("/").filter((segment) => segment.length > 0);
  if (segments.length === 0) return null;
  if (segments.some((segment) => segment === "." || segment === ".." || segment.includes("\0"))) return null;
  const normalized = segments.map((segment) => segment.replace(/\\/g, "_"));
  const root = resolve(extractDir);
  const target = resolve(root, ...normalized);
  const rel = relative(root, target);
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  return target;
}
