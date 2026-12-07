import { existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { eq, jsonState, settingsTable } from "./state-store";

export type StorageMode = "persistent" | "temporary";

export const PERSISTENT_UPLOADS_DIR = join(process.cwd(), "uploads");
export const TEMPORARY_UPLOADS_DIR = process.env.GMP3_TEMP_UPLOADS_DIR
  ? resolve(process.env.GMP3_TEMP_UPLOADS_DIR)
  : join(tmpdir(), "gmp3-uploads");

export function ensureUploadsDir(directory: string): string {
  if (!existsSync(directory)) mkdirSync(directory, { recursive: true });
  return directory;
}

export function getPersistentUploadsDir(): string {
  return PERSISTENT_UPLOADS_DIR;
}

export function getTemporaryUploadsDir(): string {
  return TEMPORARY_UPLOADS_DIR;
}

/** Every directory that may hold files for a completed conversion. */
export function uploadsDirectories(): string[] {
  return [PERSISTENT_UPLOADS_DIR, TEMPORARY_UPLOADS_DIR];
}

export function uploadsDirFor(storageMode: StorageMode | null | undefined): string {
  return storageMode === "temporary" ? TEMPORARY_UPLOADS_DIR : PERSISTENT_UPLOADS_DIR;
}

export async function readGoogleShellMode(): Promise<boolean> {
  const [row] = await jsonState.select().from(settingsTable)
    .where(eq(settingsTable.key, "googleShellMode"));
  return row?.value === true;
}

export async function currentStorageMode(): Promise<StorageMode> {
  return (await readGoogleShellMode()) ? "temporary" : "persistent";
}

ensureUploadsDir(PERSISTENT_UPLOADS_DIR);
ensureUploadsDir(TEMPORARY_UPLOADS_DIR);
