import assert from "node:assert/strict";
import test from "node:test";
import {
  getVisibleHistoryIds,
  removeHiddenGroupSelections,
  toggleGroupSelection,
  updateExpandedGroupIds,
} from "../src/lib/history-group-visibility.ts";

const groups = [
  { id: "red", memberIds: [10, 11] },
  { id: "blue", memberIds: [20] },
  { id: "green", memberIds: [30, 31] },
];

test("the outer groups section hides all grouped cards while ungrouped history stays visible", () => {
  assert.deepEqual(
    [...getVisibleHistoryIds([1, 2], groups, false, new Set(["red", "blue"]))].sort(),
    [1, 2],
  );
});

test("opening one group shows only its members and leaves other groups collapsed", () => {
  assert.deepEqual(
    [...getVisibleHistoryIds([1], groups, true, new Set(["blue"]))].sort(),
    [1, 20],
  );
});

test("collapsing one group clears only its hidden members from selection", () => {
  const selected = new Set([1, 10, 11, 20, 30]);
  const next = removeHiddenGroupSelections(selected, groups, ["red"]);
  assert.deepEqual([...next].sort((a, b) => a - b), [1, 20, 30]);
});

test("collapse all clears grouped selections but preserves ungrouped selections", () => {
  const selected = new Set([1, 10, 20, 31]);
  const expanded = new Set(["red", "blue", "green"]);
  const nextSelected = removeHiddenGroupSelections(selected, groups, [...expanded]);
  const nextExpanded = updateExpandedGroupIds(expanded, groups.map(group => group.id), false);
  assert.deepEqual([...nextSelected], [1]);
  assert.deepEqual([...nextExpanded], []);
});

test("expand all opens every available group without changing selected ids", () => {
  const selected = new Set([1]);
  const expanded = updateExpandedGroupIds(new Set(["red"]), ["red", "blue", "green"], true);
  assert.deepEqual([...expanded].sort(), ["blue", "green", "red"]);
  assert.deepEqual([...getVisibleHistoryIds([1], groups, true, expanded)].sort(), [1, 10, 11, 20, 30, 31]);
  assert.deepEqual([...selected], [1]);
});

test("closing and reopening the outer section preserves individual expansion but not hidden selections", () => {
  const expanded = new Set(["red", "green"]);
  const selected = new Set([1, 10, 31]);
  const afterClose = removeHiddenGroupSelections(selected, groups, ["red", "green"]);
  assert.deepEqual([...afterClose], [1]);
  assert.deepEqual([...getVisibleHistoryIds([1], groups, false, expanded)], [1]);
  assert.deepEqual([...getVisibleHistoryIds([1], groups, true, expanded)].sort(), [1, 10, 11, 30, 31]);
});

test("bulk expansion updates only the supplied group ids", () => {
  const current = new Set(["red", "removed"]);
  assert.deepEqual(
    [...updateExpandedGroupIds(current, ["red", "blue"], false)].sort(),
    ["removed"],
  );
});

test("selecting a group preserves selections outside it and toggles only its members", () => {
  const selected = new Set([9, 20]);
  const selectedWithGroup = toggleGroupSelection(selected, [10, 11]);
  assert.deepEqual([...selectedWithGroup].sort((a, b) => a - b), [9, 10, 11, 20]);
  const deselectedGroup = toggleGroupSelection(selectedWithGroup, [10, 11]);
  assert.deepEqual([...deselectedGroup].sort((a, b) => a - b), [9, 20]);
});

test("a partially selected group is completed without removing unrelated selections", () => {
  const selected = toggleGroupSelection(new Set([9, 10]), [10, 11, 12]);
  assert.deepEqual([...selected].sort((a, b) => a - b), [9, 10, 11, 12]);
});
