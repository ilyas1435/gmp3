import { randomUUID } from "node:crypto";
import type { ConversionGroup, ConversionGroupInput, ConversionGroupUpdate } from "@workspace/api-zod";
import { historyGroupState, type Conversion } from "./state-store";

export class HistoryGroupError extends Error {
  constructor(message: string, public readonly status: 400 | 404 | 409 = 400) { super(message); }
}
export interface ConversionAssetDeletion {
  deletedFiles: number;
  error?: string;
}
export interface GroupContentsDeleteFailure {
  id: number;
  title: string;
  error: string;
}
export interface DeleteGroupContentsResult {
  deletedIds: number[];
  deletedRecords: number;
  deletedFiles: number;
  failed: GroupContentsDeleteFailure[];
  groupDeleted: boolean;
  remaining: number;
}
type DeleteConversionAssets = (conversion: Conversion) => ConversionAssetDeletion;

export interface GroupArchiveSnapshot {
  group: ConversionGroup;
  members: Conversion[];
}

function activeArchiveJobs(conversions: readonly Conversion[]): Conversion[] {
  return conversions.filter((conversion) =>
    typeof conversion.youtubeUrl === "string"
      && conversion.youtubeUrl.startsWith("group-archive://")
      && conversion.status === "zipping");
}

function lockedSourceIds(conversions: readonly Conversion[]): Set<number> {
  return new Set(activeArchiveJobs(conversions).flatMap((job) => job.bundleSourceIds ?? []));
}

function assertGroupNotArchiving(id: string, conversions: readonly Conversion[]): void {
  if (activeArchiveJobs(conversions).some((job) => job.youtubeUrl === `group-archive://${id}`)) {
    throw new HistoryGroupError("This group is being compressed. Wait for the ZIP to finish before changing it.", 409);
  }
}

function sameIds(left: number[], right: number[]): boolean {
  return left.length === right.length && left.every((id, index) => id === right[index]);
}
function name(value: string): string {
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 80) throw new HistoryGroupError("Enter a group name between 1 and 80 characters.");
  return trimmed;
}
function completedIds(ids: number[], conversions: readonly { id: number; status: string }[]): number[] {
  const selected = [...new Set(ids)];
  const completed = new Set(conversions.filter((row) => row.status === "done").map((row) => row.id));
  if (selected.some((id) => !Number.isSafeInteger(id) || !completed.has(id))) {
    throw new HistoryGroupError("Only existing completed conversions can be grouped.");
  }
  return selected;
}
function moveFromOtherGroups(groups: ConversionGroup[], ids: number[], except?: string): void {
  const moved = new Set(ids);
  for (const group of groups) {
    if (group.id !== except && group.conversionIds.some((id) => moved.has(id))) {
      group.conversionIds = group.conversionIds.filter((id) => !moved.has(id));
      group.updatedAt = new Date();
    }
  }
}

export const historyGroups = {
  list: () => historyGroupState.read(),
  create: (input: ConversionGroupInput) => historyGroupState.mutate((groups, conversions) => {
    const locked = lockedSourceIds(conversions);
    if (input.conversionIds.some((id) => locked.has(id))) {
      throw new HistoryGroupError("A selected file is being compressed and cannot be moved yet.", 409);
    }
    const ids = completedIds(input.conversionIds, conversions);
    if (!ids.length) throw new HistoryGroupError("Select at least one completed conversion.");
    const group: ConversionGroup = {
      id: randomUUID(), name: name(input.name), color: input.color,
      conversionIds: ids, createdAt: new Date(), updatedAt: new Date(),
    };
    moveFromOtherGroups(groups, ids);
    groups.unshift(group);
    return group;
  }),
  update: (id: string, input: ConversionGroupUpdate) => historyGroupState.mutate((groups, conversions) => {
    const group = groups.find((group) => group.id === id);
    if (!group) throw new HistoryGroupError("Group not found.", 404);
    assertGroupNotArchiving(id, conversions);
    const locked = lockedSourceIds(conversions);
    if ([...(input.addConversionIds ?? []), ...(input.removeConversionIds ?? [])].some((conversionId) => locked.has(conversionId))) {
      throw new HistoryGroupError("A selected file is being compressed and cannot be moved yet.", 409);
    }
    const added = completedIds(input.addConversionIds ?? [], conversions);
    const removed = new Set(input.removeConversionIds ?? []);
    if (added.some((id) => removed.has(id))) throw new HistoryGroupError("A conversion cannot be added and removed together.");
    if (input.name !== undefined) group.name = name(input.name);
    if (input.color !== undefined) group.color = input.color;
    moveFromOtherGroups(groups, added, id);
    group.conversionIds = [...new Set([...group.conversionIds, ...added])].filter((id) => !removed.has(id));
    group.updatedAt = new Date();
    return group;
  }),
  remove: (id: string) => historyGroupState.mutate((groups, conversions) => {
    const index = groups.findIndex((group) => group.id === id);
    if (index < 0) throw new HistoryGroupError("Group not found.", 404);
    assertGroupNotArchiving(id, conversions);
    const [group] = groups.splice(index, 1);
    // This operation intentionally touches no conversions, audio files or ZIPs.
    return { ungrouped: group.conversionIds.length };
  }),
  deleteContents: (id: string, deleteAssets: DeleteConversionAssets): Promise<DeleteGroupContentsResult> =>
    historyGroupState.mutate((groups, conversions) => {
      const groupIndex = groups.findIndex((group) => group.id === id);
      if (groupIndex < 0) throw new HistoryGroupError("Group not found.", 404);
      assertGroupNotArchiving(id, conversions);

      const group = groups[groupIndex];
      const memberIds = [...new Set(group.conversionIds)];
      const deletedIds: number[] = [];
      const failed: GroupContentsDeleteFailure[] = [];
      let deletedRecords = 0;
      let deletedFiles = 0;

      for (const conversionId of memberIds) {
        const conversion = conversions.find((row) => row.id === conversionId);
        if (!conversion) {
          deletedIds.push(conversionId);
          continue;
        }
        if (conversion.status !== "done") {
          failed.push({
            id: conversion.id,
            title: conversion.title || `Conversion ${conversion.id}`,
            error: "This item is still processing or is not a completed file.",
          });
          continue;
        }

        let result: ConversionAssetDeletion;
        try {
          result = deleteAssets(conversion);
        } catch {
          result = { deletedFiles: 0, error: "Could not delete this item's saved files." };
        }
        deletedFiles += result.deletedFiles;
        if (result.error) {
          failed.push({
            id: conversion.id,
            title: conversion.title || `Conversion ${conversion.id}`,
            error: result.error,
          });
          continue;
        }
        deletedIds.push(conversion.id);
        deletedRecords += 1;
      }

      const removedIds = new Set(deletedIds);
      for (let index = conversions.length - 1; index >= 0; index -= 1) {
        if (removedIds.has(conversions[index].id)) conversions.splice(index, 1);
      }
      for (const currentGroup of groups) {
        const remainingIds = currentGroup.conversionIds.filter((conversionId) => !removedIds.has(conversionId));
        if (remainingIds.length !== currentGroup.conversionIds.length) {
          currentGroup.conversionIds = remainingIds;
          currentGroup.updatedAt = new Date();
        }
      }

      const remaining = groups[groupIndex].conversionIds.length;
      const groupDeleted = remaining === 0;
      if (groupDeleted) groups.splice(groupIndex, 1);
      return { deletedIds, deletedRecords, deletedFiles, failed, groupDeleted, remaining };
    }),
  archiveSnapshot: async (id: string): Promise<GroupArchiveSnapshot> => {
    const state = await historyGroupState.snapshot();
    const group = state.groups.find((entry) => entry.id === id);
    if (!group) throw new HistoryGroupError("Group not found.", 404);
    assertGroupNotArchiving(id, state.conversions);
    if (group.conversionIds.length === 0) throw new HistoryGroupError("This group has no completed files to compress.");

    const members = group.conversionIds.map((conversionId) =>
      state.conversions.find((conversion) => conversion.id === conversionId));
    if (members.some((member) => !member || member.status !== "done")) {
      throw new HistoryGroupError("Every group file must finish before creating a ZIP.", 409);
    }
    const locked = lockedSourceIds(state.conversions);
    if (group.conversionIds.some((conversionId) => locked.has(conversionId))) {
      throw new HistoryGroupError("A group file is already being compressed elsewhere.", 409);
    }
    if (members.length === 1 && members[0]!.youtubeUrl === `group-archive://${id}`) {
      throw new HistoryGroupError("This group already contains its ZIP archive.");
    }
    return { group: structuredClone(group), members: structuredClone(members as Conversion[]) };
  },
  beginArchive: (
    id: string,
    expectedSourceIds: number[],
    storageMode: Conversion["storageMode"] = "persistent",
  ) =>
    historyGroupState.mutateWithNextConversionId((groups, conversions, nextId) => {
      const group = groups.find((entry) => entry.id === id);
      if (!group) throw new HistoryGroupError("Group not found.", 404);
      if (!sameIds(group.conversionIds, expectedSourceIds)) {
        throw new HistoryGroupError("The group changed while preparing the ZIP. Refresh and try again.", 409);
      }
      if (activeArchiveJobs(conversions).some((job) => job.youtubeUrl === `group-archive://${id}`)) {
        throw new HistoryGroupError("This group is already being compressed.", 409);
      }
      const locked = lockedSourceIds(conversions);
      if (expectedSourceIds.some((sourceId) => locked.has(sourceId))) {
        throw new HistoryGroupError("A group file is already being compressed elsewhere.", 409);
      }
      const sources = expectedSourceIds.map((sourceId) =>
        conversions.find((conversion) => conversion.id === sourceId));
      if (sources.some((source) => !source || source.status !== "done")) {
        throw new HistoryGroupError("A group file is no longer available. Refresh and try again.", 409);
      }
      const first = sources[0]!;
      const now = new Date();
      const archive: Conversion = {
        id: nextId(),
        youtubeUrl: `group-archive://${id}`,
        sourceUrls: null,
        sourceEntries: [],
        failedItems: [],
        retryOfConversionId: null,
        retryOfItemIndex: null,
        bundleSourceIds: [...expectedSourceIds],
        title: group.name,
        status: "zipping",
        statusLabel: "Preparing group ZIP...",
        progress: 0,
        bitrate: first.bitrate,
        bitrateType: first.bitrateType,
        sampleRate: first.sampleRate,
        channels: first.channels,
        speed: first.speed,
        downloadServer: first.downloadServer,
        audioLanguage: first.audioLanguage,
        selectedItems: null,
        playlistQueueHint: false,
        completedItems: null,
        isPlaylist: true,
        itemCount: expectedSourceIds.length,
        outputPath: null,
        zipPath: null,
        storageMode,
        fileSizeBytes: null,
        createdAt: now,
        completedAt: null,
        error: null,
      };
      conversions.push(archive);
      return { group: structuredClone(group), archive: structuredClone(archive) };
    }),
  completeArchive: (
    id: string,
    archiveId: number,
    expectedSourceIds: number[],
    zipPath: string,
    zipSizeBytes: number,
  ) => historyGroupState.mutate((groups, conversions) => {
    const group = groups.find((entry) => entry.id === id);
    if (!group) throw new HistoryGroupError("Group not found.", 404);
    const archive = conversions.find((conversion) => conversion.id === archiveId);
    if (!archive || archive.youtubeUrl !== `group-archive://${id}` || archive.status !== "zipping") {
      throw new HistoryGroupError("The ZIP job is no longer active.", 409);
    }
    if (!sameIds(group.conversionIds, expectedSourceIds)) {
      throw new HistoryGroupError("The group changed before the ZIP could be saved.", 409);
    }
    if (expectedSourceIds.some((sourceId) => !conversions.some((conversion) => conversion.id === sourceId && conversion.status === "done"))) {
      throw new HistoryGroupError("A source file changed before the ZIP could be saved.", 409);
    }

    const sourceIds = new Set(expectedSourceIds);
    for (let index = conversions.length - 1; index >= 0; index -= 1) {
      if (sourceIds.has(conversions[index].id)) conversions.splice(index, 1);
    }
    for (const currentGroup of groups) {
      if (currentGroup.id === id) continue;
      const remaining = currentGroup.conversionIds.filter((conversionId) => !sourceIds.has(conversionId));
      if (remaining.length !== currentGroup.conversionIds.length) {
        currentGroup.conversionIds = remaining;
        currentGroup.updatedAt = new Date();
      }
    }

    const now = new Date();
    archive.status = "done";
    archive.statusLabel = `Group ZIP ready (${zipSizeBytes} bytes)`;
    archive.progress = 100;
    archive.zipPath = zipPath;
    archive.fileSizeBytes = zipSizeBytes;
    archive.completedAt = now;
    archive.error = null;
    archive.bundleSourceIds = null;
    group.conversionIds = [archiveId];
    group.updatedAt = now;
    return { group: structuredClone(group), archive: structuredClone(archive) };
  }),
  failArchive: (archiveId: number, message: string) =>
    historyGroupState.mutate((_groups, conversions) => {
      const archive = conversions.find((conversion) => conversion.id === archiveId);
      if (!archive || archive.status !== "zipping") return undefined;
      const now = new Date();
      archive.status = "error";
      archive.statusLabel = "Group ZIP failed; original files were kept";
      archive.progress = null;
      archive.error = message.slice(0, 500);
      archive.completedAt = now;
      archive.bundleSourceIds = null;
      return structuredClone(archive);
    }),
  reportArchiveCleanupIssue: (archiveId: number) =>
    historyGroupState.mutate((_groups, conversions) => {
      const archive = conversions.find((conversion) => conversion.id === archiveId);
      if (!archive || archive.status !== "done") return;
      archive.statusLabel = "Group ZIP ready; some original files remain in temporary storage";
      archive.error = "The ZIP is valid, but temporary source cleanup could not be completed.";
    }),
  getLockedSourceIds: async (ids: number[]): Promise<number[]> => {
    const state = await historyGroupState.snapshot();
    const locked = lockedSourceIds(state.conversions);
    return [...new Set(ids)].filter((id) => locked.has(id));
  },
  hasActiveArchives: async (): Promise<boolean> => {
    const state = await historyGroupState.snapshot();
    return activeArchiveJobs(state.conversions).length > 0;
  },
};
