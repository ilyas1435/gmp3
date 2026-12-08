import archiver from "archiver";
import { createWriteStream, renameSync, rmSync, statSync } from "node:fs";
import { basename } from "node:path";

export interface ZipArchiveEntry {
  path: string;
  name: string;
}

export interface ZipArchiveOptions {
  onProgress?: (bytesWritten: number) => void;
  progressIntervalMs?: number;
  writeFlags?: "w" | "wx";
  mode?: number;
  failOnWarning?: boolean;
}

function isNonEmptyFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile() && statSync(filePath).size > 0;
  } catch {
    return false;
  }
}

/**
 * Build a ZIP next to its destination and atomically rename it into place.
 * Entries whose source file disappeared or is empty are skipped, matching the
 * behaviour of the conversion runner's previous per-route helpers.
 */
export async function createNamedZipAtomically(
  zipPath: string,
  files: readonly ZipArchiveEntry[],
  options: ZipArchiveOptions = {},
): Promise<void> {
  const entries = files.filter((file) => isNonEmptyFile(file.path));
  if (entries.length === 0) throw new Error("No files to archive.");

  const partialPath = `${zipPath}.part`;
  rmSync(partialPath, { force: true });

  await new Promise<void>((resolve, reject) => {
    const output = createWriteStream(partialPath, {
      flags: options.writeFlags ?? "w",
      ...(options.mode === undefined ? {} : { mode: options.mode }),
    });
    const archive = archiver("zip", { zlib: { level: 0 } });
    let settled = false;
    let progressTimer: ReturnType<typeof setInterval> | undefined;

    const clearProgressTimer = () => {
      if (progressTimer) clearInterval(progressTimer);
      progressTimer = undefined;
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      clearProgressTimer();
      output.destroy();
      rmSync(partialPath, { force: true });
      reject(error);
    };

    if (options.onProgress) {
      progressTimer = setInterval(
        () => options.onProgress?.(archive.pointer()),
        options.progressIntervalMs ?? 500,
      );
      archive.on("progress", () => options.onProgress?.(archive.pointer()));
    }

    output.on("close", () => {
      if (settled) return;
      try {
        renameSync(partialPath, zipPath);
        settled = true;
        clearProgressTimer();
        resolve();
      } catch (error) {
        fail(error as Error);
      }
    });
    output.on("error", fail);
    archive.on("error", fail);
    if (options.failOnWarning) archive.on("warning", fail);
    archive.pipe(output);
    for (const file of entries) archive.file(file.path, { name: file.name });
    void archive.finalize().catch(fail);
  });
}

export async function createZipAtomically(
  zipPath: string,
  files: readonly string[],
  options: ZipArchiveOptions = {},
): Promise<void> {
  const entries = files
    .filter((file): file is string => typeof file === "string" && isNonEmptyFile(file))
    .map((file) => ({ path: file, name: basename(file) }));
  await createNamedZipAtomically(zipPath, entries, options);
}
