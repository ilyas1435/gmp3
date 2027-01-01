import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import { resolve } from "node:path";
import { Router, type IRouter } from "express";
import { GetUpdateStatusResponse } from "@workspace/api-zod";
import { getPythonBinary, getYtDlpBinary } from "../lib/tool-paths";

const execFileAsync = promisify(execFile);
const router: IRouter = Router();
type UpdateStatusData = ReturnType<typeof GetUpdateStatusResponse.parse>;
let cachedStatus: UpdateStatusData | undefined;
let cachedAt = 0;

const APP_VERSION_URL = "https://raw.githubusercontent.com/ilyas1435/gmp3/main/VERSION";
const YTDLP_RELEASE_URL = "https://api.github.com/repos/yt-dlp/yt-dlp-master-builds/releases/latest";

async function fetchText(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: {
      Accept: "application/vnd.github+json",
      "User-Agent": "gmp3-update-check",
    },
    signal: AbortSignal.timeout(10_000),
  });
  if (!response.ok) throw new Error(`GitHub returned ${response.status}`);
  return response.text();
}

async function readLocalAppVersion(): Promise<string> {
  const version = (await readFile(resolve(process.cwd(), "../../VERSION"), "utf8")).trim();
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("Local version is invalid");
  return version;
}

async function readInstalledYtDlpVersion(): Promise<string> {
  const binary = getYtDlpBinary();
  // Execute directly: the binary may be a uv/pipx wrapper whose shebang selects
  // its own Python; running it via system python3 can fail (missing yt_dlp module).
  let stdout = "";
  try {
    ({ stdout } = await execFileAsync(binary, ["--version"], { encoding: "utf8", timeout: 10_000 }));
  } catch {
    // Fallback for plain python-script installs
    ({ stdout } = await execFileAsync(getPythonBinary(), [binary, "--version"], { encoding: "utf8", timeout: 10_000 }));
  }
  const version = stdout.trim();
  if (!version) throw new Error("yt-dlp returned an empty version");
  return version;
}

function compareVersions(left: string, right: string): number | null {
  const leftParts = left.match(/\d+/g)?.map(Number);
  const rightParts = right.match(/\d+/g)?.map(Number);
  if (!leftParts?.length || !rightParts?.length) return null;

  const length = Math.max(leftParts.length, rightParts.length);
  for (let index = 0; index < length; index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference > 0 ? 1 : -1;
  }
  return 0;
}

router.get("/updates/status", async (_req, res): Promise<void> => {
  if (cachedStatus && Date.now() - cachedAt < 60_000) {
    res.json(cachedStatus);
    return;
  }

  const [appCurrent, appLatest, ytDlpCurrent, ytDlpLatest] = await Promise.allSettled([
    readLocalAppVersion(),
    fetchText(APP_VERSION_URL).then((version) => version.trim()),
    readInstalledYtDlpVersion(),
    fetchText(YTDLP_RELEASE_URL).then((body) => {
      const release = JSON.parse(body) as { tag_name?: unknown };
      if (typeof release.tag_name !== "string" || !release.tag_name.trim()) {
        throw new Error("Latest yt-dlp version is missing");
      }
      return release.tag_name.trim();
    }),
  ]);

  const currentAppVersion = appCurrent.status === "fulfilled" ? appCurrent.value : "unknown";
  const latestAppVersion = appLatest.status === "fulfilled" && /^\d+\.\d+\.\d+$/.test(appLatest.value)
    ? appLatest.value
    : null;
  const currentYtDlpVersion = ytDlpCurrent.status === "fulfilled" ? ytDlpCurrent.value : null;
  const latestYtDlpVersion = ytDlpLatest.status === "fulfilled" ? ytDlpLatest.value : null;
  const appComparison = latestAppVersion && currentAppVersion !== "unknown"
    ? compareVersions(latestAppVersion, currentAppVersion)
    : null;
  const ytDlpComparison = latestYtDlpVersion && currentYtDlpVersion
    ? compareVersions(latestYtDlpVersion, currentYtDlpVersion)
    : null;

  cachedStatus = GetUpdateStatusResponse.parse({
    checkedAt: new Date(),
    appCurrentVersion: currentAppVersion,
    appLatestVersion: latestAppVersion,
    appUpdateAvailable: appComparison === null ? null : appComparison > 0,
    ytDlpCurrentVersion: currentYtDlpVersion,
    ytDlpLatestVersion: latestYtDlpVersion,
    ytDlpUpdateAvailable: ytDlpComparison === null ? null : ytDlpComparison > 0,
    appError: appCurrent.status === "rejected" || appLatest.status === "rejected" || !latestAppVersion
      ? "Could not check the application version on GitHub."
      : null,
    ytDlpError: ytDlpCurrent.status === "rejected" || ytDlpLatest.status === "rejected" || !latestYtDlpVersion
      ? "Could not check the yt-dlp version."
      : null,
  });
  cachedAt = Date.now();
  res.json(cachedStatus);
});

export default router;
