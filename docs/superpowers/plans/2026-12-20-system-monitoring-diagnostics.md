# System Monitoring & Diagnostics Tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a System Monitoring & Diagnostics tab inside the Settings menu with real-time network/download speeds, process activity, system resources, an enable/disable toggle, and a copy-logs button.

**Architecture:** Approach B — granular backend endpoints (`/api/monitoring/system`, `/api/monitoring/processes`, `/api/monitoring/overview`) with adaptive frontend polling (1s active / 10s idle / off when disabled). Backend scans `/proc` for yt-dlp/ffmpeg/aria2c PIDs and maps them to active conversion titles via the `activeJobs` map and state store.

**Tech Stack:** Express/Node.js backend, React/Vite frontend, existing JSON state store (`state-store.ts`), `node:os` for system stats, `lucide-react` icons, TanStack React Query patterns.

**Spec:** `docs/superpowers/plans/2026-12-20-system-monitoring-diagnostics.md` (this document). Also see approved design discussed in conversation.

## Global Constraints
- Monitoring must consume zero CPU when disabled: no timers, no `/proc` scanning, no polling.
- Polling interval adaptive: 1s when jobs active, 10s when idle, off when disabled.
- Reuse existing state store — no new database.
- Follow existing patterns: Express route + React lazy-loaded panel + `fetch` API.
- `monitoringEnabled` is a boolean setting persisted via `upsertSettings` / `PUT /api/settings`.
- Process list must show which conversion title each yt-dlp/ffmpeg/aria2c PID belongs to (or group under active job).
- Recent errors list must include a "Copy Logs" button.
- Node version: `^20.19.0 || >=22.12.0`. pnpm 10.26.1.

## Review Focus
1. **`monitoringEnabled` off** — polling timers must be cleared and never scheduled; backend endpoints return empty/403 when disabled.
2. **No active jobs** — process list is empty, downloads section shows "No active downloads", overview returns zeros.
3. **`/proc` scan failure** (permissions, missing `/proc`) — backend returns empty process list, does not crash.
4. **Conversion title mapping** — a yt-dlp/ffmpeg/aria2c PID must be traceable to an active conversion's `title` or grouped under its job ID.
5. **Copy Logs** — button must copy the formatted recent-errors text to clipboard; no-op when clipboard API unavailable.
6. **Type consistency** — frontend TS types must match backend JSON response shapes exactly.
7. **Tab registration** — new `"monitoring"` tab must appear in `SETTINGS_TABS`, `SETTINGS_TAB_ICONS`, and `pages/settings.tsx` Tabs.

---

## File Map

**Create:**
- `artifacts/api-server/src/routes/monitoring.ts` — Express router with `/system`, `/processes`, `/overview` endpoints; `/proc` scanning; `monitoringEnabled` guard.
- `artifacts/yt-mp3/src/components/MonitoringPanel.tsx` — React panel: toggle, 3 sub-sections, polling hook, copy-logs button.
- `docs/superpowers/plans/2026-12-20-system-monitoring-diagnostics.md` — this plan.

**Modify:**
- `artifacts/api-server/src/routes/index.ts` — register monitoring router.
- `artifacts/api-server/src/routes/settings.ts` — add `"monitoringEnabled"` to `ALLOWED_KEYS`.
- `artifacts/api-server/src/lib/state-store.ts` — expose `activeJobs` map or add helper to get active conversions with titles for PID mapping. (Actually `activeJobs` lives in conversions.ts; need to export or re-derive.)
- `artifacts/api-server/src/routes/conversions.ts` — export `activeJobs` map and/or add helper to get conversion title by jobId for process mapping.
- `artifacts/yt-mp3/src/lib/settings-ui-state.ts` — add `"monitoring"` entry to `SETTINGS_TABS`.
- `artifacts/yt-mp3/src/pages/settings.tsx` — lazy import `MonitoringPanel`, add icon to `SETTINGS_TAB_ICONS`, add `TabsContent` for monitoring tab.

---

## Task 1: Backend — `activeJobs` export + conversion title lookup

**Files:**
- Modify: `artifacts/api-server/src/routes/conversions.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: exported `activeJobs` map (`Map<number, ActiveJob>`) and exported function `getActiveJobTitle(jobId: number): string | null` that reads the state store for the conversion title by job ID.

- [ ] **Step 1: Export `activeJobs` and add `getActiveJobTitle` helper in conversions.ts**
  - Add `export { activeJobs }` (or make `activeJobs` exported) and export `getActiveJobTitle(jobId)` that queries `db.select().from(conversionsTable)` / reads state for conversion with `id === jobId`, returns `title`.

- [ ] **Step 2: Typecheck backend**
  Run: `cd /home/ubuntu/gmp3 && pnpm --filter @workspace/api-server run typecheck` (or `tsc --build` as configured)
  Expected: PASS

- [ ] **Step 3: Commit**
  ```bash
  git add artifacts/api-server/src/routes/conversions.ts
  git commit -m "export activeJobs map and add getActiveJobTitle helper for monitoring"
  ```

---

## Task 2: Backend — monitoring route (`routes/monitoring.ts`)

**Files:**
- Create: `artifacts/api-server/src/routes/monitoring.ts`

**Interfaces:**
- Consumes: `activeJobs` (from conversions.ts), `getActiveJobTitle`, `db`/`conversionsTable` (state store), `getDiskSpaceMetrics` (from `disk-space.ts`), `cpu`/`totalmem`/`freemem`/`platform`/`arch` (from `node:os`).
- Produces: Express router with three GET endpoints:
  - `GET /api/monitoring/system` → `{ cpuCount, cpuModel, totalMemoryMB, freememMB, platform, arch, node }`
  - `GET /api/monitoring/processes` → `{ processes: [{ pid, name, cpuPercent, memoryMB, cmdline, conversionTitle, jobId }] }` — scans `/proc` for yt-dlp/ffmpeg/aria2c; maps PID→jobId→title via `activeJobs` + `getActiveJobTitle`; returns empty array when `monitoringEnabled` is false.
  - `GET /api/monitoring/overview` → `{ system, processes, downloads: [{ id, title, status, progress, speed, fileSizeBytes }], archiveJobs: [...], diskSpace: {...}, recentErrors: [{ id, title, error, updatedAt }] }`

- [ ] **Step 1: Write the failing test for monitoring route**
  Test: `GET /api/monitoring/overview` returns `system`, `processes`, `downloads`, `recentErrors` keys; `GET /api/monitoring/processes` returns array; each process has `pid`, `name`, `conversionTitle`.
  Run: `pnpm --filter @workspace/api-server run test:monitoring` (create test file `artifacts/api-server/tests/monitoring.test.mjs`)
  Expected: FAIL (route not implemented)

- [ ] **Step 2: Implement `routes/monitoring.ts`**
  - Read `monitoringEnabled` from settings; guard all endpoints.
  - `/system` uses `node:os`.
  - `/processes` scans `/proc/[0-9]*`, reads `/proc/[pid]/stat`, `/proc/[pid]/status`, `/proc/[pid]/cmdline`; matches yt-dlp/ffmpeg/aria2c; computes CPU% from stat + uptime; RSS from status VmRSS.
  - PID→jobId mapping: scan `activeJobs` entries' `procs` for matching spawned process PIDs; fallback: match cmdline against active conversion URLs/titles.
  - `/overview` aggregates conversions (status in pending/downloading/converting/zipping), archive upload jobs, disk space, recent errors (last 20 conversions with status `error`).

- [ ] **Step 3: Run monitoring tests**
  Run: `pnpm --filter @workspace/api-server run test:monitoring`
  Expected: PASS

- [ ] **Step 4: Typecheck backend**
  Run: `pnpm --filter @workspace/api-server run typecheck`
  Expected: PASS

- [ ] **Step 5: Commit**
  ```bash
  git add artifacts/api-server/src/routes/monitoring.ts artifacts/api-server/tests/monitoring.test.mjs
  git commit -m "add monitoring API routes for system/processes/overview"
  ```

---

## Task 3: Backend — register monitoring route + `monitoringEnabled` setting

**Files:**
- Modify: `artifacts/api-server/src/routes/index.ts`
- Modify: `artifacts/api-server/src/routes/settings.ts`

**Interfaces:**
- Consumes: monitoring router from `./monitoring`.
- Produces: monitoring router mounted in `routes/index.ts`; `"monitoringEnabled"` added to `ALLOWED_KEYS` in `settings.ts`.

- [ ] **Step 1: Register monitoring router in routes/index.ts**
  Add `import monitoringRouter from "./monitoring";` and `router.use(monitoringRouter);`

- [ ] **Step 2: Add `monitoringEnabled` to ALLOWED_KEYS in settings.ts**
  Add `"monitoringEnabled"` to the `ALLOWED_KEYS` set.

- [ ] **Step 3: Typecheck + run existing settings tests**
  Run: `pnpm --filter @workspace/api-server run typecheck` and `pnpm --filter @workspace/api-server run test:settings`
  Expected: PASS

- [ ] **Step 4: Commit**
  ```bash
  git add artifacts/api-server/src/routes/index.ts artifacts/api-server/src/routes/settings.ts
  git commit -m "register monitoring route and add monitoringEnabled setting key"
  ```

---

## Task 4: Frontend — `SETTINGS_TABS` + icon registration

**Files:**
- Modify: `artifacts/yt-mp3/src/lib/settings-ui-state.ts`
- Modify: `artifacts/yt-mp3/src/pages/settings.tsx`

**Interfaces:**
- Consumes: nothing new.
- Produces: `"monitoring"` entry added to `SETTINGS_TABS` (value `"monitoring"`, label `"Monitoring"`, mobileLabel `"Monitor"`, testId `"tab-settings-monitoring"`); `Activity` icon added to `SETTINGS_TAB_ICONS` in settings.tsx.

- [ ] **Step 1: Add monitoring tab to SETTINGS_TABS**
  Add `{ value: "monitoring", label: "Monitoring", mobileLabel: "Monitor", testId: "tab-settings-monitoring" }` to the array.

- [ ] **Step 2: Add Activity icon to SETTINGS_TAB_ICONS in settings.tsx**
  Import `Activity` from lucide-react; add `monitoring: Activity` to `SETTINGS_TAB_ICONS`.

- [ ] **Step 3: Typecheck frontend**
  Run: `cd /home/ubuntu/gmp3 && pnpm --filter @workspace/yt-mp3 run typecheck` (or `tsc --build`)
  Expected: PASS

- [ ] **Step 4: Commit**
  ```bash
  git add artifacts/yt-mp3/src/lib/settings-ui-state.ts artifacts/yt-mp3/src/pages/settings.tsx
  git commit -m "register monitoring settings tab and icon"
  ```

---

## Task 5: Frontend — `MonitoringPanel` component

**Files:**
- Create: `artifacts/yt-mp3/src/components/MonitoringPanel.tsx`

**Interfaces:**
- Consumes: `useSettings()` / `useSaveSettings()` hooks (from `use-conversions.ts`), `fetch` for `/api/monitoring/*`.
- Produces: React component with:
  - Enable/Disable toggle at top (writes `monitoringEnabled` setting).
  - Three sub-sections: Network & Downloads, Process Activity, System Resources.
  - Adaptive polling of `GET /api/monitoring/overview` (1s active / 10s idle / off when disabled).
  - Recent errors list with "Copy Logs" button.
  - Each process row shows `conversionTitle` or job grouping.

- [ ] **Step 1: Write the failing test for MonitoringPanel**
  Test: render with `monitoringEnabled=false` → no polling (no fetch calls); render with `monitoringEnabled=true` and mock overview data → shows process rows with conversion titles, system stats, error log; clicking "Copy Logs" calls clipboard API.
  Run: `pnpm --filter @workspace/yt-mp3 run test:monitoring-ui` (create `artifacts/yt-mp3/tests/monitoring-panel.test.tsx` or similar)
  Expected: FAIL (component not implemented)

- [ ] **Step 2: Implement `MonitoringPanel.tsx`**
  - Toggle reads `monitoringEnabled` from settings, writes via `useSaveSettings()`.
  - Polling hook: `setInterval` cleared when disabled or unmounted; interval 1s if any download status active, else 10s.
  - `Network & Downloads`: table of active conversions with speed, progress, status.
  - `Process Activity`: table of processes with PID, name, CPU%, RAM, cmdline, conversion title/job.
  - `System Resources`: CPU count/model, total/free RAM, platform.
  - Recent errors: list of last 20 failed conversions; "Copy Logs" button uses `navigator.clipboard.writeText`.

- [ ] **Step 3: Run monitoring UI tests**
  Run: `pnpm --filter @workspace/yt-mp3 run test:monitoring-ui`
  Expected: PASS

- [ ] **Step 4: Typecheck frontend**
  Run: `pnpm --filter @workspace/yt-mp3 run typecheck`
  Expected: PASS

- [ ] **Step 5: Commit**
  ```bash
  git add artifacts/yt-mp3/src/components/MonitoringPanel.tsx artifacts/yt-mp3/tests/monitoring-panel.test.tsx
  git commit -m "add MonitoringPanel component with toggle, polling, copy logs"
  ```

---

## Task 6: Wire MonitoringPanel into settings page

**Files:**
- Modify: `artifacts/yt-mp3/src/pages/settings.tsx`

**Interfaces:**
- Consumes: `MonitoringPanel` lazy component.
- Produces: lazy import of `MonitoringPanel`, new `TabsContent value="monitoring"` block added to the `Tabs` component.

- [ ] **Step 1: Add lazy import and TabsContent for monitoring**
  Add `const MonitoringPanel = lazy(() => import("@/components/MonitoringPanel"));` and a `<TabsContent forceMount value="monitoring">...</TabsContent>` block rendering the panel.

- [ ] **Step 2: Run settings UI tests + typecheck**
  Run: `pnpm --filter @workspace/yt-mp3 run typecheck` and `pnpm --filter @workspace/yt-mp3 run test:settings-ui` (if exists)
  Expected: PASS

- [ ] **Step 3: Commit**
  ```bash
  git add artifacts/yt-mp3/src/pages/settings.tsx
  git commit -m "wire MonitoringPanel into settings page tabs"
  ```

---

## Task 7: Full build, typecheck, all tests, version bump, commit, push

**Files:**
- Modify: `VERSION`, `package.json` (bump `1.0.74` → `1.0.75`)
- Test: all existing test suites + new monitoring tests

**Interfaces:**
- Consumes: all previous tasks' deliverables.
- Produces: clean build, all tests pass, version bumped, committed, pushed to `origin main`.

- [ ] **Step 1: Full typecheck**
  Run: `pnpm typecheck`
  Expected: PASS

- [ ] **Step 2: Full test run**
  Run: `pnpm --filter @workspace/api-server run test:monitoring`, `pnpm --filter @workspace/api-server run test:download-recovery`, `pnpm --filter @workspace/api-server run test:archive-download`, `pnpm --filter @workspace/api-server run test:playlist-retry`, `pnpm --filter @workspace/yt-mp3 run test:monitoring-ui`, `pnpm --filter @workspace/yt-mp3 run test:settings-ui`
  Expected: all PASS

- [ ] **Step 3: Build**
  Run: `pnpm build`
  Expected: PASS (dist/public + dist/index.mjs built)

- [ ] **Step 4: Bump version to 1.0.75**
  Edit `VERSION` and `package.json` version to `1.0.75`.

- [ ] **Step 5: Commit + push**
  ```bash
  git add VERSION package.json
  git commit -m "chore: bump version to 1.0.75"
  git push origin main
  ```
  Expected: push ok

---

## Self-Review

**Spec coverage check:**
- Network & Downloads: real-time speeds per active process → Task 2 (`/overview` downloads), Task 5 (Network & Downloads section) ✓
- Process Activity: live view of each process including parallel → Task 2 (`/processes`), Task 5 (Process Activity section) ✓
- System Resources: live CPU/RAM per process → Task 2 (`/system`), Task 5 (System Resources section) ✓
- Enable/Disable toggle → Task 2 (guard endpoints), Task 5 (toggle UI), Task 5 (polling stops) ✓
- Process → conversion title mapping → Task 1 (`getActiveJobTitle`), Task 2 (PID→job→title mapping) ✓
- Copy Error Logs button → Task 5 ("Copy Logs" button) ✓
- Disk Space & Temp Files → Task 2 (`/overview` diskSpace) ✓
- Queue & Error Logs → Task 2 (`recentErrors`), Task 5 (error log list) ✓
- Child Processes (yt-dlp/ffmpeg/aria2c) → Task 2 (`/processes` scans for these names) ✓

**Step scan:** Every step produces exactly one checkable thing; no step is a transcript. ✓

**Type consistency:** Backend response shapes (`processes[].conversionTitle`, `downloads[].speed`, etc.) are defined in Task 2 and consumed in Task 5. Frontend types must match. ✓

**Proportion:** Plan is ~200 lines for a feature spanning ~7 files; appropriate. ✓

**Plan complete.** Please review the plan. Since you've already approved the design and asked me to proceed, I'll proceed with execution using the native approach (I implement every task myself in this session). Shall I start with Task 1?