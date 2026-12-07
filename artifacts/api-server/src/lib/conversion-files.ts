import { readdirSync, rmSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Conversion } from "./state-store";
import { uploadsDirectories } from "./storage-mode";

function isInsideDirectory(root: string, path: string): boolean {
  const relativePath = relative(root, path);
  return !!relativePath && relativePath !== ".."
    && !relativePath.startsWith(`..${sep}`)
    && !isAbsolute(relativePath);
}

export function createConversionAssetDeleter(uploadsDirectory?: string | string[]) {
  const uploadsRoots = (Array.isArray(uploadsDirectory)
    ? uploadsDirectory
    : uploadsDirectory ? [uploadsDirectory] : uploadsDirectories())
    .map((directory) => resolve(directory));

  return (conversion: Conversion): { deletedFiles: number; error?: string } => {
    const paths = new Set<string>();
    if (conversion.outputPath) paths.add(conversion.outputPath);
    if (conversion.zipPath) paths.add(conversion.zipPath);

    for (const uploadsRoot of uploadsRoots) {
      try {
        for (const name of readdirSync(uploadsRoot)) {
          if (name.startsWith(`${conversion.id}_`) || name.startsWith(`${conversion.id}-`)) {
            paths.add(join(uploadsRoot, name));
          }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          return { deletedFiles: 0, error: "Could not inspect the application's uploads folder." };
        }
      }
    }

    let deletedFiles = 0;
    let failure: string | undefined;
    for (const path of paths) {
      const absolutePath = resolve(path);
      if (!uploadsRoots.some((uploadsRoot) => isInsideDirectory(uploadsRoot, absolutePath))) {
        failure = "A saved file path is outside the application's uploads folder.";
        continue;
      }
      try {
        rmSync(absolutePath, { recursive: true });
        deletedFiles += 1;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
          failure = "Could not delete one or more saved files.";
        }
      }
    }
    return failure ? { deletedFiles, error: failure } : { deletedFiles };
  };
}

export const deleteConversionAssets = createConversionAssetDeleter();
