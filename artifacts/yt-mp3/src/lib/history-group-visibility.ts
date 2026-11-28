export interface VisibleHistoryGroup {
  id: string;
  memberIds: number[];
}

export function getVisibleHistoryIds(
  ungroupedIds: number[],
  groups: VisibleHistoryGroup[],
  sectionExpanded: boolean,
  expandedGroupIds: Set<string>,
): Set<number> {
  const visibleIds = new Set(ungroupedIds);
  if (!sectionExpanded) return visibleIds;

  for (const group of groups) {
    if (expandedGroupIds.has(group.id)) {
      group.memberIds.forEach(id => visibleIds.add(id));
    }
  }
  return visibleIds;
}

export function removeHiddenGroupSelections(
  selectedIds: Set<number>,
  groups: VisibleHistoryGroup[],
  hiddenGroupIds: string[],
): Set<number> {
  const hiddenIds = new Set(
    groups
      .filter(group => hiddenGroupIds.includes(group.id))
      .flatMap(group => group.memberIds),
  );
  return new Set([...selectedIds].filter(id => !hiddenIds.has(id)));
}

export function toggleGroupSelection(selectedIds: Set<number>, memberIds: number[]): Set<number> {
  const allSelected = memberIds.length > 0 && memberIds.every((id) => selectedIds.has(id));
  const next = new Set(selectedIds);
  for (const id of memberIds) {
    if (allSelected) next.delete(id);
    else next.add(id);
  }
  return next;
}

export function updateExpandedGroupIds(
  current: Set<string>,
  groupIds: string[],
  expanded: boolean,
): Set<string> {
  const targetIds = new Set(groupIds);
  const next = new Set([...current].filter(id => !targetIds.has(id)));
  if (expanded) groupIds.forEach(id => next.add(id));
  return next;
}
