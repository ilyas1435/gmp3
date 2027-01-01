import path from "node:path";
import { Router, type IRouter } from "express";
import { spawn, execFile, execFileSync } from "child_process";
import { createHash } from "node:crypto";
import { statfs } from "node:fs/promises";
import { promisify } from "node:util";
import { copyFileSync, createReadStream, createWriteStream, existsSync, mkdirSync, statSync, unlinkSync, renameSync, readdirSync, rmSync, readFileSync, writeFileSync } from "fs";
import { basename, dirname, extname, isAbsolute, join, relative, resolve } from "path";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { archiveUploadJobsTable, jsonState as db, conversionsTable, settingsTable, eq, inArray, type Conversion } from "../lib/state-store";
import {
  PERSISTENT_UPLOADS_DIR,
  TEMPORARY_UPLOADS_DIR,
  currentStorageMode,
  ensureUploadsDir,
  uploadsDirFor,
  type StorageMode,
} from "../lib/storage-mode";
import {
  DEFAULT_ARIA2C_SETTINGS,
  DEFAULT_DOWNLOAD_SETTINGS,
  DEFAULT_FFMPEG_SETTINGS,
  DEFAULT_PLAYLIST_SETTINGS,
  DEFAULT_TTS_SETTINGS,
  DEFAULT_YOUTUBE_PROXY_SETTINGS,
  getSiteDownloadTuning,
  MAX_PLAYLIST_CONCURRENCY,
  readTtsSettings,
  isValidTtsVoice,
  type Aria2cSettings,
  type FfmpegSettings,
  type NetworkSettings,
  type TtsSettings,
  type TtsVoice,
  type YoutubeProxySettings,
} from "../lib/download-settings";
import {
  CreateConversionBody,
  GetConversionParams,
  DownloadConversionParams,
  GetConversionStatsResponse,
} from "@workspace/api-zod";
import { logger } from "../lib/logger";
import {
  generateTtsAudio,
  concatAudioFiles,
  sanitizeTitle,
  type TtsTitleMode,
} from "../lib/tts-title";
import { parseSourceFormatLine, summarizeConversionStats } from "../lib/conversion-stats";
import {
  isYouTubeUrl,
  isYouTubeChannelUrl,
  buildYouTubeChannelTabUrl,
  resolvePipedChannel,
  extractYouTubeId,
  extractYouTubePlaylistId,
  fetchPipedVideo,
  fetchPipedPlaylist,
  fetchPlaylistTitleViaPage,
  pickLowestBitrateAudio,
  downloadPipedStream,
  type PipedPlaylistResult,
} from "../lib/piped";
import { getRandomUserAgent } from "../lib/useragents";
import { otherPlaylistQueue, youtubePlaylistQueue } from "../lib/youtube-playlist-queue";
import { fetchPublicChannelVideos, channelCacheKey, isPublicListingEntry, isYouTubeCollectionUrl } from "../lib/youtube-channel";
import {
  buildYouTubeAudioFormat,
} from "../lib/youtube-audio-format";
import {
  isYtDlpRecoverableNetworkError,
  parseYtDlpDownloadProgress,
  YOUTUBE_INCOMPLETE_READ_FALLBACK_ARGS,
} from "../lib/youtube-download-recovery";
import {
  clearJobStats,
  getAggregateDownloadSpeed,
  recordConversionStage,
  recordDownloadLine,
  recordFfmpegLine,
} from "../lib/monitoring-stats";
import {
  playlistTrackFilename,
  reconcilePlaylistRetryState,
} from "../lib/playlist-retry";
import { parseFlatPlaylistJson } from "../lib/playlist-entries";
import { parseAudiomackSongUrl, resolveAudiomackSong } from "../lib/audiomack";
import { historyGroups } from "../lib/history-groups";
import { isStorageCleanupRunning } from "../lib/storage-cleanup-lock";
import {
  isSoundCloudUrl,
  normalizeSoundCloudPlaylistInfo,
  normalizeSoundCloudTitle,
  parseSoundCloudJsonOutput,
} from "../lib/soundcloud-metadata";
import { getDiskSpaceMetrics, getFilesystemDiskSpaceMetrics } from "../lib/disk-space";
import { createNamedZipAtomically } from "../lib/zip-archive";
import { extractZipFile, verifyZipFile } from "../lib/zip-integrity";
import { sanitizeDownloadFilename, sanitizeFilename } from "../lib/filename";
import {
  ARCHIVE_MEDIA_EXTS,
  archiveOrgMemberTarget,
  parseArchiveOrgCompressUrl,
  selectArchiveOrgCompressFiles,
  type ArchiveOrgCompressFile,
  type ArchiveOrgCompressSource,
} from "../lib/archive-org-compress";
import {
  getAria2cBinary,
  getCurlBinary,
  getDuBinary,
  getFfmpegBinary,
  getPythonBinary,
  getYtDlpBinary,
} from "../lib/tool-paths";

const router: IRouter = Router();
const execFileAsync = promisify(execFile);
const playlistRetryReconcileTails = new Map<number, Promise<void>>();
const playlistRetryZipRefreshBlocked = new Set<number>();
const playlistRetryReconcileScheduled = new Set<number>();
let historyPruneInFlight: Promise<void> | undefined;
const ACTIVE_CONVERSION_STATUSES = new Set<Conversion["status"]>([
  "pending", "downloading", "converting", "zipping",
]);
const TERMINAL_CONVERSION_STATUSES = new Set<Conversion["status"]>(["done", "error", "cancelled"]);
const DEFAULT_CONVERSION_PAGE_SIZE = 1000;
const MAX_CONVERSION_PAGE_SIZE = 1000;
const CONVERSION_HISTORY_LIMIT = 1000;

const CONVERSION_LIST_OMITTED_FIELDS = new Set([
  "processingStats",
  "sourceUrls",
  "sourceEntries",
  "selectedItems",
  "outputPath",
  "zipPath",
  "downloadServer",
]);

function toConversionListItem(conversion: Conversion): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(conversion).filter(([key]) => !CONVERSION_LIST_OMITTED_FIELDS.has(key)),
  );
}

type SourceFormatSample = {
  formatId?: string;
  codec?: string;
  bitrateKbps?: number;
  sampleRateHz?: number;
};
type ProcessingStats = NonNullable<Conversion["processingStats"]>;
type SourceSizeRecord = {
  key: string;
  bytes: number;
  sample?: NonNullable<ProcessingStats["firstAudioSample"]>;
};
const sourceFormatByPath = new Map<string, SourceFormatSample>();
// yt-dlp prints the title in the same run that downloads the file. Keep it
// keyed by output template so callers can name the MP3 without a second probe.
const downloadTitleByTemplate = new Map<string, string>();

function takeDownloadedTitle(outputTemplate: string): string | undefined {
  const title = downloadTitleByTemplate.get(outputTemplate);
  downloadTitleByTemplate.delete(outputTemplate);
  return title || undefined;
}

function isFirstAudioOutput(output: string): boolean {
  const name = basename(output);
  return /^\d+_001_/.test(name)
    || /^\d+_(?:item|multi|af)0_/.test(name)
    || !/^\d+_(?:\d{3}_|(?:item|multi|af)\d+_)/.test(name);
}

function toKbps(value: number): number | undefined {
  if (!Number.isFinite(value) || value <= 0) return undefined;
  return value >= 10_000 ? value / 1000 : value;
}

function makeSourceSizeRecord(
  output: string,
  bytes: number,
  sourceFormat?: SourceFormatSample,
): SourceSizeRecord {
  const key = basename(output).replace(/\.part\.mp3$/i, ".mp3");
  return {
    key,
    bytes,
    ...(isFirstAudioOutput(output) ? {
      sample: {
        fileName: key,
        sourceSizeBytes: bytes,
        ...sourceFormat,
      },
    } : {}),
  };
}

function mergeSourceSize(
  stats: ProcessingStats | null | undefined,
  record: SourceSizeRecord,
): ProcessingStats {
  return {
    startedAt: stats?.startedAt ?? Date.now(),
    sources: { ...(stats?.sources ?? {}), [record.key]: record.bytes },
    ...(stats?.firstAudioSample
      ? { firstAudioSample: stats.firstAudioSample }
      : record.sample
        ? { firstAudioSample: record.sample }
        : {}),
  };
}

function snapshotProcessingStats(stats: ProcessingStats): ProcessingStats {
  return {
    startedAt: stats.startedAt,
    sources: { ...stats.sources },
    ...(stats.firstAudioSample ? { firstAudioSample: { ...stats.firstAudioSample } } : {}),
  };
}

// Persistent storage is the default; Google Shell Mode moves new jobs to /tmp.
const UPLOADS_DIR = PERSISTENT_UPLOADS_DIR;

function jobUploadsDir(job: Pick<Conversion, "storageMode"> | null | undefined): string {
  return ensureUploadsDir(uploadsDirFor(job?.storageMode));
}

export const COOKIES_FILE = join(process.cwd(), "cookies.txt");

// Cap fan-out so a batch does not create excessive YouTube traffic. Cloud
// Shell may only have two weak vCPUs, so downloads get limited headroom and
// FFmpeg conversion jobs are capped at two by default.
const PLAYLIST_CONCURRENCY = MAX_PLAYLIST_CONCURRENCY; // hard cap for playlist items and queue slots
let activePlaylistConcurrency: number = DEFAULT_PLAYLIST_SETTINGS.playlistConcurrency;
let activeYoutubePlaylistConcurrency: number = DEFAULT_PLAYLIST_SETTINGS.youtubePlaylistConcurrency;
const channelConcurrency = () => activeYoutubePlaylistConcurrency;
const playlistItemsConcurrency = (url: string) => isYouTubeUrl(url) ? activeYoutubePlaylistConcurrency : activePlaylistConcurrency;
// Configurable through Settings → Performance. Defaults avoid saturating a
// two-core Cloud Shell: at most two FFmpeg conversion jobs (libmp3lame is
// single-threaded, so this concurrency is the real CPU parallelism).
let ffmpegSettings: FfmpegSettings = { ...DEFAULT_FFMPEG_SETTINGS };
const YOUTUBE_INTER_TRACK_DELAY_MS = 300;
let aria2cAvailable: boolean | undefined;
let networkSettings: NetworkSettings = { ...DEFAULT_DOWNLOAD_SETTINGS };
let aria2cSettings: Aria2cSettings = { ...DEFAULT_ARIA2C_SETTINGS };
let youtubeProxySettings: YoutubeProxySettings = { ...DEFAULT_YOUTUBE_PROXY_SETTINGS };

export function setFfmpegSettings(settings: FfmpegSettings): void {
  ffmpegSettings = { ...settings };
  // If the concurrency limit was raised, let queued jobs through immediately
  // instead of waiting for an already-running conversion to finish.
  while (ffmpegWaiters.length > 0 && activeFfmpegProcesses < ffmpegSettings.ffmpegConcurrency) {
    const next = ffmpegWaiters.shift()!;
    next.signal.removeEventListener("abort", next.onAbort);
    if (next.signal.aborted) {
      next.reject(new Error("Cancelled"));
      continue;
    }
    activeFfmpegProcesses++;
    next.resolve();
  }
}

export function setAria2cSettings(settings: Aria2cSettings): void {
  aria2cSettings = { ...settings };
}

export function setYoutubeProxySettings(settings: YoutubeProxySettings): void {
  youtubeProxySettings = { ...settings };
}

function youtubeProxyArgs(isYoutube: boolean): string[] {
  if (!isYoutube) return [];
  if (!youtubeProxySettings.youtubeProxyEnabled) return [];
  const proxyUrl = youtubeProxySettings.youtubeProxyUrl.trim();
  if (!proxyUrl) return [];
  return ["--proxy", proxyUrl];
}

// Input-side flags that reduce CPU and log churn. `-analyzeduration` must
// come before `-i`; compact `-progress` output replaces verbose periodic stats
// while still letting the job report conversion progress.
// Note: `-analyzeduration 0` breaks some container formats (e.g., Facebook
// Reels' fragmented MP4) that need minimal analysis to detect streams.
// Use 1 second (1000000 microseconds) as a compromise between speed and
// compatibility—still 5x faster than ffmpeg's default 5-second analysis.
function ffmpegInputArgs(progressTarget: "pipe:1" | "pipe:2" | null = "pipe:1"): string[] {
  if (!ffmpegSettings.ffmpegLowCpuMode) return [];
  return [
    "-nostats", "-loglevel", "error", "-analyzeduration", "1000000",
    ...(progressTarget ? ["-progress", progressTarget] : []),
  ];
}

// Audio-only output options shared by every conversion path.
function ffmpegOutputArgs(): string[] {
  return ["-vn", "-sn", "-dn"];
}

// Encoder options: libmp3lame is single-threaded, so only the codec and
// compression level are configurable; concurrent jobs provide CPU parallelism.
function ffmpegEncoderArgs(): string[] {
  return [
    "-codec:a", "libmp3lame",
    "-compression_level", String(ffmpegSettings.ffmpegCompressionLevel),
  ];
}

// Read FFmpeg's compact progress blocks from stdout. The listener is always
// attached so the pipe is drained even when the caller does not need progress.
function trackFfmpegProgress(
  ff: ReturnType<typeof spawn>,
  getDuration: () => number,
  onProgress: ((frac: number) => void) | undefined,
  jobId?: number,
): void {
  ff.stdout?.on("data", (chunk: Buffer) => {
    const text = chunk.toString();
    if (jobId != null) {
      for (const line of text.split(/\r?\n/)) recordFfmpegLine(jobId, line);
    }
    if (!onProgress) return;
    const duration = getDuration();
    if (duration <= 0) return;
    if (!text.includes("out_time_")) return;
    const match = text.match(/out_time_(?:us|ms)=(\d+)/);
    if (!match) return;
    onProgress(Math.min(Number(match[1]) / 1_000_000 / duration, 1));
  });
}

export function setNetworkSettings(settings: NetworkSettings): void {
  networkSettings = { ...settings };
}

export function setPlaylistConcurrency(value: number, youtubeValue: number = value): void {
  activePlaylistConcurrency = Math.min(PLAYLIST_CONCURRENCY, Math.max(1, Math.floor(value)));
  activeYoutubePlaylistConcurrency = Math.min(PLAYLIST_CONCURRENCY, Math.max(1, Math.floor(youtubeValue)));
}

export function setPlaylistQueueConcurrency(value: number, youtubeValue: number = value): void {
  otherPlaylistQueue.setConcurrency(Math.min(PLAYLIST_CONCURRENCY, Math.max(1, Math.floor(value))));
  youtubePlaylistQueue.setConcurrency(Math.min(PLAYLIST_CONCURRENCY, Math.max(1, Math.floor(youtubeValue))));
}

// Per-track download + convert timeout — generous to handle slow servers
const TRACK_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes

// YouTube throttles a single long-lived HTTPS connection to ~30 KB/s after a
// short initial burst. yt-dlp's native downloader with --http-chunk-size opens
// a fresh Range request for each chunk, which stays at full speed.
const YOUTUBE_HTTP_CHUNK_SIZE = "10M";

// ─── Active job tracking (for cancel) ───────────────────────────────────────

export interface ActiveJob {
  procs: Set<ReturnType<typeof spawn>>;
  aborters: Set<AbortController>;
  cancelled: boolean;
}
export const activeJobs = new Map<number, ActiveJob>();
const checkpointTails = new Map<number, Promise<void>>();

// Returns the conversion title for an active job id, used by the monitoring
// page to map a spawned yt-dlp/ffmpeg/aria2c process back to its video.
export async function getActiveJobTitle(jobId: number): Promise<string | null> {
  try {
    const [row] = await db.select({ title: conversionsTable.title })
      .from(conversionsTable)
      .where(eq(conversionsTable.id, jobId));
    return row?.title ?? null;
  } catch {
    return null;
  }
}

// Per-track scopes let a track timeout kill only that track's yt-dlp/ffmpeg
// children (and abort its FFmpeg-permit waits and fetches). Without this, a
// timed-out track's orphan processes kept running — holding FFmpeg permits
// and saturating the CPU — so every following track stalled and timed out
// too, in a cascade.
const scopedProcs = new Map<string, Set<ReturnType<typeof spawn>>>();
const scopedAborters = new Map<string, Set<AbortController>>();

// yt-dlp runs aria2c as a child process when an external downloader is used.
// Starting yt-dlp in its own process group lets us signal yt-dlp *and* aria2c
// together; killing only yt-dlp left aria2c orphaned (reparented to PID 1),
// still downloading and consuming bandwidth/disk for timed-out tracks.
type ChildProc = ReturnType<typeof spawn>;
const processGroupProcs = new WeakSet<ChildProc>();

function signalProcess(proc: ChildProc, signal: NodeJS.Signals): void {
  if (processGroupProcs.has(proc) && proc.pid && process.platform !== "win32") {
    try {
      process.kill(-proc.pid, signal);
      return;
    } catch (error) {
      // ESRCH means the whole group is already gone.
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return;
    }
  }
  try { proc.kill(signal); } catch { /* already gone */ }
}

function killTrackScope(scope: string): void {
  const targets = [...(scopedProcs.get(scope) ?? [])];
  for (const proc of targets) signalProcess(proc, "SIGTERM");
  // Escalate if anything ignores SIGTERM, so a wedged child can never hold
  // an FFmpeg permit (or the CPU) forever. Use the captured targets: yt-dlp
  // may exit on SIGTERM while its aria2c child is still alive in the group.
  const killTimer = setTimeout(() => {
    for (const proc of targets) signalProcess(proc, "SIGKILL");
  }, 3000);
  killTimer.unref?.();
  for (const ctrl of scopedAborters.get(scope) ?? []) {
    try { ctrl.abort(); } catch { /* already aborted */ }
  }
}

function registerProc(jobId: number, proc: ReturnType<typeof spawn>, scope?: string): ReturnType<typeof spawn> {
  const job = activeJobs.get(jobId);
  if (job) {
    job.procs.add(proc);
    proc.on("close", () => job.procs.delete(proc));
  }
  if (scope) {
    let scopedSet = scopedProcs.get(scope);
    if (!scopedSet) {
      scopedSet = new Set();
      scopedProcs.set(scope, scopedSet);
    }
    scopedSet.add(proc);
    proc.on("close", () => {
      scopedSet.delete(proc);
      if (scopedSet.size === 0) scopedProcs.delete(scope);
    });
  }
  return proc;
}

function registerAborter(jobId: number, scope?: string): AbortController {
  const ctrl = new AbortController();
  if (scope) {
    let set = scopedAborters.get(scope);
    if (!set) {
      set = new Set();
      scopedAborters.set(scope, set);
    }
    set.add(ctrl);
    return ctrl;
  }
  const job = activeJobs.get(jobId);
  if (job) job.aborters.add(ctrl);
  return ctrl;
}

function releaseAborter(jobId: number, ctrl: AbortController, scope?: string): void {
  if (scope) {
    const set = scopedAborters.get(scope);
    if (set) {
      set.delete(ctrl);
      if (set.size === 0) scopedAborters.delete(scope);
    }
    return;
  }
  activeJobs.get(jobId)?.aborters.delete(ctrl);
}

function throwIfCancelled(jobId: number): void {
  if (activeJobs.get(jobId)?.cancelled) throw new Error("Cancelled");
}

interface FfmpegWaiter {
  signal: AbortSignal;
  resolve: () => void;
  reject: (error: Error) => void;
  onAbort: () => void;
}

let activeFfmpegProcesses = 0;
let activeDownloadProcesses = 0;
const ffmpegWaiters: FfmpegWaiter[] = [];

function trackDownloadProcess<T extends { once(event: string, listener: (...args: any[]) => void): unknown }>(proc: T): T {
  activeDownloadProcesses++;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    activeDownloadProcesses = Math.max(0, activeDownloadProcesses - 1);
  };
  proc.once("close", release);
  proc.once("error", release);
  return proc;
}

function makeFfmpegPermitRelease(): () => void {
  let released = false;
  return () => {
    if (released) return;
    released = true;
    while (ffmpegWaiters.length > 0) {
      const next = ffmpegWaiters.shift()!;
      next.signal.removeEventListener("abort", next.onAbort);
      if (next.signal.aborted) {
        next.reject(new Error("Cancelled"));
        continue;
      }
      // Transfer this permit directly to the next waiting job.
      next.resolve();
      return;
    }
    activeFfmpegProcesses--;
  };
}

async function acquireFfmpegPermit(jobId: number, scope?: string): Promise<() => void> {
  throwIfCancelled(jobId);
  if (activeFfmpegProcesses < ffmpegSettings.ffmpegConcurrency) {
    activeFfmpegProcesses++;
    return makeFfmpegPermitRelease();
  }

  const controller = registerAborter(jobId, scope);
  let transferredPermit: (() => void) | undefined;
  try {
    await new Promise<void>((resolve, reject) => {
      const waiter: FfmpegWaiter = {
        signal: controller.signal,
        resolve,
        reject,
        onAbort: () => {
          const index = ffmpegWaiters.indexOf(waiter);
          if (index >= 0) ffmpegWaiters.splice(index, 1);
          controller.signal.removeEventListener("abort", waiter.onAbort);
          reject(new Error("Cancelled"));
        },
      };
      controller.signal.addEventListener("abort", waiter.onAbort, { once: true });
      ffmpegWaiters.push(waiter);
    });
    transferredPermit = makeFfmpegPermitRelease();
    throwIfCancelled(jobId);
    return transferredPermit;
  } catch (error) {
    transferredPermit?.();
    throw error;
  } finally {
    releaseAborter(jobId, controller, scope);
  }
}

async function spawnFfmpegLimited(jobId: number, args: string[], scope?: string): Promise<ReturnType<typeof spawn>> {
  const releasePermit = await acquireFfmpegPermit(jobId, scope);
  try {
    const proc = registerProc(jobId, spawn(getFfmpegBinary(), args), scope);
    proc.once("close", releasePermit);
    proc.once("error", releasePermit);
    return proc;
  } catch (error) {
    releasePermit();
    throw error;
  }
}

// ─── Cookies enabled state (togglable via settings) ───────────────────────

let _cookiesEnabled = true;
export function setCookiesEnabled(enabled: boolean): void { _cookiesEnabled = enabled; }
export function getCookiesEnabled(): boolean { return _cookiesEnabled; }

// ─── Generic retry helper (for 403/429/transient errors) ─────────────────

async function withRetry<T>(
  fn: () => Promise<T>,
  retries = 3,
  baseDelayMs = 2000,
  label = "",
): Promise<T> {
  let lastErr: Error = new Error("Unknown");
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (e: any) {
      lastErr = e;
      const msg: string = e?.message ?? "";
      // Never retry a cancellation — propagate immediately
      if (msg === "Cancelled" || msg.includes("Cancelled")) throw e;
      if (attempt === retries) break;
      // Retry everything except hard "not available" signals that won't change
      const isFatal = isPermanentAvailabilityError(msg);
      if (isFatal) break;
      const delay = Math.min(baseDelayMs * attempt, 8000);
      logger.warn({ attempt, retries, label, err: msg, delayMs: delay }, "Retrying after error");
      await new Promise((r) => setTimeout(r, delay));
    }
  }
  throw lastErr;
}

function isPermanentAvailabilityError(message: string): boolean {
  return /private video|video is private|members[\s.-]*only|sign in to confirm|not available in your country|video (?:is )?unavailable|removed by (?:the )?uploader/i.test(message);
}

function cancelJob(jobId: number): void {
  const job = activeJobs.get(jobId);
  if (!job) return;
  job.cancelled = true;
  for (const proc of job.procs) {
    signalProcess(proc, "SIGTERM");
  }
  for (const ctrl of job.aborters) {
    try { ctrl.abort(); } catch (_) {}
  }
  job.procs.clear();
  job.aborters.clear();
  if (youtubePlaylistQueue.cancel(jobId) || otherPlaylistQueue.cancel(jobId)) activeJobs.delete(jobId);
  // Keep the cancellation marker until the runner's finally block. This is
  // important for queued playlists and also lets an active runner observe the
  // cancellation instead of reporting a process kill as a generic failure.
}

function isYouTubePlaylistOperation(
  job: Pick<Conversion, "youtubeUrl" | "sourceUrls">,
): boolean {
  const urls = Array.isArray(job.sourceUrls) && job.sourceUrls.length > 0
    ? job.sourceUrls
    : [job.youtubeUrl];
  return (isYouTubeChannelUrl(job.youtubeUrl) && Boolean(job.sourceUrls?.length))
    || urls.some((url) => Boolean(extractYouTubePlaylistId(url)))
    || (urls.length > 1 && urls.every((url) => isYouTubeUrl(url)));
}

// ─── Timeout helper for frozen tracks ────────────────────────────────────────

type TrackActivity = { lastAt: number };

async function withTrackTimeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
  scope?: string,
  activity?: TrackActivity,
): Promise<T> {
  const startedAt = Date.now();
  // Callers bump activity.lastAt from their progress callbacks. A long track
  // that keeps downloading/encoding must not be killed just for being long;
  // only a track silent for `ms` (or one running absurdly long overall) dies.
  if (activity) activity.lastAt = startedAt;
  const overallCapMs = ms * 4;
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Once the timeout fires we SIGTERM the scope, and the attempt then rejects
  // almost immediately (ffmpeg exits 255 on SIGTERM with no stderr; yt-dlp
  // dies without an ERROR line). That rejection must not win the race during
  // the grace period — the timeout error is the truthful one.
  const guarded = promise.catch((err) => {
    if (timedOut) return new Promise<never>(() => {});
    throw err;
  });
  const timeoutPromise = new Promise<never>((_, reject) => {
    const check = () => {
      const now = Date.now();
      const idleFor = activity ? now - activity.lastAt : now - startedAt;
      if (idleFor >= ms || now - startedAt >= overallCapMs) {
        timedOut = true;
        // Actually stop the attempt — merely abandoning the promise left orphan
        // yt-dlp/ffmpeg processes holding permits and CPU, cascading timeouts
        // into every later track.
        if (scope) killTrackScope(scope);
        // Brief grace so the killed attempt can unwind (close its pipes, unlink
        // its .part file) before a retry starts writing the same output path.
        const message = idleFor >= ms
          ? `Track timed out after ${Math.round(ms / 1000)}s with no progress: ${label}`
          : `Track timed out after ${Math.round((now - startedAt) / 1000)}s: ${label}`;
        const grace = setTimeout(() => reject(new Error(message)), 1500);
        grace.unref?.();
        return;
      }
      timer = setTimeout(check, 5000);
      timer.unref?.();
    };
    timer = setTimeout(check, Math.min(5000, ms));
    timer.unref?.();
  });
  try {
    return await Promise.race([guarded, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function getPythonPath(): string {
  // Use the workspace's stable Python runtime. The old nix-profile Python 3.10
  // candidate can be an unreleased/broken build that segfaults before yt-dlp
  // starts, which surfaces as the misleading "exit code null" error.
  return getPythonBinary();
}

function isAria2cAvailable(): boolean {
  if (aria2cAvailable !== undefined) return aria2cAvailable;
  try {
    execFileSync(getAria2cBinary(), ["--version"], { stdio: "ignore", timeout: 2000 });
    aria2cAvailable = true;
  } catch {
    aria2cAvailable = false;
  }
  return aria2cAvailable;
}

function getAria2cArgs(): string[] {
  if (!aria2cSettings.aria2cEnabled || !isAria2cAvailable()) return [];
  // Use the single "Other sites connections" setting for every non-YouTube
  // download path, so there is no conflicting split-count control.
  const splits = Math.max(1, networkSettings.otherHttpConnections);
  return [
    "--downloader", "aria2c",
    "--downloader", "dash,m3u8:native",
    "--downloader-args",
    // aria2c's c-ares async resolver intermittently rejects googlevideo
    // hostnames under parallel downloads (exit 19 / "Domain name not found");
    // the system resolver is reliable here.
    `aria2c:-c -x${splits} -s${splits} -k1M --async-dns=false --file-allocation=none --auto-file-renaming=false --allow-overwrite=true`,
  ];
}

// Older saved settings can still contain these modes. Treat all of them as
// yt-dlp-only requests, but never pin a player client; yt-dlp owns that fallback.
const YOUTUBE_YTDLP_MODES = new Set([
  "best", "android", "ios", "tv", "mweb", "android_testsuite", "direct",
]);

// ─── Direct media links (bypass yt-dlp's generic webpage probe) ─────────────
// yt-dlp's generic extractor fetches the URL as a webpage first. Many CDNs and
// file hosts answer that probe with HTTP 403 while still serving the media, so
// direct links are downloaded with curl instead.

const DIRECT_MEDIA_EXTS = new Set([
  // Audio
  ".mp3", ".m4a", ".aac", ".opus", ".ogg", ".oga", ".flac", ".wav", ".wma",
  ".aiff", ".aif", ".ape", ".wv", ".dsf", ".dts",
  // Video (audio is extracted afterwards)
  ".mp4", ".m4v", ".webm", ".mkv", ".mov", ".avi", ".flv", ".f4v", ".wmv",
  ".mpg", ".mpeg", ".ts", ".vob", ".3gp", ".ogv", ".divx", ".xvid", ".rm",
  ".rmvb", ".asf", ".dv",
]);

/** True when the URL itself points at a media file, so no page extraction is needed. */
function isDirectMediaUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return DIRECT_MEDIA_EXTS.has(extname(decodeURIComponent(parsed.pathname)).toLowerCase());
  } catch {
    return false;
  }
}

/** Turn a yt-dlp output template into a concrete path for a direct download. */
function resolveDirectOutputPath(outputTemplate: string, url: string): string {
  let ext = ".bin";
  try {
    ext = extname(decodeURIComponent(new URL(url).pathname)) || ".bin";
  } catch {
    // Keep .bin for URLs without a usable path.
  }
  return outputTemplate
    .replace(/\.%\(ext\)s/gi, ext)
    .replace(/%\([^)]*\)s/g, "");
}

/** Derive a readable title from a direct media URL's filename. */
function titleFromDirectMediaUrl(url: string): string {
  try {
    const name = basename(decodeURIComponent(new URL(url).pathname));
    const withoutExt = name.replace(/\.[^.]+$/, "");
    return withoutExt.replace(/[_\-.]+/g, " ").replace(/\s+/g, " ").trim();
  } catch {
    return "";
  }
}

function isMediaContentType(contentType: string | null): boolean {
  if (!contentType) return false;
  const value = contentType.toLowerCase();
  return value.startsWith("audio/")
    || value.startsWith("video/")
    || value.startsWith("application/octet-stream")
    || value.startsWith("application/mp4")
    || value.startsWith("application/ogg");
}

/**
 * HEAD-probe a URL with browser-like headers to learn its size and type.
 * Returns nulls when the server does not answer usefully.
 */
function probeRemoteMedia(
  url: string,
  userAgent: string,
  referer: string,
): Promise<{ sizeBytes: number | null; contentType: string | null }> {
  return new Promise((resolve) => {
    const args = [
      "-sIL", "--max-time", "20",
      "-A", userAgent,
      ...(referer ? ["-e", referer] : []),
      url,
    ];
    const proc = spawn(getCurlBinary(), args, { stdio: ["ignore", "pipe", "ignore"] });
    let out = "";
    proc.stdout?.on("data", (chunk: Buffer) => { out += chunk.toString(); });
    const finish = () => {
      const lengthMatches = [...out.matchAll(/^content-length:\s*(\d+)/gim)];
      const size = lengthMatches.length ? Number(lengthMatches[lengthMatches.length - 1][1]) : NaN;
      const typeMatches = [...out.matchAll(/^content-type:\s*([^\r\n]+)/gim)];
      const contentType = typeMatches.length
        ? typeMatches[typeMatches.length - 1][1].split(";")[0].trim().toLowerCase()
        : null;
      resolve({
        sizeBytes: Number.isFinite(size) && size > 0 ? size : null,
        contentType,
      });
    };
    proc.on("close", finish);
    proc.on("error", () => resolve({ sizeBytes: null, contentType: null }));
  });
}

interface CurlAttemptOptions {
  userAgent: string | null;
  referer: string | null;
  http11?: boolean;
}

/** Read the final `Content-Length` from a curl `-D` header dump. */
function readContentLengthFromHeaderDump(path: string): number | null {
  try {
    const text = readFileSync(path, "utf8");
    const matches = [...text.matchAll(/^content-length:\s*(\d+)/gim)];
    if (!matches.length) return null;
    const size = Number(matches[matches.length - 1][1]);
    return Number.isFinite(size) && size > 0 ? size : null;
  } catch {
    return null;
  }
}

/**
 * Download a direct media URL with curl. Handles 403-prone hosts by retrying
 * with different header profiles (browser-like, plain, HTTP/1.1), resumes
 * `.part` files, and reports progress from the growing file size so the UI
 * never appears stuck.
 */
function isArchiveOrgHost(url: string): boolean {
  try {
    const host = new URL(url).hostname.toLowerCase();
    return host === "archive.org" || host.endsWith(".archive.org");
  } catch { return false; }
}

async function downloadDirectMedia(
  jobId: number,
  url: string,
  outputPath: string,
  onProgress?: (pct: number, statusMsg?: string) => void,
  scope?: string,
): Promise<string> {
  // Archive.org direct media files benefit enormously from aria2c's
  // multi-connection range fetcher. Connections come from the user's
  // otherHttpConnections setting (no hardcoded cap).
  if (isArchiveOrgHost(url) && isAria2cAvailable()) {
    throwIfCancelled(jobId);
    const warpProxyUrl = youtubeProxySettings.youtubeProxyEnabled
      ? (/^socks5h?:\/\//i.test(youtubeProxySettings.youtubeProxyUrl.trim())
          ? "http://127.0.0.1:8118"
          : youtubeProxySettings.youtubeProxyUrl.trim() || undefined)
      : undefined;
    onProgress?.(0, "Downloading via aria2c (multi-connection)...");
    const outcome = await runAria2cDownload(jobId, url, outputPath, {
      connections: Math.max(1, networkSettings.otherHttpConnections),
      onSummaryLine: (line) => {
        const match = line.match(/\((\d+)%\)/);
        if (match) onProgress?.(Math.min(99, Number(match[1])));
      },
    }, warpProxyUrl).catch((err) => {
      if (err instanceof Error && err.message === "Cancelled") throw err;
      return "failed" as const;
    });
    if (outcome === "ok" && isNonEmptyFile(outputPath)) {
      onProgress?.(100);
      return outputPath;
    }
    safeUnlink(outputPath);
    safeUnlink(`${outputPath}.aria2`);
  }

  let origin = "";
  try { origin = new URL(url).origin; } catch { /* no origin */ }
  const referer = origin ? `${origin}/` : null;

  const probe = await probeRemoteMedia(url, getRandomUserAgent(), referer ?? "");
  throwIfCancelled(jobId);

  const partialPath = `${outputPath}.part`;
  const headersPath = `${partialPath}.headers`;
  const canResume = existsSync(partialPath) && statSync(partialPath).size > 0;
  let resumedBytes = canResume ? statSync(partialPath).size : 0;
  // A blocked HEAD probe leaves the size unknown; the GET response headers are
  // then the only source, so keep a mutable total the poller can refine.
  let totalBytes = probe.sizeBytes;

  const runCurl = (opts: CurlAttemptOptions, resume: boolean) =>
    new Promise<{ code: number | null; signal: string | null; stderr: string }>((resolve, reject) => {
      const args = [
        "-L", "--fail", "--retry", "3", "--retry-delay", "1", "--retry-max-time", "60",
        "--connect-timeout", "20",
        ...(opts.userAgent ? ["-A", opts.userAgent] : []),
        ...(opts.referer ? ["-e", opts.referer] : []),
        ...(opts.http11 ? ["--http1.1"] : []),
        ...(resume ? ["-C", "-"] : []),
        "-D", headersPath,
        "-o", partialPath,
        url,
      ];
      const proc = trackDownloadProcess(registerProc(jobId, spawn(getCurlBinary(), args, { stdio: ["ignore", "ignore", "pipe"] }), scope));
      let stderrTail = "";
      proc.stderr?.on("data", (chunk: Buffer) => {
        stderrTail = (stderrTail + chunk.toString()).slice(-2000);
      });
      proc.on("close", (code, signal) => resolve({ code, signal, stderr: stderrTail }));
      proc.on("error", reject);
    });

  // Some CDNs 403 browser-like headers coming from datacenter IPs, while plain
  // curl requests (or HTTP/1.1) still succeed — and vice versa. Try a few
  // header profiles before reporting the host as blocked.
  const attempts: CurlAttemptOptions[] = [
    { userAgent: getRandomUserAgent(), referer },
    { userAgent: null, referer: null },
    { userAgent: getRandomUserAgent(), referer, http11: true },
  ];

  const startedAt = performance.now();
  if (onProgress) {
    const sizeLabel = totalBytes ? ` (${(totalBytes / 1024 / 1024).toFixed(1)} MB)` : "";
    onProgress(0, `Downloading directly${sizeLabel}...`);
  }

  const poll = setInterval(() => {
    if (!onProgress) return;
    try {
      if (!totalBytes) {
        const fromHeaders = readContentLengthFromHeaderDump(headersPath);
        if (fromHeaders) totalBytes = fromHeaders + resumedBytes;
      }
      const received = statSync(partialPath).size;
      if (received <= 0) return;
      if (totalBytes) {
        onProgress(Math.min((received / totalBytes) * 100, 99.5));
      } else {
        // No Content-Length anywhere: show bytes so the UI still moves.
        onProgress(0, `Downloading... ${formatBytes(received)}`);
      }
    } catch {
      // The .part file may not exist yet.
    }
  }, 500);

  try {
    let result: { code: number | null; signal: string | null; stderr: string } | null = null;
    for (let i = 0; i < attempts.length; i += 1) {
      const resume = i === 0 && canResume;
      result = await runCurl(attempts[i], resume);
      if (activeJobs.get(jobId)?.cancelled) throw new Error("Cancelled");
      if (result.code === 0) break;

      // A server that ignores Range requests rejects a resume; restart cleanly.
      if (resume && /doesn't seem to support byte ranges|range/i.test(result.stderr)) {
        logger.warn({ jobId, url }, "Server does not support resume; restarting direct download");
        safeUnlink(partialPath);
        resumedBytes = 0;
        totalBytes = probe.sizeBytes;
        result = await runCurl(attempts[i], false);
        if (activeJobs.get(jobId)?.cancelled) throw new Error("Cancelled");
        if (result.code === 0) break;
      }

      const retryable = /403|429|5\d\d/.test(result.stderr);
      if (!retryable || i === attempts.length - 1) break;
      logger.warn({ jobId, url, attempt: i + 1 }, "Direct download blocked; retrying with different headers");
      // Header profile changed, so a partial file from the previous attempt is useless.
      safeUnlink(partialPath);
      resumedBytes = 0;
      totalBytes = probe.sizeBytes;
      await new Promise((resolve) => setTimeout(resolve, 400 * (i + 1)));
      if (activeJobs.get(jobId)?.cancelled) throw new Error("Cancelled");
    }

    if (!result || result.code !== 0) {
      const detail = (result?.stderr ?? "").trim().split("\n").pop();
      if (result && /403/.test(result.stderr)) {
        throw new Error(
          `The file host blocked this download (HTTP 403). It may be rate-limiting this network; try again in a minute.${detail ? ` (${detail})` : ""}`,
        );
      }
      throw new Error(
        `Direct download failed (curl ${result?.code ?? result?.signal})${detail ? `: ${detail}` : ""}`,
      );
    }
  } finally {
    clearInterval(poll);
    safeUnlink(headersPath);
  }

  const seconds = ((performance.now() - startedAt) / 1000).toFixed(3);
  const bytes = isNonEmptyFile(partialPath) ? statSync(partialPath).size : 0;
  // eslint-disable-next-line no-console
  console.log(`[timing] direct download job=${jobId} seconds=${seconds} bytes=${bytes} url=${url}`);

  if (!isNonEmptyFile(partialPath)) {
    safeUnlink(partialPath);
    throw new Error("Direct download produced an empty file");
  }

  moveFileCrossDevice(partialPath, outputPath);
  onProgress?.(100);
  return outputPath;
}

function runYtDlp(args: string[], extraArgs: string[] = []): ReturnType<typeof spawn> {
  const cookieArgs = (_cookiesEnabled && existsSync(COOKIES_FILE) && !extraArgs.includes("--no-cookies")) ? ["--cookies", COOKIES_FILE] : [];
  // Keep yt-dlp's own UA for YouTube so player-client and media-CDN headers stay aligned.
  // Continue rotating browser UAs for other extractors.
  const isYoutubeRequest = args.some((arg) => isYouTubeUrl(arg));
  const uaArgs = extraArgs.some(a => a === "--user-agent") || isYoutubeRequest
    ? []
    : ["--user-agent", getRandomUserAgent()];
  // Current yt-dlp builds disable JavaScript runtimes unless one is explicitly enabled.
  // YouTube then exposes only storyboards, so select the installed Node runtime for YouTube.
  // The EJS solver scripts also have to be fetched once (`ejs:github`); without
  // them yt-dlp cannot solve the `n` signature challenge and YouTube answers
  // with storyboards only, which surfaces as "Requested format is not available".
  // The scripts are cached in ~/.cache/yt-dlp/challenge-solver after the first run.
  const jsRuntimeArgs = isYoutubeRequest
    ? [
        ...(extraArgs.includes("--js-runtimes") ? [] : ["--js-runtimes", "node"]),
        ...(extraArgs.includes("--remote-components") ? [] : ["--remote-components", "ejs:github"]),
      ]
    : [];
  // Always add geo-bypass unless already present
  const geoArgs = extraArgs.includes("--geo-bypass") ? [] : ["--geo-bypass"];
  // Avoid format-availability probes and noisy warnings unless explicitly overridden.
  const perfArgs = [
    ...(extraArgs.some((arg) => arg === "--no-check-formats" || arg === "--check-formats") ? [] : ["--no-check-formats"]),
    ...(extraArgs.includes("--no-warnings") ? [] : ["--no-warnings"]),
  ];
  const finalArgs = [...cookieArgs, ...uaArgs, ...geoArgs, ...perfArgs, ...jsRuntimeArgs, ...extraArgs, ...args];
  // Detach into a new process group on POSIX so aria2c grandchildren can be
  // killed together with yt-dlp (see signalProcess / killTrackScope).
  const spawnOpts = process.platform !== "win32" ? { detached: true } : {};
  // Execute the yt-dlp binary directly. The bundled/uv binary has its own
  // Python environment; running it via system python3 breaks (e.g. missing yt_dlp module).
  const proc = spawn(getYtDlpBinary(), finalArgs, spawnOpts);
  if (process.platform !== "win32") processGroupProcs.add(proc);
  return proc;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * Human-facing playlist track name: zero-padded position plus the real title,
 * e.g. `001 - Song Name`. Padding keeps every archive member in natural order.
 */
function numberedTrackName(index: number, title: string): string {
  return `${String(index + 1).padStart(3, "0")} - ${sanitizeDownloadFilename(title)}`;
}

/** Derive the user-facing archive name from an internal playlist track file. */
function playlistTrackArchiveEntry(filePath: string, fallbackIndex: number): { path: string; name: string } {
  const base = basename(filePath).replace(/\.mp3$/i, "");
  const match = /^\d+_(\d{3,})_(.*)$/.exec(base);
  const index = match ? Math.max(0, Number(match[1]) - 1) : fallbackIndex;
  const title = match?.[2] || base;
  return { path: filePath, name: `${numberedTrackName(index, title)}.mp3` };
}

function playlistTrackOutputPath(
  operationId: number,
  index: number,
  title: string,
  storageMode: StorageMode | null | undefined = "persistent",
): string {
  return join(
    uploadsDirFor(storageMode),
    playlistTrackFilename(operationId, index, sanitizeFilename(title)),
  );
}

function isPlaylistRetryParent(parent: Conversion | undefined): parent is Conversion {
  return !!parent?.isPlaylist
    && !parent.youtubeUrl.startsWith("bundle://")
    && !isArchiveUrl(parent.youtubeUrl)
    && !(parent.sourceUrls && parent.sourceUrls.length > 1);
}

async function conversionOutputPath(job: Conversion, title: string): Promise<string> {
  if (job.retryOfConversionId !== null && job.retryOfItemIndex !== null) {
    const [parent] = await db.select().from(conversionsTable)
      .where(eq(conversionsTable.id, job.retryOfConversionId));
    if (isPlaylistRetryParent(parent)) {
      return playlistTrackOutputPath(
        job.retryOfConversionId,
        job.retryOfItemIndex,
        title,
        parent.storageMode,
      );
    }
  }
  return join(jobUploadsDir(job), `${job.id}_${sanitizeFilename(title)}.mp3`);
}

function contentDisposition(filename: string): string {
  const asciiOnly = filename.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  const encoded = encodeURIComponent(filename).replace(/'/g, "%27");
  return `attachment; filename="${asciiOnly}"; filename*=UTF-8''${encoded}`;
}

function cleanJobFiles(jobId: number, storageMode?: StorageMode | null): void {
  const directories = storageMode
    ? [uploadsDirFor(storageMode)]
    : [PERSISTENT_UPLOADS_DIR, TEMPORARY_UPLOADS_DIR];
  for (const directory of directories) {
    try {
      const files = readdirSync(directory).filter(f => f.startsWith(`${jobId}_`) || f.startsWith(`${jobId}-`));
      for (const f of files) {
        try { unlinkSync(join(directory, f)); } catch (_) {}
      }
    } catch (_) {}
  }
}

function safeUnlink(f: string): void {
  try { if (f && existsSync(f)) unlinkSync(f); } catch (_) {}
}

function moveFileCrossDevice(sourcePath: string, targetPath: string): void {
  try {
    renameSync(sourcePath, targetPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error;
    // `/tmp` is often a different filesystem from the persistent home disk.
    copyFileSync(sourcePath, targetPath);
    unlinkSync(sourcePath);
  }
}

function isNonEmptyFile(filePath: string): boolean {
  try {
    return statSync(filePath).isFile() && statSync(filePath).size > 0;
  } catch {
    return false;
  }
}

function findCompletedMultiFile(
  jobId: number,
  itemIndex: number,
  storageMode?: StorageMode | null,
): string | undefined {
  const directory = uploadsDirFor(storageMode);
  try {
    const prefix = `${jobId}_multi${itemIndex}_`;
    const match = readdirSync(directory)
      .filter((file) => file.startsWith(prefix) && file.endsWith(".mp3") && !file.endsWith(".part.mp3"))
      .sort()[0];
    if (!match) return undefined;
    const path = join(directory, match);
    return isNonEmptyFile(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

function removeStaleMultiPartialMp3Files(
  jobId: number,
  itemIndex: number,
  storageMode?: StorageMode | null,
): void {
  const directory = uploadsDirFor(storageMode);
  try {
    const prefix = `${jobId}_multi${itemIndex}_`;
    for (const file of readdirSync(directory)) {
      if (file.startsWith(prefix) && file.endsWith(".part.mp3")) safeUnlink(join(directory, file));
    }
  } catch {}
}

function findYtDlpOutput(outputTemplate: string): string | undefined {
  const prefix = basename(outputTemplate).replace(/%\([^)]+\)s/g, "");
  try {
    const match = readdirSync(dirname(outputTemplate))
      .filter((file) => file.startsWith(prefix) && !file.includes(".part"))
      .sort()[0];
    if (!match) return undefined;
    const path = join(dirname(outputTemplate), match);
    return isNonEmptyFile(path) ? path : undefined;
  } catch {
    return undefined;
  }
}

function isValidZip(filePath: string): boolean {
  return verifyZipFile(filePath);
}

function archiveDownloadProgressValues(pct: number): { statusLabel: string; progress: number } {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  return {
    statusLabel: `Downloading archive... ${clamped}%`,
    progress: 3 + Math.round((clamped / 100) * 17),
  };
}

function reportArchiveDownloadProgress(jobId: number, pct: number, lastPct: { value: number }): void {
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  if (clamped === lastPct.value) return;
  lastPct.value = clamped;
  void db.update(conversionsTable)
    .set(archiveDownloadProgressValues(clamped))
    .where(eq(conversionsTable.id, jobId))
    .coalesce(`conversion:${jobId}`)
    .catch(() => {});
}

type AriaDownloadOutcome = "ok" | "failed";

interface AriaDownloadOptions {
  checksumMd5?: string | null;
  onSummaryLine?: (line: string) => void;
  connections?: number;
}

/** Verify that outbound traffic is actually routed through Cloudflare WARP.
 *  Fetches the Cloudflare trace endpoint and requires `warp=on` or
 *  `warp=plus`. Throws if WARP is bypassed/disconnected so archive.org
 *  downloads never leak outside the intended tunnel. */
async function verifyWarpRouting(): Promise<void> {
  const proxyUrl = youtubeProxySettings.youtubeProxyEnabled
    ? youtubeProxySettings.youtubeProxyUrl.trim()
    : "";
  const bridgeUrl = /^socks5h?:\/\//i.test(proxyUrl) ? "http://127.0.0.1:8118" : proxyUrl;
  const effectiveProxy = bridgeUrl || proxyUrl;
  let body = "";
  try {
    const args = ["-sS", "--max-time", "10"];
    if (effectiveProxy) args.push("--proxy", effectiveProxy);
    args.push("https://www.cloudflare.com/cdn-cgi/trace");
    body = execFileSync(getCurlBinary(), args, { encoding: "utf8", timeout: 12_000 });
  } catch (err) {
    throw new Error(`Cloudflare WARP pre-flight failed: ${(err as Error).message}`);
  }
  if (!/warp=(on|plus)\b/.test(body)) {
    throw new Error(
      "Cloudflare WARP is not active (trace did not report warp=on/plus); aborting archive.org download to avoid bypassing WARP.",
    );
  }
}

/** Run one aria2c download (resumable, multi-connection) to an exact path. */
function runAria2cDownload(
  jobId: number,
  url: string,
  targetPath: string,
  options: AriaDownloadOptions = {},
  warpProxyUrl?: string,
): Promise<AriaDownloadOutcome> {
  const httpConnections = Math.max(1, networkSettings.otherHttpConnections);
  const conns = options.connections ?? httpConnections;
  const args = [
    "--no-conf=true",
    "-c",
    `--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36`,
    "--check-certificate=false",
    `-x${conns}`,
    `-s${conns}`,
    "-k1M",
    "--min-split-size=1M",
    "--file-allocation=none",
    "--auto-file-renaming=false",
    "--allow-overwrite=true",
    "--enable-http-keep-alive=true",
    "--enable-http-pipelining=true",
    "--http-accept-gzip=true",
    `--summary-interval=${options.onSummaryLine ? 1 : 0}`,
    "--enable-color=false",
    "--console-log-level=error",
    "--max-tries=8",
    "--retry-wait=2",
    "--timeout=30",
    "--connect-timeout=15",
    // Avoid aria2c's flaky async c-ares lookup under concurrent downloads.
    "--async-dns=false",
    ...(options.checksumMd5 ? [`--checksum=md5=${options.checksumMd5}`] : []),
    ...(warpProxyUrl && /^https?:\/\//i.test(warpProxyUrl) ? [`--all-proxy=${warpProxyUrl}`] : []),
    "-d", dirname(targetPath),
    "-o", basename(targetPath),
    url,
  ];

  return new Promise<AriaDownloadOutcome>((resolve, reject) => {
    const proc = trackDownloadProcess(registerProc(jobId, spawn(getAria2cBinary(), args, { stdio: ["ignore", "pipe", "pipe"] })));
    let lineBuffer = "";
    let stderrTail = "";

    const consumeLine = (line: string) => { recordDownloadLine(jobId, line); options.onSummaryLine?.(line); };

    proc.stdout?.setEncoding("utf8");
    proc.stdout?.on("data", (chunk: string) => {
      lineBuffer += chunk;
      const lines = lineBuffer.split("\n");
      lineBuffer = lines.pop() ?? "";
      for (const line of lines) consumeLine(line);
    });
    proc.stderr?.setEncoding("utf8");
    proc.stderr?.on("data", (chunk: string) => {
      stderrTail = (stderrTail + chunk).slice(-2000);
    });
    proc.on("error", (error) => {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        logger.warn({ jobId, url, err: error.message }, "aria2c download could not start");
      }
      resolve("failed");
    });
    proc.on("close", (code, signal) => {
      consumeLine(lineBuffer);
      if (activeJobs.get(jobId)?.cancelled) {
        reject(new Error("Cancelled"));
        return;
      }
      if (code === 0) {
        resolve("ok");
        return;
      }
      const detail = (stderrTail.trim() || lineBuffer.trim()).split("\n").pop();
      logger.warn({ jobId, url, code, signal, detail }, "aria2c download failed");
      resolve("failed");
    });
  });
}

type ArchiveAriaOutcome = "ok" | "unavailable" | "failed";

/**
 * Download a static archive with aria2c's multi-connection range fetcher.
 *
 * Static archives (including Archive.org `/download/` ZIPs) return the same
 * bytes for every range and benefit hugely from parallel connections. Returns
 * "unavailable"/"failed" when the caller should fall back to the single-stream
 * path (the caller owns partial-file cleanup).
 */
function downloadArchiveWithAria2c(
  jobId: number,
  url: string,
  partialPath: string,
): Promise<ArchiveAriaOutcome> {
  if (!isAria2cAvailable()) return Promise.resolve("unavailable");
  if (activeJobs.get(jobId)?.cancelled) return Promise.reject(new Error("Cancelled"));
  const warpProxyUrl = youtubeProxySettings.youtubeProxyEnabled
    ? (/^socks5h?:\/\//i.test(youtubeProxySettings.youtubeProxyUrl.trim())
        ? "http://127.0.0.1:8118"
        : youtubeProxySettings.youtubeProxyUrl.trim() || undefined)
    : undefined;
  const lastPct = { value: -1 };
  return (async () => {
    await verifyWarpRouting();
    return runAria2cDownload(jobId, url, partialPath, {
      onSummaryLine: (line) => {
        const match = line.match(/\[#\w+\s+[^)]*\((\d+)%\)/);
        if (match) reportArchiveDownloadProgress(jobId, Number(match[1]), lastPct);
      },
    }, warpProxyUrl);
  })().then((outcome): ArchiveAriaOutcome => (outcome === "ok" ? "ok" : "failed"));
}

function fileMd5Hex(filePath: string): Promise<string> {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash("md5");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolvePromise(hash.digest("hex")));
  });
}

async function downloadArchiveOrgFile(
  jobId: number,
  file: ArchiveOrgCompressFile,
  targetPath: string,
  connections?: number,
): Promise<void> {
  mkdirSync(dirname(targetPath), { recursive: true });
  const controlPath = `${targetPath}.aria2`;

  // Cloudflare WARP pre-flight: ensure archive.org traffic stays tunneled.
  await verifyWarpRouting();

  // Resume: trust only a complete file with no aria2c control file, and verify
  // its checksum when the metadata provides one.
  if (isNonEmptyFile(targetPath) && !existsSync(controlPath)) {
    const sizeOk = file.sizeBytes === null || statSync(targetPath).size === file.sizeBytes;
    if (sizeOk && (!file.md5 || await fileMd5Hex(targetPath) === file.md5)) return;
  }

  const warpProxyUrl = youtubeProxySettings.youtubeProxyEnabled
    ? (/^socks5h?:\/\//i.test(youtubeProxySettings.youtubeProxyUrl.trim())
        ? "http://127.0.0.1:8118"
        : youtubeProxySettings.youtubeProxyUrl.trim() || undefined)
    : undefined;

  for (let attempt = 0; attempt < 2; attempt += 1) {
    throwIfCancelled(jobId);
    const outcome = await runAria2cDownload(jobId, file.url, targetPath, { checksumMd5: file.md5, connections: connections ?? 8 }, warpProxyUrl);
    throwIfCancelled(jobId);
    if (outcome === "ok") {
      if (file.sizeBytes !== null && (!isNonEmptyFile(targetPath) || statSync(targetPath).size !== file.sizeBytes)) {
        throw new Error(`Archive.org file "${file.name}" was incomplete after download; retry to resume`);
      }
      return;
    }
    // Drop a failed or checksum-mismatched attempt before retrying cleanly.
    safeUnlink(targetPath);
    safeUnlink(controlPath);
  }
  throw new Error(`Could not download "${file.name}" from Archive.org; retry to resume`);
}

/** Worker pool that stops taking new items after the first failure. */
async function runDownloadPool<T>(
  items: readonly T[],
  concurrency: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  let failure: unknown = null;
  const worker = async () => {
    while (!failure) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      try {
        await fn(items[index]!);
      } catch (error) {
        if (!failure) failure = error;
        return;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, () => worker()));
  if (failure) throw failure;
}

/**
 * Archive.org `/compress/...zip` URLs build a fresh ZIP on every request with
 * a different entry order and timestamps, so range/parallel downloads of that
 * ZIP produce corrupt output. Download the underlying static item files
 * instead (parallel, checksum-verified, resumable) for `runArchiveConversion`.
 */
async function downloadArchiveOrgCompressToDir(
  jobId: number,
  source: ArchiveOrgCompressSource,
  extractDir: string,
  onFileCompleted?: (targetPath: string, index: number) => void,
): Promise<boolean> {
  if (!isAria2cAvailable()) return false;
  const ctrl = registerAborter(jobId);
  let payload: unknown;
  try {
    const metadataUrl = `https://archive.org/metadata/${encodeURIComponent(source.identifier)}`;
    const response = await fetch(metadataUrl, { signal: ctrl.signal });
    if (!response.ok) {
      logger.warn(
        { jobId, identifier: source.identifier, status: response.status },
        "Could not read Archive.org metadata; falling back to ZIP download",
      );
      return false;
    }
    payload = await response.json();
  } catch (error) {
    if (activeJobs.get(jobId)?.cancelled) throw new Error("Cancelled");
    logger.warn(
      { jobId, identifier: source.identifier, err: (error as Error).message },
      "Archive.org metadata request failed; falling back to ZIP download",
    );
    return false;
  } finally {
    releaseAborter(jobId, ctrl);
  }

  const files = selectArchiveOrgCompressFiles(
    source.identifier,
    (payload as { files?: unknown } | null)?.files,
    source.formats,
  );
  const downloads = files
    .map((file) => ({ file, targetPath: archiveOrgMemberTarget(extractDir, file.name) }))
    .filter((item): item is { file: ArchiveOrgCompressFile; targetPath: string } => item.targetPath !== null);
  if (downloads.length === 0) return false;

  const httpConnections = Math.max(1, networkSettings.otherHttpConnections);
  const fileConcurrency = Math.min(downloads.length, httpConnections);
  const perFileConns = Math.max(1, Math.floor(httpConnections / fileConcurrency));

  // Build an aria2c input file for a single batched process.
  const inputFile = join(extractDir, ".gmp3-aria2-input.txt");
  const lines: string[] = [];
  for (const { file, targetPath } of downloads) {
    lines.push(file.url);
    lines.push(`  dir=${dirname(targetPath)}`);
    lines.push(`  out=${basename(targetPath)}`);
    if (file.md5) lines.push(`  checksum=md5=${file.md5}`);
    lines.push("");
  }
  writeFileSync(inputFile, lines.join("\n"));

  const warpProxyUrl = youtubeProxySettings.youtubeProxyEnabled
    ? (/^socks5h?:\/\//i.test(youtubeProxySettings.youtubeProxyUrl.trim())
        ? "http://127.0.0.1:8118"
        : youtubeProxySettings.youtubeProxyUrl.trim() || undefined)
    : undefined;

  const args = [
    "--no-conf=true",
    `--user-agent=Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36`,
    "--check-certificate=false",
    "-i", inputFile,
    `-j${fileConcurrency}`, `-x${perFileConns}`, `-s${perFileConns}`, "-k1M",
    "--min-split-size=1M",
    "--file-allocation=none",
    "--auto-file-renaming=false",
    "--allow-overwrite=true",
    "--enable-http-keep-alive=true",
    "--enable-http-pipelining=true",
    "--http-accept-gzip=true",
    "--max-tries=8",
    "--retry-wait=2",
    "--timeout=30",
    "--connect-timeout=15",
    "--async-dns=false",
    ...(warpProxyUrl && /^https?:\/\//i.test(warpProxyUrl) ? [`--all-proxy=${warpProxyUrl}`] : []),
    "--console-log-level=error",
    "--summary-interval=0",
    "--enable-color=false",
  ];

  const hasAllSizes = downloads.every((item) => item.file.sizeBytes !== null);
  const totalBytes = downloads.reduce((sum, item) => sum + (item.file.sizeBytes ?? 0), 0);
  const lastPct = { value: -1 };

  logger.info(
    { jobId, identifier: source.identifier, files: downloads.length, fileConcurrency, perFileConns },
    "Downloading Archive.org item files via single batched aria2c process",
  );

  const enqueuedFiles = new Set<string>();
  const progressTimer = setInterval(() => {
    let completed = 0;
    for (const { file, targetPath } of downloads) {
      if (isNonEmptyFile(targetPath) && !existsSync(`${targetPath}.aria2`)) {
        completed += file.sizeBytes ?? statSync(targetPath).size;
        if (onFileCompleted && !enqueuedFiles.has(targetPath)) {
          enqueuedFiles.add(targetPath);
          const idx = downloads.findIndex((d) => d.targetPath === targetPath);
          try { onFileCompleted(targetPath, idx >= 0 ? idx : -1); } catch {}
        }
      } else if (existsSync(targetPath)) {
        try { completed += statSync(targetPath).size; } catch {}
      }
    }
    const pct = hasAllSizes && totalBytes > 0
      ? (completed / totalBytes) * 100
      : (downloads.filter(({ targetPath }) => isNonEmptyFile(targetPath) && !existsSync(`${targetPath}.aria2`)).length / downloads.length) * 100;
    reportArchiveDownloadProgress(jobId, pct, lastPct);
  }, 1000);

  await new Promise<void>((resolve, reject) => {
    const proc = trackDownloadProcess(registerProc(jobId, spawn(getAria2cBinary(), args, { stdio: ["ignore", "pipe", "pipe"] })));
    let stderrTail = "";
    proc.stderr?.setEncoding("utf8");
    proc.stderr?.on("data", (chunk: string) => { stderrTail = (stderrTail + chunk).slice(-2000); });
    proc.on("error", (err) => { clearInterval(progressTimer); reject(err); });
    proc.on("close", (code) => {
      clearInterval(progressTimer);
      if (activeJobs.get(jobId)?.cancelled) { reject(new Error("Cancelled")); return; }
      if (code === 0) { resolve(); return; }
      const succeeded = downloads.filter(({ targetPath }) => isNonEmptyFile(targetPath) && !existsSync(`${targetPath}.aria2`)).length;
      if (succeeded > 0) {
        logger.warn({ jobId, code, succeeded, total: downloads.length, stderr: stderrTail.slice(-500) }, "aria2c batch partially failed; proceeding with completed files");
        resolve();
        return;
      }
      reject(new Error(`aria2c batch failed (code ${code}): ${stderrTail.slice(-200)}`));
    });
  });

  for (const { file, targetPath } of downloads) {
    if (!isNonEmptyFile(targetPath)) {
      throw new Error(`Archive.org file "${file.name}" missing after batch download`);
    }
    if (onFileCompleted && !enqueuedFiles.has(targetPath)) {
      enqueuedFiles.add(targetPath);
      const idx = downloads.findIndex((d) => d.targetPath === targetPath);
      try { onFileCompleted(targetPath, idx >= 0 ? idx : -1); } catch {}
    }
  }
  try { unlinkSync(inputFile); } catch {}
  reportArchiveDownloadProgress(jobId, 100, lastPct);
  throwIfCancelled(jobId);
  return true;
}

async function downloadArchiveToFile(jobId: number, url: string, archivePath: string): Promise<void> {
  const partialPath = `${archivePath}.part`;
  const ariaControlPath = `${partialPath}.aria2`;

  // A previous attempt may have finished writing before the atomic rename.
  if (isValidZip(partialPath)) {
    safeUnlink(ariaControlPath);
    renameSync(partialPath, archivePath);
    return;
  }

  // The dynamic Archive.org compress ZIP changes on every request, so parallel
  // range pieces would not belong to the same archive. Keep it on one stream.
  const isDynamicCompressZip = parseArchiveOrgCompressUrl(url) !== null;

  // Retry the parallel aria2c download a few times before falling back to the
  // slow single-stream fetch. Archive.org throttles single connections to
  // ~0.3 MB/s, while parallel range requests complete much faster. A single
  // transient aria2c failure should not condemn the whole download to that
  // slow path.
  let ariaOutcome: ArchiveAriaOutcome = "unavailable";
  if (!isDynamicCompressZip) {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        ariaOutcome = await downloadArchiveWithAria2c(jobId, url, partialPath);
      } catch (err) {
        // "Cancelled" rejections must propagate so the job stops immediately.
        if (err instanceof Error && err.message === "Cancelled") throw err;
        ariaOutcome = "failed";
      }
      if (ariaOutcome === "ok" && isValidZip(partialPath)) {
        safeUnlink(ariaControlPath);
        renameSync(partialPath, archivePath);
        return;
      }
      if (activeJobs.get(jobId)?.cancelled) throw new Error("Cancelled");
      // aria2c writes sparse multi-segment files that a sequential fetch
      // cannot append to; clear them before retrying or falling back.
      safeUnlink(partialPath);
      safeUnlink(ariaControlPath);
      if (attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, 1500));
      }
    }
    if (ariaOutcome !== "ok") {
      logger.warn({ jobId, url, attempts: 3 }, "Parallel archive download failed; falling back to single stream");
    }
  }

  throwIfCancelled(jobId);
  if (ariaOutcome !== "unavailable" || existsSync(ariaControlPath)) {
    // aria2c writes sparse multi-segment files, which a sequential fetch
    // cannot append to; clear them before the single-stream fallback.
    safeUnlink(partialPath);
    safeUnlink(ariaControlPath);
  }

  const existingBytes = isNonEmptyFile(partialPath) ? statSync(partialPath).size : 0;
  const ctrl = registerAborter(jobId);
  try {
    const response = await fetch(url, {
      signal: ctrl.signal,
      headers: existingBytes > 0 ? { Range: `bytes=${existingBytes}-` } : undefined,
    });

    if (response.status === 416 && isValidZip(partialPath)) {
      renameSync(partialPath, archivePath);
      return;
    }
    if (!response.ok || !response.body) {
      throw new Error(`Download failed: HTTP ${response.status}`);
    }

    let offset = 0;
    let expectedTotal = 0;
    let flags: "a" | "w" = "w";
    if (existingBytes > 0 && response.status === 206) {
      const range = response.headers.get("content-range")?.match(/^bytes (\d+)-\d+\/(\d+)$/i);
      if (!range || Number(range[1]) !== existingBytes) {
        throw new Error("Archive server returned an invalid byte range; retry the download");
      }
      offset = existingBytes;
      expectedTotal = Number(range[2]);
      flags = "a";
    } else {
      // Servers that ignore Range must restart from byte zero, not append a
      // second full copy to the partial file.
      offset = 0;
      expectedTotal = Number(response.headers.get("content-length")) || 0;
    }

    let received = offset;
    const lastPct = { value: -1 };
    const nodeStream = Readable.fromWeb(response.body as any);
    nodeStream.on("data", (chunk: Buffer) => {
      received += chunk.length;
      if (expectedTotal > 0) {
        reportArchiveDownloadProgress(jobId, (received / expectedTotal) * 100, lastPct);
      }
    });
    await pipeline(nodeStream, createWriteStream(partialPath, { flags }));

    const actualBytes = statSync(partialPath).size;
    if (expectedTotal > 0 && actualBytes !== expectedTotal) {
      throw new Error(`Archive download incomplete (${actualBytes}/${expectedTotal} bytes); retry to resume`);
    }
    if (!isValidZip(partialPath)) {
      safeUnlink(partialPath);
      throw new Error("Downloaded archive is incomplete or invalid; retry the download");
    }

    renameSync(partialPath, archivePath);
  } finally {
    releaseAborter(jobId, ctrl);
  }
}

async function reconcileSuccessfulPlaylistRetryNow(child: Conversion): Promise<void> {
  if (
    child.status !== "done"
    || child.retryOfConversionId === null
    || child.retryOfItemIndex === null
    || !child.outputPath
    || !isNonEmptyFile(child.outputPath)
  ) return;

  const [parent] = await db.select().from(conversionsTable)
    .where(eq(conversionsTable.id, child.retryOfConversionId));
  if (!isPlaylistRetryParent(parent)) return;

  const index = child.retryOfItemIndex;
  const playlistDir = ensureUploadsDir(uploadsDirFor(parent.storageMode));
  const stableOutputPath = playlistTrackOutputPath(
    parent.id,
    index,
    child.title ?? `track_${index + 1}`,
    parent.storageMode,
  );
  const outputPathChanged = child.outputPath !== stableOutputPath;
  if (outputPathChanged) {
    if (isNonEmptyFile(stableOutputPath)) {
      safeUnlink(child.outputPath);
    } else {
      moveFileCrossDevice(child.outputPath, stableOutputPath);
    }
    await db.update(conversionsTable)
      .set({ outputPath: stableOutputPath })
      .where(eq(conversionsTable.id, child.id));
    child.outputPath = stableOutputPath;
  }

  const reconciled = reconcilePlaylistRetryState(parent, child);
  const nextState = {
    completedItems: reconciled?.completedItems ?? parent.completedItems ?? [],
    failedItems: reconciled?.failedItems ?? parent.failedItems ?? [],
  };
  const zipNeedsRefresh = parent.statusLabel?.includes("ZIP refresh failed") === true
    && !playlistRetryZipRefreshBlocked.has(parent.id);
  if (!reconciled && !outputPathChanged && !zipNeedsRefresh) return;

  const trackFilePattern = new RegExp(`^${parent.id}_\\d{3,}_.+\\.mp3$`, "i");
  const trackFiles = readdirSync(playlistDir)
    .filter((name) => trackFilePattern.test(name) && !name.endsWith(".part.mp3"))
    .sort()
    .map((name) => join(playlistDir, name))
    .filter(isNonEmptyFile);
  const zipPath = parent.zipPath
    || join(playlistDir, `${parent.id}_${sanitizeFilename(parent.title || `Playlist_${parent.id}`)}.zip`);
  let zipSize: number | null = null;
  let zipError: string | null = null;

  try {
    await createNamedZipAtomically(zipPath, trackFiles.map(playlistTrackArchiveEntry));
    if (!isValidZip(zipPath)) throw new Error("The refreshed playlist ZIP failed validation");
    zipSize = statSync(zipPath).size;
  } catch (error) {
    zipError = error instanceof Error ? error.message : String(error);
    playlistRetryZipRefreshBlocked.add(parent.id);
    logger.warn({ jobId: child.id, parentId: parent.id, err: zipError }, "Retry succeeded, but the playlist ZIP could not be refreshed");
  }
  if (zipSize !== null) playlistRetryZipRefreshBlocked.delete(parent.id);

  const total = parent.itemCount ?? nextState.completedItems.length;
  const statusLabel = zipError
    ? `Retry saved — ${nextState.completedItems.length} of ${total} tracks; ZIP refresh failed`
    : nextState.failedItems.length > 0
      ? `Done — ${nextState.completedItems.length} of ${total} tracks (${nextState.failedItems.length} failed)`
      : `Done — ${nextState.completedItems.length} of ${total} tracks (${formatBytes(zipSize ?? 0)})`;

  await db.update(conversionsTable)
    .set({
      status: "done",
      statusLabel,
      progress: 100,
      completedItems: nextState.completedItems,
      failedItems: nextState.failedItems,
      ...(zipSize !== null ? { zipPath, fileSizeBytes: zipSize } : {}),
      error: null,
      completedAt: new Date(),
    })
    .where(eq(conversionsTable.id, parent.id));

  if (zipSize !== null && nextState.failedItems.length === 0 && total > 0
      && nextState.completedItems.length >= total) {
    const retryChildren = await db.select().from(conversionsTable)
      .where(eq(conversionsTable.retryOfConversionId, parent.id));
    const preservedRetries = new Set(
      retryChildren
        .filter((retry) => retry.status === "done" && retry.outputPath)
        .map((retry) => retry.outputPath!),
    );
    for (const file of trackFiles) {
      if (!preservedRetries.has(file)) safeUnlink(file);
    }
  }
}

async function reconcileSuccessfulPlaylistRetry(childId: number): Promise<void> {
  const [child] = await db.select().from(conversionsTable)
    .where(eq(conversionsTable.id, childId));
  if (!child || child.retryOfConversionId === null || child.status !== "done") return;

  const parentId = child.retryOfConversionId;
  const previous = playlistRetryReconcileTails.get(parentId) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(() => reconcileSuccessfulPlaylistRetryNow(child));
  playlistRetryReconcileTails.set(parentId, next);
  try {
    await next;
  } finally {
    if (playlistRetryReconcileTails.get(parentId) === next) {
      playlistRetryReconcileTails.delete(parentId);
    }
  }
}

function schedulePlaylistRetryReconciliation(childId: number): void {
  if (playlistRetryReconcileScheduled.has(childId)) return;
  playlistRetryReconcileScheduled.add(childId);
  setImmediate(() => {
    void reconcileSuccessfulPlaylistRetry(childId)
      .catch((error) => {
        logger.warn({ jobId: childId, err: (error as Error).message }, "Could not reconcile completed playlist retry");
      })
      .finally(() => playlistRetryReconcileScheduled.delete(childId));
  });
}

function playlistRetryNeedsReconciliation(child: Conversion, parent: Conversion | undefined): boolean {
  if (
    child.status !== "done"
    || child.retryOfConversionId === null
    || child.retryOfItemIndex === null
    || !child.outputPath
    || !isNonEmptyFile(child.outputPath)
    || !isPlaylistRetryParent(parent)
  ) return false;

  const index = child.retryOfItemIndex;
  const expectedPath = playlistTrackOutputPath(
    parent.id,
    index,
    child.title ?? `track_${index + 1}`,
    parent.storageMode,
  );
  return parent.failedItems.some((item) => item.index === index)
    || !(parent.completedItems ?? []).includes(index)
    || child.outputPath !== expectedPath
    || (parent.statusLabel?.includes("ZIP refresh failed") === true
      && !playlistRetryZipRefreshBlocked.has(parent.id));
}

async function saveMultiCheckpoint(
  jobId: number,
  completedItems: Set<number>,
  completed: number,
  failed: number,
  totalItems: number,
  noun = "URLs",
  failedItems?: Map<number, Conversion["failedItems"][number]>,
  processingStats?: ProcessingStats,
): Promise<void> {
  const processed = completed + failed;
  const values = {
    completedItems: [...completedItems].sort((a, b) => a - b),
    ...(failedItems ? { failedItems: [...failedItems.values()].sort((a, b) => a.index - b.index) } : {}),
    ...(processingStats ? { processingStats } : {}),
    statusLabel: failed > 0
      ? `Processed ${completed}/${totalItems} (${failed} failed)`
      : `Processed ${completed}/${totalItems} ${noun}`,
    progress: Math.round((processed / totalItems) * 88),
  };
  const previous = checkpointTails.get(jobId) ?? Promise.resolve();
  const next = previous.catch(() => {}).then(async () => {
    await db.update(conversionsTable).set(values).where(eq(conversionsTable.id, jobId));
  });
  checkpointTails.set(jobId, next);
  try {
    await next;
  } finally {
    if (checkpointTails.get(jobId) === next) checkpointTails.delete(jobId);
  }
}

function getFfmpegBitrateArgs(bitrate: number, bitrateType: string): string[] {
  switch (bitrateType) {
    case "cbr":
      return ["-b:a", `${bitrate}k`, "-minrate", `${bitrate}k`, "-maxrate", `${bitrate}k`, "-bufsize", `${bitrate * 2}k`];
    case "vbr": {
      const qMap: Record<number, number> = { 8: 9, 16: 9, 32: 8, 64: 6, 128: 2, 192: 1, 320: 0 };
      const closest = Object.keys(qMap).map(Number).sort((a, b) => Math.abs(a - bitrate) - Math.abs(b - bitrate))[0];
      return ["-q:a", String(qMap[closest] ?? 9)];
    }
    default:
      return ["-b:a", `${bitrate}k`];
  }
}

function buildAtempoChain(speed: number): string {
  if (speed <= 0 || Math.abs(speed - 1) < 0.001) return "";
  const filters: string[] = [];
  let remaining = speed;
  while (remaining > 2.0) { filters.push("atempo=2.0"); remaining /= 2.0; }
  while (remaining < 0.5) { filters.push("atempo=0.5"); remaining /= 0.5; }
  filters.push(`atempo=${remaining.toFixed(4)}`);
  return filters.join(",");
}

type FfmpegJobSettings = {
  bitrate: number;
  bitrateType: string;
  sampleRate: number;
  channels: number;
  speed: number;
  originalQuality?: boolean | null;
};

// Original quality preserves the downloaded sample rate, channels, and tempo,
// and encodes with libmp3lame's highest VBR quality (no bitrate cap).
function getOriginalQualityMp3Args(sourceBitrateKbps?: number): string[] {
  // Match LAME VBR quality to the downloaded source bitrate instead of forcing
  // -q:a 0 (~245 kbps), which nearly doubles 96–128 kbps AAC/Opus sources.
  // Source sample rate, channels, and speed are preserved (no -ar/-ac/atempo).
  let q = "4"; // ~165 kbps VBR balanced fallback when source bitrate is unknown
  if (sourceBitrateKbps != null && sourceBitrateKbps > 0) {
    if (sourceBitrateKbps <= 64) q = "7";
    else if (sourceBitrateKbps <= 104) q = "5";
    else if (sourceBitrateKbps <= 144) q = "4";
    else if (sourceBitrateKbps <= 200) q = "2";
    else q = "0";
  }
  return ["-codec:a", "libmp3lame", "-q:a", q, "-compression_level", "0"];
}

function getMp3EncodeArgs(job: FfmpegJobSettings, sourceBitrateKbps?: number): string[] {
  if (job.originalQuality) {
    return getOriginalQualityMp3Args(sourceBitrateKbps);
  }
  const atempo = buildAtempoChain(job.speed);
  return [
    ...(atempo ? ["-filter:a", atempo] : []),
    "-ar", job.sampleRate.toString(),
    "-ac", job.channels === 1 ? "1" : "2",
    ...getFfmpegBitrateArgs(job.bitrate, job.bitrateType),
    ...ffmpegEncoderArgs(),
  ];
}

// ─── yt-dlp wrappers ─────────────────────────────────────────────────────────

// Hard-kill a probe process that overruns its budget. Without this a slow or
// hung yt-dlp (e.g. Archive.org metadata) leaks forever: the playlist-info
// endpoint's Promise.race timeout only stops waiting, it never killed the
// child, and runConversionNow awaited probes with no cap at all. Returns a
// disarm function to clear the timer when the process exits on its own.
function armProbeKillTimer(proc: ReturnType<typeof spawn>, ms: number): () => void {
  const timer = setTimeout(() => {
    try { proc.kill("SIGTERM"); } catch { /* already gone */ }
  }, ms);
  return () => clearTimeout(timer);
}

async function fetchTitle(url: string): Promise<string> {
  if (isSoundCloudUrl(url)) {
    const metadata = await fetchSoundCloudJson(url);
    return normalizeSoundCloudTitle(metadata);
  }
  // A direct media link has no page title; yt-dlp would just 403 probing it.
  if (isDirectMediaUrl(url)) {
    const name = titleFromDirectMediaUrl(url);
    if (name) return name;
  }
  return new Promise((resolve) => {
    const proc = runYtDlp(["--no-playlist", "--no-warnings", "--no-check-formats", "--print", "%(title)s", url]);
    const disarm = armProbeKillTimer(proc, 15_000);
    let out = "";
    proc.stdout?.on("data", (chunk: Buffer) => { out += chunk.toString(); });
    proc.stderr?.on("data", () => {});
    proc.on("close", () => { disarm(); resolve(out.trim().split("\n")[0] ?? ""); });
    proc.on("error", () => { disarm(); resolve(""); });
  });
}

function fetchSoundCloudJson(
  url: string,
  flatPlaylist = false,
): Promise<Record<string, unknown> | undefined> {
  return new Promise((resolve) => {
    const proc = runYtDlp([
      ...(flatPlaylist ? ["--flat-playlist"] : ["--no-playlist"]),
      "--no-warnings",
      "--no-check-formats",
      "--dump-single-json",
      url,
    ]);
    const disarm = armProbeKillTimer(proc, 25_000);
    const chunks: Buffer[] = [];
    proc.stdout?.on("data", (chunk: Buffer | string) => {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk));
    });
    proc.stderr?.on("data", () => {});
    proc.on("close", (code) => {
      disarm();
      if (code !== 0) {
        resolve(undefined);
        return;
      }
      resolve(parseSoundCloudJsonOutput(Buffer.concat(chunks).toString("utf8")));
    });
    proc.on("error", () => { disarm(); resolve(undefined); });
  });
}

type YtDlpFormatSelection = {
  format?: string;
  prioritizeSmall?: boolean;
};

async function downloadSingleAttempt(
  jobId: number,
  url: string,
  outputTemplate: string,
  onProgress?: (pct: number, statusMsg?: string) => void,
  extraArgs: string[] = [],
  audioFormat = buildYouTubeAudioFormat("original"),
  useAria2c = true,
  formatSelection: YtDlpFormatSelection = {},
  scope?: string,
): Promise<string> {
  // YouTube format fields (worstaudio, language_preference, etc.) must never be
  // sent to other extractors. Sites such as Internet Archive expose arbitrary
  // format IDs and often lack codec metadata, so we sort by size (smallest first)
  // to avoid accidentally downloading large video files when only audio is needed.
  const isYoutube = isYouTubeUrl(url);
  const tuning = getSiteDownloadTuning(isYoutube, networkSettings);

  // For YouTube: use the preferred format chain (140/251/bestaudio[...] fallback, avoid 139).
  // For non-YouTube: no format filter; rely on --format-sort-force +size to pick the smallest file.
  // This works even when extractors don't expose acodec/vcodec (e.g., archive.org).
  const format = isYoutube ? formatSelection.format ?? audioFormat : "";
  const formatSortArgs = isYoutube && formatSelection.prioritizeSmall !== false
    ? ["--format-sort-force", "-S", "size,abr,asr,tbr"]
    : !isYoutube
      ? ["--format-sort-force", "-S", "+size,+abr"]
      : [];

  const dlArgs = [
    "--no-playlist", "--no-warnings",
    ...(isYoutube ? ["-f", format] : []),
    ...youtubeProxyArgs(isYoutube),
    ...formatSortArgs,
    // Print selected format and title before download starts. The title is
    // reused for the MP3 filename, avoiding a second yt-dlp metadata probe.
    "--print", "before_dl:TITLE:%(title)s",
    "--print", "before_dl:FORMAT_SELECTED:%(format_id)s|%(ext)s|%(acodec)s|%(abr)s|%(filesize_approx)s",
    // Download the selected source as-is; FFmpeg encodes the final MP3 once.
    // This avoids a redundant extraction pass and saves both time and disk space.
    "-N", String(tuning.fragmentConcurrency),
    "--buffer-size", "1M",
    "--socket-timeout", "10",
    "--retries", "2",
    "--fragment-retries", "2",
    // Keep yt-dlp's resumable .part file; it promotes the file only after a
    // successful download, so a restart never treats a partial source as done.
    "--print", "after_move:filepath",
    "--print", "after_move:FORMAT_SAMPLE:%(format_id)s|%(acodec)s|%(abr)s|%(asr)s",
    "--newline", "--progress",
    "-o", outputTemplate,
    url,
  ];


  downloadTitleByTemplate.delete(outputTemplate);
  return new Promise((resolve, reject) => {
    const downloadStartedAt = performance.now();
    const logDownloadTiming = (outcome: string, filePath?: string) => {
      const seconds = ((performance.now() - downloadStartedAt) / 1000).toFixed(3);
      const bytes = filePath && existsSync(filePath) ? statSync(filePath).size : 0;
      // eslint-disable-next-line no-console
      console.log(
        `[timing] yt-dlp download (${outcome}) job=${jobId} seconds=${seconds} bytes=${bytes} path=${filePath ?? outputTemplate}`,
      );
    };
    // YouTube: use yt-dlp's native chunked HTTP downloader instead of aria2c.
    // aria2c keeps long-lived connections that YouTube throttles to ~30 KB/s;
    // chunked Range requests each start fresh and run at full speed.
    const downloaderArgs = isYoutube
      ? ["--http-chunk-size", YOUTUBE_HTTP_CHUNK_SIZE]
      : useAria2c ? getAria2cArgs() : [];
    // Actually download each candidate; do not let a failed probe silently skip the selected format.
    const dl = trackDownloadProcess(registerProc(jobId, runYtDlp(dlArgs, [...extraArgs, ...downloaderArgs]), scope));
    let rawFile = "";
    let sourceFormat: SourceFormatSample | undefined;
    let downloadedTitle = "";
    const allLines: string[] = [];

    const handleLine = (line: string) => {
      const t = line.trim();
      if (!t) return;
      recordDownloadLine(jobId, t);
      sourceFormat = parseSourceFormatLine(t) ?? sourceFormat;

      // yt-dlp prints `--print` templates verbatim (the `before_dl:` prefix only
      // selects *when* to print, it is not echoed), so accept both forms.
      const titleMatch = t.match(/^(?:\[before_dl\]\s*)?TITLE:(.+)$/);
      if (titleMatch) {
        const title = titleMatch[1].trim();
        if (title && title !== "NA" && title !== "None") downloadedTitle = title;
      }

      // Parse format selection info to show what's being downloaded (helps with large files on archive.org)
      const formatMatch = t.match(/^(?:\[before_dl\]\s*)?FORMAT_SELECTED:(.+)$/);
      if (formatMatch && onProgress) {
        const [fmtId, ext, acodec, abr, filesize] = formatMatch[1].split("|");
        const sizeStr = filesize && filesize !== "NA" ? ` (~${Math.round(Number(filesize) / 1024 / 1024 * 10) / 10} MB)` : "";
        // Report as a tiny progress bump so UI updates with format info
        onProgress(-1, `Selected: ${fmtId} (${ext}, ${acodec}${abr ? `, ${abr}k` : ""})${sizeStr}`);
      }

      if (allLines.length >= 40) allLines.shift();
      allLines.push(t);
      if (onProgress) {
        const progress = parseYtDlpDownloadProgress(t);
        if (progress !== null) onProgress(progress);
      }
      // Also parse aria2c progress lines (they look like: [#123456 1.2MiB/10MiB(12%) CN:1 DL:1.2MiB])
      const aria2cMatch = t.match(/^\[#\w+\s+[\d.]+\w+\/[\d.]+\w+\((\d+)%\)/);
      if (aria2cMatch && onProgress) {
        onProgress(Number(aria2cMatch[1]));
      }
      const destMatch = t.match(/\[ExtractAudio\] Destination: (.+)/);
      if (destMatch) rawFile = destMatch[1].trim();
      const mergeMatch = t.match(/\[Merger\] Merging formats into "(.+)"/);
      if (mergeMatch) rawFile = mergeMatch[1].trim();
      const dlDestMatch = t.match(/\[download\] Destination: (.+)/);
      if (dlDestMatch && !rawFile) rawFile = dlDestMatch[1].trim();
      if (existsSync(t) && isNonEmptyFile(t)) rawFile = t;
    };

    dl.stdout?.on("data", (c: Buffer) => c.toString().split("\n").forEach(handleLine));
    dl.stderr?.on("data", (c: Buffer) => c.toString().split("\n").forEach(handleLine));

    dl.on("close", (code, signal) => {
      if (activeJobs.get(jobId)?.cancelled) {
        logDownloadTiming("cancelled");
        reject(new Error("Cancelled"));
        return;
      }
      if (code === null) {
        logDownloadTiming("terminated");
        reject(new Error(`yt-dlp terminated${signal ? ` by ${signal}` : " unexpectedly"}`));
        return;
      }
      if (code !== 0) {
        // Find the most useful error line (shared extractor: ERROR: lines
        // first, then lines that actually mention a failure — never a random
        // info line like "[jsc:node] Solving JS challenges using node").
        const cleaned = lastYtDlpErrorLine(allLines);
        logger.warn({ jobId, url, code, lastLines: allLines.slice(-6) }, "yt-dlp failed");
        logDownloadTiming("failed");
        reject(new Error(cleaned ? `yt-dlp: ${cleaned}` : `yt-dlp exited with code ${code}`));
        return;
      }

      if (!rawFile || !isNonEmptyFile(rawFile)) rawFile = findYtDlpOutput(outputTemplate) ?? "";

      if (!rawFile || !isNonEmptyFile(rawFile)) {
        logDownloadTiming("missing-file");
        reject(new Error(`Downloaded audio file not found. Template: ${outputTemplate}`));
        return;
      }
      if (sourceFormat) sourceFormatByPath.set(rawFile, sourceFormat);
      if (downloadedTitle) downloadTitleByTemplate.set(outputTemplate, downloadedTitle);
      logDownloadTiming("ok", rawFile);
      resolve(rawFile);
    });

    dl.on("error", (error) => {
      logDownloadTiming("error");
      reject(error);
    });
  });
}

async function downloadSingle(
  jobId: number,
  url: string,
  outputTemplate: string,
  onProgress?: (pct: number, statusMsg?: string) => void,
  extraArgs: string[] = [],
  audioFormat = buildYouTubeAudioFormat("original"),
  formatSelection: YtDlpFormatSelection = {},
  scope?: string,
): Promise<string> {
  const isYoutube = isYouTubeUrl(url);
  // YouTube always uses yt-dlp's native chunked downloader: aria2c's
  // long-lived connections get throttled by YouTube (~30 KB/s each).
  // Other sites still use aria2c when the user enabled it.
  const useAria2c = !isYoutube && aria2cSettings.aria2cEnabled && isAria2cAvailable();
  let lastError: unknown;
  let message = "";

  if (useAria2c) {
    // Retry the parallel aria2c download a few times before falling back to the
    // native downloader. Mirrors the archive.org download retry logic.
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await downloadSingleAttempt(
          jobId, url, outputTemplate, onProgress, extraArgs, audioFormat, true, formatSelection, scope,
        );
      } catch (error) {
        lastError = error;
        message = error instanceof Error ? error.message : String(error);
        if (activeJobs.get(jobId)?.cancelled || message === "Cancelled") throw error;
        if (attempt === 3) break;
        const isFatal = isPermanentAvailabilityError(message);
        if (isFatal) break;
        if (/requested format is not available/i.test(message)) break;
        const delayMs = Math.min(1500 * attempt, 6000);
        logger.warn({ attempt, retries: 3, label: "youtube aria2c", err: message, delayMs }, "Retrying aria2c download after error");
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        if (activeJobs.get(jobId)?.cancelled) throw new Error("Cancelled");
        // aria2c writes sparse multi-segment files that a sequential native
        // downloader cannot append to; clear them before retrying.
        discardYtDlpPartialFiles(outputTemplate);
      }
    }
    const msg = lastError instanceof Error ? lastError.message : String(lastError);
    logger.warn({ jobId, url, attempts: 3, err: msg }, "Parallel YouTube download failed; falling back to native downloader");
  }

  // Fall back to yt-dlp's native downloader (or use it directly when aria2c is disabled)
  try {
    return await downloadSingleAttempt(
      jobId, url, outputTemplate, onProgress, extraArgs, audioFormat, false, formatSelection, scope,
    );
  } catch (error) {
    lastError = error;
    message = error instanceof Error ? error.message : String(error);
    if (activeJobs.get(jobId)?.cancelled || message === "Cancelled") throw error;

    const selectedFormat = isYoutube ? formatSelection.format ?? audioFormat : "worstaudio/worst";
    const fallbackFormat = isYoutube ? buildYouTubeAudioFormat("original") : "worst";
    if (isYoutube && /requested format is not available/i.test(message)) {
      // For original/no specific language, retry with a maximally permissive
      // audio-only selector (some videos expose formats our chain misses).
      const genericAudioFormat = "worstaudio/bestaudio";
      if (selectedFormat !== genericAudioFormat) {
        const requestedLang = (audioFormat.includes("[language^=") ? "specific" : "original");
        if (requestedLang === "original") {
          logger.warn({ jobId, url, err: message }, "Requested YouTube format unavailable; retrying with generic audio-only format");
          try {
            return await downloadSingleAttempt(
              jobId, url, outputTemplate, onProgress, extraArgs, genericAudioFormat, false, { ...formatSelection, format: genericAudioFormat }, scope,
            );
          } catch (genericError) {
            lastError = genericError;
            message = genericError instanceof Error ? genericError.message : String(genericError);
            if (activeJobs.get(jobId)?.cancelled || message === "Cancelled") throw genericError;
            // fall through to error below
          }
        } else {
          const audioReason = "The selected YouTube audio language and the original audio are not available as audio-only formats; the requested format is not available.";
          throw new Error(`${audioReason} No other language was downloaded.`);
        }
      }
      const audioReason = "YouTube did not expose a downloadable audio format for this video; the requested format is not available and it may be unavailable or blocked.";
      throw new Error(`${audioReason} No other language was downloaded.`);
    }
    throw lastError;
  }
}

async function downloadWithIncompleteReadFallback(
  jobId: number,
  url: string,
  outputTemplate: string,
  onProgress: ((pct: number) => void) | undefined,
  primaryArgs: string[],
  audioFormat: string,
  formatSelection: YtDlpFormatSelection = {},
): Promise<string> {
  try {
    return await downloadSingle(jobId, url, outputTemplate, onProgress, primaryArgs, audioFormat, formatSelection);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (
      !isYouTubeUrl(url)
      || !isYtDlpRecoverableNetworkError(message)
      || activeJobs.get(jobId)?.cancelled
    ) {
      throw error;
    }

    logger.warn(
      { jobId, err: message },
      "YouTube download connection failed; retrying with yt-dlp's default player clients",
    );
    throwIfCancelled(jobId);
    try {
      return await downloadSingle(
        jobId,
        url,
        outputTemplate,
        onProgress,
        YOUTUBE_INCOMPLETE_READ_FALLBACK_ARGS,
        audioFormat,
        formatSelection,
      );
    } catch (fallbackError) {
      const fallbackMessage = fallbackError instanceof Error
        ? fallbackError.message
        : String(fallbackError);
      throw new Error(`The yt-dlp default-client retry also failed: ${fallbackMessage}`);
    }
  }
}

function discardYtDlpPartialFiles(outputTemplate: string): void {
  const { dir: directory, prefix } = templateFilePrefix(outputTemplate);
  if (!prefix) return;

  for (const name of readdirSync(directory)) {
    if (!name.startsWith(prefix)) continue;
    // Remove yt-dlp .part/.part-Frag files and aria2c's control file. A stale
    // sparse aria2c partial makes a native fallback fail with HTTP 416.
    if (!/\.(?:part(?:-Frag\d*)?(?:\.aria2)?|aria2)$/i.test(name)) continue;
    try {
      rmSync(join(directory, name), { recursive: true, force: true });
    } catch (error) {
      logger.warn({ file: name, err: (error as Error).message }, "Could not remove an incompatible yt-dlp partial before changing format");
    }
  }
}

async function downloadYouTubeBestEffort(
  jobId: number,
  url: string,
  outputTemplate: string,
  onProgress: ((pct: number) => void) | undefined,
  audioFormat: string,
  audioLanguage: string | undefined,
): Promise<string> {
  // One extraction with the configured session; never re-fetch for alternate IDs,
  // switch cookies, or escalate to a larger audio/video source.
  throwIfCancelled(jobId);
  const file = await downloadSingle(jobId, url, outputTemplate, onProgress, [], audioFormat);
  logger.info({ jobId, format: sourceFormatByPath.get(file)?.formatId, bytes: statSync(file).size }, "Smallest eligible YouTube audio downloaded");
  return file;
}

async function convertToMp3(
  jobId: number,
  rawFile: string,
  outputMp3: string,
  job: FfmpegJobSettings,
  onProgress?: (frac: number) => void,
  scope?: string,
): Promise<SourceSizeRecord> {
  const partialOutput = outputMp3.endsWith(".part.mp3")
    ? outputMp3
    : outputMp3.replace(/\.mp3$/i, ".part.mp3");
  const sourceBitrateKbps = sourceFormatByPath.get(rawFile)?.bitrateKbps;
  const ffArgs = [
    ...ffmpegInputArgs(),
    "-i", rawFile,
    ...ffmpegOutputArgs(),
    ...getMp3EncodeArgs(job, sourceBitrateKbps),
    "-y", partialOutput,
  ];

  const phaseStartedAt = performance.now();
  const ff = await spawnFfmpegLimited(jobId, ffArgs, scope);
  const ffmpegStartedAt = performance.now();
  try {
    await new Promise<void>((resolve, reject) => {
    let duration = 0;
    let stderrTail = "";

    recordConversionStage(jobId);
    trackFfmpegProgress(ff, () => duration, onProgress, jobId);

    ff.stderr?.on("data", (chunk: Buffer) => {
      const text = chunk.toString();
      stderrTail = (stderrTail + text).slice(-4000);
      const durMatch = text.match(/Duration:\s*(\d+):(\d+):(\d+\.\d+)/);
      if (durMatch) {
        duration = parseInt(durMatch[1]) * 3600 + parseInt(durMatch[2]) * 60 + parseFloat(durMatch[3]);
      }
      const timeMatch = text.match(/time=(\d+):(\d+):(\d+\.\d+)/);
      if (timeMatch && duration > 0 && onProgress) {
        const cur = parseInt(timeMatch[1]) * 3600 + parseInt(timeMatch[2]) * 60 + parseFloat(timeMatch[3]);
        onProgress(Math.min(cur / duration, 1));
      }
    });

    ff.on("close", (code) => {
      if (activeJobs.get(jobId)?.cancelled) { reject(new Error("Cancelled")); return; }
      if (code === 0) { resolve(); return; }
      // A video without an audio track produces no output streams; explain it
      // instead of surfacing ffmpeg's cryptic muxer error.
      if (/does not contain any stream|matches no streams|no audio/i.test(stderrTail)) {
        reject(new Error("This file has no audio track, so there is nothing to convert to MP3."));
        return;
      }
      const detail = lastFfmpegErrorLine(stderrTail);
      reject(new Error(detail ? `ffmpeg exited with code ${code}: ${detail}` : `ffmpeg exited with code ${code}`));
    });
    ff.on("error", reject);
    });
    if (partialOutput !== outputMp3) renameSync(partialOutput, outputMp3);
    const inputBytes = statSync(rawFile).size;
    const outputBytes = statSync(outputMp3).size;
    // eslint-disable-next-line no-console
    console.log(
      `[timing] ffmpeg convertToMp3 job=${jobId} seconds=${((performance.now() - ffmpegStartedAt) / 1000).toFixed(3)} queueWaitSeconds=${((ffmpegStartedAt - phaseStartedAt) / 1000).toFixed(3)} inputBytes=${inputBytes} inputPath=${rawFile} outputBytes=${outputBytes} outputPath=${outputMp3}`,
    );
    const measuredFormat = sourceFormatByPath.get(rawFile);
    sourceFormatByPath.delete(rawFile);
    return makeSourceSizeRecord(outputMp3, inputBytes, measuredFormat);
  } catch (error) {
    // eslint-disable-next-line no-console
    console.log(
      `[timing] ffmpeg convertToMp3 failed job=${jobId} seconds=${((performance.now() - ffmpegStartedAt) / 1000).toFixed(3)} inputPath=${rawFile} error=${error instanceof Error ? error.message : String(error)}`,
    );
    sourceFormatByPath.delete(rawFile);
    safeUnlink(partialOutput);
    throw error;
  }
}


async function detectPlaylistEntries(
  url: string,
  limit?: number,
): Promise<{ id: string; title: string; url: string }[] | null> {
  const playlistEndArgs = Number.isFinite(limit) && limit! > 0
    ? ["--playlist-end", String(Math.floor(limit!))]
    : [];
  return new Promise((resolve) => {
    const proc = runYtDlp([
      "--flat-playlist",
      ...playlistEndArgs,
      "--no-warnings",
      "--no-check-formats",
      "--dump-json",
      url,
    ]);
    let output = "";
    // Match the playlist-info endpoint's 25s budget: killing the probe here
    // (instead of only racing it in the route) keeps timed-out scans from
    // leaking orphan yt-dlp processes, and caps the uncapped re-detection in
    // runConversionNow. Entries already printed are still parsed on close.
    const disarm = armProbeKillTimer(proc, 25_000);
    proc.stdout?.on("data", (c: Buffer) => { output += c.toString(); });

    proc.on("close", () => {
      disarm();
      // JSON-per-line is robust against tabs/newlines inside titles; a
      // tab-delimited `--print` shifts fields and feeds titles to yt-dlp as URLs.
      const entries = parseFlatPlaylistJson(output);
      resolve(entries.length > 0 ? entries : null);
    });

    proc.on("error", () => { disarm(); resolve(null); });
  });
}


async function fetchPlaylistTitleViaYtDlp(url: string): Promise<string | undefined> {
  return new Promise((resolve) => {
    const proc = runYtDlp(["--flat-playlist", "--no-playlist-items", "--no-warnings", "--no-check-formats", "--print", "%(playlist_title)s", url]);
    const disarm = armProbeKillTimer(proc, 25_000);
    let output = "";
    proc.stdout?.on("data", (c: Buffer) => { output += c.toString(); });
    proc.stderr?.on("data", () => {});
    proc.on("close", () => {
      disarm();
      const title = output.trim().split("\n")[0]?.trim();
      resolve(title && title !== "NA" && title !== "None" ? title : undefined);
    });
    proc.on("error", () => { disarm(); resolve(undefined); });
  });
}

// ─── Smart wrappers: prefer Piped for YouTube (bypasses bot detection) ──────

interface PlaylistMeta {
  entries: { id: string; title: string; url: string }[];
  name?: string;
}

// In-memory cache for playlist-info scans to speed up repeated URL checks
const playlistInfoCache = new Map<string, { meta: PlaylistMeta | null; ts: number; error?: string }>();
const PLAYLIST_INFO_CACHE_TTL_MS = 5 * 60_000; // 5 minutes for successful scans
const PLAYLIST_INFO_EMPTY_CACHE_TTL_MS = 15_000; // brief negative cache for transient failures
const PLAYLIST_INFO_CACHE_MAX_ENTRIES = 50;

function cachePlaylistInfo(
  key: string,
  value: { meta: PlaylistMeta | null; ts: number; error?: string },
): void {
  playlistInfoCache.delete(key);
  playlistInfoCache.set(key, value);
  while (playlistInfoCache.size > PLAYLIST_INFO_CACHE_MAX_ENTRIES) {
    const oldest = playlistInfoCache.keys().next().value;
    if (oldest === undefined) break;
    playlistInfoCache.delete(oldest);
  }
}

function deriveNameFromUrl(url: string): string | undefined {
  try {
    const u = new URL(url);
    // Don't use the raw `list=` playlist ID as a name — it's not human-readable.
    // Returning undefined here lets callers fall through to a friendlier default
    // like "Playlist (N tracks)".
    if (u.searchParams.get("list")) return undefined;
    const parts = u.pathname.split("/").filter(Boolean);
    const last = parts[parts.length - 1];
    return last ? decodeURIComponent(last).replace(/[-_]/g, " ") : undefined;
  } catch { return undefined; }
}

// YouTube's innertube continuation page size — if a source returns exactly
// this many items, it's a strong signal that pagination stopped early
// (broken `nextpage` cursor, instance quirk, etc.) rather than the playlist
// genuinely having 100 items. We cross-check against the other source in
// that case instead of trusting it blindly.
const SUSPICIOUS_PAGE_SIZE = 100;

async function detectYouTubeChannelEntries(
  url: string,
  sort: "latest" | "popular",
  limit: number,
): Promise<PlaylistMeta | null> {
  try {
    return await fetchPublicChannelVideos(buildYouTubeChannelTabUrl(url, sort), sort, limit);
  } catch (error) {
    // A popular-source failure must never silently substitute latest uploads.
    if (sort === "popular" || (error instanceof Error && error.name === "TimeoutError")) throw error;
    logger.warn({ err: (error as Error).message }, "Public channel tab failed; trying latest public uploads");
    const channel = await resolvePipedChannel(url);
    if (!channel?.id) throw error;
    return { entries: await detectPublicUploads(channel.id, limit), name: channel.name || undefined };
  }
}

async function detectPublicUploads(channelId: string, limit: number): Promise<PlaylistMeta["entries"]> {
  return new Promise((resolve, reject) => {
    const proc = runYtDlp([
      "--flat-playlist", "--lazy-playlist", "--dump-json", "--skip-download",
      `https://www.youtube.com/playlist?list=UU${channelId.slice(2)}`,
    ], ["--no-cookies"]);
    const entries: PlaylistMeta["entries"] = [];
    const seen = new Set<string>();
    let buffer = "";
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; proc.kill("SIGTERM"); }, 15_000);
    const consume = (line: string) => {
      if (!line.trim() || entries.length >= limit) return;
      try {
        const entry = JSON.parse(line);
        if (!isPublicListingEntry(entry) || !/^[\w-]{11}$/.test(entry.id ?? "") || seen.has(entry.id)) return;
        seen.add(entry.id);
        entries.push({
          id: entry.id, title: entry.title || `Video ${entry.id}`,
          url: `https://www.youtube.com/watch?v=${entry.id}`,
        });
        if (entries.length === limit) proc.kill("SIGTERM");
      } catch { /* Ignore non-JSON diagnostic lines, never partial JSON records. */ }
    };
    proc.stdout?.setEncoding("utf8");
    proc.stdout?.on("data", (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      lines.forEach(consume);
    });
    proc.stderr?.on("data", () => {});
    proc.on("close", (code) => {
      clearTimeout(timer);
      consume(buffer);
      if (timedOut || (code !== 0 && entries.length < limit)) {
        reject(new Error("Could not finish listing public uploads. Please try again."));
      } else {
        resolve(entries);
      }
    });
    proc.on("error", (error) => { clearTimeout(timer); reject(error); });
  });
}

async function detectPlaylistEntriesSmart(url: string): Promise<PlaylistMeta | null> {
  // A direct media file can never be a playlist; skip yt-dlp's page probe.
  if (isDirectMediaUrl(url)) return null;
  // ZIP/RAR/7z archives are converted by runArchiveConversion, never expanded
  // as playlists. Probing yt-dlp against a binary archive only burns the
  // playlist-info timeout budget (the "download from archive" hang).
  if (isArchiveUrl(url)) return null;
  // Audiomack songs are resolved through the app's OAuth client because
  // yt-dlp's extractor targets a retired API endpoint. Never probe as playlist.
  if (parseAudiomackSongUrl(url)) return null;
  const ytPlaylistId = extractYouTubePlaylistId(url);
  if (ytPlaylistId) {
    // yt-dlp is primary for playlist metadata so jobs start immediately.
    const [ytEntries, ytTitle] = await Promise.all([
      detectPlaylistEntries(url),
      fetchPlaylistTitleViaYtDlp(url),
    ]);

    if (ytEntries && ytEntries.length > 0) {
      const resolvedName = ytTitle
        || await fetchPlaylistTitleViaPage(ytPlaylistId).catch(() => undefined);
      return { entries: ytEntries, name: resolvedName || deriveNameFromUrl(url) };
    }

    // Last-resort fallback only when yt-dlp could not resolve the playlist.
    try {
      const pipedResult = await fetchPipedPlaylist(ytPlaylistId);
      const pipedItems = pipedResult?.items ?? [];
      if (pipedItems.length > 0) {
        const resolvedName = pipedResult?.name
          || await fetchPlaylistTitleViaPage(ytPlaylistId).catch(() => undefined);
        return { entries: pipedItems, name: resolvedName || deriveNameFromUrl(url) };
      }
    } catch (e) {
      logger.warn({ url, err: (e as Error).message }, "Piped playlist fallback failed after yt-dlp");
    }

    return null;
  }
  // Not a YouTube playlist URL (no `list=` param): non-YouTube sites handled below
  if (isYouTubeUrl(url)) return null; // single YouTube video
  if (isSoundCloudUrl(url)) {
    const metadata = await fetchSoundCloudJson(url, true);
    return normalizeSoundCloudPlaylistInfo(metadata, url);
  }
  // For non-YouTube (e.g. Archive.org), fetch entries and playlist title concurrently
  const [entries, nonYtTitle] = await Promise.all([
    detectPlaylistEntries(url),
    fetchPlaylistTitleViaYtDlp(url),
  ]);
  return entries ? { entries, name: nonYtTitle || deriveNameFromUrl(url) } : null;
}

/** Legacy client-specific settings are aliases for yt-dlp's default client selection. */
async function downloadSingleSmart(
  jobId: number,
  url: string,
  outputTemplate: string,
  downloadServer: string,
  onProgress?: (pct: number, statusMsg?: string) => void,
  opts: { skipStreaming?: boolean; audioLanguage?: string; scope?: string } = {},
): Promise<string> {
  const audioFormat = buildYouTubeAudioFormat(opts.audioLanguage ?? "original");
  const id = extractYouTubeId(url);
  const isYoutube = !!id;
  // yt-dlp-only modes — skip all streaming backends
  if (isYoutube && YOUTUBE_YTDLP_MODES.has(downloadServer)) {
    return downloadYouTubeBestEffort(
      jobId, url, outputTemplate, onProgress, audioFormat, opts.audioLanguage,
    );
  }

  // yt-dlp is primary for YouTube downloads so jobs start immediately.
  if (id) {
    throwIfCancelled(jobId);
    try {
      return await downloadYouTubeBestEffort(
        jobId, url, outputTemplate, onProgress, audioFormat, opts.audioLanguage,
      );
    } catch (error) {
      if (activeJobs.get(jobId)?.cancelled || (error as Error)?.message === "Cancelled") throw error;
      const useLanguageFilter = !!opts.audioLanguage && opts.audioLanguage !== "original";
      // Piped is a last-resort fallback only after yt-dlp fails completely.
      // Skip when a specific language is requested (Piped doesn't expose language-tagged tracks).
      if (!opts.skipStreaming && !useLanguageFilter) {
        try {
          const v = await fetchPipedVideo(id);
          throwIfCancelled(jobId);
          const audio = pickLowestBitrateAudio(v.audioStreams);
          const ctrl = registerAborter(jobId);
          try {
            const outBase = outputTemplate.replace(/\.%\(ext\)s$/, "");
            const dl = await downloadPipedStream(audio, outBase, { signal: ctrl.signal, onProgress });
            logger.warn({ jobId, url }, "yt-dlp failed; used Piped last-resort fallback");
            return dl.filePath;
          } finally {
            releaseAborter(jobId, ctrl);
          }
        } catch (fallbackError: any) {
          if (fallbackError?.name === "AbortError" || activeJobs.get(jobId)?.cancelled) throw new Error("Cancelled");
          logger.warn({ jobId, url, err: fallbackError?.message, ytDlpErr: (error as Error)?.message }, "Piped last-resort fallback failed");
        }
      }
      throw error;
    }
  }

  // Direct media links (mp4/mp3/m4a/...) never need yt-dlp's webpage probe, which
  // some hosts reject with HTTP 403 even though the media itself is reachable.
  // Probe once up front so a blocked page-probe never costs a yt-dlp round-trip.
  if (!id) {
    let direct = isDirectMediaUrl(url);
    if (!direct) {
      const userAgent = getRandomUserAgent();
      let referer = "";
      try { referer = `${new URL(url).origin}/`; } catch { /* no referer */ }
      const probe = await probeRemoteMedia(url, userAgent, referer);
      direct = isMediaContentType(probe.contentType);
    }
    if (direct) {
      try {
        throwIfCancelled(jobId);
        return await downloadDirectMedia(
          jobId, url, resolveDirectOutputPath(outputTemplate, url), onProgress, opts.scope,
        );
      } catch (error) {
        if (activeJobs.get(jobId)?.cancelled || (error as Error)?.message === "Cancelled") throw error;
        logger.warn({ jobId, url, err: (error as Error).message }, "Direct media download failed; retrying with yt-dlp");
      }
    }
  }

  // Final fallback: plain yt-dlp (non-YouTube or all clients failed)
  try {
    return await downloadSingle(jobId, url, outputTemplate, onProgress, [], audioFormat, {}, opts.scope);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (activeJobs.get(jobId)?.cancelled || message === "Cancelled") throw error;
    // yt-dlp's generic extractor probes the URL as a webpage; hosts that block
    // that probe (403) often still serve the media. Retry it as a direct file.
    if (/403|forbidden|unsupported url/i.test(message)) {
      const userAgent = getRandomUserAgent();
      let referer = "";
      try { referer = `${new URL(url).origin}/`; } catch { /* no referer */ }
      const probe = await probeRemoteMedia(url, userAgent, referer);
      if (isMediaContentType(probe.contentType)) {
        logger.info({ jobId, url, contentType: probe.contentType }, "Retrying blocked URL as a direct media download");
        return downloadDirectMedia(
          jobId, url, resolveDirectOutputPath(outputTemplate, url), onProgress, opts.scope,
        );
      }
    }
    throw error;
  }
}

// ─── Pipe Piped audio stream directly to ffmpeg (no temp file) ──────────────

async function pipePipedStreamToMp3(
  jobId: number,
  audioUrl: string,
  duration: number,
  outputMp3: string,
  job: FfmpegJobSettings,
  onProgress?: (frac: number) => void,
  sourceFormat?: SourceFormatSample,
  scope?: string,
): Promise<SourceSizeRecord> {
  const partialOutput = outputMp3.replace(/\.mp3$/i, ".part.mp3");
  const ffArgs = [
    ...ffmpegInputArgs(),
    "-i", "pipe:0",
    ...ffmpegOutputArgs(),
    ...getMp3EncodeArgs(job, sourceFormat?.bitrateKbps),
    "-y", partialOutput,
  ];

  const pipeStartedAt = performance.now();
  const ctrl = registerAborter(jobId, scope);
  try {
    const fetchRes = await fetch(audioUrl, {
      signal: ctrl.signal,
      headers: { "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36" },
    });
    if (!fetchRes.ok || !fetchRes.body) {
      throw new Error(`Audio CDN returned HTTP ${fetchRes.status}`);
    }

    const ff = await spawnFfmpegLimited(jobId, ffArgs, scope);

    let stderrTail = "";
    ff.stderr?.on("data", (chunk: Buffer) => {
      stderrTail = (stderrTail + chunk.toString()).slice(-4000);
    });
    recordConversionStage(jobId);
    trackFfmpegProgress(ff, () => duration, onProgress, jobId);

    if (!ff.stdin) {
      throw new Error("ffmpeg stdin is unavailable");
    }
    let receivedBytes = 0;
    const source = Readable.fromWeb(fetchRes.body as any);
    source.on("data", (chunk: Buffer) => { receivedBytes += chunk.length; });
    const transfer = pipeline(source, ff.stdin);
    await Promise.all([transfer, new Promise<void>((resolve, reject) => {
      ff.on("close", (code) => {
        if (activeJobs.get(jobId)?.cancelled) { reject(new Error("Cancelled")); return; }
        if (code === 0) resolve();
        else {
          const detail = stderrTail.trim().split("\n").pop();
          reject(new Error(detail ? `ffmpeg exited with code ${code}: ${detail}` : `ffmpeg exited with code ${code}`));
        }
      });
      ff.on("error", reject);
    })]);
    renameSync(partialOutput, outputMp3);
    const record = makeSourceSizeRecord(outputMp3, receivedBytes, sourceFormat);
    // eslint-disable-next-line no-console
    console.log(
      `[timing] pipePipedStreamToMp3 job=${jobId} seconds=${((performance.now() - pipeStartedAt) / 1000).toFixed(3)} inputBytes=${receivedBytes} inputUrl=${audioUrl} outputPath=${outputMp3}`,
    );
    return record;
  } catch (error) {
    // eslint-disable-next-line no-console
    console.log(
      `[timing] pipePipedStreamToMp3 failed job=${jobId} seconds=${((performance.now() - pipeStartedAt) / 1000).toFixed(3)} inputUrl=${audioUrl} error=${error instanceof Error ? error.message : String(error)}`,
    );
    safeUnlink(partialOutput);
    throw error;
  } finally {
    releaseAborter(jobId, ctrl, scope);
  }
}

// ─── Pipe yt-dlp's media stream directly to ffmpeg (no source temp file) ────

type StreamedYtDlpResult = {
  title?: string;
  bytes: number;
  sourceFormat?: SourceFormatSample;
};

function parseStreamMetadata(metaPath: string): {
  title?: string;
  duration?: number;
  filesize?: number;
  sourceFormat?: SourceFormatSample;
} {
  let text = "";
  try {
    text = readFileSync(metaPath, "utf8");
  } catch {
    return {};
  }
  const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const raw = (prefix: string) => lines.find((line) => line.startsWith(prefix))?.slice(prefix.length).trim();
  const jsonValue = (prefix: string): unknown => {
    const value = raw(prefix);
    if (!value) return undefined;
    try { return JSON.parse(value); } catch { return undefined; }
  };
  const stringValue = (prefix: string): string | undefined => {
    const value = jsonValue(prefix);
    return typeof value === "string" && value && value !== "NA" ? value : undefined;
  };
  const numberValue = (prefix: string): number | undefined => {
    const value = jsonValue(prefix);
    return typeof value === "number" && Number.isFinite(value) ? value : undefined;
  };

  const sourceFormat: SourceFormatSample = {};
  const formatId = stringValue("FORMAT_ID:");
  const codec = stringValue("CODEC:");
  const abr = numberValue("ABR:");
  const asr = numberValue("ASR:");
  if (formatId) sourceFormat.formatId = formatId;
  if (codec) sourceFormat.codec = codec;
  if (abr && abr > 0) sourceFormat.bitrateKbps = toKbps(abr);
  if (asr && asr > 0) sourceFormat.sampleRateHz = asr;

  return {
    title: stringValue("TITLE:"),
    duration: numberValue("DURATION:"),
    filesize: numberValue("FILESIZE_APPROX:") ?? numberValue("FILESIZE:"),
    ...(Object.keys(sourceFormat).length > 0 ? { sourceFormat } : {}),
  };
}

function lastYtDlpErrorLine(lines: string[]): string {
  const clean = (line: string): string => line
    .replace(/^ERROR:\s*/i, "")
    .replace(/^\[[^\]]+\]\s*/, "")
    .trim();
  const errorLine = [...lines].reverse().find((line) => /^ERROR:/i.test(line));
  if (errorLine) return clean(errorLine);
  // Fall back only to lines that actually sound like failures. Picking an
  // arbitrary info line here produced nonsense in failedItems such as
  // "[jsc:node] Solving JS challenges using node" when yt-dlp was killed
  // mid-download and never printed an ERROR line.
  const meaningful = [...lines].reverse().find(
    (line) => /error|unable|failed|timed? ?out|HTTP (?:403|404|416|429|5\d\d)/i.test(line)
      && !/^\d+(?:\.\d+)?%/.test(line),
  );
  return meaningful ? clean(meaningful) : "";
}

function templateFilePrefix(template: string): { dir: string; prefix: string } {
  const dir = dirname(template);
  const base = basename(template);
  const marker = base.indexOf("%(");
  return { dir, prefix: marker >= 0 ? base.slice(0, marker) : base };
}

function streamAttemptSourceFiles(rawTemplate: string): string[] {
  const { dir, prefix } = templateFilePrefix(rawTemplate);
  if (!prefix) return [];
  try {
    return readdirSync(dir)
      .filter((name) => name.startsWith(prefix))
      .map((name) => join(dir, name));
  } catch {
    return [];
  }
}

function removeStreamAttemptSources(rawTemplate: string): void {
  for (const filePath of streamAttemptSourceFiles(rawTemplate)) safeUnlink(filePath);
}

function lastFfmpegErrorLine(stderrTail: string): string {
  const lines = stderrTail.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index];
    // Skip ffmpeg's own progress fields (`frame=...`, `out_time_us=...`).
    if (/^[\w.]+=/.test(line)) continue;
    return line;
  }
  return "";
}

/**
 * Download a single YouTube audio source with yt-dlp to a temporary file,
 * then encode that file to MP3 with FFmpeg. This is not a live pipe: the
 * download and encode are separate stages, which lets the FFmpeg permit be
 * acquired only for the encode so downloads can run up to playlistConcurrency.
 * The final MP3 output must be a seekable file (never a pipe) so the MP3 muxer
 * can seek back at the trailer and write the Xing header — see ffEncodeArgs.
 * The temporary source file is deleted after encoding.
 */
async function streamYtDlpToMp3Attempt(
  jobId: number,
  url: string,
  outputMp3: string,
  job: FfmpegJobSettings,
  audioFormat: string,
  onProgress: ((pct: number) => void) | undefined,
  useCookies: boolean,
  scope?: string,
  onActivity?: () => void,
): Promise<StreamedYtDlpResult> {
  const partialOutput = outputMp3.replace(/\.mp3$/i, ".part.mp3");
  const metaPath = `${partialOutput}.meta`;
  const rawTemplate = `${partialOutput}.src.%(ext)s`;
  const tuning = getSiteDownloadTuning(true, networkSettings);
  // Everything about the encode except the input path is fixed up front. The
  // input is supplied after yt-dlp finishes so the FFmpeg permit is NOT held
  // for the whole transfer (that previously capped parallel downloads at
  // ffmpegConcurrency instead of playlistConcurrency).

  const ytArgs = [
    "--no-playlist",
    "-f", audioFormat,
    "--format-sort-force", "-S", "size,abr,asr,tbr",
    ...youtubeProxyArgs(true),
    "--http-chunk-size", YOUTUBE_HTTP_CHUNK_SIZE,
    // Metadata goes to a tiny sidecar file, never to stdout (stdout is media).
    "--print-to-file", "before_dl:TITLE:%(title)j", metaPath,
    "--print-to-file", "before_dl:DURATION:%(duration)j", metaPath,
    "--print-to-file", "before_dl:FILESIZE:%(filesize)j", metaPath,
    "--print-to-file", "before_dl:FILESIZE_APPROX:%(filesize_approx)j", metaPath,
    "--print-to-file", "before_dl:FORMAT_ID:%(format_id)j", metaPath,
    "--print-to-file", "before_dl:CODEC:%(acodec)j", metaPath,
    "--print-to-file", "before_dl:ABR:%(abr)j", metaPath,
    "--print-to-file", "before_dl:ASR:%(asr)j", metaPath,
    // Report the resolved source path so the encode can start without a glob.
    "--print", "after_move:filepath",
    "-N", String(tuning.fragmentConcurrency),
    "--buffer-size", "1M",
    "--socket-timeout", "10",
    "--retries", "2",
    "--fragment-retries", "2",
    "--newline", "--progress",
    "-o", rawTemplate,
    url,
  ];

  safeUnlink(partialOutput);
  safeUnlink(metaPath);
  // Clear any stale .src.* file (and .aria2 control file) from a previous
  // timed-out/aria2c attempt. Leaving a sparse partial here makes the native
  // fallback fail immediately with HTTP 416 Requested range not satisfiable.
  removeStreamAttemptSources(rawTemplate);

  const startedAt = performance.now();
  let ytStderrTail = "";
  let rawFile = "";
  let downloadedBytes = 0;
  let yt: ReturnType<typeof spawn> | undefined;

  const handleLine = (line: string) => {
    const t = line.trim();
    if (!t) return;
    onActivity?.();
    recordDownloadLine(jobId, t);
    const dest = t.match(/^\[download\]\s+Destination:\s*(.+)$/);
    if (dest) {
      rawFile = dest[1].trim();
    } else if (!rawFile && t.startsWith("/") && (existsSync(t) || /\.[a-z0-9]{1,5}$/i.test(t))) {
      // yt-dlp's `--print after_move:filepath` prints the resolved source path
      // as a bare absolute line. aria2c does not print a `[download]
      // Destination:` line, so without this the app would think a successful
      // aria2c download produced no file and abort the conversion.
      rawFile = t;
    }
    const progress = parseYtDlpDownloadProgress(t);
    if (progress !== null) onProgress?.(progress);
  };

  try {
    // Download to a temp source file WITHOUT holding an FFmpeg permit, so the
    // runConcurrent worker pool can run several downloads in parallel up to
    // playlistConcurrency. The FFmpeg permit is taken only for the encode.
    yt = trackDownloadProcess(registerProc(jobId, runYtDlp(ytArgs, useCookies ? [] : ["--no-cookies"]), scope));
    yt.stdout?.on("data", (c: Buffer) => c.toString().split(/\r?\n/).forEach(handleLine));
    yt.stderr?.on("data", (c: Buffer) => {
      const text = c.toString();
      ytStderrTail = (ytStderrTail + text).slice(-6000);
      text.split(/\r?\n/).forEach(handleLine);
    });
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const finish = (callback: () => void) => {
        if (settled) return;
        settled = true;
        callback();
      };
      yt!.once("close", (code, signal) => {
        if (activeJobs.get(jobId)?.cancelled) {
          finish(() => reject(new Error("Cancelled")));
          return;
        }
        if (code === 0) {
          finish(resolve);
          return;
        }
        if (signal) {
          finish(() => reject(new Error(`yt-dlp terminated by ${signal}`)));
          return;
        }
        const ytLines = ytStderrTail.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
        // The tail buffer is capped, so its first line may be a mid-line
        // fragment (e.g. "T_ID:%(format_id)j' to: ...") — drop it.
        if (ytStderrTail.length >= 6000) ytLines.shift();
        const detail = lastYtDlpErrorLine(ytLines);
        // YouTube answered with storyboards only (no media streams): it is
        // refusing to serve this video without sign-in / bot verification
        // for the current session or network. Surface that instead of the
        // bare "Requested format is not available" yt-dlp reports.
        if (detail && /requested format is not available/i.test(detail) && /only images are available|storyboard/i.test(ytStderrTail)) {
          finish(() => reject(new Error(
            "yt-dlp: YouTube returned only storyboards for this video (no downloadable audio). " +
            "This usually means YouTube requires sign-in/bot verification for this network — " +
            "add fresh YouTube cookies in Settings → Cookies and make sure \"Use cookies for YouTube\" is enabled, or retry from another network.",
          )));
          return;
        }
        logger.warn(
          { jobId, url, code, signal, detail, stderrTail: ytStderrTail.slice(-500) },
          "yt-dlp stream attempt failed",
        );
        finish(() => reject(new Error(detail ? `yt-dlp: ${detail}` : `yt-dlp exited with code ${code ?? signal}`)));
      });
      yt!.once("error", (error) => finish(() => reject(error)));
    });

    if (!rawFile || !existsSync(rawFile)) {
      const tail = ytStderrTail.trim().split(/\r?\n/).filter(Boolean).slice(-3).join(" ");
      throw new Error(`yt-dlp produced no source file for conversion${tail ? ` (${tail})` : ""}`);
    }
    downloadedBytes = statSync(rawFile).size;
    const metadata = parseStreamMetadata(metaPath);

    // Encode now; the FFmpeg permit is held for the conversion only, not the
    // download, so several tracks can download at once.
    const sourceBitrateKbps = metadata.sourceFormat?.bitrateKbps
      ?? (metadata.duration && metadata.duration > 0
        ? toKbps((downloadedBytes * 8) / metadata.duration / 1000)
        : undefined);
    const ffEncodeArgs = [
      ...ffmpegOutputArgs(),
      ...getMp3EncodeArgs(job, sourceBitrateKbps),
      // Seekable file output is load-bearing: at the trailer the MP3 muxer
      // seeks back and finalizes the Xing header (frame count + TOC seek
      // table). Encoding VBR to a pipe skips that header entirely, so
      // players that don't scan the file mis-estimate the duration from
      // the first frame's bitrate and seeking lands past EOF (stock phone
      // players stop; VLC & co. work because they rescan every frame).
      "-y", partialOutput,
    ];
    const ffArgs = [
      ...ffmpegInputArgs(null),
      "-i", rawFile,
      ...ffEncodeArgs,
    ];
    const ff = await spawnFfmpegLimited(jobId, ffArgs, scope);
    recordConversionStage(jobId);
    trackFfmpegProgress(
      ff,
      () => metadata.duration ?? 0,
      onProgress ? (frac) => onProgress(frac * 100) : undefined,
      jobId,
    );
    try {
      await new Promise<void>((resolve, reject) => {
        let ffStderrTail = "";
        ff.stderr?.on("data", (chunk: Buffer) => {
          // FFmpeg's progress stats keep arriving here; count them as track
          // activity so a long encode is not mistaken for a stalled track.
          onActivity?.();
          ffStderrTail = (ffStderrTail + chunk.toString()).slice(-4000);
        });
        ff.on("close", (code, signal) => {
          if (activeJobs.get(jobId)?.cancelled) { reject(new Error("Cancelled")); return; }
          if (code === 0) { resolve(); return; }
          const detail = lastFfmpegErrorLine(ffStderrTail);
          if (/does not contain any stream|matches no streams|no audio/i.test(ffStderrTail)) {
            reject(new Error("This file has no audio track, so there is nothing to convert to MP3."));
            return;
          }
          // ffmpeg exits 255 with an empty stderr when it receives SIGTERM;
          // say so instead of leaving a bare, mysterious code.
          const bare = code === 255 && !detail
            ? "ffmpeg exited with code 255 (terminated — killed or input ended early)"
            : `ffmpeg exited with code ${code ?? signal}`;
          reject(new Error(detail ? `${bare}: ${detail}` : bare));
        });
        ff.on("error", reject);
      });
    } finally {
      // spawnFfmpegLimited releases the permit when ffmpeg closes.
    }

    if (!isNonEmptyFile(partialOutput)) throw new Error("FFmpeg produced an empty MP3 stream");

    const sourceFormat = metadata.sourceFormat ?? {};
    if (!sourceFormat.bitrateKbps && metadata.duration && metadata.duration > 0) {
      sourceFormat.bitrateKbps = toKbps((downloadedBytes * 8) / metadata.duration / 1000);
    }
    renameSync(partialOutput, outputMp3);
    safeUnlink(rawFile);

    // eslint-disable-next-line no-console
    console.log(
      `[timing] yt-dlp download then ffmpeg job=${jobId} seconds=${((performance.now() - startedAt) / 1000).toFixed(3)} inputBytes=${downloadedBytes} outputPath=${outputMp3}`,
    );
    return {
      title: metadata.title,
      bytes: downloadedBytes,
      ...(Object.keys(sourceFormat).length > 0 ? { sourceFormat } : {}),
    };
  } catch (error) {
    if (yt) signalProcess(yt, "SIGTERM");
    // Remove yt-dlp's source/partial files (including aria2c's sparse .part
    // and .aria2 control file) so the next fallback attempt starts clean.
    removeStreamAttemptSources(rawTemplate);
    safeUnlink(partialOutput);
    safeUnlink(rawFile);
    // eslint-disable-next-line no-console
    console.log(
      `[timing] yt-dlp download then ffmpeg failed job=${jobId} seconds=${((performance.now() - startedAt) / 1000).toFixed(3)} error=${error instanceof Error ? error.message : String(error)}`,
    );
    throw error;
  } finally {
    safeUnlink(metaPath);
  }
}

function shouldRetryYouTubeWithCookies(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /sign in|login|age[- ]restricted|confirm your age|private video|members[- ]only|not a bot|authentication|account/i.test(message);
}

/**
 * Public YouTube videos may expose different formats depending on session/cookies.
 * Try the configured preferred format chain first and fall back to cookies when
 * the video actually needs a signed-in session.
 */
export async function streamYtDlpToMp3(
  jobId: number,
  url: string,
  outputMp3: string,
  job: FfmpegJobSettings,
  audioFormat: string,
  onProgress?: (pct: number) => void,
  scope?: string,
  onActivity?: () => void,
): Promise<StreamedYtDlpResult> {
  const canUseCookies = _cookiesEnabled && existsSync(COOKIES_FILE);
  const isLanguageSpecific = /language\^=/.test(audioFormat);
  // Generic audio-only fallback: any audio stream (no video), smallest/worst
  // first. Do not lead with `ba` (bestaudio), which would pick the largest.
  const fallbackFormat = "worstaudio/bestaudio";

  const throwIfCancelled = (err: unknown): void => {
    if (activeJobs.get(jobId)?.cancelled || (err instanceof Error && err.message === "Cancelled")) throw err;
  };

  const formatUnavailable = (message: string): boolean =>
    /requested format is not available/i.test(message);

  // One attempt at (format, cookies). The attempts list already contains the
  // generic-audio fallback as a separate entry, so no internal format fallback
  // here. Transient network/DNS failures are retried with backoff because a
  // resolver blip (e.g. "Name or service not known") can hit every concurrent
  // playlist track at once and otherwise fail the whole track immediately.
  const STREAM_NETWORK_ATTEMPTS = 4;
  const tryFormat = async (
    format: string,
    useCookies: boolean,
  ): Promise<StreamedYtDlpResult> => {
    let lastError: unknown;
    // YouTube always uses yt-dlp's native chunked downloader (--http-chunk-size).
    // aria2c's long-lived connections get throttled to ~30 KB/s each.
    for (let attempt = 1; attempt <= STREAM_NETWORK_ATTEMPTS; attempt++) {
      try {
        return await streamYtDlpToMp3Attempt(
          jobId, url, outputMp3, job, format, onProgress, useCookies, scope, onActivity,
        );
      } catch (error) {
        lastError = error;
        throwIfCancelled(error);
        const message = error instanceof Error ? error.message : String(error);
        if (activeJobs.get(jobId)?.cancelled) throw new Error("Cancelled");
        if (attempt === STREAM_NETWORK_ATTEMPTS || !isYtDlpRecoverableNetworkError(message)) {
          break;
        }
        const delayMs = Math.min(2000 * attempt, 8000);
        logger.warn(
          { jobId, format, useCookies, attempt, retries: STREAM_NETWORK_ATTEMPTS, delayMs, err: message },
          "YouTube stream hit a transient network error; retrying",
        );
        await new Promise((resolve) => setTimeout(resolve, delayMs));
        if (activeJobs.get(jobId)?.cancelled) throw new Error("Cancelled");
      }
    }
    throw lastError;
  };

  // Ordered attempts. When cookies are configured we go straight to cookies: no
  // wasted anonymous attempt that just hits the bot wall.
  let attempts: Array<{ format: string; useCookies: boolean }> = canUseCookies
    ? [
        { format: audioFormat, useCookies: true },
        { format: fallbackFormat, useCookies: true },
      ]
    : [
        { format: audioFormat, useCookies: false },
        { format: fallbackFormat, useCookies: false },
      ];

  let lastError: unknown;
  let switchedToCookies = false;
  let switchedToAnonymous = false;

  for (let i = 0; i < attempts.length; i++) {
    const { format, useCookies } = attempts[i];
    try {
      return await tryFormat(format, useCookies);
    } catch (error) {
      lastError = error;
      throwIfCancelled(error);
      const message = error instanceof Error ? error.message : String(error);

      // YouTube downgraded the cookie session to storyboards only (stale or
      // flagged cookies). Retry the remaining attempts anonymously.
      if (useCookies && !switchedToAnonymous && /returned only storyboards/i.test(message)) {
        switchedToAnonymous = true;
        logger.info({ jobId, err: message }, "YouTube served only storyboards with cookies; retrying anonymously");
        for (let j = i; j < attempts.length; j++) {
          attempts[j] = { format: attempts[j].format, useCookies: false };
        }
        i--;
        continue;
      }

      // Bot / age / auth wall. If cookies are available and we haven't used them
      // yet, switch remaining attempts to cookies and continue the loop.
      if (!useCookies && canUseCookies && !switchedToCookies && !switchedToAnonymous && shouldRetryYouTubeWithCookies(error)) {
        switchedToCookies = true;
        logger.info({ jobId, err: message }, "Anonymous YouTube download failed, retrying with cookies");
        for (let j = i; j < attempts.length; j++) {
          attempts[j] = { format: attempts[j].format, useCookies: true };
        }
        // Retry the current attempt (index i) now with cookies.
        i--;
      }

      // Cookies attempt hit a bot wall: nothing more to try.
      if (useCookies && shouldRetryYouTubeWithCookies(error)) {
        throw error;
      }

      // Permanent format error on the last attempt: stop.
      if (formatUnavailable(message) && i === attempts.length - 1) {
        throw error;
      }
    }
  }

  throw lastError ?? new Error("YouTube download failed");
}

// ─── Archive URL detection & conversion (ZIP → audio files → MP3 ZIP) ───────

function isArchiveUrl(url: string): boolean {
  try {
    const p = new URL(url).pathname.toLowerCase();
    return [".zip", ".rar", ".7z", ".tar.gz", ".tar.bz2"].some((e) => p.endsWith(e));
  } catch { return false; }
}

function getArchiveExt(url: string): string {
  try {
    const p = new URL(url).pathname.toLowerCase();
    if (p.endsWith(".tar.gz")) return ".tar.gz";
    if (p.endsWith(".tar.bz2")) return ".tar.bz2";
    return extname(p) || ".zip";
  } catch { return ".zip"; }
}

function walkForAudio(dir: string): string[] {
  const result: string[] = [];
  try {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) result.push(...walkForAudio(full));
      else if (ARCHIVE_MEDIA_EXTS.has(extname(entry.name).toLowerCase())) result.push(full);
    }
  } catch {}
  return result;
}

function getArchiveAudioFiles(extractDir: string): string[] {
  const manifestPath = join(extractDir, ".gmp3-audio-manifest.json");
  if (existsSync(manifestPath)) {
    const entries: unknown = JSON.parse(readFileSync(manifestPath, "utf-8"));
    if (!Array.isArray(entries) || !entries.every((entry) => typeof entry === "string")) {
      throw new Error("Archive audio manifest is invalid");
    }
    const root = resolve(extractDir);
    return entries.map((entry) => {
      const filePath = resolve(root, entry);
      const pathFromRoot = relative(root, filePath);
      if (!entry || isAbsolute(entry) || pathFromRoot === ".." || pathFromRoot.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`)) {
        throw new Error("Archive audio manifest contains an unsafe path");
      }
      return filePath;
    });
  }

  const audioFiles = walkForAudio(extractDir).sort();
  if (audioFiles.length > 0) {
    const manifestPathPart = `${manifestPath}.part`;
    writeFileSync(manifestPathPart, JSON.stringify(audioFiles.map((filePath) => relative(extractDir, filePath))));
    renameSync(manifestPathPart, manifestPath);
  }
  return audioFiles;
}

async function runArchiveConversion(jobId: number, url: string, job: Conversion): Promise<void> {
  const archiveExt = getArchiveExt(url);
  const jobDir = jobUploadsDir(job);
  const archivePath = join(jobDir, `${jobId}_archive${archiveExt}`);
  const markerPath = join(jobDir, `${jobId}_archive_extracted.complete`);
  const extractDir = join(jobDir, `${jobId}_extracted`);
  const zipPath = join(jobDir, `${jobId}_archive_mp3.zip`);

  if (isValidZip(zipPath)) {
    const totalSize = statSync(zipPath).size;
    await db.update(conversionsTable)
      .set({
        status: "done",
        statusLabel: `Done (${formatBytes(totalSize)})`,
        progress: 100,
        zipPath,
        fileSizeBytes: totalSize,
        completedAt: new Date(),
      })
      .where(eq(conversionsTable.id, jobId));
    return;
  }

  const alreadyExtracted = existsSync(markerPath);
  let audioFiles = alreadyExtracted ? getArchiveAudioFiles(extractDir) : [];
  if (!alreadyExtracted) {
    await db.update(conversionsTable)
      .set({
        statusLabel: isNonEmptyFile(`${archivePath}.part`) ? "Resuming archive download..." : "Downloading archive...",
        progress: isNonEmptyFile(`${archivePath}.part`) ? Math.min(20, job.progress ?? 3) : 3,
      })
      .where(eq(conversionsTable.id, jobId));

    // Archive.org `/compress` ZIPs are regenerated per request, so download
    // the underlying static files directly with resume + checksum support.
    const compressSource = parseArchiveOrgCompressUrl(url);
    let downloadedDirectly = false;
    if (compressSource && isAria2cAvailable()) {
      const directMarker = join(extractDir, ".gmp3-archive-org-direct-download");
      if (!existsSync(directMarker)) {
        rmSync(extractDir, { recursive: true, force: true });
        mkdirSync(extractDir, { recursive: true });
        writeFileSync(directMarker, new Date().toISOString());
      }
      downloadedDirectly = await downloadArchiveOrgCompressToDir(jobId, compressSource, extractDir);
    }

    throwIfCancelled(jobId);
    if (downloadedDirectly) {
      writeFileSync(markerPath, new Date().toISOString());
      audioFiles = getArchiveAudioFiles(extractDir);
    } else {
      if (!isValidZip(archivePath)) {
        safeUnlink(archivePath);
        if (archiveExt !== ".zip") {
          throw new Error(`Only ZIP archives are supported (got ${archiveExt}). RAR/7z support coming soon.`);
        }
        await downloadArchiveToFile(jobId, url, archivePath);
      }

      throwIfCancelled(jobId);
      await db.update(conversionsTable)
        .set({ statusLabel: "Extracting archive...", progress: Math.max(22, job.progress ?? 0) })
        .where(eq(conversionsTable.id, jobId));

      rmSync(extractDir, { recursive: true, force: true });
      mkdirSync(extractDir, { recursive: true });
      await extractZipFile(archivePath, extractDir);

      writeFileSync(markerPath, new Date().toISOString());
      safeUnlink(archivePath);
      throwIfCancelled(jobId);
      audioFiles = getArchiveAudioFiles(extractDir);
    }
  }

  if (audioFiles.length === 0) {
    rmSync(extractDir, { recursive: true, force: true });
    safeUnlink(markerPath);
    throw new Error("No media files found in the archive (supported audio & video: mp3, mp4, flac, wav, ogg, m4a, aac, opus, wma, aiff, avi, mkv, mov, webm, flv, wmv, mpeg, 3gp, and more)");
  }

  const archiveName = new URL(url).pathname.split("/").pop()?.replace(/\.zip$/i, "") || "archive";

  await db.update(conversionsTable)
    .set({
      isPlaylist: true, itemCount: audioFiles.length,
      title: `${archiveName} (${audioFiles.length} tracks)`,
      statusLabel: `Converting ${audioFiles.length} audio files...`,
      progress: 25,
    })
    .where(eq(conversionsTable.id, jobId));

  const completedItems = new Set(
    Array.isArray(job.completedItems)
      ? job.completedItems.filter((index) => Number.isInteger(index) && index >= 0 && index < audioFiles.length)
      : [],
  );
  const mp3Files: string[] = new Array(audioFiles.length).fill("");
  let completed = 0;
  let failed = 0;
  let processingStats: ProcessingStats = job.processingStats ?? { startedAt: Date.now(), sources: {} };

  const convertTrack = async (audioFile: string, i: number): Promise<void> => {
    throwIfCancelled(jobId);
    const rel = audioFile.replace(extractDir + "/", "").replace(/\.[^.]+$/, "");
    const safeName = sanitizeFilename(`${String(i + 1).padStart(3, "0")}_${rel}`);
    const outputMp3 = join(jobDir, `${jobId}_af${i}_${safeName}.mp3`);
    const partialMp3 = outputMp3.replace(/\.mp3$/i, ".part.mp3");

    if (completedItems.has(i) && isNonEmptyFile(outputMp3)) {
      mp3Files[i] = outputMp3;
      completed++;
      safeUnlink(audioFile);
      return;
    }
    completedItems.delete(i);
    safeUnlink(outputMp3);
    safeUnlink(partialMp3);

    try {
      const sourceRecord = await convertToMp3(jobId, audioFile, partialMp3, job);
      processingStats = mergeSourceSize(processingStats, sourceRecord);
      throwIfCancelled(jobId);
      renameSync(partialMp3, outputMp3);
      mp3Files[i] = outputMp3;
      completed++;
      completedItems.add(i);
    } catch (err: any) {
      if (err?.message === "Cancelled" || activeJobs.get(jobId)?.cancelled) throw err;
      safeUnlink(partialMp3);
      failed++;
      logger.warn({ jobId, audioFile, err: err?.message }, "Skipped archive audio track");
    }

    let checkpointSaved = false;
    await saveMultiCheckpoint(jobId, completedItems, completed, failed, audioFiles.length, "tracks", undefined, snapshotProcessingStats(processingStats))
      .then(() => { checkpointSaved = true; })
      .catch((checkpointError) => {
        logger.warn({ jobId, item: i + 1, err: (checkpointError as Error).message }, "Could not save archive track checkpoint");
      });
    if (checkpointSaved && completedItems.has(i) && isNonEmptyFile(outputMp3)) {
      safeUnlink(audioFile);
    }
  };

  await runConcurrent(audioFiles, ffmpegSettings.ffmpegConcurrency, convertTrack);

  throwIfCancelled(jobId);

  if (completed === 0) throw new Error(`All ${audioFiles.length} audio files failed to convert`);

  // TTS announcements for archive.org jobs
  let ttsMode: TtsTitleMode = "off";
  let ttsVoice: TtsVoice = DEFAULT_TTS_SETTINGS.ttsVoice;
  try {
    const srows = await db.select().from(settingsTable);
    const smap: Record<string, unknown> = {};
    for (const r of srows) smap[r.key] = r.value;
    const tts = readTtsSettings(smap);
    ttsMode = tts.ttsTitleMode;
    ttsVoice = tts.ttsVoice;
  } catch (e) {
    console.warn("[TTS] failed to read settings:", e);
  }

  const firstValidFile = mp3Files.find(Boolean) || "";
  const targetExt = (firstValidFile ? path.extname(firstValidFile).slice(1) : "") || "mp3";
  const archiveTrackTitles = audioFiles.map((audioFile) => audioFile.replace(extractDir + "/", "").replace(/\.[^.]+$/, ""));

  const shouldAnnounceFiles = ttsMode === "per-file" || ttsMode === "playlist-and-files";
  const shouldAnnouncePlaylist = ttsMode === "playlist-only" || ttsMode === "playlist-and-files";
  if (shouldAnnounceFiles) {
    for (let i = 0; i < mp3Files.length; i++) {
      const file = mp3Files[i];
      if (!file) continue;
      const title = archiveTrackTitles[i] || `Track ${i + 1}`;
      console.log("[TTS] archive per-file applying", { index: i, file, title, voice: ttsVoice, mode: ttsMode });
      const ttsOut = await applyTtsTitleToOutput(file, title, "per-file", targetExt, ttsVoice);
      if (ttsOut !== file) safeUnlink(file);
      mp3Files[i] = ttsOut;
    }
  }

  await db.update(conversionsTable)
    .set({ status: "zipping", statusLabel: "Creating ZIP archive...", progress: 90 })
    .where(eq(conversionsTable.id, jobId));

  const zipEntries = audioFiles.map((audioFile, index) => ({
    path: mp3Files[index] ?? "",
    name: `${numberedTrackName(index, archiveTrackTitles[index])}.mp3`,
  }));

  if (shouldAnnouncePlaylist) {
    const [current] = await db.select({ title: conversionsTable.title })
      .from(conversionsTable)
      .where(eq(conversionsTable.id, jobId));
    const playlistTitle = (current?.title && current.title.trim())
      ? current.title.trim()
      : (job.title && job.title.trim() ? job.title.trim() : archiveName || "Playlist");
    const ttsPath = path.join(path.dirname(zipPath), `${jobId}_000.${targetExt}`);
    console.log("[TTS] archive playlist title generating", { jobId, playlistTitle, ttsPath, voice: ttsVoice, mode: ttsMode });
    const generated = await generateTtsAudio(playlistTitle, ttsPath, "ar", ttsVoice);
    if (generated) {
      zipEntries.unshift({ path: generated, name: `000.${targetExt}` });
      mp3Files.push(generated);
    }
  }

  await createNamedZipAtomically(zipPath, zipEntries);

  const totalSize = (() => { try { return statSync(zipPath).size; } catch { return 0; } })();
  await db.update(conversionsTable)
    .set({
      status: "done",
      statusLabel: `Done — ${completed} of ${audioFiles.length} tracks (${formatBytes(totalSize)})`,
      progress: 100, zipPath, fileSizeBytes: totalSize,
      processingStats: snapshotProcessingStats(processingStats),
      ttsTitleMode: ttsMode !== "off" ? ttsMode : null,
      completedAt: new Date(),
    })
    .where(eq(conversionsTable.id, jobId));
  if (completed === audioFiles.length) {
    for (const mp3 of mp3Files) safeUnlink(mp3);
    for (const f of audioFiles) safeUnlink(f);
    rmSync(extractDir, { recursive: true, force: true });
    safeUnlink(markerPath);
  }
}

// ─── Concurrency helper ──────────────────────────────────────────────────────

async function runConcurrent<T>(
  items: T[],
  concurrency: number,
  fn: (item: T, index: number) => Promise<void>,
): Promise<void> {
  let i = 0;
  async function worker() {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx], idx);
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
}

async function runMultiUrlConversion(
  jobId: number,
  urls: string[],
  job: Conversion,
  downloadServer: string,
  audioLanguage: string,
): Promise<void> {
  const totalItems = urls.length;
  const isChannelJob = isYouTubeChannelUrl(job.youtubeUrl);
  const jobDir = jobUploadsDir(job);
  const zipPath = join(jobDir, `${jobId}_multiple_urls.zip`);
  if (isValidZip(zipPath)) {
    const totalSize = statSync(zipPath).size;
    await db.update(conversionsTable)
      .set({
        status: "done",
        statusLabel: `Done (${formatBytes(totalSize)})`,
        progress: 100,
        zipPath,
        fileSizeBytes: totalSize,
        completedAt: new Date(),
      })
      .where(eq(conversionsTable.id, jobId));
    return;
  }

  const initialTitle = `Multiple URLs (${totalItems} files)`;
  const [currentJob] = await db.select({ title: conversionsTable.title })
    .from(conversionsTable)
    .where(eq(conversionsTable.id, jobId));
  const requestedTitle = currentJob?.title || job.title;

  const completedItems = new Set(
    Array.isArray(job.completedItems)
      ? job.completedItems.filter((index) => Number.isInteger(index) && index >= 0 && index < totalItems)
      : [],
  );
  const mp3Files: string[] = new Array(totalItems).fill("");
  const trackTitles: string[] = urls.map((url, index) =>
    job.sourceEntries?.find((entry) => entry.url === url)?.title
      || `Video ${index + 1} (${extractYouTubeId(url) ?? `file_${index + 1}`})`,
  );
  for (let i = 0; i < totalItems; i++) {
    const existing = findCompletedMultiFile(jobId, i, job.storageMode);
    if (existing) {
      mp3Files[i] = existing;
      completedItems.add(i);
    } else {
      completedItems.delete(i);
    }
  }
  const completedAtStart = completedItems.size;
  const failedItems = new Map(
    (job.failedItems ?? []).filter((item) => !completedItems.has(item.index)).map((item) => [item.index, item]),
  );

  await db.update(conversionsTable)
    .set({
      isPlaylist: true,
      itemCount: totalItems,
      title: requestedTitle || initialTitle,
      completedItems: [...completedItems].sort((a, b) => a - b),
      failedItems: [...failedItems.values()],
      statusLabel: completedAtStart > 0
        ? `Resuming — ${completedAtStart}/${totalItems} URLs already complete`
        : `Preparing ${totalItems} URLs...`,
      progress: Math.round((completedAtStart / totalItems) * 88),
    })
    .where(eq(conversionsTable.id, jobId));

  let completed = completedAtStart;
  let failed = 0;
  let processingStats: ProcessingStats = job.processingStats ?? { startedAt: Date.now(), sources: {} };

  const runMultiUrlItem = async (sourceUrl: string, i: number) => {
    throwIfCancelled(jobId);
    if (mp3Files[i]) {
      logger.info({ jobId, item: i + 1 }, "Resuming: multi-URL item already complete, skipping");
      return;
    }
    if (i > 0 && isYouTubeUrl(sourceUrl) && !isChannelJob) {
      await new Promise((resolve) => setTimeout(resolve, YOUTUBE_INTER_TRACK_DELAY_MS));
      throwIfCancelled(jobId);
    }
    removeStaleMultiPartialMp3Files(jobId, i, job.storageMode);
    let rawFile = "";
    let streamedTemp = "";
    let outputMp3 = "";
    const fallbackName = extractYouTubeId(sourceUrl) ?? `file_${i + 1}`;
    let trackTitle = `Video ${i + 1} (${fallbackName})`;
    try {
      const knownTitle = job.sourceEntries?.find((entry) => entry.url === sourceUrl)?.title;
      const rawTemplate = join(jobDir, `${jobId}_multi${i}_raw.%(ext)s`);
      // Identifies this item's processes so a timeout can kill them (see killTrackScope).
      const trackScope = `${jobId}:multi:${i}`;
      // Bumped by every progress callback below; withTrackTimeout only kills
      // an item that goes silent, so long items keep running (see there).
      const trackActivity: TrackActivity = { lastAt: Date.now() };
      const bumpActivity = (): void => { trackActivity.lastAt = Date.now(); };

      await withRetry(() => withTrackTimeout((async () => {
          let sourceRecord: SourceSizeRecord;
          if (isYouTubeUrl(sourceUrl)) {
            // Stream yt-dlp into FFmpeg; the final file is written once.
            streamedTemp = join(jobDir, `${jobId}_multi${i}_stream.mp3`);
            const streamed = await streamYtDlpToMp3(
              jobId,
              sourceUrl,
              streamedTemp,
              job,
              buildYouTubeAudioFormat(audioLanguage ?? "original"),
              bumpActivity,
              trackScope,
              bumpActivity,
            );
            throwIfCancelled(jobId);
            trackTitle = knownTitle || streamed.title || `Video ${i + 1} (${fallbackName})`;
            trackTitles[i] = trackTitle;
            const safeName = sanitizeFilename(`${String(i + 1).padStart(3, "0")}_${trackTitle}`);
            outputMp3 = join(jobDir, `${jobId}_multi${i}_${safeName}.mp3`);
            moveFileCrossDevice(streamedTemp, outputMp3);
            streamedTemp = "";
            sourceRecord = makeSourceSizeRecord(outputMp3, streamed.bytes, streamed.sourceFormat);
          } else {
            rawFile = await downloadSingleSmart(
              jobId,
              sourceUrl,
              rawTemplate,
              downloadServer,
              bumpActivity,
              { skipStreaming: true, audioLanguage, scope: trackScope },
            );
            throwIfCancelled(jobId);
            const capturedTitle = takeDownloadedTitle(rawTemplate)
              || (isDirectMediaUrl(sourceUrl) || isSoundCloudUrl(sourceUrl)
                ? await fetchTitle(sourceUrl)
                : "");
            trackTitle = knownTitle || capturedTitle || `Video ${i + 1} (${fallbackName})`;
            trackTitles[i] = trackTitle;
            const safeName = sanitizeFilename(`${String(i + 1).padStart(3, "0")}_${trackTitle}`);
            outputMp3 = join(jobDir, `${jobId}_multi${i}_${safeName}.mp3`);
            // Keep .mp3 as the final extension so FFmpeg can select the MP3 muxer.
            // The separate .part segment still makes incomplete output easy to clean.
            const partialMp3 = outputMp3.replace(/\.mp3$/i, ".part.mp3");
            sourceRecord = await convertToMp3(jobId, rawFile, partialMp3, job, bumpActivity, trackScope);
            renameSync(partialMp3, outputMp3);
            safeUnlink(rawFile);
            rawFile = "";
          }
          processingStats = mergeSourceSize(processingStats, sourceRecord);
        })(), TRACK_TIMEOUT_MS, trackTitle, trackScope, trackActivity), 2, 2000, trackTitle);
       mp3Files[i] = outputMp3;
       completedItems.add(i);
        failedItems.delete(i);
       completed++;
        await saveMultiCheckpoint(jobId, completedItems, completed, failed, totalItems, "URLs", failedItems, snapshotProcessingStats(processingStats)).catch((checkpointError) => {
         logger.warn({ jobId, item: i + 1, err: (checkpointError as Error).message }, "Could not save multi-URL checkpoint");
       });
    } catch (err: any) {
      if (err?.message === "Cancelled" || activeJobs.get(jobId)?.cancelled) throw err;
      safeUnlink(rawFile);
      safeUnlink(streamedTemp);
      failed++;
      const reason = String(err?.message ?? err ?? "Unknown error").replace(/\s+/g, " ").slice(0, 220);
      failedItems.set(i, { index: i, title: trackTitle, url: sourceUrl, error: reason });
      logger.warn({ jobId, item: i + 1, url: sourceUrl, err: reason }, "Skipped multi-URL item");
    }

    if (!mp3Files[i]) {
      await saveMultiCheckpoint(jobId, completedItems, completed, failed, totalItems, "URLs", failedItems, snapshotProcessingStats(processingStats)).catch(() => {});
    }
  };
  const indexedUrls = urls.map((sourceUrl, i) => ({ sourceUrl, i }));
  const youtubeUrls = indexedUrls.filter(({ sourceUrl }) => isYouTubeUrl(sourceUrl));
  const otherUrls = indexedUrls.filter(({ sourceUrl }) => !isYouTubeUrl(sourceUrl));
  await Promise.all([
    runConcurrent(youtubeUrls, isChannelJob ? channelConcurrency() : activeYoutubePlaylistConcurrency, ({ sourceUrl, i }) => runMultiUrlItem(sourceUrl, i)),
    runConcurrent(otherUrls, activePlaylistConcurrency, ({ sourceUrl, i }) => runMultiUrlItem(sourceUrl, i)),
  ]);

  throwIfCancelled(jobId);
  const failureSummary = failed > 0
    ? [
        ...[...failedItems.values()].slice(0, 8).map((item) => `${item.index + 1}. ${item.title}: ${item.error}`),
        ...(failed > 8 ? [`…and ${failed - 8} more failed items`] : []),
      ].join("\n")
    : null;
  if (completed === 0) {
    throw new Error(`All ${totalItems} URLs failed to download.\n${failureSummary ?? "No per-item error details were captured."}`);
  }

  // TTS announcements for multi-url / channel jobs
  let ttsMode: TtsTitleMode = "off";
  let ttsVoice: TtsVoice = DEFAULT_TTS_SETTINGS.ttsVoice;
  try {
    const srows = await db.select().from(settingsTable);
    const smap: Record<string, unknown> = {};
    for (const r of srows) smap[r.key] = r.value;
    const tts = readTtsSettings(smap);
    ttsMode = tts.ttsTitleMode;
    ttsVoice = tts.ttsVoice;
  } catch (e) {
    console.warn("[TTS] failed to read settings:", e);
  }

  const firstValidFile = mp3Files.find(Boolean) || "";
  const targetExt = (firstValidFile ? path.extname(firstValidFile).slice(1) : "") || "mp3";
  const shouldAnnounceFiles = ttsMode === "per-file" || ttsMode === "playlist-and-files";
  const shouldAnnouncePlaylist = ttsMode === "playlist-only" || ttsMode === "playlist-and-files";

  if (shouldAnnounceFiles) {
    for (let i = 0; i < mp3Files.length; i++) {
      const file = mp3Files[i];
      if (!file) continue;
      const title = trackTitles[i] || `Track ${i + 1}`;
      console.log("[TTS] multi-url per-file applying", { index: i, file, title, voice: ttsVoice, mode: ttsMode });
      const ttsOut = await applyTtsTitleToOutput(file, title, "per-file", targetExt, ttsVoice);
      if (ttsOut !== file) safeUnlink(file);
      mp3Files[i] = ttsOut;
    }
  }

  await db.update(conversionsTable)
    .set({ status: "zipping", statusLabel: "Creating ZIP archive...", progress: 90 })
    .where(eq(conversionsTable.id, jobId));

  const zipEntries = mp3Files.map((pathValue, index) => ({
    path: pathValue ?? "",
    name: `${numberedTrackName(index, trackTitles[index])}.mp3`,
  }));

  if (shouldAnnouncePlaylist) {
    const [current] = await db.select({ title: conversionsTable.title })
      .from(conversionsTable)
      .where(eq(conversionsTable.id, jobId));
    const playlistTitle = (current?.title && current.title.trim())
      ? current.title.trim()
      : (job.title && job.title.trim() ? job.title.trim() : "Playlist");
    const ttsPath = path.join(path.dirname(zipPath), `${jobId}_000.${targetExt}`);
    console.log("[TTS] multi-url playlist title generating", { jobId, playlistTitle, ttsPath, voice: ttsVoice, mode: ttsMode });
    const generated = await generateTtsAudio(playlistTitle, ttsPath, "ar", ttsVoice);
    if (generated) {
      zipEntries.unshift({ path: generated, name: `000.${targetExt}` });
      mp3Files.push(generated);
    }
  }

  await createNamedZipAtomically(zipPath, zipEntries);
  const totalSize = (() => { try { return statSync(zipPath).size; } catch { return 0; } })();
  const [finalJob] = await db.select({ title: conversionsTable.title })
    .from(conversionsTable)
    .where(eq(conversionsTable.id, jobId));
  await db.update(conversionsTable)
    .set({
      status: "done",
      title: finalJob?.title || requestedTitle || initialTitle,
      statusLabel: failed > 0
        ? `Done — ${completed} of ${totalItems} files (${failed} failed)`
        : `Done — ${completed} of ${totalItems} files (${formatBytes(totalSize)})`,
      progress: 100,
      zipPath,
      fileSizeBytes: totalSize,
      processingStats: snapshotProcessingStats(processingStats),
      ttsTitleMode: ttsMode !== "off" ? ttsMode : null,
      error: failureSummary,
      completedAt: new Date(),
    })
    .where(eq(conversionsTable.id, jobId));
  if (completed === totalItems) {
    for (const mp3 of mp3Files) safeUnlink(mp3);
  }
}

async function runBundleConversion(jobId: number, sourceIds: number[]): Promise<void> {
  const [bundleJob] = await db.select().from(conversionsTable).where(eq(conversionsTable.id, jobId));
  const zipPath = join(jobUploadsDir(bundleJob), `${jobId}_bundle.zip`);
  if (isValidZip(zipPath)) {
    const totalSize = statSync(zipPath).size;
    await db.update(conversionsTable)
       .set({
        status: "done",
        statusLabel: `Bundle ready (${formatBytes(totalSize)})`,
        progress: 100,
        zipPath,
        fileSizeBytes: totalSize,
        completedAt: new Date(),
      })
      .where(eq(conversionsTable.id, jobId));
    await deleteBundleSources(sourceIds);
    return;
  }
  if (sourceIds.length === 0) throw new Error("Bundle source list is missing; cannot resume packaging");

  const sourceRows = await db.select().from(conversionsTable)
    .where(inArray(conversionsTable.id, sourceIds));
  const sourceById = new Map(sourceRows.map((row) => [row.id, row]));
  const seen = new Map<string, number>();
  const entries: Array<{ path: string; name: string }> = [];
  for (const sourceId of sourceIds) {
    const source = sourceById.get(sourceId);
    if (!source || source.status !== "done") {
      throw new Error(`Bundle source ${sourceId} is no longer available`);
    }
    const path = source.isPlaylist ? source.zipPath : source.outputPath;
    if (!path || !isNonEmptyFile(path)) throw new Error(`Bundle source ${sourceId} is missing its completed file`);
    const ext = source.isPlaylist ? ".zip" : ".mp3";
    let name = `${sanitizeFilename(source.title ?? `audio_${source.id}`)}${ext}`;
    const count = seen.get(name) ?? 0;
    if (count > 0) {
      const dot = name.lastIndexOf(".");
      name = dot > 0 ? `${name.slice(0, dot)}_${count}${name.slice(dot)}` : `${name}_${count}`;
    }
    seen.set(`${sanitizeFilename(source.title ?? `audio_${source.id}`)}${ext}`, count + 1);
    entries.push({ path, name });
  }

  await db.update(conversionsTable)
    .set({ status: "zipping", statusLabel: `Building archive (${entries.length} files)...`, progress: 10 })
    .where(eq(conversionsTable.id, jobId));
  await createNamedZipAtomically(zipPath, entries);
  if (!isValidZip(zipPath)) {
    safeUnlink(zipPath);
    throw new Error("Bundle archive failed its integrity check");
  }

  const totalSize = statSync(zipPath).size;
  await db.update(conversionsTable)
    .set({
      status: "done",
      statusLabel: `Bundle of ${entries.length} files (${formatBytes(totalSize)})`,
      progress: 100,
      zipPath,
      fileSizeBytes: totalSize,
      completedAt: new Date(),
    })
    .where(eq(conversionsTable.id, jobId));
  await deleteBundleSources(sourceIds);
}

async function deleteBundleSources(sourceIds: number[]): Promise<void> {
  if (sourceIds.length === 0) return;
  const lockedIds = await historyGroups.getLockedSourceIds(sourceIds);
  if (lockedIds.length > 0) {
    throw new Error("A source file is currently being compressed into its group ZIP.");
  }
  const rows = await db.select().from(conversionsTable)
    .where(inArray(conversionsTable.id, sourceIds));
  for (const row of rows) deleteJobAssets(row);
  if (rows.length > 0) {
    await db.delete(conversionsTable).where(inArray(conversionsTable.id, rows.map((row) => row.id)));
  }
}

// ─── Main conversion runner ──────────────────────────────────────────────────

async function runConversionNow(jobId: number, downloadServer = "auto", audioLanguage = "original") {
  const existingJob = activeJobs.get(jobId);
  if (!existingJob) {
    activeJobs.set(jobId, { procs: new Set(), aborters: new Set(), cancelled: false });
  }
  const [job] = await db.select().from(conversionsTable).where(eq(conversionsTable.id, jobId));
  if (!job) {
    activeJobs.delete(jobId);
    clearJobStats(jobId);
    return;
  }

  try {
    throwIfCancelled(jobId);
    if (!job.processingStats) {
      job.processingStats = { startedAt: Date.now(), sources: {} };
      await db.update(conversionsTable).set({ processingStats: job.processingStats })
        .where(eq(conversionsTable.id, jobId));
    }
    if (job.youtubeUrl.startsWith("bundle://")) {
      await runBundleConversion(jobId, job.bundleSourceIds ?? []);
      logger.info({ jobId }, "Recovered ZIP bundle job");
      return;
    }
    const sourceUrls = Array.isArray(job.sourceUrls) ? job.sourceUrls : null;
    const multiUrls = sourceUrls && sourceUrls.length > 0
      && (sourceUrls.length > 1 || isYouTubeChannelUrl(job.youtubeUrl))
      ? sourceUrls
      : null;
    const persistedCompleted = multiUrls
      ? (job.completedItems?.filter((index: number) => Number.isInteger(index) && index >= 0 && index < multiUrls.length).length ?? 0)
      : 0;
    const isResume = job.statusLabel?.toLowerCase().includes("resum") ?? false;
    await db.update(conversionsTable)
      .set({
        status: "downloading",
        statusLabel: persistedCompleted > 0
          ? `Resuming — ${persistedCompleted}/${multiUrls?.length ?? 0} URLs already complete`
          : isResume ? "Resuming from saved progress..." : "Checking URL...",
        progress: persistedCompleted > 0 && multiUrls
          ? Math.round((persistedCompleted / multiUrls.length) * 88)
          : isResume ? job.progress ?? 0 : 0,
      })
      .where(eq(conversionsTable.id, jobId));

    throwIfCancelled(jobId);

    if (multiUrls) {
      await runMultiUrlConversion(jobId, multiUrls, job, downloadServer, audioLanguage);
      logger.info({ jobId, count: multiUrls.length }, "Multi-URL conversion complete");
      return;
    }

    // ── Archive URL: download, extract audio, convert, re-zip ─────────────
    if (isArchiveUrl(job.youtubeUrl)) {
      await runArchiveConversion(jobId, job.youtubeUrl, job);
      logger.info({ jobId }, "Archive conversion complete");
      return;
    }

    const playlistMeta = await detectPlaylistEntriesSmart(job.youtubeUrl);
    const isPlaylist = playlistMeta !== null && playlistMeta.entries.length > 1;
    throwIfCancelled(jobId);

    if (isPlaylist && playlistMeta) {
      const { entries, name: playlistName } = playlistMeta;
      // ── Playlist mode ────────────────────────────────────────────────────
      const selectedRaw = job.selectedItems;
      const selected = Array.isArray(selectedRaw) && selectedRaw.length > 0
        ? entries.map((e, i) => ({ entry: e, originalIndex: i })).filter(x => selectedRaw.includes(x.originalIndex))
        : entries.map((e, i) => ({ entry: e, originalIndex: i }));

      const totalItems = selected.length;
      const resolvedTitle = playlistName || deriveNameFromUrl(job.youtubeUrl) || `Playlist (${totalItems} tracks)`;
      const safePlaylistName = sanitizeFilename(resolvedTitle);
      const jobDir = jobUploadsDir(job);
      const zipPath = join(jobDir, `${jobId}_${safePlaylistName}.zip`);
      if (isValidZip(zipPath)) {
        const totalSize = statSync(zipPath).size;
        await db.update(conversionsTable)
          .set({
            status: "done",
            statusLabel: `Done (${formatBytes(totalSize)})`,
            progress: 100,
            zipPath,
            fileSizeBytes: totalSize,
            completedAt: new Date(),
          })
          .where(eq(conversionsTable.id, jobId));
        return;
      }

      const completedItems = new Set<number>(
        Array.isArray(job.completedItems)
          ? (job.completedItems as number[]).filter((index: number) => Number.isInteger(index) && index >= 0 && index < totalItems)
          : [],
      );
      const failedItems = new Map<number, Conversion["failedItems"][number]>(
        (job.failedItems ?? []).map((item: Conversion["failedItems"][number]) => [item.index, item]),
      );
      await db.update(conversionsTable)
        .set({
          isPlaylist: true,
          itemCount: totalItems,
          completedItems: [...completedItems].sort((a, b) => a - b),
          failedItems: [...failedItems.values()],
          statusLabel: completedItems.size > 0
            ? `Resuming — ${completedItems.size}/${totalItems} tracks already complete`
            : `Playlist: ${totalItems} tracks`,
          title: (await db.select({ title: conversionsTable.title }).from(conversionsTable).where(eq(conversionsTable.id, jobId)))[0]?.title || resolvedTitle,
          progress: Math.round((completedItems.size / totalItems) * 88),
        })
        .where(eq(conversionsTable.id, jobId));

      const mp3Files: string[] = new Array(totalItems).fill("");
      const trackTitles: string[] = selected.map((item) => item.entry.title || "");
      let completed = 0;
      let failed = 0;
      let processingStats: ProcessingStats = job.processingStats ?? { startedAt: Date.now(), sources: {} };
      for (const index of completedItems) {
        const item = selected[index];
        if (!item) {
          completedItems.delete(index);
          continue;
        }
        const output = playlistTrackOutputPath(
          jobId,
          index,
          item.entry.title || `track_${index + 1}`,
          job.storageMode,
        );
        if (!isNonEmptyFile(output)) completedItems.delete(index);
      }

      await runConcurrent(selected, playlistItemsConcurrency(job.youtubeUrl), async (item, i) => {
        throwIfCancelled(jobId);

        const trackTitle = item.entry.title || `track_${i + 1}`;
        const outputMp3 = playlistTrackOutputPath(jobId, i, trackTitle, job.storageMode);
        const partialMp3 = outputMp3.replace(/\.mp3$/i, ".part.mp3");
        // Identifies this track's processes so a timeout can kill them (see killTrackScope).
        const trackScope = outputMp3;
        // Bumped by every progress callback below; withTrackTimeout only kills
        // a track that goes silent, so long lectures keep running (see there).
        const trackActivity: TrackActivity = { lastAt: Date.now() };
        const bumpActivity = (): void => { trackActivity.lastAt = Date.now(); };

        // ── Resume: skip tracks already converted (e.g. after server restart) ──
        if (completedItems.has(i) && isNonEmptyFile(outputMp3)) {
          failedItems.delete(i);
          logger.info({ jobId, track: trackTitle }, "Resuming: track already done, skipping");
          mp3Files[i] = outputMp3;
          completed++;
          const pct = Math.round((completed + failed) / totalItems * 88);
          db.update(conversionsTable)
            .set({ statusLabel: `Processed ${completed}/${totalItems} tracks`, progress: pct })
            .where(eq(conversionsTable.id, jobId)).catch(() => {});
          return;
        }
        completedItems.delete(i);
        safeUnlink(outputMp3);
        safeUnlink(partialMp3);

        // yt-dlp is primary for YouTube tracks so jobs start immediately.
        // Piped is only a last-resort fallback when yt-dlp fails completely.
        const ytTrackId = extractYouTubeId(item.entry.url);
        const rawTemplate = join(jobDir, `${jobId}_item${i}_raw.%(ext)s`);
        let rawFile = "";
        try {
          await withRetry(() => withTrackTimeout((async () => {
              if (isYouTubeUrl(item.entry.url)) {
                // Download and encode through in-memory pipes: no source file.
                const streamed = await streamYtDlpToMp3(
                  jobId,
                  item.entry.url,
                  outputMp3,
                  job,
                  buildYouTubeAudioFormat(audioLanguage ?? "original"),
                  bumpActivity,
                  trackScope,
                  bumpActivity,
                );
                throwIfCancelled(jobId);
                trackTitles[i] = streamed.title || trackTitles[i];
                processingStats = mergeSourceSize(
                  processingStats,
                  makeSourceSizeRecord(outputMp3, streamed.bytes, streamed.sourceFormat),
                );
              } else {
                rawFile = await downloadSingleSmart(jobId, item.entry.url, rawTemplate, downloadServer, bumpActivity, { skipStreaming: true, audioLanguage, scope: trackScope });
                throwIfCancelled(jobId);
                trackTitles[i] = takeDownloadedTitle(rawTemplate) || trackTitles[i];
                const sourceRecord = await convertToMp3(jobId, rawFile, partialMp3, job, bumpActivity, trackScope);
                processingStats = mergeSourceSize(processingStats, sourceRecord);
                renameSync(partialMp3, outputMp3);
                safeUnlink(rawFile);
                rawFile = "";
              }
              throwIfCancelled(jobId);
              mp3Files[i] = outputMp3;
              completedItems.add(i);
              failedItems.delete(i);
              completed++;
            })(), TRACK_TIMEOUT_MS, trackTitle, trackScope, trackActivity), 2, 2000, trackTitle);
        } catch (err: any) {
          if (err?.message === "Cancelled" || activeJobs.get(jobId)?.cancelled) throw err;

          let pipedRecovered = false;
          const useLanguageFilter = !!audioLanguage && audioLanguage !== "original";
          if (ytTrackId && !useLanguageFilter) {
            try {
              const pv = await fetchPipedVideo(ytTrackId);
              throwIfCancelled(jobId);
              if (pv.title) trackTitles[i] = pv.title;
              const audio = pickLowestBitrateAudio(pv.audioStreams);
              const sourceRecord = await pipePipedStreamToMp3(jobId, audio.url, pv.duration, outputMp3, job, bumpActivity, {
                formatId: audio.format,
                codec: audio.codec,
                bitrateKbps: toKbps(audio.bitrate),
              }, trackScope);
              processingStats = mergeSourceSize(processingStats, sourceRecord);
              throwIfCancelled(jobId);
              mp3Files[i] = outputMp3;
              completedItems.add(i);
              failedItems.delete(i);
              completed++;
              pipedRecovered = true;
              logger.warn({ jobId, track: trackTitle, err: (err as Error)?.message }, "yt-dlp failed for track; used Piped last-resort fallback");
            } catch (pipedErr: any) {
              if (pipedErr?.message === "Cancelled" || activeJobs.get(jobId)?.cancelled) throw pipedErr;
              logger.warn({ jobId, track: trackTitle, err: (err as Error)?.message, pipedErr: pipedErr?.message }, "Piped last-resort fallback failed for track");
            }
          }

          if (!pipedRecovered) {
            safeUnlink(rawFile);
            safeUnlink(partialMp3);
            completedItems.delete(i);
            failed++;
            failedItems.set(i, {
              index: i, url: item.entry.url, title: trackTitle,
              error: String(err?.message ?? "Unknown error").replace(/\s+/g, " ").slice(0, 500),
            });
            logger.warn({ jobId, track: item.entry.title, err: err?.message }, "Skipped playlist track");
          }
        }

        if (completedItems.has(i)) failedItems.delete(i);
        await saveMultiCheckpoint(jobId, completedItems, completed, failed, totalItems, "tracks", failedItems, snapshotProcessingStats(processingStats))
          .catch((checkpointError) => {
            logger.warn({ jobId, item: i + 1, err: (checkpointError as Error).message }, "Could not save playlist track checkpoint");
          });
      });

      throwIfCancelled(jobId);

      if (completed === 0) {
        throw new Error(`All ${totalItems} tracks failed to download (likely paid/unavailable)`);
      }

      // TTS announcements for playlist
      let ttsMode: TtsTitleMode = "off";
      let ttsVoice: TtsVoice = DEFAULT_TTS_SETTINGS.ttsVoice;
      try {
        const srows = await db.select().from(settingsTable);
        const smap: Record<string, unknown> = {};
        for (const r of srows) smap[r.key] = r.value;
        const tts = readTtsSettings(smap);
        ttsMode = tts.ttsTitleMode;
        ttsVoice = tts.ttsVoice;
      } catch (e) {
        console.warn("[TTS] failed to read settings:", e);
      }

      const firstValidFile = mp3Files.find(Boolean) || "";
      const targetExt = (firstValidFile ? path.extname(firstValidFile).slice(1) : "") || "mp3";
      const shouldAnnounceFiles = ttsMode === "per-file" || ttsMode === "playlist-and-files";
      const shouldAnnouncePlaylist = ttsMode === "playlist-only" || ttsMode === "playlist-and-files";

      if (shouldAnnounceFiles) {
        for (let i = 0; i < mp3Files.length; i++) {
          const file = mp3Files[i];
          if (!file) continue;
          // Use the track's own title (not the parent playlist job title).
          const title = trackTitles[i] || selected[i]?.entry?.title || "";
          console.log("[TTS] playlist per-file applying", { index: i, file, title, voice: ttsVoice, mode: ttsMode });
          const ttsOut = await applyTtsTitleToOutput(file, title, "per-file", targetExt, ttsVoice);
          if (ttsOut !== file) safeUnlink(file);
          mp3Files[i] = ttsOut;
        }
      }

      await db.update(conversionsTable)
        .set({ status: "zipping", statusLabel: "Creating ZIP archive...", progress: 90 })
        .where(eq(conversionsTable.id, jobId));

      const zipEntries = selected.map((item, index) => ({
        path: mp3Files[index] ?? "",
        name: `${numberedTrackName(index, trackTitles[index] || item.entry.title || `track_${index + 1}`)}.${targetExt}`,
      }));

      if (shouldAnnouncePlaylist) {
        // Re-fetch title from DB so edits made during conversion are honored.
        const [current] = await db.select({ title: conversionsTable.title })
          .from(conversionsTable)
          .where(eq(conversionsTable.id, jobId));
        const playlistTitle = (current?.title && current.title.trim()) ? current.title.trim() : (job.title && job.title.trim()) ? job.title.trim() : "Playlist";
        const ttsPath = path.join(path.dirname(zipPath), `${jobId}_000.${targetExt}`);
        console.log("[TTS] playlist title generating", { jobId, playlistTitle, ttsPath, voice: ttsVoice, mode: ttsMode });
        const generated = await generateTtsAudio(playlistTitle, ttsPath, "ar", ttsVoice);
        if (generated) {
          zipEntries.unshift({
            path: generated,
            name: `000.${targetExt}`,
          });
          mp3Files.push(generated);
        }
      }

      await createNamedZipAtomically(zipPath, zipEntries);

      const totalSize = (() => { try { return statSync(zipPath).size; } catch { return 0; } })();

      await db.update(conversionsTable)
        .set({ status: "done", statusLabel: `Done — ${completed} of ${totalItems} tracks (${formatBytes(totalSize)})`, progress: 100, zipPath, fileSizeBytes: totalSize, ttsTitleMode: ttsMode !== "off" ? ttsMode : null, processingStats: snapshotProcessingStats(processingStats), completedAt: new Date() })
        .where(eq(conversionsTable.id, jobId));
  if (completed === totalItems) {
    for (const mp3 of mp3Files) safeUnlink(mp3);
  }

    } else {
      // ── Single video mode ─────────────────────────────────────────────────
      // yt-dlp is primary for single YouTube jobs so they start immediately.

      // Audiomack's yt-dlp extractor is broken (it targets a retired API that
      // now returns HTML). Resolve the track through Audiomack's OAuth API and
      // hand the signed stream URL to the normal direct-media download path.
      let sourceUrl = job.youtubeUrl;
      if (parseAudiomackSongUrl(sourceUrl)) {
        await db.update(conversionsTable)
          .set({ statusLabel: "Resolving Audiomack track..." })
          .where(eq(conversionsTable.id, jobId));
        const track = await resolveAudiomackSong(sourceUrl);
        throwIfCancelled(jobId);
        sourceUrl = track.streamUrl;
        const resolvedTitle = job.title || track.title;
        job.title = resolvedTitle;
        await db.update(conversionsTable)
          .set({ title: resolvedTitle })
          .where(eq(conversionsTable.id, jobId));
      }

      // Fallback / direct path: yt-dlp
      await db.update(conversionsTable)
        .set({ statusLabel: isYouTubeUrl(sourceUrl) ? "Downloading & converting..." : "Fetching video info..." })
        .where(eq(conversionsTable.id, jobId));

      let finalMp3: string;
      let sourceRecord: SourceSizeRecord;
      let fetchedTitle = "";
      let rawFile = "";
      if (isYouTubeUrl(sourceUrl)) {
        // yt-dlp downloads a temporary source file first, then FFmpeg encodes
        // it and the temp source is removed.
        const streamTemp = join(jobUploadsDir(job), `${jobId}_stream.mp3`);
        const streamed = await streamYtDlpToMp3(
          jobId,
          sourceUrl,
          streamTemp,
          job,
          buildYouTubeAudioFormat(audioLanguage ?? "original"),
          (pct) => {
            db.update(conversionsTable)
              .set({ statusLabel: `Downloading & converting... ${Math.round(pct)}%`, progress: Math.round(5 + pct * 0.9) })
              .where(eq(conversionsTable.id, jobId))
              .coalesce(`conversion:${jobId}`)
              .catch(() => {});
          },
        );
        throwIfCancelled(jobId);
        fetchedTitle = job.title || streamed.title || "";
        const videoTitle = fetchedTitle || `audio_${jobId}`;
        const [currentJob] = await db.select({ title: conversionsTable.title })
          .from(conversionsTable)
          .where(eq(conversionsTable.id, jobId));
        const outputTitle = currentJob?.title || videoTitle;
        await db.update(conversionsTable)
          .set({ title: outputTitle, status: "converting", statusLabel: "Finalizing MP3...", progress: 96 })
          .where(eq(conversionsTable.id, jobId));
        finalMp3 = await conversionOutputPath(job, outputTitle);
        moveFileCrossDevice(streamTemp, finalMp3);
        sourceRecord = makeSourceSizeRecord(finalMp3, streamed.bytes, streamed.sourceFormat);
      } else {
        const rawTemplate = join(jobUploadsDir(job), `${jobId}_raw.%(ext)s`);

        rawFile = await downloadSingleSmart(jobId, sourceUrl, rawTemplate, downloadServer, (pct, statusMsg) => {
          const label = statusMsg && pct <= 0 ? statusMsg : `Downloading... ${Math.round(pct)}%`;
          db.update(conversionsTable)
            .set({ statusLabel: label, progress: Math.round(Math.max(0, pct) * 0.6) })
            .where(eq(conversionsTable.id, jobId))
            .coalesce(`conversion:${jobId}`)
            .catch(() => {});
        }, { audioLanguage });

        throwIfCancelled(jobId);
        fetchedTitle = job.title
          || takeDownloadedTitle(rawTemplate)
          || (isDirectMediaUrl(sourceUrl) || isSoundCloudUrl(sourceUrl)
            ? await fetchTitle(sourceUrl)
            : "");
        const videoTitle = fetchedTitle || `audio_${jobId}`;
        const [currentJob] = await db.select({ title: conversionsTable.title })
          .from(conversionsTable)
          .where(eq(conversionsTable.id, jobId));
        const outputTitle = currentJob?.title || videoTitle;
        await db.update(conversionsTable)
          .set({ title: outputTitle, status: "converting", statusLabel: "Converting to MP3...", progress: 62 })
          .where(eq(conversionsTable.id, jobId));

        finalMp3 = await conversionOutputPath(job, outputTitle);

        sourceRecord = await convertToMp3(jobId, rawFile, finalMp3, job, (frac) => {
          db.update(conversionsTable)
            .set({ statusLabel: `Converting... ${Math.round(frac * 100)}%`, progress: Math.round(62 + frac * 36) })
            .where(eq(conversionsTable.id, jobId))
            .coalesce(`conversion:${jobId}`)
            .catch(() => {});
        });
      }

      throwIfCancelled(jobId);

      // TTS title announcement (single-file jobs use per-file mode; combined mode also applies)
      let ttsMode: TtsTitleMode = "off";
      let ttsVoice: TtsVoice = DEFAULT_TTS_SETTINGS.ttsVoice;
      try {
        const srows = await db.select().from(settingsTable);
        const smap: Record<string, unknown> = {};
        for (const r of srows) smap[r.key] = r.value;
        const tts = readTtsSettings(smap);
        ttsMode = tts.ttsTitleMode;
        ttsVoice = tts.ttsVoice;
        if (ttsMode === "per-file" || ttsMode === "playlist-and-files") {
          const ext = finalMp3.split(".").pop() || "mp3";
          // Re-fetch title from DB so edits made during conversion are honored.
          const [current] = await db.select({ title: conversionsTable.title })
            .from(conversionsTable)
            .where(eq(conversionsTable.id, jobId));
          const title = current?.title || job.title || "";
          console.log("[TTS] single per-file applying", { jobId, title, voice: ttsVoice, mode: ttsMode });
          const ttsOut = await applyTtsTitleToOutput(finalMp3, title, "per-file", ext, ttsVoice);
          if (ttsOut !== finalMp3) {
            safeUnlink(finalMp3);
            finalMp3 = ttsOut;
          }
        }
      } catch (e: any) {
        logger.warn({ jobId, err: e?.message }, "TTS title announcement skipped");
      }

      // Mid-download rename support: if the user renamed the task while the
      // download/conversion was in flight, re-read the latest title and rename
      // the finished file so the on-disk name matches the new custom title.
      try {
        const [fresh] = await db.select().from(conversionsTable).where(eq(conversionsTable.id, jobId));
        const freshTitle = (fresh?.title ?? "").trim();
        if (freshTitle && freshTitle !== (job.title ?? "")) {
          const renamedPath = join(dirname(finalMp3), `${jobId}_${sanitizeFilename(freshTitle)}.mp3`);
          if (renamedPath !== finalMp3 && !existsSync(renamedPath)) {
            renameSync(finalMp3, renamedPath);
            finalMp3 = renamedPath;
          }
        }
      } catch (e: any) {
        logger.warn({ jobId, err: e?.message }, "Mid-download rename skipped");
      }

      const stat = statSync(finalMp3);
      await db.update(conversionsTable)
        .set({ status: "done", statusLabel: `Done (${formatBytes(stat.size)})`, progress: 100, outputPath: finalMp3, fileSizeBytes: stat.size, ttsTitleMode: (ttsMode === "per-file" || ttsMode === "playlist-and-files") ? ttsMode : null, processingStats: mergeSourceSize(job.processingStats, sourceRecord), completedAt: new Date() })
        .where(eq(conversionsTable.id, jobId));
      await reconcileSuccessfulPlaylistRetry(jobId).catch((error) => {
        logger.warn({ jobId, err: (error as Error).message }, "Could not update playlist after the retried item completed");
      });
      safeUnlink(rawFile);
    }

    logger.info({ jobId }, "Conversion complete");
  } catch (err: any) {
    const isCancelled = err?.message === "Cancelled" || activeJobs.get(jobId)?.cancelled;
    if (isCancelled) {
      logger.info({ jobId }, "Conversion cancelled");
      await db.update(conversionsTable)
        .set({ status: "cancelled", statusLabel: "Cancelled", completedAt: new Date() })
        .where(eq(conversionsTable.id, jobId)).catch(() => {});
      cleanJobFiles(jobId);
    } else {
      logger.error({ jobId, err: err?.message }, "Conversion failed");
      await db.update(conversionsTable)
        .set({ status: "error", statusLabel: "Error", error: err?.message ?? "Unknown error", completedAt: new Date() })
        .where(eq(conversionsTable.id, jobId)).catch(() => {});
    }
  } finally {
    activeJobs.delete(jobId);
    clearJobStats(jobId);
    scheduleConversionHistoryPrune();
  }
}

/**
 * Playlist jobs share a configurable FIFO queue. Each slot covers the complete
 * conversion process, including per-track processing and ZIP creation.
 */
export async function runConversion(jobId: number, downloadServer = "auto", audioLanguage = "original") {
  const [job] = await db
    .select({
      youtubeUrl: conversionsTable.youtubeUrl,
      sourceUrls: conversionsTable.sourceUrls,
      playlistQueueHint: conversionsTable.playlistQueueHint,
      progress: conversionsTable.progress,
    })
    .from(conversionsTable)
    .where(eq(conversionsTable.id, jobId));
  if (!job) return;

  const isYoutubePlaylist = isYouTubePlaylistOperation(job) || isYouTubeUrl(job.youtubeUrl);
  if (!job.playlistQueueHint && !isYoutubePlaylist) {
    return runConversionNow(jobId, downloadServer, audioLanguage);
  }

  const playlistQueue = isYoutubePlaylist ? youtubePlaylistQueue : otherPlaylistQueue;
  activeJobs.set(jobId, { procs: new Set(), aborters: new Set(), cancelled: false });
  await db.update(conversionsTable)
    .set({
      status: "pending",
      statusLabel: `Waiting for playlist slot (${playlistQueue.waitingCount + 1} queued)...`,
      progress: job.progress ?? 0,
    })
    .where(eq(conversionsTable.id, jobId))
    .catch(() => {});

  if (activeJobs.get(jobId)?.cancelled) {
    await db.update(conversionsTable)
      .set({ status: "cancelled", statusLabel: "Cancelled", completedAt: new Date() })
      .where(eq(conversionsTable.id, jobId))
      .catch(() => {});
    activeJobs.delete(jobId);
    return;
  }

  return playlistQueue.enqueue(jobId, () => runConversionNow(jobId, downloadServer, audioLanguage));
}

// ─── Routes ──────────────────────────────────────────────────────────────────

const DISK_SPACE_CACHE_TTL_MS = 30_000;
const DU_CACHE_TTL_MS = 30_000;

interface DiskSpaceMeasurements {
  persistentSpace: { totalBytes: number; usedBytes: number; freeBytes: number };
  homeUsedBytes: number | null;
  uploadsDirBytes: number;
  temporarySpace: { totalBytes: number; usedBytes: number; freeBytes: number };
  temporaryDirBytes: number;
}

const duCache = new Map<string, { at: number; bytes: number | null }>();
let diskSpaceCache: { at: number; value: DiskSpaceMeasurements } | undefined;
let diskSpaceInflight: Promise<DiskSpaceMeasurements> | undefined;

async function readFilesystemSpace(directory: string) {
  const stats = await statfs(directory);
  const blockSize = Number(stats.bsize);
  const totalBytes = Number(stats.blocks) * blockSize;
  const freeBytes = Number(stats.bavail) * blockSize;
  const usedBytes = totalBytes - Number(stats.bfree) * blockSize;
  return { totalBytes, usedBytes, freeBytes };
}

async function getDuBytes(directory: string | undefined): Promise<number | null> {
  if (!directory) return null;
  const cached = duCache.get(directory);
  if (cached && Date.now() - cached.at < DU_CACHE_TTL_MS) return cached.bytes;
  try {
    const { stdout } = await execFileAsync(getDuBinary(), ["-skx", "--", directory], {
      encoding: "utf8",
      timeout: 20_000,
    });
    const kilobytes = Number.parseInt(stdout.trim().split(/\s+/, 1)[0] ?? "", 10);
    const bytes = Number.isFinite(kilobytes) && kilobytes >= 0 ? kilobytes * 1024 : null;
    duCache.set(directory, { at: Date.now(), bytes });
    return bytes;
  } catch {
    duCache.set(directory, { at: Date.now(), bytes: null });
    return null;
  }
}

async function measureDiskSpace(): Promise<DiskSpaceMeasurements> {
  const cloudShell = process.env.CLOUD_SHELL === "true";
  const [persistentSpace, homeUsedBytes, uploadsDirBytes, temporarySpace, temporaryDirBytes] =
    await Promise.all([
      readFilesystemSpace(UPLOADS_DIR),
      cloudShell ? getDuBytes(process.env.HOME) : Promise.resolve(null),
      getDuBytes(UPLOADS_DIR),
      readFilesystemSpace(TEMPORARY_UPLOADS_DIR).catch(() => ({
        totalBytes: 0,
        usedBytes: 0,
        freeBytes: 0,
      })),
      getDuBytes(TEMPORARY_UPLOADS_DIR),
    ]);
  return {
    persistentSpace,
    homeUsedBytes,
    uploadsDirBytes: uploadsDirBytes ?? 0,
    temporarySpace,
    temporaryDirBytes: temporaryDirBytes ?? 0,
  };
}

async function getDiskSpaceMeasurements(): Promise<DiskSpaceMeasurements> {
  if (diskSpaceCache && Date.now() - diskSpaceCache.at < DISK_SPACE_CACHE_TTL_MS) {
    return diskSpaceCache.value;
  }
  if (!diskSpaceInflight) {
    diskSpaceInflight = measureDiskSpace().finally(() => {
      diskSpaceInflight = undefined;
    });
  }
  const value = await diskSpaceInflight;
  diskSpaceCache = { at: Date.now(), value };
  return value;
}

/** Drop cached measurements after files were deleted so the next request is fresh. */
export function invalidateDiskSpaceCache(): void {
  diskSpaceCache = undefined;
}

router.get("/activity", (_req, res) => {
  res.json({
    activeDownloads: activeDownloadProcesses,
    activeConversions: activeFfmpegProcesses,
    downloadSpeedBps: getAggregateDownloadSpeed(),
    updatedAt: Date.now(),
  });
});

router.get("/disk-space", async (_req, res) => {
  try {
    const { persistentSpace, homeUsedBytes, uploadsDirBytes, temporarySpace, temporaryDirBytes } =
      await getDiskSpaceMeasurements();
    res.json({
      ...getDiskSpaceMetrics({
        cloudShell: process.env.CLOUD_SHELL === "true",
        homeUsedBytes,
        filesystemTotalBytes: persistentSpace.totalBytes,
        filesystemUsedBytes: persistentSpace.usedBytes,
        filesystemFreeBytes: persistentSpace.freeBytes,
        uploadsDirBytes,
      }),
      temporaryStorage: getFilesystemDiskSpaceMetrics(
        temporarySpace.totalBytes,
        temporarySpace.usedBytes,
        temporarySpace.freeBytes,
        temporaryDirBytes,
      ),
    });
  } catch {
    res.json({
      freeBytes: 0,
      totalBytes: 0,
      usedBytes: 0,
      uploadsDirBytes: 0,
      storageScope: "filesystem",
      temporaryStorage: getFilesystemDiskSpaceMetrics(0, 0, 0, 0),
    });
  }
});

function conversionCreatedAtMs(row: Conversion): number {
  return row.createdAt instanceof Date
    ? row.createdAt.getTime()
    : new Date(row.createdAt).getTime();
}

async function pruneConversionHistoryOnce(): Promise<void> {
  const rows = await db.select().from(conversionsTable).orderBy(conversionsTable.createdAt);
  if (rows.length <= CONVERSION_HISTORY_LIMIT) return;

  const childrenByParent = new Map<number, Conversion[]>();
  const activeBundleReferences = new Set<number>();
  for (const row of rows) {
    if (row.retryOfConversionId !== null) {
      const siblings = childrenByParent.get(row.retryOfConversionId) ?? [];
      siblings.push(row);
      childrenByParent.set(row.retryOfConversionId, siblings);
    }
    if (!TERMINAL_CONVERSION_STATUSES.has(row.status) && Array.isArray(row.bundleSourceIds)) {
      for (const sourceId of row.bundleSourceIds) activeBundleReferences.add(sourceId);
    }
  }

  const candidates = rows.filter((row) =>
    TERMINAL_CONVERSION_STATUSES.has(row.status)
    && row.retryOfConversionId === null
    && !row.youtubeUrl.startsWith("group-archive://"));
  const [lockedIds, groups, uploadJobs] = await Promise.all([
    historyGroups.getLockedSourceIds(candidates.map((row) => row.id)),
    historyGroups.list(),
    db.select().from(archiveUploadJobsTable),
  ]);
  const locked = new Set(lockedIds);
  const groupedIds = new Set(groups.flatMap((group) => group.conversionIds));
  for (const job of uploadJobs) {
    if (job.status !== "uploading") continue;
    for (const conversionId of job.conversionIds) activeBundleReferences.add(conversionId);
  }

  const removed = new Set<number>();
  let remaining = rows.length;
  for (const row of rows) {
    if (remaining <= CONVERSION_HISTORY_LIMIT) break;
    if (!TERMINAL_CONVERSION_STATUSES.has(row.status)
      || row.retryOfConversionId !== null
      || row.youtubeUrl.startsWith("group-archive://")) continue;

    const children = childrenByParent.get(row.id) ?? [];
    if (children.some((child) => !TERMINAL_CONVERSION_STATUSES.has(child.status))) continue;
    const group = [row, ...children];
    if (group.some((item) =>
      locked.has(item.id)
      || groupedIds.has(item.id)
      || activeBundleReferences.has(item.id))) continue;

    for (const job of group) {
      deleteJobAssets(job);
      removed.add(job.id);
    }
    remaining -= group.length;
  }

  if (removed.size === 0) return;
  await db.delete(conversionsTable).where(inArray(conversionsTable.id, [...removed]));
  invalidateDiskSpaceCache();
  logger.info({ removed: removed.size }, "Pruned old conversion history");
}

/** Apply the store-size cap once. Also used at startup before accepting requests. */
export async function pruneOldConversions(): Promise<void> {
  try {
    await pruneConversionHistoryOnce();
  } catch (error) {
    logger.warn({ err: (error as Error).message }, "Could not prune old conversion history");
  }
}

function scheduleConversionHistoryPrune(): void {
  if (historyPruneInFlight) return;
  historyPruneInFlight = pruneOldConversions().finally(() => {
    historyPruneInFlight = undefined;
  });
}

router.get("/conversions", async (req, res) => {
  const limit = req.query.limit === undefined
    ? DEFAULT_CONVERSION_PAGE_SIZE
    : Number(req.query.limit);
  const offset = req.query.offset === undefined ? 0 : Number(req.query.offset);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_CONVERSION_PAGE_SIZE
    || !Number.isSafeInteger(offset) || offset < 0) {
    res.status(400).json({
      error: `limit must be 1-${MAX_CONVERSION_PAGE_SIZE} and offset must be a non-negative whole number`,
    });
    return;
  }

  const rows = await db.select().from(conversionsTable).orderBy(conversionsTable.createdAt);
  const rowsById = new Map(rows.map((row) => [row.id, row]));
  for (const child of rows) {
    if (child.retryOfConversionId === null) continue;
    const parent = rowsById.get(child.retryOfConversionId);
    if (parent && playlistRetryNeedsReconciliation(child, parent)) {
      schedulePlaylistRetryReconciliation(child.id);
    }
  }

  const ordered = [...rows].sort((a, b) => conversionCreatedAtMs(b) - conversionCreatedAtMs(a));
  const selected = new Map<number, Conversion>();
  for (const row of ordered) {
    if (ACTIVE_CONVERSION_STATUSES.has(row.status)) selected.set(row.id, row);
  }
  const historyPage = ordered
    .filter((row) => !ACTIVE_CONVERSION_STATUSES.has(row.status))
    .slice(offset, offset + limit);
  for (const row of historyPage) selected.set(row.id, row);

  res.json(
    [...selected.values()]
      .sort((a, b) => conversionCreatedAtMs(b) - conversionCreatedAtMs(a))
      .map(toConversionListItem),
  );
});

router.post("/conversions", async (req, res) => {
  if (isStorageCleanupRunning()) {
    res.status(409).json({ error: "Safe storage cleanup is running. Try again when it finishes." });
    return;
  }
  const parsed = CreateConversionBody.safeParse(req.body);
  if (!parsed.success) { res.status(400).json({ error: parsed.error.message }); return; }

  const {
    youtubeUrl,
    sourceUrls,
    sourceEntries,
    title,
    bitrate = 24,
    bitrateType = "vbr",
    sampleRate = 11025,
    channels = 1,
    speed = 1.0,
    selectedItems,
    playlistQueueHint = false,
    downloadServer = "auto",
    audioLanguage = "original",
    originalQuality = false,
  } = parsed.data as typeof parsed.data & { speed?: number; selectedItems?: number[] };
  const normalizedUrls = [...new Set(
    (Array.isArray(sourceUrls) ? sourceUrls : [youtubeUrl])
      .map((value) => typeof value === "string" ? value.trim() : "")
      .filter(Boolean),
  )];
  if (normalizedUrls.length === 0 || normalizedUrls.length > 999) {
    res.status(400).json({ error: "Provide between 1 and 999 valid URLs" });
    return;
  }
  if (normalizedUrls.length > 1 && normalizedUrls.some(isYouTubeCollectionUrl)) {
    res.status(400).json({
      error: "Submit YouTube playlists and channel links separately so they can be expanded into their video URLs before downloading.",
    });
    return;
  }
  for (const candidate of normalizedUrls) {
    try {
      const parsedUrl = new URL(candidate);
      if (!["http:", "https:"].includes(parsedUrl.protocol)) throw new Error("unsupported protocol");
    } catch {
      res.status(400).json({ error: `Invalid URL: ${candidate}` });
      return;
    }
  }

  const storageMode = await currentStorageMode();
  const [job] = await db.insert(conversionsTable).values({
    storageMode,
    youtubeUrl: isYouTubeChannelUrl(youtubeUrl) ? youtubeUrl.trim() : normalizedUrls[0],
    sourceUrls: Array.isArray(sourceUrls) && sourceUrls.length > 0 ? normalizedUrls : null,
    sourceEntries: normalizedUrls.map((url) => ({
      url,
      title: sourceEntries?.find((entry) => entry.url === url)?.title.trim().slice(0, 500) || "",
    })),
    title: typeof title === "string" ? title.trim().slice(0, 160) || null : null,
    bitrate, bitrateType, sampleRate, channels, speed,
    downloadServer,
    audioLanguage,
    originalQuality: originalQuality === true,
    selectedItems: Array.isArray(selectedItems) && selectedItems.length > 0 ? selectedItems : null,
    playlistQueueHint: playlistQueueHint === true,
  }).returning();
  if (isStorageCleanupRunning()) {
    await db.delete(conversionsTable).where(eq(conversionsTable.id, job.id));
    res.status(409).json({ error: "Safe storage cleanup is running. Try again when it finishes." });
    return;
  }
  res.status(201).json(job);

  setImmediate(() => {
    runConversion(job.id, downloadServer, audioLanguage).catch((err) => {
      logger.error({ jobId: job.id, err: err?.message }, "Unhandled conversion error");
    });
  });
});

const itemRetryLocks = new Set<string>();

router.post("/conversions/:id/items/:index/retry", async (req, res) => {
  if (isStorageCleanupRunning()) {
    res.status(409).json({ error: "Safe storage cleanup is running. Try again when it finishes." });
    return;
  }
  const id = Number(req.params.id);
  const index = Number(req.params.index);
  if (!Number.isInteger(id) || id < 1 || !Number.isInteger(index) || index < 0) {
    res.status(400).json({ error: "Invalid conversion or item index" });
    return;
  }
  const key = `${id}:${index}`;
  if (itemRetryLocks.has(key)) {
    res.status(409).json({ error: "Retry is already being created" });
    return;
  }
  itemRetryLocks.add(key);
  try {
    const [parent] = await db.select().from(conversionsTable).where(eq(conversionsTable.id, id));
    const failed = parent?.failedItems?.find((item: Conversion["failedItems"][number]) => item.index === index);
    if (!parent || !failed) {
      res.status(404).json({ error: "Failed audio item not found" });
      return;
    }
    const children = await db.select().from(conversionsTable)
      .where(eq(conversionsTable.retryOfConversionId, id));
    const existing = children.find((child) => child.retryOfItemIndex === index
      && !["error", "cancelled"].includes(child.status));
    if (existing) {
      res.json(existing);
      return;
    }
    if (isStorageCleanupRunning()) {
      res.status(409).json({ error: "Safe storage cleanup is running. Try again when it finishes." });
      return;
    }
    const [child] = await db.insert(conversionsTable).values({
      youtubeUrl: failed.url, title: failed.title,
      bitrate: parent.bitrate, bitrateType: parent.bitrateType,
      sampleRate: parent.sampleRate, channels: parent.channels, speed: parent.speed,
      downloadServer: parent.downloadServer, audioLanguage: parent.audioLanguage,
      originalQuality: parent.originalQuality ?? false,
      storageMode: parent.storageMode,
      retryOfConversionId: id, retryOfItemIndex: index,
    }).returning();
    res.status(201).json(child);
    setImmediate(() => {
      runConversion(child.id, child.downloadServer, child.audioLanguage).catch((err: unknown) => {
        logger.error({ jobId: child.id, err }, "Independent track retry failed");
      });
    });
  } finally {
    itemRetryLocks.delete(key);
  }
});

router.patch("/conversions/:id", async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isFinite(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  if ((await historyGroups.getLockedSourceIds([id])).length > 0) {
    res.status(409).json({ error: "This file is being compressed into a group ZIP and cannot be renamed yet." });
    return;
  }
  const { title } = req.body ?? {};
  if (typeof title !== "string" || !title.trim()) {
    res.status(400).json({ error: "title (non-empty string) required" }); return;
  }
  const trimmed = title.trim();
  // If the job already has an on-disk output file, rename it to match the new
  // title so the saved filename reflects the user's custom name.
  const [existing] = await db.select().from(conversionsTable).where(eq(conversionsTable.id, id));
  if (existing?.outputPath && existsSync(existing.outputPath)) {
    const newPath = join(dirname(existing.outputPath), `${id}_${sanitizeFilename(trimmed)}.mp3`);
    if (newPath !== existing.outputPath && !existsSync(newPath)) {
      try { renameSync(existing.outputPath, newPath); } catch {}
      await db.update(conversionsTable).set({ outputPath: newPath }).where(eq(conversionsTable.id, id));
    }
  }
  const [updated] = await db
    .update(conversionsTable)
    .set({ title: trimmed })
    .where(eq(conversionsTable.id, id))
    .returning();
  if (!updated) { res.status(404).json({ error: "Not found" }); return; }
  res.json(updated);
});

router.get("/playlist-info", async (req, res) => {
  const url = String(req.query.url ?? "").trim();
  if (!url) { res.status(400).json({ error: "url required" }); return; }
  const channelSort = req.query.channelSort === "popular" ? "popular" : "latest";
  const isChannel = isYouTubeChannelUrl(url);
  let channelLimit = 500;
  if (isChannel && req.query.limit != null) {
    const requestedLimit = Number(req.query.limit);
    if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 1) {
      res.status(400).json({ error: "limit must be a positive whole number" });
      return;
    }
    channelLimit = requestedLimit;
  }
  const cacheKey = isChannel ? channelCacheKey(url, channelSort, channelLimit) : url;

  // Serve recent cached scan instantly for repeated URLs
  const cached = playlistInfoCache.get(cacheKey);
  const cacheTtl = cached?.meta ? PLAYLIST_INFO_CACHE_TTL_MS : PLAYLIST_INFO_EMPTY_CACHE_TTL_MS;
  if (cached && Date.now() - cached.ts < cacheTtl) {
    // Refresh recency so frequently used playlists stay in the bounded cache.
    cachePlaylistInfo(cacheKey, cached);
    if (isChannel && !cached.meta) {
      res.status(502).json({ error: cached.error || "Could not read public channel videos. Please try again." });
      return;
    }
    const meta = cached.meta;
    if (!meta || (!isChannel && meta.entries.length <= 1)) {
      res.json({ isPlaylist: false, entries: [] });
    } else {
      res.json({ isPlaylist: true, entries: meta.entries, name: meta.name ?? null });
    }
    return;
  }

  let scanTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    // 25-second hard timeout — prevents the Replit proxy from dropping the connection
    // on slow playlists (Archive.org, large YouTube playlists, etc.)
    const timeoutPromise = new Promise<null>((_, reject) =>
      { scanTimer = setTimeout(() => reject(new Error("Public video listing timed out. Please try again.")), 25_000); }
    );
    const meta = await Promise.race([
      isChannel
        ? detectYouTubeChannelEntries(url, channelSort, channelLimit)
        : detectPlaylistEntriesSmart(url),
      timeoutPromise,
    ]);
    cachePlaylistInfo(cacheKey, { meta, ts: Date.now() });
    if (!meta || (!isChannel && meta.entries.length <= 1)) {
      if (isChannel) {
        res.status(502).json({ error: "Could not read videos from that YouTube channel. Try again or use a channel /@handle link." });
        return;
      }
      res.json({ isPlaylist: false, entries: [] });
      return;
    }
    res.json({ isPlaylist: true, entries: meta.entries, name: meta.name ?? null });
  } catch (err: any) {
    const message = isChannel
      ? `Could not read ${channelSort === "popular" ? "Popular" : "Latest"} public channel videos: ${String(err?.message ?? "Please try again.").slice(0, 300)}`
      : undefined;
    cachePlaylistInfo(cacheKey, { meta: null, ts: Date.now(), error: message });
    if (isChannel) {
      res.status(502).json({ error: message });
      return;
    }
    res.json({ isPlaylist: false, entries: [] });
  } finally {
    if (scanTimer) clearTimeout(scanTimer);
  }
});

// Bundle selected conversions into a ZIP
router.post("/conversions/bulk-download", async (req, res) => {
  if (isStorageCleanupRunning()) {
    res.status(409).json({ error: "Safe storage cleanup is running. Try again when it finishes." });
    return;
  }
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.filter((x: unknown) => typeof x === "number") as number[] : [];
  if (ids.length === 0) { res.status(400).json({ error: "ids required" }); return; }

  const rows = await db.select().from(conversionsTable).where(inArray(conversionsTable.id, ids));
  const done = rows.filter(j => j.status === "done");
  const files: { src: string; name: string; sourceJob: typeof rows[0] }[] = [];
  for (const j of done) {
    const path = j.isPlaylist ? j.zipPath : j.outputPath;
    if (path && existsSync(path)) {
      const ext = j.isPlaylist ? ".zip" : ".mp3";
      const safe = sanitizeFilename(j.title ?? `audio_${j.id}`);
      files.push({ src: path, name: `${safe}${ext}`, sourceJob: j });
    }
  }
  if (files.length === 0) { res.status(404).json({ error: "No converted files available for the given ids" }); return; }

  const stamp = new Date().toISOString().slice(0, 10);
  const bundleTitle = `Bundle ${stamp} (${files.length} files)`;

  if (isStorageCleanupRunning()) {
    res.status(409).json({ error: "Safe storage cleanup is running. Try again when it finishes." });
    return;
  }
  const [bundleJob] = await db.insert(conversionsTable).values({
    youtubeUrl: `bundle://${stamp}`,
    title: bundleTitle,
    storageMode: await currentStorageMode(),
    status: "zipping",
    statusLabel: "Building archive...",
    progress: 0,
    isPlaylist: true,
    itemCount: files.length,
    bundleSourceIds: files.map((file) => file.sourceJob.id),
    bitrate: done[0]?.bitrate ?? 24,
    bitrateType: done[0]?.bitrateType ?? "vbr",
    sampleRate: done[0]?.sampleRate ?? 11025,
    channels: done[0]?.channels ?? 1,
    speed: done[0]?.speed ?? 1.0,
  }).returning();

  try {
    await runBundleConversion(bundleJob.id, bundleJob.bundleSourceIds ?? []);

    const [final] = await db.select().from(conversionsTable).where(eq(conversionsTable.id, bundleJob.id));
    res.json({ bundle: final, bundledCount: files.length });
  } catch (err: any) {
    logger.error({ err: err?.message }, "bulk-download failed");
    await db.update(conversionsTable)
      .set({
        status: "error",
        statusLabel: "Bundle failed; retry to resume packaging",
        error: err?.message ?? "Bundle failed",
        completedAt: new Date(),
      })
      .where(eq(conversionsTable.id, bundleJob.id))
      .catch(() => {});
    res.status(500).json({ error: err?.message ?? "Bundle failed" });
  }
});

router.post("/conversions/:id/cancel", async (req, res) => {
  const id = parseInt(req.params.id ?? "");
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const [job] = await db.select().from(conversionsTable).where(eq(conversionsTable.id, id));
  if (job?.youtubeUrl.startsWith("group-archive://") && job.status === "zipping") {
    res.status(409).json({ error: "An active group ZIP cannot be cancelled; original files are still being read." });
    return;
  }

  cancelJob(id);

  await db.update(conversionsTable)
    .set({ status: "cancelled", statusLabel: "Cancelled", completedAt: new Date() })
    .where(eq(conversionsTable.id, id));

  cleanJobFiles(id);
  res.json({ ok: true });
});

router.post("/conversions/:id/retry", async (req, res) => {
  if (isStorageCleanupRunning()) {
    res.status(409).json({ error: "Safe storage cleanup is running. Try again when it finishes." });
    return;
  }
  const id = parseInt(req.params.id ?? "");
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  if (activeJobs.has(id)) {
    res.status(409).json({ error: "This conversion is already running" });
    return;
  }

  const [job] = await db.select().from(conversionsTable).where(eq(conversionsTable.id, id));
  if (!job) { res.status(404).json({ error: "Conversion not found" }); return; }
  if (job.youtubeUrl.startsWith("group-archive://")) {
    res.status(400).json({ error: "Group ZIP jobs cannot be retried as audio conversions. The original group files are still available." });
    return;
  }
  if (["pending", "downloading", "converting", "zipping"].includes(job.status)) {
    res.status(409).json({ error: "This conversion is already running" });
    return;
  }

  const isBundle = job.youtubeUrl.startsWith("bundle://");
  const hasUnfinishedItems = (job.itemCount ?? 0) > 0
    && (job.completedItems?.length ?? 0) < (job.itemCount ?? 0);
  const canRetry = job.status === "error"
    || job.status === "cancelled"
    || (!isBundle && job.status === "done" && hasUnfinishedItems);
  if (!canRetry) {
    res.status(400).json({ error: "This conversion has no unfinished work to retry" });
    return;
  }

  if (isStorageCleanupRunning()) {
    res.status(409).json({ error: "Safe storage cleanup is running. Try again when it finishes." });
    return;
  }
  const completedItems = job.status === "cancelled" ? [] : (job.completedItems ?? []);
  if (job.zipPath) safeUnlink(job.zipPath);
  if (job.status === "cancelled" && job.outputPath) safeUnlink(job.outputPath);
  const progress = completedItems.length > 0 && job.itemCount
    ? Math.min(88, Math.round((completedItems.length / job.itemCount) * 88))
    : 0;
  await db.update(conversionsTable)
    .set({
      status: "pending",
      statusLabel: completedItems.length > 0 ? "Resuming saved progress..." : "Retry queued...",
      progress,
      completedItems,
      outputPath: job.status === "cancelled" ? null : job.outputPath,
      zipPath: null,
      fileSizeBytes: null,
      error: null,
      completedAt: null,
    })
    .where(eq(conversionsTable.id, id));

  res.json({ ok: true, id, resumedItems: completedItems.length });
  setImmediate(() => {
    runConversion(id, job.downloadServer, job.audioLanguage).catch((err: unknown) => {
      logger.error({ jobId: id, err }, "Unhandled error retrying conversion");
    });
  });
});

function deleteJobAssets(job: Conversion): void {
  if (job.outputPath) safeUnlink(job.outputPath);
  if (job.zipPath) safeUnlink(job.zipPath);
  cleanJobFiles(job.id);
}

router.delete("/conversions", async (req, res) => {
  const requestedIds = Array.isArray(req.body?.ids)
    ? (req.body.ids as unknown[]).filter((x) => typeof x === "number") as number[]
    : null;

  const deletingAll = requestedIds === null || requestedIds.length === 0;
  if (deletingAll && await historyGroups.hasActiveArchives()) {
    res.status(409).json({ error: "Wait for the active group ZIP to finish before clearing history." });
    return;
  }
  const lockedIds = deletingAll ? [] : await historyGroups.getLockedSourceIds(requestedIds);
  if (lockedIds.length > 0) {
    res.status(409).json({ error: "A selected file is being compressed into a group ZIP and cannot be deleted yet." });
    return;
  }

  for (const [jobId] of activeJobs.entries()) {
    if (requestedIds === null || requestedIds.includes(jobId)) cancelJob(jobId);
  }

  if (requestedIds === null || requestedIds.length === 0) {
    for (const directory of [PERSISTENT_UPLOADS_DIR, TEMPORARY_UPLOADS_DIR]) {
      try {
        for (const f of readdirSync(directory)) {
          try { unlinkSync(join(directory, f)); } catch (_) {}
        }
      } catch (_) {}
    }
    const all = await db.select().from(conversionsTable);
    if (all.length > 0) {
      await db.delete(conversionsTable).where(inArray(conversionsTable.id, all.map(j => j.id)));
    }
    invalidateDiskSpaceCache();
    res.json({ deleted: all.length });
    return;
  }

  const rows = await db.select().from(conversionsTable).where(inArray(conversionsTable.id, requestedIds));
  for (const job of rows) deleteJobAssets(job);
  if (rows.length > 0) {
    await db.delete(conversionsTable).where(inArray(conversionsTable.id, rows.map(j => j.id)));
  }
  invalidateDiskSpaceCache();
  res.json({ deleted: rows.length });
});

router.delete("/conversions/:id", async (req, res) => {
  const id = parseInt(req.params.id ?? "");
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  const [job] = await db.select().from(conversionsTable).where(eq(conversionsTable.id, id));
  if (!job) { res.status(404).json({ error: "Not found" }); return; }
  if (job.youtubeUrl.startsWith("group-archive://") && job.status === "zipping") {
    res.status(409).json({ error: "An active group ZIP cannot be deleted." });
    return;
  }
  if ((await historyGroups.getLockedSourceIds([id])).length > 0) {
    res.status(409).json({ error: "This file is being compressed into a group ZIP and cannot be deleted yet." });
    return;
  }
  cancelJob(id);
  deleteJobAssets(job);
  await db.delete(conversionsTable).where(eq(conversionsTable.id, id));
  invalidateDiskSpaceCache();
  res.json({ ok: true });
});

router.get("/conversions/:id/stats", async (req, res) => {
  const parsed = GetConversionParams.safeParse(req.params);
  if (!parsed.success) { res.status(400).json({ error: "Invalid id" }); return; }
  const [job] = await db.select().from(conversionsTable).where(eq(conversionsTable.id, parsed.data.id));
  if (!job) { res.status(404).json({ error: "Not found" }); return; }
  res.json(GetConversionStatsResponse.parse(summarizeConversionStats(job)));
});

router.get("/conversions/:id", async (req, res) => {
  const parsed = GetConversionParams.safeParse(req.params);
  if (!parsed.success) { res.status(400).json({ error: "Invalid id" }); return; }

  const [job] = await db.select().from(conversionsTable).where(eq(conversionsTable.id, parsed.data.id));
  if (!job) { res.status(404).json({ error: "Not found" }); return; }
  const { processingStats: _stats, ...publicJob } = job;
  res.json(publicJob);
});

function moveFileToPersistent(sourcePath: string): string {
  ensureUploadsDir(PERSISTENT_UPLOADS_DIR);
  let target = join(PERSISTENT_UPLOADS_DIR, basename(sourcePath));
  if (resolve(target) === resolve(sourcePath)) return target;
  if (existsSync(target)) {
    const extension = extname(target);
    const stem = basename(target, extension);
    let suffix = 1;
    do {
      target = join(PERSISTENT_UPLOADS_DIR, `${stem}_${suffix}${extension}`);
      suffix += 1;
    } while (existsSync(target));
  }
  moveFileCrossDevice(sourcePath, target);
  return target;
}

function jobFilePrefixes(jobId: number): string[] {
  return [`${jobId}_`, `${jobId}-`];
}

/**
 * Move every completed artifact for a job out of `/tmp`. Playlist, archive and
 * multi-URL jobs keep their per-track files next to the ZIP, so moving only the
 * advertised output/zip path would leak the rest of the job in ephemeral storage.
 */
function moveJobFilesToPersistent(sourceDir: string, job: Conversion): Map<string, string> {
  const movedFiles = new Map<string, string>();
  if (!existsSync(sourceDir)) return movedFiles;
  const prefixes = jobFilePrefixes(job.id);
  for (const name of readdirSync(sourceDir)) {
    if (!prefixes.some((prefix) => name.startsWith(prefix))) continue;
    if (/\.part(?:-Frag)?$/i.test(name) || name.endsWith(".part.mp3")) continue;
    const sourcePath = join(sourceDir, name);
    try {
      if (!statSync(sourcePath).isFile()) continue;
    } catch {
      continue;
    }
    movedFiles.set(basename(sourcePath), moveFileToPersistent(sourcePath));
  }
  return movedFiles;
}

function removeLeftoverJobDirectories(directory: string, jobId: number): void {
  const prefixes = jobFilePrefixes(jobId);
  try {
    for (const name of readdirSync(directory)) {
      if (!prefixes.some((prefix) => name.startsWith(prefix))) continue;
      const fullPath = join(directory, name);
      try {
        if (statSync(fullPath).isDirectory()) rmSync(fullPath, { recursive: true, force: true });
      } catch {}
    }
  } catch {}
}

router.post("/conversions/:id/move-to-persistent", async (req, res) => {
  const id = parseInt(req.params.id ?? "");
  if (isNaN(id)) { res.status(400).json({ error: "Invalid id" }); return; }
  let [job] = await db.select().from(conversionsTable).where(eq(conversionsTable.id, id));
  if (!job) { res.status(404).json({ error: "Conversion not found" }); return; }

  // Retried playlist tracks share their parent playlist's filenames and ZIP,
  // so moving the child means moving the whole playlist.
  if (job.retryOfConversionId !== null) {
    const [parent] = await db.select().from(conversionsTable)
      .where(eq(conversionsTable.id, job.retryOfConversionId));
    if (!parent) { res.status(404).json({ error: "Playlist not found" }); return; }
    job = parent;
  }

  if (job.storageMode !== "temporary") {
    res.status(400).json({ error: "This file is already in persistent storage." });
    return;
  }
  if (job.status !== "done") {
    res.status(409).json({ error: "Only completed files can be moved to persistent storage." });
    return;
  }

  const sourceDir = uploadsDirFor(job.storageMode);
  try {
    const movedFiles = moveJobFilesToPersistent(sourceDir, job);
    if (movedFiles.size === 0) {
      res.status(404).json({ error: "The converted file is missing from temporary storage." });
      return;
    }

    const outputPath = job.outputPath && movedFiles.has(basename(job.outputPath))
      ? movedFiles.get(basename(job.outputPath))!
      : job.outputPath;
    const zipPath = job.zipPath && movedFiles.has(basename(job.zipPath))
      ? movedFiles.get(basename(job.zipPath))!
      : job.zipPath;
    let fileSizeBytes = job.fileSizeBytes;
    const primaryPath = zipPath ?? outputPath;
    if (primaryPath) {
      try { fileSizeBytes = statSync(primaryPath).size; } catch {}
    }

    const [updated] = await db.update(conversionsTable)
      .set({ storageMode: "persistent", outputPath, zipPath, fileSizeBytes })
      .where(eq(conversionsTable.id, job.id))
      .returning();

    const children = await db.select().from(conversionsTable)
      .where(eq(conversionsTable.retryOfConversionId, job.id));
    for (const child of children) {
      const childOutputPath = child.outputPath && movedFiles.has(basename(child.outputPath))
        ? movedFiles.get(basename(child.outputPath))!
        : child.outputPath;
      await db.update(conversionsTable)
        .set({ storageMode: "persistent", outputPath: childOutputPath })
        .where(eq(conversionsTable.id, child.id));
    }

    cleanJobFiles(job.id, "temporary");
    removeLeftoverJobDirectories(sourceDir, job.id);

    let result = updated ?? job;
    if (job.id !== id) {
      const [requested] = await db.select().from(conversionsTable)
        .where(eq(conversionsTable.id, id));
      if (requested) result = requested;
    }
    const { processingStats: _stats, ...publicJob } = result;
    res.json({ ok: true, conversion: publicJob });
  } catch (error) {
    logger.error({ jobId: job.id, requestedId: id, err: (error as Error).message }, "Could not move conversion to persistent storage");
    res.status(500).json({ error: "Could not move the file to persistent storage." });
  }
});

router.get("/conversions/:id/download", async (req, res) => {
  const parsed = DownloadConversionParams.safeParse(req.params);
  if (!parsed.success) { res.status(400).json({ error: "Invalid id" }); return; }

  let [job] = await db.select().from(conversionsTable).where(eq(conversionsTable.id, parsed.data.id));
  if (!job || job.status !== "done") { res.status(404).json({ error: "File not found or not ready" }); return; }
  if (job.retryOfConversionId !== null) {
    await reconcileSuccessfulPlaylistRetry(job.id).catch((error) => {
      logger.warn({ jobId: job!.id, err: (error as Error).message }, "Could not reconcile retry before download");
    });
    const [refreshedJob] = await db.select().from(conversionsTable)
      .where(eq(conversionsTable.id, parsed.data.id));
    if (refreshedJob) job = refreshedJob;
  }

  if (job.isPlaylist && job.zipPath) {
    if (!existsSync(job.zipPath)) { res.status(404).json({ error: "ZIP file missing from disk" }); return; }
    const safeName = sanitizeDownloadFilename(job.title ?? `playlist_${job.id}`);
    res.setHeader("Content-Disposition", contentDisposition(`${safeName}.zip`));
    res.setHeader("Content-Type", "application/zip");
    res.sendFile(job.zipPath);
    return;
  }

  if (!job.outputPath || !existsSync(job.outputPath)) { res.status(404).json({ error: "File missing from disk" }); return; }

  const safeName = sanitizeDownloadFilename(job.title ?? `audio_${job.id}`);
  const downloadName = job.retryOfConversionId !== null && job.outputPath
    ? basename(job.outputPath)
    : `${safeName}.mp3`;
  res.setHeader("Content-Disposition", contentDisposition(downloadName));
  res.setHeader("Content-Type", "audio/mpeg");
  res.sendFile(job.outputPath);
});

export default router;

// TTS title announcement helper (isolated). Callers may invoke after a track
// finishes converting. Failures are logged and the original file is returned.
export async function applyTtsTitleToOutput(
  outputPath: string,
  title: string,
  mode: "off" | "per-file" | "playlist-only" | "playlist-and-files",
  targetExt: string,
  voice: TtsVoice = "auto",
): Promise<string> {
  if (mode === "off") return outputPath;
  try {
    const ttsPath = outputPath.replace(/\.[^.]+$/, `.tts.${targetExt}`);
    const generated = await generateTtsAudio(title, ttsPath, "ar", voice);
    if (!generated) {
      safeUnlink(ttsPath);
      return outputPath;
    }
    const merged = outputPath.replace(/\.[^.]+$/, `.ttsmerged.${targetExt}`);
    const ok = await concatAudioFiles([generated, outputPath], merged);
    safeUnlink(ttsPath);
    safeUnlink(generated);
    if (!ok) {
      safeUnlink(merged);
      return outputPath;
    }
    return merged;
  } catch (err: any) {
    logger.warn({ err: err?.message, outputPath }, "TTS title announcement failed; using original audio");
    return outputPath;
  }
}
