import archiver from "archiver";
import { createWriteStream } from "node:fs";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  statfsSync,
} from "node:fs";
import { extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Conversion } from "./state-store";

export interface GroupArchiveFile {
  path: string;
  name: string;
}

export interface GroupArchivePlan {
  files: GroupArchiveFile[];
  assets: string[];
  sourceBytes: number;
  requiredBytes: number;
}

function insideDirectory(root: string, path: string): boolean {
  const relativePath = relative(root, path);
  return !!relativePath && relativePath !== ".."
    && !relativePath.startsWith(`..${sep}`)
    && !isAbsolute(relativePath);
}

function uploadsRoots(directories: string | string[]): string[] {
  return (Array.isArray(directories) ? directories : [directories]).map((directory) => {
    const absolute = resolve(directory);
    mkdirSync(absolute, { recursive: true, mode: 0o700 });
    return realpathSync(absolute);
  });
}

function validateAssetPath(roots: string[], candidate: string): string {
  const absolutePath = resolve(candidate);
  if (!roots.some((root) => insideDirectory(root, absolutePath))) {
    throw new Error("A group file is outside the application's uploads folder.");
  }

  let realPath: string;
  let stats: ReturnType<typeof lstatSync>;
  try {
    stats = lstatSync(absolutePath);
    realPath = realpathSync(absolutePath);
  } catch {
    throw new Error("A completed group file is missing from disk.");
  }
  if (stats.isSymbolicLink() || !roots.some((root) => insideDirectory(root, realPath))) {
    throw new Error("A group file path is not safe to archive.");
  }
  if (!stats.isFile() && !stats.isDirectory()) {
    throw new Error("A group item is not a regular file or folder.");
  }
  return absolutePath;
}

function safeEntryName(value: string, fallback: string): string {
  return value
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "")
    .replace(/\s+/g, "_")
    .slice(0, 150)
    .trim() || fallback;
}

export function sanitizeGroupZipName(groupName: string): string {
  return `${safeEntryName(groupName, "group")}.zip`;
}

export function collectGroupArchivePlan(
  members: Conversion[],
  uploadsDirectory: string | string[],
): GroupArchivePlan {
  if (members.length === 0) throw new Error("This group has no completed files to compress.");
  const roots = uploadsRoots(uploadsDirectory);
  const files: GroupArchiveFile[] = [];
  const assets = new Set<string>();
  const usedNames = new Map<string, number>();
  let sourceBytes = 0;

  for (const member of members) {
    const primaryPath = member.isPlaylist ? member.zipPath : member.outputPath;
    if (!primaryPath) throw new Error(`“${member.title ?? `File ${member.id}`}” has no completed file on disk.`);
    const archivePath = validateAssetPath(roots, primaryPath);
    const fileStats = statSync(archivePath);
    if (!fileStats.isFile() || fileStats.size <= 0) {
      throw new Error(`“${member.title ?? `File ${member.id}`}” is empty or cannot be read.`);
    }
    sourceBytes += fileStats.size;

    const extension = member.isPlaylist ? ".zip" : (extname(archivePath) || ".mp3");
    const baseName = safeEntryName(member.title ?? `audio_${member.id}`, `audio_${member.id}`);
    const firstName = `${baseName}${extension}`;
    const count = usedNames.get(firstName.toLocaleLowerCase()) ?? 0;
    usedNames.set(firstName.toLocaleLowerCase(), count + 1);
    const fileName = count === 0 ? firstName : `${baseName}_${count}${extension}`;
    files.push({ path: archivePath, name: fileName });
    assets.add(archivePath);

    for (const candidate of [member.outputPath, member.zipPath]) {
      if (!candidate) continue;
      assets.add(validateAssetPath(roots, candidate));
    }
    for (const root of roots) {
      try {
        for (const entry of readdirSync(root)) {
          if (entry.startsWith(`${member.id}_`) || entry.startsWith(`${member.id}-`)) {
            assets.add(validateAssetPath(roots, join(root, entry)));
          }
        }
      } catch {
        throw new Error("Could not inspect files belonging to a group item.");
      }
    }
  }

  const requiredBytes = sourceBytes + Math.max(1024 * 1024, files.length * 4096);
  return { files, assets: [...assets], sourceBytes, requiredBytes };
}

export function getAvailableBytes(directory: string): number {
  const stats = statfsSync(directory);
  return Math.max(0, Math.floor(stats.bavail * stats.bsize));
}

export async function createGroupArchiveZip(
  zipPath: string,
  files: GroupArchiveFile[],
  onProgress?: (bytesWritten: number) => void,
): Promise<void> {
  if (files.length === 0) throw new Error("This group has no files to archive.");
  const partialPath = `${zipPath}.part`;
  rmSync(partialPath, { force: true });

  await new Promise<void>((resolvePromise, reject) => {
    const output = createWriteStream(partialPath, { flags: "wx", mode: 0o600 });
    const archive = archiver("zip", { zlib: { level: 0 } });
    let settled = false;
    const progressTimer = setInterval(() => onProgress?.(archive.pointer()), 500);
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearInterval(progressTimer);
      output.destroy();
      try { rmSync(partialPath, { force: true }); } catch {}
      reject(error);
    };
    output.on("close", () => {
      if (settled) return;
      try {
        renameSync(partialPath, zipPath);
        settled = true;
        clearInterval(progressTimer);
        resolvePromise();
      } catch (error) {
        fail(error as Error);
      }
    });
    output.on("error", fail);
    archive.on("error", fail);
    archive.on("warning", fail);
    archive.on("progress", () => onProgress?.(archive.pointer()));
    archive.pipe(output);
    for (const file of files) archive.file(file.path, { name: file.name });
    void archive.finalize().catch(fail);
  });
}

export function verifyGroupArchive(zipPath: string): boolean {
  try {
    if (!existsSync(zipPath) || !statSync(zipPath).isFile() || statSync(zipPath).size <= 0) return false;
    execFileSync("unzip", ["-tq", zipPath], { stdio: "ignore", timeout: 60_000 });
    return true;
  } catch {
    return false;
  }
}

export function removeGroupArchiveFiles(zipPath: string): void {
  rmSync(zipPath, { force: true });
  rmSync(`${zipPath}.part`, { force: true });
}
