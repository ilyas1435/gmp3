import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";

// Keep this module self-contained so it can be loaded directly by the
// --experimental-strip-types test runner. Behavior matches lib/tool-paths.ts.
function getPythonBinary(): string {
  const override = process.env.GMP3_PYTHON_BIN?.trim();
  return override ? resolve(override) : "python3";
}

function getUnzipBinary(): string {
  const override = process.env.GMP3_UNZIP_BIN?.trim();
  return override ? resolve(override) : "unzip";
}

const ZIP_TEST_TIMEOUT_MS = 60_000;

function isNonEmptyFile(filePath: string): boolean {
  try {
    const info = statSync(filePath);
    return info.isFile() && info.size > 0;
  } catch {
    return false;
  }
}

function missingBinary(error: unknown): boolean {
  return (error as NodeJS.ErrnoException | null)?.code === "ENOENT";
}

/**
 * Verify that a ZIP archive is complete and passes its CRC checks.
 *
 * Uses the system `unzip` binary when available (fast path). On hosts without
 * `unzip` (some minimal servers) it falls back to Python's stdlib `zipfile`,
 * which is a declared runtime dependency. This keeps bundle/group ZIP
 * integrity checks working even when `unzip` was never installed.
 */
export function verifyZipFile(zipPath: string): boolean {
  if (!isNonEmptyFile(zipPath)) return false;

  try {
    execFileSync(getUnzipBinary(), ["-tq", zipPath], { stdio: "ignore", timeout: ZIP_TEST_TIMEOUT_MS });
    return true;
  } catch (error) {
    // If `unzip` itself is missing, try Python instead of failing the check.
    if (!missingBinary(error)) return false;
  }

  try {
    const result = spawnSync(
      getPythonBinary(),
      [
        "-c",
        "import sys, zipfile\n"
          + "z = zipfile.ZipFile(sys.argv[1])\n"
          + "sys.exit(0 if z.testzip() is None else 1)",
        zipPath,
      ],
      { stdio: "ignore", timeout: ZIP_TEST_TIMEOUT_MS },
    );
    return result.status === 0;
  } catch {
    return false;
  }
}

/**
 * Extract a ZIP archive into a destination directory. Uses `unzip` when
 * available and falls back to Python's `zipfile.extractall`.
 */
export function extractZipFile(zipPath: string, destinationDir: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const settleOk = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const settleErr = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    const runPythonFallback = () => {
      const result = spawnSync(
        getPythonBinary(),
        [
          "-c",
          "import sys, zipfile\n"
            + "zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])",
          zipPath,
          destinationDir,
        ],
        { stdio: "ignore", timeout: ZIP_TEST_TIMEOUT_MS },
      );
      if (result.error) {
        settleErr(result.error);
      } else if (result.status === 0) {
        settleOk();
      } else {
        settleErr(new Error(`python zipfile exited with code ${result.status ?? "unknown"}`));
      }
    };

    // Always detach stdio: unzip prints one line per extracted entry and will
    // deadlock once the ~64 KB pipe buffer fills if nobody drains the pipes.
    const proc = spawn(getUnzipBinary(), ["-o", zipPath, "-d", destinationDir], {
      stdio: "ignore",
    });
    proc.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") {
        runPythonFallback();
        return;
      }
      settleErr(error);
    });
    proc.on("close", (code) => {
      if (settled) return;
      if (code === 0 || code === 1) settleOk();
      else settleErr(new Error(`unzip exited with code ${code}`));
    });
  });
}
