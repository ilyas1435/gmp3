import { randomUUID } from "node:crypto";
import { chmod, mkdir, open, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { dirname, resolve, join } from "node:path";
import type { ConversionGroup } from "@workspace/api-zod";
import {
  DEFAULT_ARCHIVE_UPLOAD_MODE,
  DEFAULT_DOWNLOAD_SETTINGS,
  DEFAULT_FFMPEG_SETTINGS,
  DEFAULT_PLAYLIST_SETTINGS,
  type ArchiveUploadMode,
} from "./download-settings";
import {
  isSoundCloudUrl,
  normalizeSoundCloudText,
  normalizeSoundCloudTitle,
} from "./soundcloud-metadata";

export type ConversionStatus =
  | "pending"
  | "downloading"
  | "converting"
  | "zipping"
  | "done"
  | "error"
  | "cancelled";

export interface Conversion {
  id: number;
  youtubeUrl: string;
  sourceUrls: string[] | null;
  sourceEntries: { url: string; title: string }[];
  failedItems: { index: number; url: string; title: string; error: string }[];
  retryOfConversionId: number | null;
  retryOfItemIndex: number | null;
  bundleSourceIds: number[] | null;
  title: string | null;
  status: ConversionStatus;
  statusLabel: string | null;
  progress: number | null;
  bitrate: number;
  bitrateType: string;
  sampleRate: number;
  channels: number;
  speed: number;
  downloadServer: string;
  audioLanguage: string;
  originalQuality?: boolean | null;
  ttsTitleMode?: string | null;
  ttsVoice?: string | null;
  selectedItems: number[] | null;
  playlistQueueHint: boolean;
  completedItems: number[] | null;
  isPlaylist: boolean;
  itemCount: number | null;
  outputPath: string | null;
  zipPath: string | null;
  storageMode: "persistent" | "temporary";
  fileSizeBytes: number | null;
  processingStats?: {
    startedAt: number;
    sources: Record<string, number>;
    firstAudioSample?: {
      fileName: string;
      sourceSizeBytes: number;
      formatId?: string;
      codec?: string;
      bitrateKbps?: number;
      sampleRateHz?: number;
    } | null;
  } | null;
  createdAt: Date;
  completedAt: Date | null;
  error: string | null;
}

export interface ArchiveUploadResult {
  id: number;
  title: string;
  url: string;
  trackIndex?: number;
  error?: string;
}

export interface ArchivePlaylistMetadata {
  title: string;
  creator: string;
  description: string;
}

export interface ArchiveMultipartPart {
  partNumber: number;
  etag: string;
  sizeBytes: number;
}

export interface ArchiveMultipartSession {
  conversionId: number;
  remoteFilename: string;
  fileSize: number;
  fileMtimeMs: number;
  uploadId: string;
  parts: ArchiveMultipartPart[];
}

export interface ArchiveUploadJob {
  id: string;
  status: "uploading" | "done" | "error" | "cancelled";
  uploadMode: ArchiveUploadMode;
  metadata: ArchivePlaylistMetadata | null;
  conversionIds: number[];
  total: number;
  completed: number;
  failed: number;
  attempts: number;
  currentFileId: number | null;
  currentFileFraction: number;
  multipartSessions: ArchiveMultipartSession[];
  results: ArchiveUploadResult[];
  iaPageUrl: string;
  identifier: string;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}

export interface SettingRow {
  key: string;
  value: unknown;
  updatedAt: Date;
}

interface StateFile {
  version: 1;
  nextConversionId: number;
  conversions: Conversion[];
  settings: SettingRow[];
  archiveUploadJobs: ArchiveUploadJob[];
  conversionGroups: ConversionGroup[];
}

type TableName = "conversions" | "settings" | "archiveUploadJobs";

interface ColumnRef {
  table: TableName;
  field: string;
}

interface TableDescriptor {
  readonly __table: TableName;
  readonly columns: Record<string, ColumnRef>;
}

type TableRef<T extends object> = TableDescriptor & { [K in keyof T]: ColumnRef };

type Predicate = (row: Record<string, unknown>) => boolean;

function defineTable<T extends object>(
  name: TableName,
  fields: (keyof T & string)[],
): TableRef<T> {
  const columns = Object.fromEntries(
    fields.map((field) => [field, { table: name, field } satisfies ColumnRef]),
  );
  return Object.assign({ __table: name, columns }, columns) as TableRef<T>;
}

export const conversionsTable = defineTable<Conversion>("conversions", [
  "id", "youtubeUrl", "sourceUrls", "bundleSourceIds", "title", "status",
  "sourceEntries", "failedItems", "retryOfConversionId", "retryOfItemIndex",
  "statusLabel", "progress", "bitrate", "bitrateType", "sampleRate", "channels",
  "speed", "downloadServer", "audioLanguage", "originalQuality", "selectedItems", "completedItems",
  "playlistQueueHint", "isPlaylist", "itemCount", "outputPath", "zipPath", "storageMode", "fileSizeBytes",
  "createdAt", "completedAt", "error", "processingStats", "ttsTitleMode", "ttsVoice",
]);

export const settingsTable = defineTable<SettingRow>("settings", ["key", "value", "updatedAt"]);

export const archiveUploadJobsTable = defineTable<ArchiveUploadJob>("archiveUploadJobs", [
  "id", "status", "uploadMode", "metadata", "conversionIds", "total", "completed", "failed", "attempts", "currentFileId",
  "currentFileFraction", "multipartSessions", "results", "iaPageUrl", "identifier", "error",
  "createdAt", "updatedAt", "completedAt",
]);

const DEFAULT_SETTINGS: Record<string, unknown> = {
  bitrate: 24,
  bitrateType: "vbr",
  sampleRate: 11025,
  channels: 1,
  speed: 1,
  downloadServer: "best",
  cookiesEnabled: false,
  audioLanguage: "original",
  ...DEFAULT_DOWNLOAD_SETTINGS,
  ...DEFAULT_PLAYLIST_SETTINGS,
  ...DEFAULT_FFMPEG_SETTINGS,
  archiveUploadMode: DEFAULT_ARCHIVE_UPLOAD_MODE,
  googleShellMode: false,
  monitoringEnabled: false,
};

const statePath = resolve(
  process.env.APP_STATE_FILE ?? join(process.cwd(), "data", "app-state.json"),
);

function defaultState(): StateFile {
  const now = new Date();
  return {
    version: 1,
    nextConversionId: 1,
    conversions: [],
    settings: Object.entries(DEFAULT_SETTINGS).map(([key, value]) => ({
      key,
      value,
      updatedAt: now,
    })),
    archiveUploadJobs: [],
    conversionGroups: [],
  };
}

function restoreDate(value: unknown, fieldName: string, nullable = false): Date | null {
  if (value == null && nullable) return null;
  const date = value instanceof Date ? value : new Date(String(value));
  if (!Number.isFinite(date.getTime())) {
    throw new Error(`Invalid ${fieldName} in JSON state file`);
  }
  return date;
}

function normalizeState(value: unknown): StateFile {
  if (!value || typeof value !== "object") {
    throw new Error("JSON state file must contain an object");
  }
  const source = value as Partial<StateFile>;
  if (source.version !== 1) {
    throw new Error(`Unsupported JSON state version: ${String(source.version)}`);
  }
  if (!Array.isArray(source.conversions)
    || !Array.isArray(source.settings)
    || !Array.isArray(source.archiveUploadJobs)) {
    throw new Error("JSON state file is missing one or more state collections");
  }

  const conversions = source.conversions.map((row) => {
    const isSoundCloud = isSoundCloudUrl(row.youtubeUrl ?? "");
    return {
      ...row,
      title: isSoundCloud
        ? normalizeSoundCloudText(row.title)
          ?? (row.isPlaylist ? "SoundCloud playlist" : "Untitled SoundCloud track")
        : row.title,
      sourceEntries: (row.sourceEntries ?? []).map((entry, index) => ({
        ...entry,
        title: isSoundCloud
          ? normalizeSoundCloudTitle(entry.title, `SoundCloud track ${index + 1}`)
          : entry.title,
      })),
      failedItems: (row.failedItems ?? []).map((item) => ({
        ...item,
        title: isSoundCloud
          ? normalizeSoundCloudTitle(item.title, `SoundCloud track ${item.index + 1}`)
          : item.title,
      })),
      playlistQueueHint: row.playlistQueueHint ?? row.isPlaylist ?? false,
      storageMode: row.storageMode === "temporary" ? "temporary" : "persistent",
      retryOfConversionId: row.retryOfConversionId ?? null,
      retryOfItemIndex: row.retryOfItemIndex ?? null,
      createdAt: restoreDate(row.createdAt, "conversion createdAt")!,
      completedAt: restoreDate(row.completedAt, "conversion completedAt", true),
    };
  }) as Conversion[];
  const settings = source.settings.map((row) => ({
    ...row,
    updatedAt: restoreDate(row.updatedAt, "setting updatedAt")!,
  })) as SettingRow[];
  const archiveUploadJobs = source.archiveUploadJobs.map((row) => ({
    ...row,
    uploadMode: row.uploadMode === "playlist" ? "playlist" : "normal",
    metadata: row.metadata && typeof row.metadata === "object" ? row.metadata : null,
    attempts: Number.isSafeInteger(row.attempts) && row.attempts >= 0 ? row.attempts : 0,
    multipartSessions: Array.isArray(row.multipartSessions) ? row.multipartSessions : [],
    createdAt: restoreDate(row.createdAt, "upload createdAt")!,
    updatedAt: restoreDate(row.updatedAt, "upload updatedAt")!,
    completedAt: restoreDate(row.completedAt, "upload completedAt", true),
  })) as ArchiveUploadJob[];

  const maximumId = conversions.reduce((max, row) => Math.max(max, row.id), 0);
  if (source.conversionGroups !== undefined && !Array.isArray(source.conversionGroups)) {
    throw new Error("Invalid conversion groups in JSON state file");
  }
  const existingIds = new Set(conversions.map((row) => row.id));
  const groupedIds = new Set<number>();
  const conversionGroups = (source.conversionGroups ?? []).map((group) => {
    if (!group || typeof group.id !== "string" || typeof group.name !== "string"
      || !group.name.trim() || !/^#[0-9a-fA-F]{6}$/.test(group.color)
      || !Array.isArray(group.conversionIds)) throw new Error("Invalid history group in JSON state file");
    return {
      ...group,
      createdAt: restoreDate(group.createdAt, "group createdAt")!,
      updatedAt: restoreDate(group.updatedAt, "group updatedAt")!,
      conversionIds: group.conversionIds.filter((id) => {
        if (!Number.isSafeInteger(id) || !existingIds.has(id) || groupedIds.has(id)) return false;
        groupedIds.add(id);
        return true;
      }),
    };
  });
  return {
    version: 1,
    nextConversionId: Math.max(source.nextConversionId ?? 1, maximumId + 1),
    conversions,
    settings,
    archiveUploadJobs,
    conversionGroups,
  };
}

async function persistState(state: StateFile): Promise<void> {
  const directory = dirname(statePath);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  await chmod(directory, 0o700);

  const temporaryPath = `${statePath}.${process.pid}.${randomUUID()}.tmp`;
  const content = `${JSON.stringify(state, null, 2)}\n`;
  await writeFile(temporaryPath, content, { encoding: "utf8", mode: 0o600, flag: "wx" });
  const handle = await open(temporaryPath, "r");
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }

  try {
    await rename(temporaryPath, statePath);
    await chmod(statePath, 0o600);
    const directoryHandle = await open(directory, "r");
    try {
      await directoryHandle.sync();
    } finally {
      await directoryHandle.close();
    }
  } catch (error) {
    await unlink(temporaryPath).catch(() => {});
    throw error;
  }
}

let cachedState: StateFile | undefined;
let loadingState: Promise<StateFile> | undefined;
let writeQueue: Promise<void> = Promise.resolve();

async function loadState(): Promise<StateFile> {
  if (cachedState) return cachedState;
  if (loadingState) return loadingState;

  loadingState = (async () => {
    try {
      const raw = await readFile(statePath, "utf8");
      const state = normalizeState(JSON.parse(raw));
      cachedState = state;
      return state;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
      const state = defaultState();
      await persistState(state);
      cachedState = state;
      return state;
    } finally {
      loadingState = undefined;
    }
  })();
  return loadingState;
}

async function readState<T>(reader: (state: StateFile) => T): Promise<T> {
  // Reads use the last committed snapshot. They intentionally do not wait for
  // pending writes: a write only replaces `cachedState` after it is persisted,
  // so readers always see a consistent state without queuing behind progress
  // flushes (which used to delay every API request during long jobs).
  return reader(await loadState());
}

async function applyStateUpdate<T>(updater: (state: StateFile) => T): Promise<T> {
  const operation = writeQueue.then(async () => {
    const current = await loadState();
    const draft = structuredClone(current) as StateFile;
    const result = updater(draft);
    await persistState(draft);
    cachedState = draft;
    return result;
  });
  writeQueue = operation.then(() => undefined, () => undefined);
  return operation;
}

async function updateState<T>(updater: (state: StateFile) => T): Promise<T> {
  // Commit any coalesced progress first so an explicit update is never
  // overwritten by a stale progress flush that lands afterwards.
  await flushCoalescedUpdates();
  return applyStateUpdate(updater);
}

// High-frequency updates (download/convert progress) are coalesced per job and
// persisted at most once per interval. Without this, every yt-dlp/ffmpeg
// progress line rewrote and fsynced the whole JSON file.
interface CoalescedUpdate {
  table: TableDescriptor;
  predicate: Predicate;
  values: Record<string, unknown>;
  timer: ReturnType<typeof setTimeout> | null;
  waiters: Array<{ resolve: (rowCount: number) => void; reject: (error: unknown) => void }>;
}

const COALESCED_UPDATE_DELAY_MS = 750;
const TERMINAL_STATUSES = new Set(["done", "error", "cancelled"]);
const coalescedUpdates = new Map<string, CoalescedUpdate>();

function scheduleCoalescedUpdate(
  key: string,
  table: TableDescriptor,
  predicate: Predicate,
  values: Record<string, unknown>,
  delayMs: number,
): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    let entry = coalescedUpdates.get(key);
    if (!entry) {
      entry = { table, predicate, values: { ...values }, timer: null, waiters: [] };
      coalescedUpdates.set(key, entry);
    } else {
      // Last write wins: merge only the fields this call changed.
      Object.assign(entry.values, values);
      entry.predicate = predicate;
      entry.table = table;
    }
    entry.waiters.push({ resolve, reject });
    if (!entry.timer) {
      entry.timer = setTimeout(() => { void flushCoalescedUpdate(key); }, delayMs);
    }
  });
}

async function flushCoalescedUpdate(key: string): Promise<void> {
  const entry = coalescedUpdates.get(key);
  if (!entry) return;
  coalescedUpdates.delete(key);
  if (entry.timer) clearTimeout(entry.timer);

  // Drop late progress for jobs that already finished; otherwise a trailing
  // flush could reset a completed row's label/progress.
  const values = { ...entry.values };
  const predicate = entry.predicate;
  const table = entry.table;
  const hasStatus = Object.prototype.hasOwnProperty.call(values, "status");

  try {
    const rowCount = await applyStateUpdate((state) => {
      let count = 0;
      for (const row of rowsFor(state, table)) {
        if (!matches(row, predicate)) continue;
        if (!hasStatus && TERMINAL_STATUSES.has(String(row.status))) continue;
        Object.assign(row, values);
        count += 1;
      }
      return count;
    });
    for (const waiter of entry.waiters) waiter.resolve(rowCount);
  } catch (error) {
    for (const waiter of entry.waiters) waiter.reject(error);
  }
}

async function flushCoalescedUpdates(): Promise<void> {
  if (coalescedUpdates.size === 0) return;
  await Promise.all([...coalescedUpdates.keys()].map((key) => flushCoalescedUpdate(key)));
}

function rowsFor(state: StateFile, table: TableDescriptor): Record<string, unknown>[] {
  switch (table.__table) {
    case "conversions":
      return state.conversions as unknown as Record<string, unknown>[];
    case "settings":
      return state.settings as unknown as Record<string, unknown>[];
    case "archiveUploadJobs":
      return state.archiveUploadJobs as unknown as Record<string, unknown>[];
  }
}

function cloneRow<T>(row: T): T {
  return structuredClone(row);
}

function matches(row: Record<string, unknown>, predicate?: Predicate): boolean {
  return !predicate || predicate(row);
}

function fieldValue(row: Record<string, unknown>, field: string): unknown {
  return row[field];
}

class SelectQuery implements PromiseLike<any[]> {
  private table?: TableDescriptor;
  private predicate?: Predicate;
  private orderColumn?: ColumnRef;

  constructor(private readonly projection?: Record<string, ColumnRef>) {}

  from(table: TableDescriptor): this {
    this.table = table;
    return this;
  }

  where(predicate: Predicate): this {
    this.predicate = predicate;
    return this;
  }

  orderBy(column: ColumnRef): this {
    this.orderColumn = column;
    return this;
  }

  private async execute(): Promise<any[]> {
    if (!this.table) throw new Error("Select query is missing a state collection");
    return readState((state) => {
      let rows = rowsFor(state, this.table!).filter((row) => matches(row, this.predicate));
      if (this.orderColumn) {
        const field = this.orderColumn.field;
        rows = [...rows].sort((a, b) => {
          const left = fieldValue(a, field);
          const right = fieldValue(b, field);
          const leftValue = left instanceof Date ? left.getTime() : left;
          const rightValue = right instanceof Date ? right.getTime() : right;
          if (leftValue == null) return rightValue == null ? 0 : -1;
          if (rightValue == null) return 1;
          return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
        });
      }
      return rows.map((row) => {
        if (!this.projection) return cloneRow(row);
        return Object.fromEntries(
          Object.entries(this.projection).map(([key, column]) => [key, cloneRow(row[column.field])]),
        );
      });
    });
  }

  then<TResult1 = any[], TResult2 = never>(
    onfulfilled?: ((value: any[]) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }

  catch<TResult = never>(
    onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null,
  ): Promise<any[] | TResult> {
    return this.execute().catch(onrejected);
  }

  finally(onfinally?: (() => void) | null): Promise<any[]> {
    return this.execute().finally(onfinally);
  }
}

class InsertQuery implements PromiseLike<any[]> {
  private valuesToInsert: Record<string, unknown>[] = [];
  private conflict?: { target: ColumnRef; set: Record<string, unknown> };
  private shouldReturn = false;

  constructor(private readonly table: TableDescriptor) {}

  values(values: Record<string, unknown> | Record<string, unknown>[]): this {
    this.valuesToInsert = Array.isArray(values) ? values : [values];
    return this;
  }

  onConflictDoUpdate(conflict: { target: ColumnRef; set: Record<string, unknown> }): this {
    this.conflict = conflict;
    return this;
  }

  returning(): this {
    this.shouldReturn = true;
    return this;
  }

  private async execute(): Promise<any[]> {
    const inserted = await updateState((state) => {
      const rows = rowsFor(state, this.table);
      const results: Record<string, unknown>[] = [];

      for (const input of this.valuesToInsert) {
        if (this.conflict) {
          const targetValue = input[this.conflict.target.field];
          const existing = rows.find((row) => row[this.conflict!.target.field] === targetValue);
          if (existing) {
            Object.assign(existing, this.conflict.set);
            results.push(cloneRow(existing));
            continue;
          }
        }

        const now = new Date();
        let row: Record<string, unknown>;
        if (this.table.__table === "conversions") {
          row = {
            id: state.nextConversionId++,
            youtubeUrl: "",
            sourceUrls: null,
            sourceEntries: [],
            failedItems: [],
            retryOfConversionId: null,
            retryOfItemIndex: null,
            bundleSourceIds: null,
            title: null,
            status: "pending",
            statusLabel: null,
            progress: null,
            bitrate: 24,
            bitrateType: "vbr",
            sampleRate: 11025,
            channels: 1,
            speed: 1,
            downloadServer: "best",
            audioLanguage: "original",
            selectedItems: null,
            playlistQueueHint: false,
            completedItems: null,
            isPlaylist: false,
            itemCount: null,
            outputPath: null,
            zipPath: null,
            storageMode: "persistent",
            fileSizeBytes: null,
            ttsTitleMode: null,
            ttsVoice: null,
            createdAt: now,
            completedAt: null,
            error: null,
            ...input,
          };
        } else if (this.table.__table === "settings") {
          row = { key: "", value: null, updatedAt: now, ...input };
        } else {
          row = {
            id: "",
            status: "uploading",
            uploadMode: "normal",
            metadata: null,
            conversionIds: [],
            total: 0,
            completed: 0,
            failed: 0,
            currentFileId: null,
            currentFileFraction: 0,
            multipartSessions: [],
            results: [],
            iaPageUrl: "",
            identifier: "",
            error: null,
            createdAt: now,
            updatedAt: now,
            completedAt: null,
            ...input,
          };
        }
        rows.push(row);
        results.push(cloneRow(row));
      }
      return results;
    });
    return this.shouldReturn ? inserted : [];
  }

  then<TResult1 = any[], TResult2 = never>(
    onfulfilled?: ((value: any[]) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }

  catch<TResult = never>(
    onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null,
  ): Promise<any[] | TResult> {
    return this.execute().catch(onrejected);
  }

  finally(onfinally?: (() => void) | null): Promise<any[]> {
    return this.execute().finally(onfinally);
  }
}

class UpdateQuery implements PromiseLike<any> {
  private valuesToSet: Record<string, unknown> = {};
  private predicate?: Predicate;
  private shouldReturn = false;
  private coalesceKey?: string;
  private coalesceDelayMs = COALESCED_UPDATE_DELAY_MS;

  constructor(private readonly table: TableDescriptor) {}

  set(values: Record<string, unknown>): this {
    this.valuesToSet = values;
    return this;
  }

  where(predicate: Predicate): this {
    this.predicate = predicate;
    return this;
  }

  returning(): this {
    this.shouldReturn = true;
    return this;
  }

  /** Coalesce repeats of this update (keyed per job) into one write per interval. */
  coalesce(key: string, delayMs = COALESCED_UPDATE_DELAY_MS): this {
    this.coalesceKey = key;
    this.coalesceDelayMs = delayMs;
    return this;
  }

  private async execute(): Promise<any> {
    if (this.coalesceKey) {
      if (this.shouldReturn) throw new Error("Coalesced updates cannot return rows");
      const rowCount = await scheduleCoalescedUpdate(
        this.coalesceKey,
        this.table,
        this.predicate ?? (() => true),
        this.valuesToSet,
        this.coalesceDelayMs,
      );
      return { rowCount };
    }
    const rows = await updateState((state) => {
      const updated: Record<string, unknown>[] = [];
      for (const row of rowsFor(state, this.table)) {
        if (!matches(row, this.predicate)) continue;
        Object.assign(row, this.valuesToSet);
        updated.push(row);
      }
      return updated;
    });
    if (this.shouldReturn) return cloneRow(rows);
    return { rowCount: rows.length };
  }

  then<TResult1 = any, TResult2 = never>(
    onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }

  catch<TResult = never>(
    onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null,
  ): Promise<any> {
    return this.execute().catch(onrejected);
  }

  finally(onfinally?: (() => void) | null): Promise<any> {
    return this.execute().finally(onfinally);
  }
}

class DeleteQuery implements PromiseLike<{ rowCount: number }> {
  private predicate?: Predicate;

  constructor(private readonly table: TableDescriptor) {}

  where(predicate: Predicate): this {
    this.predicate = predicate;
    return this;
  }

  private async execute(): Promise<{ rowCount: number }> {
    const rowCount = await updateState((state) => {
      const rows = rowsFor(state, this.table);
      const remaining = rows.filter((row) => !matches(row, this.predicate));
      const deletedCount = rows.length - remaining.length;
      switch (this.table.__table) {
        case "conversions":
          state.conversions = remaining as unknown as Conversion[];
          {
            const remainingIds = new Set(state.conversions.map((row) => row.id));
            for (const group of state.conversionGroups) {
              group.conversionIds = group.conversionIds.filter((id) => remainingIds.has(id));
            }
          }
          break;
        case "settings":
          state.settings = remaining as unknown as SettingRow[];
          break;
        case "archiveUploadJobs":
          state.archiveUploadJobs = remaining as unknown as ArchiveUploadJob[];
          break;
      }
      return deletedCount;
    });
    return { rowCount };
  }

  then<TResult1 = { rowCount: number }, TResult2 = never>(
    onfulfilled?: ((value: { rowCount: number }) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): Promise<TResult1 | TResult2> {
    return this.execute().then(onfulfilled, onrejected);
  }

  catch<TResult = never>(
    onrejected?: ((reason: unknown) => TResult | PromiseLike<TResult>) | null,
  ): Promise<{ rowCount: number } | TResult> {
    return this.execute().catch(onrejected);
  }

  finally(onfinally?: (() => void) | null): Promise<{ rowCount: number }> {
    return this.execute().finally(onfinally);
  }
}

// Reuse the same atomic write queue as progress updates. Group changes must not
// overwrite an audio job's concurrent checkpoint, or vice versa.
export const historyGroupState = {
  read: () => readState((state) => {
    const doneIds = new Set(state.conversions.filter((row) => row.status === "done").map((row) => row.id));
    return structuredClone(state.conversionGroups).map((group) => ({
      ...group, conversionIds: group.conversionIds.filter((id) => doneIds.has(id)),
    }));
  }),
  snapshot: () => readState((state) => ({
    groups: structuredClone(state.conversionGroups),
    conversions: structuredClone(state.conversions),
  })),
  mutate: <T>(updater: (groups: ConversionGroup[], conversions: Conversion[]) => T) =>
    updateState((state) => structuredClone(updater(state.conversionGroups, state.conversions))),
  mutateWithNextConversionId: <T>(
    updater: (groups: ConversionGroup[], conversions: Conversion[], nextId: () => number) => T,
  ) => updateState((state) => structuredClone(updater(
    state.conversionGroups,
    state.conversions,
    () => state.nextConversionId++,
  ))),
};

/**
 * Persist several settings rows in a single state write. Persisting each key
 * individually meant one whole-file rewrite + fsync per key changed.
 */
export function upsertSettings(entries: readonly { key: string; value: unknown }[]): Promise<void> {
  if (entries.length === 0) return Promise.resolve();
  return updateState((state) => {
    const now = new Date();
    for (const { key, value } of entries) {
      const existing = state.settings.find((row) => row.key === key);
      if (existing) {
        existing.value = value;
        existing.updatedAt = now;
      } else {
        state.settings.push({ key, value, updatedAt: now });
      }
    }
  });
}

export const jsonState = {
  select(projection?: Record<string, ColumnRef>) {
    return new SelectQuery(projection);
  },
  insert(table: TableDescriptor) {
    return new InsertQuery(table);
  },
  update(table: TableDescriptor) {
    return new UpdateQuery(table);
  },
  delete(table: TableDescriptor) {
    return new DeleteQuery(table);
  },
};

export function eq(column: ColumnRef, value: unknown): Predicate {
  return (row) => row[column.field] === value;
}

export function inArray(column: ColumnRef, values: unknown[]): Predicate {
  const allowed = new Set(values);
  return (row) => allowed.has(row[column.field]);
}
