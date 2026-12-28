# Settings Page Cleanup — Design

## Intent
Reorganize the Settings page into four focused tabs, remove dead/unwired controls, and shorten verbose explanatory copy so active settings are easier to find and understand.

## Goals
- Every visible control maps to a real persisted setting used at runtime.
- No duplicated tab content definitions or unnecessary all-at-once mounting.
- Four clear tabs: General, Network, Conversion, Archive & System.
- Short one-line helper copy; remove the long summary table.
- Preserve existing setting keys and API compatibility.

## Non-goals
- Adding a separate Archive concurrency setting (future step).
- Changing download/conversion runtime behavior beyond removing dead UI state.
- Redesigning Archive, Cookies, Security, Updates, or Monitoring internals.

## Approach Chosen
- **General**: Google Shell Mode, Playlist download mode, Parallel tracks, and compact machine recommendation card.
- **Network**: YouTube fragment concurrency, Other sites connections, YouTube aria2c toggle/splits, YouTube proxy.
- **Conversion**: FFmpeg compression level, concurrent conversions, Low-CPU mode, TTS mode/voice.
- **Archive & System**: Archive account/backup, Cookies, Security, with Updates and Monitoring in collapsed sections.
- Remove dead `downloadServer` local state, `YouTube mode` static row, unused performance presets code, and duplicate `TabsContent` values.
- Replace `SettingsSummaryPanel`'s 17-row table with a compact summary using existing grouped data; keep machine info and Apply recommended.
- Treat `otherFragmentConcurrency` as hidden legacy: stop writing it from recommendations and make non-YouTube fragment concurrency derive from `otherHttpConnections` in backend tuning, while keeping stored key readable for compatibility.
- Update existing settings UI / recommendation tests to match the new limits and structure.

## Risks
- Removing `otherFragmentConcurrency` from recommendations could change behavior for users with custom saved values; backend fallback should use `otherHttpConnections` so single visible control governs non-YouTube tuning.
- Existing tests assert source patterns; update them alongside the component structure.
