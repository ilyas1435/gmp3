import assert from "node:assert/strict";
import test from "node:test";
import {
  getConnectionSaveStatus,
  getSettingsLoadStatus,
  SETTINGS_TABS,
} from "../src/lib/settings-ui-state.ts";

test("settings tabs expose distinct connection, Archive.org and cookies destinations", () => {
  assert.deepEqual(SETTINGS_TABS.map(({ value, label }) => [value, label]), [
    ["connection", "Connection"],
    ["archive", "Archive.org"],
    ["cookies", "Cookies"],
  ]);
  assert.equal(new Set(SETTINGS_TABS.map(({ testId }) => testId)).size, 3);
});

test("settings query displays loading, error and ready states", () => {
  assert.equal(getSettingsLoadStatus({ isLoading: true, isError: false, hasData: false }), "loading");
  assert.equal(getSettingsLoadStatus({ isLoading: false, isError: true, hasData: false }), "error");
  assert.equal(getSettingsLoadStatus({ isLoading: false, isError: false, hasData: true }), "ready");
  assert.equal(getSettingsLoadStatus({ isLoading: false, isError: true, hasData: true }), "ready");
});

test("connection save status reports saving, success, failure and invalid values", () => {
  assert.equal(getConnectionSaveStatus({
    isSaving: true, hasError: false, errorMessage: "", isSaved: false, isValid: true,
  }).state, "saving");
  assert.equal(getConnectionSaveStatus({
    isSaving: false, hasError: false, errorMessage: "", isSaved: true, isValid: true,
  }).state, "saved");
  assert.deepEqual(getConnectionSaveStatus({
    isSaving: false, hasError: true, errorMessage: "Could not save", isSaved: false, isValid: true,
  }), { state: "error", message: "Could not save" });
  assert.equal(getConnectionSaveStatus({
    isSaving: false, hasError: false, errorMessage: "", isSaved: false, isValid: false,
  }).state, "invalid");
});
