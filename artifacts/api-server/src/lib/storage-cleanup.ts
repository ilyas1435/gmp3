import {
  lstatSync,
  readdirSync,
  realpathSync,
  unlinkSync,
  type Dirent,
} from "node:fs";
import { basename, extname, isAbsolute, join, relative, resolve, sep } from "node:path";

const ACTIVE_CONVERSION_STATUSES = new Set(["pending", "downloading", "converting", "zipping"]);
const TEMP_FILE_SUFFIX = /\.(?:part(?:\.[^.]+)*|tmp|temp|ytdl|aria2)$/i;
const RAW_DOWNLOAD = /^\d+_(?:raw|(?:pl|url|item|multi)\d+_raw)\..+$/i;
const PROTECTED_NAMES = new Set(["app-state.json", "cookies.txt", "ia-credentials.json"]);
const PROTECTED_DIRECTORIES = new Set(["node_modules", ".git", "data", "bin", "src"]);

export interface CleanupConversion {
  id: number;
  status: string;
  outputPath?: string | null;
  zipPath?: string | null;
  bundleSourceIds?: number[] | null;
}

export interface CleanupArchiveJob {
  status: string;
  conversionIds?: number[] | null;
}

export interface CleanupCategory {
  files: number;
  bytes: number;
}

export interface StorageCleanupSummary {
  temporary: CleanupCategory;
  empty: CleanupCategory;
  cache: CleanupCategory;
  totalFiles: number;
  totalBytes: number;
  activeConversions: number;
  activeUploads: number;
  blockedByActivity: boolean;
}

export interface StorageCleanupResult extends StorageCleanupSummary {
  removedFiles: number;
  removedBytes: number;
  failedFiles: number;
}

interface Candidate {
  path: string;
  category: keyof Pick<StorageCleanupSummary, "temporary" | "empty" | "cache">;
}

interface CleanupOptions {
  workingDirectory?: string;
  uploadsDirectory?: string;
}

function isInside(root: string, candidate: string): boolean {
  const path = relative(root, candidate);
  return path !== "" && path !== ".." && !path.startsWith(`..${sep}`) && !isAbsolute(path);
}

function realDirectory(path: string, projectRoot: string): string | undefined {
  try {
    const metadata = lstatSync(path);
    if (metadata.isSymbolicLink() || !metadata.isDirectory()) return undefined;
    const realPath = realpathSync(path);
    return isInside(projectRoot, realPath) ? realPath : undefined;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

function isProtectedFileName(path: string): boolean {
  const name = basename(path).toLowerCase();
  return PROTECTED_NAMES.has(name) || name === "yt-dlp" || name === "yt-dlp.exe";
}

function isCompletedAudioAsset(path: string, size: number): boolean {
  const extension = extname(path).toLowerCase();
  return size > 0 && (extension === ".mp3" || extension === ".zip") && !TEMP_FILE_SUFFIX.test(path);
}

function getActiveIds(
  conversions: CleanupConversion[],
  archiveJobs: CleanupArchiveJob[],
): { ids: Set<number>; paths: Set<string>; activeConversions: number; activeUploads: number } {
  const activeConversions = conversions.filter((row) => ACTIVE_CONVERSION_STATUSES.has(row.status));
  const activeUploads = archiveJobs.filter((job) => job.status === "uploading");
  const ids = new Set<number>();
  const paths = new Set<string>();

  for (const row of activeConversions) {
    ids.add(row.id);
    for (const path of [row.outputPath, row.zipPath]) {
      if (path) paths.add(resolve(path));
    }
    for (const sourceId of row.bundleSourceIds ?? []) ids.add(sourceId);
  }
  for (const job of activeUploads) {
    for (const id of job.conversionIds ?? []) ids.add(id);
  }

  return { ids, paths, activeConversions: activeConversions.length, activeUploads: activeUploads.length };
}

function getConversionIdFromFilename(path: string): number | undefined {
  const match = basename(path).match(/^(\d+)[_-]/);
  if (!match) return undefined;
  const id = Number(match[1]);
  return Number.isSafeInteger(id) ? id : undefined;
}

export function createStorageCleanupService(options: CleanupOptions = {}) {
  const workingDirectory = resolve(options.workingDirectory ?? process.cwd());
  const projectRoot = realpathSync(workingDirectory);
  const uploadsDirectory = resolve(options.uploadsDirectory ?? join(projectRoot, "uploads"));
  const cacheDirectories = [
    join(projectRoot, "cache"),
    join(projectRoot, ".cache"),
    join(uploadsDirectory, "cache"),
    join(uploadsDirectory, ".cache"),
  ];

  function scan(
    conversions: CleanupConversion[] = [],
    archiveJobs: CleanupArchiveJob[] = [],
  ): { summary: StorageCleanupSummary; candidates: Candidate[] } {
    const active = getActiveIds(conversions, archiveJobs);
    const summary: StorageCleanupSummary = {
      temporary: { files: 0, bytes: 0 },
      empty: { files: 0, bytes: 0 },
      cache: { files: 0, bytes: 0 },
      totalFiles: 0,
      totalBytes: 0,
      activeConversions: active.activeConversions,
      activeUploads: active.activeUploads,
      blockedByActivity: active.activeConversions > 0 || active.activeUploads > 0,
    };
    const candidates: Candidate[] = [];
    const seen = new Set<string>();
    const protectedPaths = new Set(conversions.flatMap(row =>
      [row.outputPath, row.zipPath].filter((path): path is string => !!path).map(path => resolve(path))));

    const addCandidate = (path: string, allowedRoot: string, isCache: boolean) => {
      const absolutePath = resolve(path);
      if (!isInside(allowedRoot, absolutePath) || !isInside(projectRoot, absolutePath)
        || seen.has(absolutePath) || protectedPaths.has(absolutePath) || isProtectedFileName(absolutePath)) return;
      const conversionId = getConversionIdFromFilename(absolutePath);
      if ((conversionId !== undefined && active.ids.has(conversionId)) || active.paths.has(absolutePath)) return;

      let metadata: ReturnType<typeof lstatSync>;
      try {
        metadata = lstatSync(absolutePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      if (metadata.isSymbolicLink() || !metadata.isFile()) return;
      const size = metadata.size;
      if (isCompletedAudioAsset(absolutePath, size) && !RAW_DOWNLOAD.test(basename(absolutePath))) return;

      let category: Candidate["category"] | undefined;
      if (isCache) category = "cache";
      else if (TEMP_FILE_SUFFIX.test(basename(absolutePath)) || RAW_DOWNLOAD.test(basename(absolutePath))) category = "temporary";
      else if (size === 0) category = "empty";
      if (!category) return;

      seen.add(absolutePath);
      candidates.push({ path: absolutePath, category });
      summary[category].files += 1;
      summary[category].bytes += size;
      summary.totalFiles += 1;
      summary.totalBytes += size;
    };

    const walk = (directory: string, allowedRoot: string, isCache: boolean) => {
      let entries: Dirent[];
      try {
        entries = readdirSync(directory, { withFileTypes: true });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
        throw error;
      }
      for (const entry of entries) {
        if (entry.isSymbolicLink()) continue;
        const path = join(directory, entry.name);
        if (!isInside(allowedRoot, resolve(path)) || !isInside(projectRoot, resolve(path))) continue;
        if (entry.isDirectory()) {
          if (!PROTECTED_DIRECTORIES.has(entry.name.toLowerCase())) walk(path, allowedRoot, isCache);
          continue;
        }
        if (entry.isFile()) addCandidate(path, allowedRoot, isCache);
      }
    };

    const realUploads = realDirectory(uploadsDirectory, projectRoot);
    if (realUploads) walk(realUploads, realUploads, false);
    for (const path of cacheDirectories) {
      const realCache = realDirectory(path, projectRoot);
      if (realCache) walk(realCache, realCache, true);
    }
    return { summary, candidates };
  }

  return {
    preview(conversions: CleanupConversion[] = [], archiveJobs: CleanupArchiveJob[] = []): StorageCleanupSummary {
      return scan(conversions, archiveJobs).summary;
    },
    clean(conversions: CleanupConversion[] = [], archiveJobs: CleanupArchiveJob[] = []): StorageCleanupResult {
      const { summary, candidates } = scan(conversions, archiveJobs);
      let removedFiles = 0;
      let removedBytes = 0;
      let failedFiles = 0;
      if (summary.blockedByActivity) {
        return { ...summary, removedFiles, removedBytes, failedFiles };
      }
      for (const candidate of candidates) {
        try {
          const current = lstatSync(candidate.path);
          if (current.isSymbolicLink() || !current.isFile()) continue;
          unlinkSync(candidate.path);
          removedFiles += 1;
          removedBytes += current.size;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") failedFiles += 1;
        }
      }
      return { ...summary, removedFiles, removedBytes, failedFiles };
    },
  };
}
