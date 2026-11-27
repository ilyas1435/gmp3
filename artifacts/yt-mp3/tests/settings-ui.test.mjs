import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import {
  getConnectionSaveStatus,
  getSettingsLoadStatus,
  SETTINGS_TABS,
} from "../src/lib/settings-ui-state.ts";

const settingsSource = await readFile(new URL("../src/pages/settings.tsx", import.meta.url), "utf8");
const updatePanelSource = await readFile(new URL("../src/components/UpdatePanel.tsx", import.meta.url), "utf8");

test("settings tabs expose connection, Archive.org, cookies and updates destinations", () => {
  assert.deepEqual(SETTINGS_TABS.map(({ value, label, mobileLabel }) => [value, label, mobileLabel]), [
    ["connection", "Connection", "Connect"],
    ["archive", "Archive.org", "Archive"],
    ["cookies", "Cookies", "Cookies"],
    ["updates", "Updates", "Updates"],
  ]);
  assert.equal(new Set(SETTINGS_TABS.map(({ testId }) => testId)).size, 4);
});

test("the updates panel is contained in its own compact settings tab", () => {
  assert.match(settingsSource, /grid-cols-4/);
  assert.match(settingsSource, /aria-label=\{tab\.label\}[\s\S]*tab\.mobileLabel/);
  assert.match(settingsSource, /<TabsContent[\s\S]*?value="updates"[\s\S]*?data-testid="panel-settings-updates"\s*>[\s\S]*?<UpdatePanel \/>[\s\S]*?<\/TabsContent>/);
  assert.doesNotMatch(settingsSource, /<\/Tabs>\s*<div[^>]*>\s*<UpdatePanel \/>/);
});

test("manual version checks, errors and command copying remain available", () => {
  assert.match(updatePanelSource, /enabled: false/);
  assert.match(updatePanelSource, /data-testid="button-check-updates"/);
  assert.match(updatePanelSource, /updateQuery\.isFetching/);
  assert.match(updatePanelSource, /updateQuery\.isError/);
  assert.match(updatePanelSource, /navigator\.clipboard\.writeText/);
  assert.match(updatePanelSource, /data-testid=\{`button-\$\{testId\}-command`\}/);
  assert.match(updatePanelSource, /updateCommands\.app/);
  assert.match(updatePanelSource, /updateCommands\.ytDlp/);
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
