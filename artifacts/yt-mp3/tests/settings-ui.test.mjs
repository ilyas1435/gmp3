import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import {
  getConnectionSaveStatus,
  getSettingsLoadStatus,
  SETTINGS_TABS,
} from "../src/lib/settings-ui-state.ts";

const settingsSource = await readFile(new URL("../src/pages/settings.tsx", import.meta.url), "utf8");
const advancedSettingsSource = await readFile(new URL("../src/components/AdvancedSettingsPanel.tsx", import.meta.url), "utf8");
const performanceSettingsSource = await readFile(new URL("../src/components/PerformanceSettingsPanel.tsx", import.meta.url), "utf8");
const networkSettingsSource = await readFile(new URL("../src/components/NetworkSettingsPanel.tsx", import.meta.url), "utf8");
const updatePanelSource = await readFile(new URL("../src/components/UpdatePanel.tsx", import.meta.url), "utf8");
const profilePickerSource = await readFile(new URL("../src/components/AudioProfilePicker.tsx", import.meta.url), "utf8");
const profileActionsSource = await readFile(new URL("../src/components/AudioProfileActions.tsx", import.meta.url), "utf8");
const archiveAccountSource = await readFile(new URL("../src/components/ArchiveAccountLinkSettings.tsx", import.meta.url), "utf8");
const conversionCardSource = await readFile(new URL("../src/components/ConversionCard.tsx", import.meta.url), "utf8");
const conversionStatsSource = await readFile(new URL("../src/components/ConversionStatsDialog.tsx", import.meta.url), "utf8");
const dialogSource = await readFile(new URL("../src/components/ui/dialog.tsx", import.meta.url), "utf8");
const conversionsHookSource = await readFile(new URL("../src/hooks/use-conversions.ts", import.meta.url), "utf8");
const archiveDialogSource = await readFile(new URL("../src/components/ArchivePlaylistUploadDialog.tsx", import.meta.url), "utf8");
const archiveResultsSource = await readFile(new URL("../src/components/ArchiveUploadResults.tsx", import.meta.url), "utf8");
const cookiesManagerSource = await readFile(new URL("../src/components/CookiesManager.tsx", import.meta.url), "utf8");
const homeSource = await readFile(new URL("../src/pages/home.tsx", import.meta.url), "utf8");
const summaryPanelSource = await readFile(new URL("../src/components/SettingsSummaryPanel.tsx", import.meta.url), "utf8");
const generalPreferencesSource = await readFile(new URL("../src/components/GeneralPreferencesPanel.tsx", import.meta.url), "utf8");

test("conversion titles truncate on the left and remain right-aligned", () => {
  assert.match(conversionCardSource, /<h3 dir="rtl" className=\{`[^`]*min-w-0 flex-1 text-right[^`]*truncate`\}/);
});

test("active progress updates are restrained and runtime writes cannot reload the page", async () => {
  const viteSource = await readFile(new URL("../vite.config.ts", import.meta.url), "utf8");
  assert.match(viteSource, /hmr:\s*false/);
  assert.match(viteSource, /watch:\s*null/);
  assert.match(conversionsHookSource, /return hasActive \? pollingMs : false/);
  assert.match(conversionsHookSource, /refetchIntervalInBackground:\s*false/);
  assert.match(homeSource, /const retryItemsByParent = useMemo/);
  assert.doesNotMatch(homeSource, /conversions\?\.filter\(\(child\) => child\.retryOfConversionId === job\.id\)/);
});

test("settings tabs expose general, network, conversion and archive-system destinations", () => {
  assert.deepEqual(SETTINGS_TABS.map(({ value, label, mobileLabel }) => [value, label, mobileLabel]), [
    ["general", "General", "General"],
    ["network", "Network", "Network"],
    ["conversion", "Conversion", "Convert"],
    ["archive-system", "Archive & System", "System"],
  ]);
  assert.equal(new Set(SETTINGS_TABS.map(({ testId }) => testId)).size, 4);
});

test("Archive & System order: monitoring open, then updates, security, cookies, archive collapsed", () => {
  assert.match(settingsSource, /grid h-auto min-h-10 w-full grid-cols-4/);
  assert.match(settingsSource, /aria-label=\{tab\.label\}[\s\S]*tab\.mobileLabel/);
  const systemBlock = settingsSource.slice(
    settingsSource.indexOf('value="archive-system"'),
    settingsSource.indexOf("</TabsContent>", settingsSource.indexOf('value="archive-system"')),
  );
  const order = [
    'data-testid="panel-settings-monitoring"',
    'data-testid="panel-settings-updates"',
    'data-testid="panel-settings-security"',
    'data-testid="panel-settings-cookies"',
    'data-testid="panel-settings-archive"',
  ];
  for (const marker of order) assert.ok(systemBlock.includes(marker), marker);
  const indexes = order.map((marker) => systemBlock.indexOf(marker));
  assert.deepEqual([...indexes].sort((a, b) => a - b), indexes);
  assert.match(systemBlock, /<details open[^>]*data-testid="panel-settings-monitoring"/);
  for (const marker of order.slice(1)) {
    assert.match(systemBlock, new RegExp(`<details(?![^>]* open)[^>]*data-testid="${marker.split('"')[1]}"`));
  }
  assert.match(systemBlock, /<MonitoringPanel \/>/);
  assert.match(systemBlock, /<UpdatePanel \/>/);
  assert.equal((settingsSource.match(/value="general"/g) ?? []).length, 1);
  assert.equal((settingsSource.match(/value="archive-system"/g) ?? []).length, 1);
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

test("converter hides redundant headings but keeps its form accessible", () => {
  assert.doesNotMatch(homeSource, /Turn a link into audio\./);
  assert.doesNotMatch(homeSource, /<h2[^>]*>\s*Convert a link\s*<\/h2>/);
  assert.match(homeSource, /<form onSubmit=\{handleSubmit\} aria-label="Convert a link"/);
});

test("audio language is placed beside speed in the responsive advanced grid", () => {
  const advancedGrid = homeSource.slice(
    homeSource.indexOf('id="advanced-settings"'),
    homeSource.indexOf("</form>", homeSource.indexOf('id="advanced-settings"')),
  );
  assert.ok(advancedGrid.indexOf('data-testid="select-playback-speed"') > -1);
  assert.ok(advancedGrid.indexOf('data-testid="select-audio-language"') > advancedGrid.indexOf('data-testid="select-playback-speed"'));
  assert.match(advancedGrid, /grid-cols-2[\s\S]*sm:grid-cols-3[\s\S]*lg:grid-cols-6/);
  assert.doesNotMatch(advancedGrid, /col-span-2 sm:col-span-3 lg:col-span-6/);
});

test("settings and update cards use compact sizing and wrap long errors", () => {
  assert.match(settingsSource, /mx-auto max-w-3xl/);
  assert.match(settingsSource, /text-\[10px\]/);
  assert.match(settingsSource, /\[overflow-wrap:anywhere\]/);
  assert.match(networkSettingsSource, /h-9 w-16 rounded-md/);
  assert.match(updatePanelSource, /min-w-0 w-full rounded-lg/);
  assert.match(updatePanelSource, /break-words \[overflow-wrap:anywhere\]/);
  assert.match(updatePanelSource, /Installed: \{current\}/);
  assert.match(updatePanelSource, /Latest: \{latest\}/);
  assert.doesNotMatch(updatePanelSource, /Installed:[\s\S]{0,80}truncate|Latest:[\s\S]{0,80}truncate/);
  assert.match(updatePanelSource, /break-words text-\[10px\] font-medium \[overflow-wrap:anywhere\]/);
});

test("audio profiles sit on the left and use compact colored headphone icons", () => {
  assert.match(homeSource, /mb-2 flex min-w-0 flex-nowrap items-center gap-2/);
  assert.match(profilePickerSource, /Headphones/);
  assert.match(profilePickerSource, /SelectContent align="start"/);
  assert.match(profilePickerSource, /ProfileHeadphoneIcon profile=\{profile\}/);
  assert.match(profilePickerSource, /max-h-56 min-w-\[150px\].*bg-popover shadow-sm/);
  assert.doesNotMatch(profilePickerSource, /backdrop-blur|BookmarkPlus|Trash2/);
  assert.match(homeSource, /data-testid="button-toggle-advanced-settings"[\s\S]*?showAdvanced && \([\s\S]*?<AudioProfileActions/);
  assert.match(profileActionsSource, /aria-label="Save current audio profile"/);
  assert.match(profileActionsSource, /aria-label=\{`Delete \$\{selectedProfile\.name\} audio profile`\}/);
  assert.match(homeSource, /button-toggle-advanced-settings/);
});

test("Archive account link editing is inside the Archive & System tab", () => {
  assert.match(settingsSource, /value="archive-system"[\s\S]*?<ArchiveAccountLinkSettings \/>[\s\S]*?<ArchiveManager defaultOpen \/>/);
  assert.match(archiveAccountSource, /data-testid="input-archive-account-link"/);
  assert.match(archiveAccountSource, /data-testid="button-save-archive-account-link"/);
  assert.doesNotMatch(homeSource, /button-edit-archive-account-link/);
});

test("Go button and history actions use the requested compact alignment", () => {
  assert.match(homeSource, /sm:flex-row-reverse/);
  assert.match(homeSource, /className="flex h-11 w-\[92px\][^"]*self-start/);
  assert.match(homeSource, /<span>Go<\/span>/);
  assert.match(homeSource, /<Headphones className="h-4 w-4"/);
  assert.match(homeSource, /<Archive className="h-4 w-4"/);
  assert.match(conversionCardSource, /rounded-xl p-3 sm:p-3\.5/);
  assert.match(conversionCardSource, /gap-x-2 gap-y-1 text-\[11px\]/);
  assert.match(conversionCardSource, /items-center justify-between gap-1[\s\S]*?text-right text-\[10px\]/);
  assert.match(conversionCardSource, /data-testid=\{`button-delete-conversion-\$\{conversion\.id\}`\}[\s\S]*?h-8 w-11 flex-none/);
  assert.match(conversionCardSource, /data-testid=\{`link-download-conversion-\$\{conversion\.id\}`\}[\s\S]*?h-8 w-36 flex-none/);
  assert.doesNotMatch(conversionCardSource, />\s*Downloaded\s*</);
  assert.match(conversionCardSource, /conversion\.isPlaylist &&[\s\S]*?<ListMusic/);
  assert.doesNotMatch(conversionCardSource, /conversion\.sampleRate|channelLabel/);
  assert.match(conversionCardSource, /<ConversionStatsDialog/);
});

test("idle disk status does not poll or reload the page", () => {
  const diskHook = conversionsHookSource.slice(
    conversionsHookSource.indexOf("export function useDiskSpace"),
    conversionsHookSource.indexOf("export type AppSettings"),
  );
  assert.match(diskHook, /refetchInterval: false/);
  assert.doesNotMatch(homeSource, /location\.reload|window\.location/);
  assert.match(conversionsHookSource, /return hasActive \? pollingMs : false/);
  assert.match(conversionsHookSource, /if \(completedConversion\)[\s\S]*?invalidateQueries\(\{ queryKey: \["disk-space"\] \}\)/);
});

test("file statistics dialog is animation-free and has no explanatory footer", () => {
  assert.match(conversionStatsSource, /<DialogContent disableAnimation/);
  assert.match(conversionStatsSource, /First audio sample/);
  assert.match(conversionStatsSource, /text-ellipsis whitespace-nowrap/);
  assert.match(conversionStatsSource, /max-w-xs overflow-hidden/);
  assert.doesNotMatch(conversionStatsSource, /Successful source files only/);
  assert.match(dialogSource, /disableAnimation \? ""/);
});

test("storage summary keeps only the quota and short usage ratio visible", () => {
  assert.match(homeSource, /"Cloud Shell" : "Disk"/);
  assert.match(homeSource, /formatBytes\(diskSpaceDisplay\.usedBytes\)[\s\S]*?formatBytes\(diskSpaceDisplay\.totalBytes\)/);
  assert.match(homeSource, /\{diskSpaceDisplay\.usagePercent\}%/);
  assert.doesNotMatch(homeSource, /Converted files:/);
  assert.match(homeSource, /converted files/); // Full detail remains available to assistive technology.
});

test("archive playlists need no source URL and show current-file progress and network failures", () => {
  assert.doesNotMatch(archiveDialogSource, /sourceUrl|Source link|archive-playlist-source/);
  assert.match(archiveDialogSource, /opensource_audio/);
  assert.match(archiveResultsSource, /job.currentFilePercent/);
  assert.match(archiveResultsSource, /job.activity/);
  assert.match(homeSource, /uploadStatusError &&/);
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

test("playlist and YouTube preferences live in Network tab, not the converter", () => {
  assert.match(homeSource, /useState<PlaylistDownloadMode>\("all"\)/);
  assert.match(settingsSource, /value="network"[\s\S]*?<AdvancedSettingsPanel \/>/);
  assert.doesNotMatch(settingsSource.slice(settingsSource.indexOf('value="general"'), settingsSource.indexOf('value="network"')), /<AdvancedSettingsPanel \/>/);
  assert.match(advancedSettingsSource, /data-testid="select-playlist-download-mode"/);
  assert.match(advancedSettingsSource, /data-testid="select-playlist-concurrency"/);
  assert.match(advancedSettingsSource, /data-testid="select-youtube-playlist-concurrency"/);
  assert.match(advancedSettingsSource, /youtubePlaylistConcurrency/);
  assert.doesNotMatch(advancedSettingsSource, /<StorageCleanupPanel \/>/);
  assert.match(settingsSource, /value="general"[\s\S]*?<StorageCleanupPanel \/>/);
  assert.match(advancedSettingsSource, /const DEFAULT_VALUES[\s\S]*?playlistDownloadMode:[\s\S]*?playlistConcurrency:/);
  assert.match(advancedSettingsSource, /saveMutation\.mutate\([\s\S]*?data: submitted/);
  assert.doesNotMatch(homeSource, /data-testid="select-playlist-download-mode"/);
  assert.doesNotMatch(homeSource, /data-testid="select-playlist-concurrency"/);
  assert.doesNotMatch(homeSource, /<StorageCleanupPanel \/>/);
  assert.doesNotMatch(homeSource, /playlistConcurrency/);
  assert.match(homeSource, /playlistDownloadMode === "all"[\s\S]*?startConversion\(trimmed,[\s\S]*?true\)/);
});

test("FFmpeg CPU limits live in their own Performance tab without the removed threads control", () => {
  assert.match(settingsSource, /value="conversion"[\s\S]*?data-testid="panel-settings-conversion"[\s\S]*?<PerformanceSettingsPanel \/>/);
  assert.match(settingsSource, /<PerformanceSettingsPanel \/>/);
  assert.doesNotMatch(performanceSettingsSource, /select-ffmpeg-threads|ffmpegThreads|Threads per conversion/);
  assert.match(performanceSettingsSource, /data-testid="select-ffmpeg-compression-level"/);
  assert.match(performanceSettingsSource, /data-testid="select-ffmpeg-concurrency"/);
  assert.match(performanceSettingsSource, /data-testid="switch-ffmpeg-low-cpu-mode"/);
  assert.match(performanceSettingsSource, /const DEFAULT_VALUES[\s\S]*?ffmpegCompressionLevel: 9[\s\S]*?ffmpegConcurrency: 2/);
  assert.match(performanceSettingsSource, /level === 9 \? "fastest" : level === 0 \? "slowest \/ best quality"/);
  assert.match(performanceSettingsSource, /0 = slowest \/ best quality, 9 = fastest/);
  assert.match(summaryPanelSource, /0 = slowest\/best quality, 9 = fastest/);
  assert.match(summaryPanelSource, /ffmpegCompressionLevel \?\? 9/);
  assert.match(performanceSettingsSource, /single-threaded/i);
  assert.match(performanceSettingsSource, /saveMutation\.mutate\([\s\S]*?data: submitted/);
});


test("network panel owns connection, aria2c and proxy controls with short copy", () => {
  assert.match(settingsSource, /value="network"[\s\S]*?<NetworkSettingsPanel \/>/);
  assert.match(networkSettingsSource, /data-testid="input-youtube-fragment-concurrency"/);
  assert.match(networkSettingsSource, /data-testid="input-other-http-connections"/);
  assert.match(networkSettingsSource, /testId="switch-aria2c-enabled"/);
  assert.doesNotMatch(networkSettingsSource, /data-testid="input-aria2c-splits"|aria2cSplits/);
  assert.match(networkSettingsSource, /testId="switch-youtube-proxy-enabled"/);
  assert.match(networkSettingsSource, /data-testid="input-youtube-proxy-url"/);
  assert.doesNotMatch(performanceSettingsSource, /switch-aria2c-enabled|switch-youtube-proxy-enabled/);
  assert.doesNotMatch(performanceSettingsSource, /PERFORMANCE_PRESETS|applyPreset/);
});

test("the settings summary omits the removed FFmpeg threads row", () => {
  assert.doesNotMatch(summaryPanelSource, /FFmpeg threads|ffmpegThreads/);
  assert.match(summaryPanelSource, /Concurrent conversions/);
});

test("recommended machine block is removed and aria2c labels match actual non-YouTube wiring", () => {
  assert.doesNotMatch(summaryPanelSource, /Recommended for this machine|Apply recommended|recommendSettings/);
  assert.match(networkSettingsSource, /aria2c for other sites/);
  assert.doesNotMatch(networkSettingsSource, /aria2c for YouTube|aria2c splits/i);
  assert.match(networkSettingsSource, /uses the connections value above/i);
  assert.match(networkSettingsSource, /Proxy \(YouTube \/ Archive WARP\)/);
  assert.match(settingsSource, /value="general"[\s\S]*?<StorageCleanupPanel \/>/);
});

test("Google Shell Mode adds a saved settings toggle, an ephemeral meter and a move action", () => {
  assert.match(settingsSource, /data-testid="switch-google-shell-mode"/);
  assert.match(settingsSource, /googleShellMode: !googleShellMode/);
  assert.match(homeSource, /data-testid="temporary-disk-space-summary"/);
  assert.match(homeSource, /googleShellMode = dbSettings\?\.googleShellMode === true/);
  assert.match(homeSource, /onMoveToPersistent=/);
  assert.match(conversionCardSource, /button-move-to-persistent/);
  assert.match(conversionsHookSource, /move-to-persistent/);
});

test("disk meters lead with gmp3 usage and label the shared container disk separately", () => {
  assert.match(homeSource, /data-testid="disk-app-usage"/);
  assert.match(homeSource, /data-testid="temporary-app-usage"/);
  assert.match(homeSource, /data-testid="temporary-scope-caption"/);
  assert.match(homeSource, /in temp files/);
  assert.match(homeSource, /Container disk \{formatBytes\(temporaryDiskSpaceDisplay\.usedBytes\)\}/);
  assert.doesNotMatch(homeSource, /formatBytes\(temporaryDiskSpaceDisplay\.usedBytes\)\} \/ \{formatBytes\(temporaryDiskSpaceDisplay\.totalBytes\)/);
});

test("cookies settings link to yt-dlp's official export steps and warn about session safety", () => {
  assert.match(cookiesManagerSource, /yt-dlp\/yt-dlp\/wiki\/extractors#exporting-youtube-cookies/);
  assert.match(cookiesManagerSource, /yt-dlp\/yt-dlp\/wiki\/FAQ#how-do-i-pass-cookies-to-yt-dlp/);
  assert.match(cookiesManagerSource, /youtube\.com\/robots\.txt/);
  assert.match(cookiesManagerSource, /Get cookies\.txt LOCALLY/);
  assert.match(cookiesManagerSource, /private\/incognito window/);
  assert.match(cookiesManagerSource, /never share or commit the file/);
});


test("progress updates and previews/stats preferences live in General", () => {
  assert.match(settingsSource, /value="general"[\s\S]*?<GeneralPreferencesPanel \/>/);
  assert.match(generalPreferencesSource, /data-testid="select-progress-updates-mode"/);
  assert.match(generalPreferencesSource, /value="realtime"/);
  assert.match(generalPreferencesSource, /value="low-resource"/);
  assert.match(generalPreferencesSource, /data-testid="switch-previews-and-stats"/);
  assert.match(generalPreferencesSource, /previewsAndStatsEnabled/);
});

test("live updates badge is removed and previews/activity are wired in home", async () => {
  assert.doesNotMatch(homeSource, /badge-auto-refresh/);
  assert.match(homeSource, /previewsAndStatsEnabled && channelChooser/);
  assert.match(homeSource, /showStats=\{previewsAndStatsEnabled\}/);
  assert.match(homeSource, /useActivity\(progressUpdatesMode === "realtime" && activeJobs\.length > 0\)/);
  assert.match(homeSource, /data-testid="live-activity-strip"/);
  assert.match(conversionCardSource, /showStats\?: boolean/);
  assert.match(conversionCardSource, /isDone && showStats && <ConversionStatsDialog/);
  const hooksSource = await readFile(new URL("../src/hooks/use-conversions.ts", import.meta.url), "utf8");
  assert.match(hooksSource, /pollingMs = settings\?\.progressUpdatesMode === "realtime" \? 2_000 : 15_000/);
  assert.match(hooksSource, /\/api\/activity/);
});

test("simultaneous playlist slots and per-playlist item concurrency are separate controls", () => {
  assert.match(advancedSettingsSource, /playlistQueueConcurrency: 1/);
  assert.match(advancedSettingsSource, /youtubePlaylistQueueConcurrency: 1/);
  assert.match(advancedSettingsSource, /data-testid="select-playlist-queue-concurrency"/);
  assert.match(advancedSettingsSource, /data-testid="select-youtube-playlist-queue-concurrency"/);
  assert.match(advancedSettingsSource, /Simultaneous other-site playlists/);
  assert.match(advancedSettingsSource, /Simultaneous YouTube playlists/);
  assert.match(summaryPanelSource, /settings\.playlistQueueConcurrency/);
  assert.match(summaryPanelSource, /settings\.youtubePlaylistQueueConcurrency/);
});
