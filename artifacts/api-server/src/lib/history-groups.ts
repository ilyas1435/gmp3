import { randomUUID } from "node:crypto";
import type { ConversionGroup, ConversionGroupInput, ConversionGroupUpdate } from "@workspace/api-zod";
import { historyGroupState } from "./state-store";

export class HistoryGroupError extends Error {
  constructor(message: string, public readonly status: 400 | 404 = 400) { super(message); }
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
  remove: (id: string) => historyGroupState.mutate((groups) => {
    const index = groups.findIndex((group) => group.id === id);
    if (index < 0) throw new HistoryGroupError("Group not found.", 404);
    const [group] = groups.splice(index, 1);
    // This operation intentionally touches no conversions, audio files or ZIPs.
    return { ungrouped: group.conversionIds.length };
  }),
};
