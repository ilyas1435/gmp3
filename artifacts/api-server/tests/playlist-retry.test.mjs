import assert from "node:assert/strict";
import test from "node:test";

import {
  playlistTrackFilename,
  reconcilePlaylistRetryState,
} from "../src/lib/playlist-retry.ts";

test("playlist retry filename keeps operation ID and the zero-padded playlist position", () => {
  assert.equal(playlistTrackFilename(115, 0, "Track_Name"), "115_001_Track_Name.mp3");
  assert.equal(playlistTrackFilename(115, 114, "Track_Name"), "115_115_Track_Name.mp3");
});

test("a successful item retry removes only that item from the failure count", () => {
  const parent = {
    completedItems: [0, 2],
    failedItems: [
      { index: 1, url: "https://example.com/1", title: "One", error: "network" },
      { index: 4, url: "https://example.com/4", title: "Four", error: "timeout" },
    ],
  };

  const result = reconcilePlaylistRetryState(parent, { status: "done", retryOfItemIndex: 4 });
  assert.deepEqual(result?.completedItems, [0, 2, 4]);
  assert.deepEqual(result?.failedItems.map((item) => item.index), [1]);
});

test("retry reconciliation ignores unfinished retries and is idempotent", () => {
  const parent = {
    completedItems: [0],
    failedItems: [{ index: 4, url: "https://example.com/4", title: "Four", error: "timeout" }],
  };

  assert.equal(
    reconcilePlaylistRetryState(parent, { status: "running", retryOfItemIndex: 4 }),
    null,
  );
  const completed = reconcilePlaylistRetryState(parent, { status: "done", retryOfItemIndex: 4 });
  assert.ok(completed);
  assert.deepEqual(completed.failedItems, []);
  assert.deepEqual(
    reconcilePlaylistRetryState(
      { completedItems: completed.completedItems, failedItems: completed.failedItems },
      { status: "done", retryOfItemIndex: 4 },
    ),
    null,
  );
});
