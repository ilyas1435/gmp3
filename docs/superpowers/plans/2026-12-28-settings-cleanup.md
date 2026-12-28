# Settings Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Reorganize Settings into four focused tabs, remove dead controls/copy, and make every visible control map to a real runtime setting.

**Architecture:** Keep existing panels where useful, split network settings into a dedicated `NetworkSettingsPanel`, slim `PerformanceSettingsPanel` down to conversion/TTS, slim `AdvancedSettingsPanel` to playlist/storage, compact `SettingsSummaryPanel` into recommendation card + concise grouped values, and restructure `pages/settings.tsx` to unique tab values with Archive/System collapsibles.

**Tech Stack:** React, TypeScript, Vite, Radix Tabs, Node tests.

**Spec:** `docs/superpowers/specs/2026-12-28-settings-cleanup-design.md`

## Global Constraints
- Four tabs: General, Network, Conversion, Archive & System.
- Preserve existing setting API keys; no destructive migration.
- No new Archive concurrency setting in this change.
- Must pass `pnpm typecheck`, `pnpm build`, and settings UI tests.
- Bump `VERSION` + root `package.json` before build, deploy with `pm2 restart gmp3` only, verify live badge.

## Review Focus
- Saving Network settings must still persist YouTube fragments, other HTTP connections, aria2c, and proxy.
- Saving Conversion settings must not touch Network fields or stale TTS values.
- Updates/Monitoring remain reachable in Archive & System.
- Recommended settings must not send the hidden `otherFragmentConcurrency` key.
- Existing saved `otherFragmentConcurrency` values must not break settings loading.

---

### Task 1: Settings tab structure and compact panels

**Files:**
- Modify: `artifacts/yt-mp3/src/lib/settings-ui-state.ts`
- Modify: `artifacts/yt-mp3/src/pages/settings.tsx`
- Create: `artifacts/yt-mp3/src/components/NetworkSettingsPanel.tsx`
- Modify: `artifacts/yt-mp3/src/components/AdvancedSettingsPanel.tsx`
- Modify: `artifacts/yt-mp3/src/components/PerformanceSettingsPanel.tsx`
- Modify: `artifacts/yt-mp3/src/components/SettingsSummaryPanel.tsx`
- Test: `artifacts/yt-mp3/tests/settings-ui.test.mjs`

- [ ] Update tab state to `general`, `network`, `conversion`, `archive-system`.
- [ ] Build `NetworkSettingsPanel` with YouTube fragments, other HTTP connections, aria2c YouTube enabled/splits, YouTube proxy enabled/URL; shorten helper text to one line per control.
- [ ] Remove connection form + network state from `settings.tsx`; keep Google Shell toggle in General alongside `AdvancedSettingsPanel` and compact `SettingsSummaryPanel`.
- [ ] Remove static YouTube mode row and `downloadServer` state from `AdvancedSettingsPanel`.
- [ ] Remove aria2c/proxy sections and dead preset code from `PerformanceSettingsPanel`.
- [ ] Replace summary table with compact grouped values + machine/recommendation card; stop writing `otherFragmentConcurrency`.
- [ ] Remove duplicate TabsContent values and collapse Updates/Monitoring inside Archive & System with `<details>`.
- [ ] Update settings tests to cover new tabs/taxonomy and run `pnpm --filter @workspace/yt-mp3 run test:settings-ui`.

### Task 2: Backend unify non-YouTube fragment tuning

**Files:**
- Modify: `artifacts/api-server/src/lib/download-settings.ts`
- Modify: `artifacts/yt-mp3/src/lib/settings-recommendation.ts`
- Test: `artifacts/yt-mp3/tests/settings-recommendation.test.mjs`

- [ ] Make `getSiteDownloadTuning(false, settings)` use `settings.otherHttpConnections`.
- [ ] Stop including `otherFragmentConcurrency` in recommended values; update recommendation notes/tests accordingly.
- [ ] Keep acceptance/reading of legacy `otherFragmentConcurrency` for compatibility.
- [ ] Run typecheck and tests.

### Task 3: Release & deploy
- [ ] Bump VERSION/package to next patch before build.
- [ ] Run `pnpm typecheck`, settings UI tests, `pnpm build`.
- [ ] Verify live badge shows new version after `pm2 restart gmp3 --update-env`; `pm2 save`.
- [ ] Commit and push `main`, including spec and plan docs.
