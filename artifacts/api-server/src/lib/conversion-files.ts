import { readdirSync, rmSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Conversion } from "./state-store";

export function createConversionAssetDeleter(uploadsDirectory = join(process.cwd(), "uploads")) {
  const uploadsRoot = resolve(uploadsDirectory);

  return (conversion: Conversion): { deletedFiles: number; error?: string } => {
    const paths = new Set<string>();
    if (conversion.outputPath) paths.add(conversion.outputPath);
    if (conversion.zipPath) paths.add(conversion.zipPath);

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

    let deletedFiles = 0;
    let failure: string | undefined;
    for (const path of paths) {
      const absolutePath = resolve(path);
      const relativePath = relative(uploadsRoot, absolutePath);
      if (!relativePath || relativePath === ".." || relativePath.startsWith(`..${sep}`)
        || isAbsolute(relativePath)) {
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
