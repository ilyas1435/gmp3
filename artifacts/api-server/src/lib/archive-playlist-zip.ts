import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, readdir, rm, stat, statfs, unlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { getPythonBinary } from "./tool-paths";

const MAX_ZIP_LIST_BYTES = 8 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 5_000;
const PROCESS_STARTED_AT = Date.now();
export const MAX_PLAYLIST_MP3_TRACKS = 1_000;
export const MAX_PLAYLIST_EXTRACT_BYTES = 2 * 1024 * 1024 * 1024;

// Python's standard ZIP reader uses each entry's declared encoding rather than
// the host's locale. System unzip can replace Arabic names with '?'.
const LIST_ZIP = `
import json, stat, sys, zipfile
with zipfile.ZipFile(sys.argv[1]) as archive:
    entries = archive.infolist()
    if len(entries) > ${MAX_ZIP_ENTRIES}:
        raise ValueError("Too many ZIP entries")
    for entry in entries:
        if stat.S_ISLNK(entry.external_attr >> 16):
            raise ValueError("ZIP symbolic links are not supported")
        if entry.flag_bits & 1:
            raise ValueError("Encrypted ZIP entries are not supported")
    sys.stdout.buffer.write(json.dumps([
        {"name": entry.filename, "size": entry.file_size}
        for entry in entries
    ], ensure_ascii=False).encode("utf-8"))
`;

const EXTRACT_TRACK = `
import sys, zipfile
limit = int(sys.argv[3])
with zipfile.ZipFile(sys.argv[1]) as archive:
    entry = archive.getinfo(sys.argv[2])
    if entry.file_size > limit:
        raise ValueError("Extracted playlist data exceeded the safe temporary storage limit")
    total = 0
    with archive.open(entry) as source:
        while True:
            data = source.read(1024 * 1024)
            if not data:
                break
            total += len(data)
            if total > limit:
                raise ValueError("Extracted playlist data exceeded the safe temporary storage limit")
            sys.stdout.buffer.write(data)
`;

export interface PlaylistZipTrack {
  entryName: string;
  title: string;
  order: number;
  sizeBytes: number;
}

function pythonZip(script: string, args: string[]) {
  return spawn(getPythonBinary(), ["-I", "-c", script, ...args], { stdio: ["ignore", "pipe", "pipe"] });
}

function processExit(child: ReturnType<typeof pythonZip>, timeoutMs: number) {
  let stderr = "";
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGKILL");
  }, timeoutMs);
  child.stderr.on("data", (chunk: Buffer) => {
    if (stderr.length < 4_000) stderr += chunk.toString("utf8").slice(0, 4_000 - stderr.length);
  });
  return new Promise<void>((resolve, reject) => {
    child.once("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(error.code === "ENOENT" ? new Error("Python 3 is required to read playlist ZIP files. Run the Cloud Shell installer.") : error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (timedOut) reject(new Error("Reading the playlist ZIP took too long."));
      else if (code !== 0) reject(new Error(`Could not read playlist ZIP: ${stderr.trim().split("\n").at(-1) || `Python exited ${code}`}`));
      else resolve();
    });
  });
}

export function validatePlaylistZipEntryName(entryName: string): string {
  if (!entryName || entryName.length > 2_048 || /[\0\r\n\\]/.test(entryName)
    || entryName.startsWith("/") || /^[a-z]:/i.test(entryName)) {
    throw new Error("The ZIP contains an unsafe or unsupported path.");
  }
  if (entryName.split("/").some((segment) => segment === ".." || segment === ".")) {
    throw new Error("The ZIP contains a path that could escape its temporary folder.");
  }
  return entryName;
}

function trackBaseName(entryName: string, sourceConversionId?: number): string {
  const name = basename(entryName).replace(/\.mp3$/i, "");
  const prefix = `${sourceConversionId}_`;
  return sourceConversionId != null && name.startsWith(prefix) ? name.slice(prefix.length) : name;
}

export async function listPlaylistZipTracks(zipPath: string, sourceConversionId?: number): Promise<PlaylistZipTrack[]> {
  const child = pythonZip(LIST_ZIP, [zipPath]);
  const exited = processExit(child, 45_000);
  const chunks: Buffer[] = [];
  let size = 0;
  child.stdout.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > MAX_ZIP_LIST_BYTES) child.kill("SIGKILL");
    else chunks.push(Buffer.from(chunk));
  });
  await exited;
  const entries = JSON.parse(Buffer.concat(chunks).toString("utf8")) as Array<{ name: string; size: number }>;
  const seen = new Set<string>();
  for (const entry of entries) {
    validatePlaylistZipEntryName(entry.name);
    if (seen.has(entry.name)) throw new Error("The ZIP has duplicate paths and cannot be safely extracted.");
    if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw new Error("The ZIP declares an invalid file size.");
    seen.add(entry.name);
  }
  const tracks = entries
    .filter((entry) => !entry.name.endsWith("/") && /\.mp3$/i.test(entry.name))
    .map((entry) => ({
      entryName: entry.name, sizeBytes: entry.size,
      numericPrefix: trackBaseName(entry.name, sourceConversionId).match(/^(\d{1,6})[_\s.-]+/)?.[1],
    }));
  if (tracks.length === 0) throw new Error("This ZIP does not contain any MP3 files.");
  if (tracks.length > MAX_PLAYLIST_MP3_TRACKS) throw new Error(`This ZIP has more than ${MAX_PLAYLIST_MP3_TRACKS} MP3 tracks.`);
  const totalBytes = tracks.reduce((sum, track) => sum + track.sizeBytes, 0);
  if (totalBytes > MAX_PLAYLIST_EXTRACT_BYTES) throw new Error("Extracted playlist data exceeded the safe temporary storage limit (2 GB).");
  if (tracks.every((track) => track.numericPrefix !== undefined)) {
    tracks.sort((left, right) => Number(left.numericPrefix) - Number(right.numericPrefix));
  }
  return tracks.map((track, index) => {
    const name = trackBaseName(track.entryName, sourceConversionId);
    return {
      entryName: track.entryName, sizeBytes: track.sizeBytes,
      title: name.replace(/^\d{1,6}[_\s.-]+/, "").trim() || name,
      order: index + 1,
    };
  });
}

export async function createPlaylistExtractionDirectory(): Promise<string> {
  return mkdtemp(join(tmpdir(), "gmp3-archive-playlist-"));
}

/** Remove only previous-process extraction directories, never a new active job. */
export async function cleanupInterruptedPlaylistExtractions(): Promise<void> {
  const entries = await readdir(tmpdir(), { withFileTypes: true });
  await Promise.all(entries
    .filter((entry) => entry.isDirectory() && /^gmp3-archive-playlist-[A-Za-z0-9]+$/.test(entry.name))
    .map(async (entry) => {
      const directory = join(tmpdir(), entry.name);
      const info = await stat(directory).catch(() => null);
      if (info && info.birthtimeMs < PROCESS_STARTED_AT) await rm(directory, { recursive: true, force: true });
    }));
}

export async function getPlaylistExtractionBudget(directory: string): Promise<number> {
  const filesystem = await statfs(directory);
  const availableBytes = Number(filesystem.bavail) * Number(filesystem.bsize);
  return Math.max(0, Math.min(MAX_PLAYLIST_EXTRACT_BYTES, Math.floor(availableBytes * 0.7)));
}

export async function extractPlaylistZipTrack(
  zipPath: string, track: PlaylistZipTrack, outputPath: string, maxBytes: number, signal?: AbortSignal,
): Promise<number> {
  validatePlaylistZipEntryName(track.entryName);
  if (signal?.aborted) throw new Error("Upload cancelled by user");
  const child = pythonZip(EXTRACT_TRACK, [zipPath, track.entryName, String(Math.max(0, Math.floor(maxBytes)))]);
  const exited = processExit(child, 5 * 60_000);
  const abort = () => { child.kill("SIGKILL"); };
  signal?.addEventListener("abort", abort, { once: true });
  let extractedBytes = 0;
  const limiter = new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      extractedBytes += chunk.length;
      if (extractedBytes > maxBytes) callback(new Error("Extracted playlist data exceeded the safe temporary storage limit."));
      else callback(null, chunk);
    },
  });
  try {
    await Promise.all([
      exited,
      pipeline(child.stdout, limiter, createWriteStream(outputPath, { flags: "wx", mode: 0o600 })),
    ]);
    if (signal?.aborted) throw new Error("Upload cancelled by user");
    const outputStat = await stat(outputPath);
    if (outputStat.size === 0) throw new Error(`The MP3 track “${track.title}” is empty.`);
    return outputStat.size;
  } catch (error) {
    child.kill("SIGKILL");
    await unlink(outputPath).catch(() => {});
    throw error;
  } finally {
    signal?.removeEventListener("abort", abort);
  }
}

export async function removePlaylistExtractionDirectory(directory: string | undefined): Promise<void> {
  if (directory) await rm(directory, { recursive: true, force: true });
}
