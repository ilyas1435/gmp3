import { useState, useEffect, useRef, useMemo } from "react";
import type { AudioProfile, Conversion, SettingsUpdate } from "@workspace/api-client-react";
import {
  useConversions,
  useCreateConversion,
  useDeleteAllConversions,
  useDeleteConversion,
  useDiskSpace,
  useCancelConversion,
  useRetryConversion,
  useRetryConversionItem,
  usePlaylistInfo,
  useBulkDownload,
  useRenameConversion,
  useMoveToPersistent,
  useArchiveUpload,
  useIACredentials,
  useSettings,
  useSaveSettings,
  useActivity,
  type ArchiveJobStatus,
} from "@/hooks/use-conversions";
import { ConversionCard } from "@/components/ConversionCard";
import { ConversionGroupSection, ColorPicker } from "@/components/ConversionGroupSection";
import { BrandMark } from "@/components/BrandMark";
import { ArchivePlaylistUploadDialog, type ArchivePlaylistMetadata } from "@/components/ArchivePlaylistUploadDialog";
import { AudioProfileActions } from "@/components/AudioProfileActions";
import { ArchiveUploadResults } from "@/components/ArchiveUploadResults";
import { useConversionGroups, useCreateGroup, useUpdateGroup, useDissolveGroup, useDeleteGroupContents, useArchiveGroup, errorMessage, GROUP_COLORS } from "@/hooks/use-conversion-groups";
import { getVisibleHistoryIds, removeHiddenGroupSelections, toggleGroupSelection, updateExpandedGroupIds } from "@/lib/history-group-visibility";
import { AudioProfilePicker } from "@/components/AudioProfilePicker";
import { isOriginalQualityProfile, ORIGINAL_QUALITY_PROFILE_NAME, withOriginalQualityProfile } from "@/lib/audio-profiles";
import { getAudioProfileColor } from "@/lib/audio-profile-colors";
import { shouldNotifyArchiveTerminalStatus } from "@/lib/archive-terminal-notice";
import { getDiskSpaceDisplay } from "@/lib/disk-space-display";
import { isYouTubeCollectionUrl, parseConversionUrls } from "@/lib/conversion-urls";
import {
  Loader2, Music, Settings2, Link2, ChevronDown, History, ListVideo, ListMusic,
  HardDrive, Trash2, Download, X, CheckSquare, Square, CheckCheck, Archive,
  Headphones, ExternalLink, Moon, Sun, Languages, Clock3, TrendingUp, FolderPlus, FolderOpen, AlertCircle, Volume2, VolumeX,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { Link } from "wouter";

// ─── Dark mode ───────────────────────────────────────────────────────────────
const THEME_KEY = "mp3conv-theme";
function getInitialDark(): boolean {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved !== null) return saved === "dark";
  } catch {}
  return true; // default to dark
}
function applyTheme(dark: boolean) {
  document.documentElement.classList.toggle("dark", dark);
  try { localStorage.setItem(THEME_KEY, dark ? "dark" : "light"); } catch {}
}
// Apply on load before first render to avoid flash
applyTheme(getInitialDark());

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

const DOWNLOADED_KEY = "mp3conv-downloaded";
const LAST_IA_URL_KEY = "mp3conv-last-ia-url";

function loadDownloaded(): Set<number> {
  try {
    const raw = localStorage.getItem(DOWNLOADED_KEY);
    return new Set(JSON.parse(raw ?? "[]") as number[]);
  } catch {
    return new Set();
  }
}

interface PlaylistPreview {
  url: string;
  entries: { id: string; title: string; url: string }[];
  selected: Set<number>;
}

type PlaylistDownloadMode = "all" | "select";

function isYouTubeChannelUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (!/^(?:www\.|m\.)?youtube\.com$/i.test(parsed.hostname)) return false;
    return /^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)(?:\/(?:videos|featured|shorts|streams))?\/?$/i.test(parsed.pathname);
  } catch {
    return false;
  }
}

const AUDIO_LANGUAGES = [
  { value: "original", label: "Original" },
  { value: "ar",       label: "Arabic" },
  { value: "en",       label: "English" },
  { value: "fr",       label: "French" },
  { value: "de",       label: "German" },
  { value: "es",       label: "Spanish" },
  { value: "tr",       label: "Turkish" },
] as const;

export default function Home() {
  const { data: dbSettings, isSuccess: settingsLoaded } = useSettings();
  const progressUpdatesMode = dbSettings?.progressUpdatesMode ?? "low-resource";
  const previewsAndStatsEnabled = dbSettings?.previewsAndStatsEnabled !== false;
  const [ttsTitleMode, setTtsTitleMode] = useState<"off" | "per-file" | "playlist-only" | "playlist-and-files">((dbSettings?.ttsTitleMode as any) ?? "off");
  const saveSettingsMutation = useSaveSettings();
  const { mutate: saveSettings } = saveSettingsMutation;
  const settingsApplied = useRef(false);
  const settingsSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingSettings = useRef<SettingsUpdate | null>(null);
  const ttsTitleSaveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingTtsTitleMode = useRef<"off" | "per-file" | "playlist-only" | "playlist-and-files" | null>(null);

  const [darkMode, setDarkMode] = useState(getInitialDark);

  const toggleDark = () => {
    setDarkMode(prev => {
      applyTheme(!prev);
      return !prev;
    });
  };

  const [url, setUrl] = useState("");
  const [bitrate, setBitrate] = useState<number>(24);
  const [bitrateType, setBitrateType] = useState<"abr" | "vbr" | "cbr">("vbr");
  const [sampleRate, setSampleRate] = useState<number>(11025);
  const [channels, setChannels] = useState<number>(1);
  const [speed, setSpeed] = useState<number>(1.0);
  const [downloadServer, setDownloadServer] = useState<string>("best");
  const [audioLanguage, setAudioLanguage] = useState<string>("original");
  const [playlistDownloadMode, setPlaylistDownloadMode] = useState<PlaylistDownloadMode>("all");
  const [audioProfiles, setAudioProfiles] = useState<AudioProfile[]>([]);
  const [selectedAudioProfileName, setSelectedAudioProfileName] = useState("");
  const [settingsHydrated, setSettingsHydrated] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [confirmDeleteKey, setConfirmDeleteKey] = useState<string | null>(null);
  const [downloadedIds, setDownloadedIds] = useState<Set<number>>(loadDownloaded);
  const [playlistPreview, setPlaylistPreview] = useState<PlaylistPreview | null>(null);
  const [channelChooser, setChannelChooser] = useState<{ url: string } | null>(null);
  const [channelSort, setChannelSort] = useState<"latest" | "popular">("latest");
  const [channelLimit, setChannelLimit] = useState("500");
  const parsedChannelLimit = Number(channelLimit);
  const hasValidChannelLimit = channelLimit.trim() !== ""
    && Number.isSafeInteger(parsedChannelLimit)
    && parsedChannelLimit > 0;
  const [isLoadingChannel, setIsLoadingChannel] = useState(false);

  // Apply DB settings once loaded (one-time hydration)
  useEffect(() => {
    if (!settingsLoaded || settingsApplied.current || !dbSettings) return;
    settingsApplied.current = true;
    if (dbSettings.bitrate != null) setBitrate(dbSettings.bitrate);
    if (dbSettings.bitrateType) setBitrateType(dbSettings.bitrateType as "abr" | "vbr" | "cbr");
    if (dbSettings.sampleRate != null) setSampleRate(dbSettings.sampleRate);
    if (dbSettings.channels != null) setChannels(dbSettings.channels);
    if (dbSettings.speed != null) setSpeed(dbSettings.speed);
    if (dbSettings.downloadServer) setDownloadServer(dbSettings.downloadServer);
    if (dbSettings.audioLanguage) setAudioLanguage(dbSettings.audioLanguage);
    if (dbSettings.playlistDownloadMode) setPlaylistDownloadMode(dbSettings.playlistDownloadMode);
    setAudioProfiles(dbSettings.audioProfiles ?? []);
    if (dbSettings.originalQuality === true) {
      setSelectedAudioProfileName(ORIGINAL_QUALITY_PROFILE_NAME);
    }
    if (dbSettings.ttsTitleMode != null) setTtsTitleMode(dbSettings.ttsTitleMode as "off" | "per-file" | "playlist-only" | "playlist-and-files");
    setSettingsHydrated(true);
  }, [settingsLoaded, dbSettings]);

  // Local TTS mode is hydrated once above and then persisted on change. Do not
  // continuously mirror the server value here: a stale/older response can
  // otherwise flip the select back to "off" while the save is in flight.
  const serverTtsTitleMode = dbSettings?.ttsTitleMode as
    | "off" | "per-file" | "playlist-only" | "playlist-and-files" | undefined;

  // Persist audio settings to DB on change (after initial hydration)
  useEffect(() => {
    if (!settingsApplied.current) return;
    // Debounce: sliders and selects fired a PUT (and a full state write on the
    // server) on every change. Coalesce rapid edits into one save.
    pendingSettings.current = {
      bitrate,
      bitrateType,
      sampleRate,
      channels,
      speed,
      audioLanguage,
    } as SettingsUpdate;
    if (settingsSaveTimer.current) return;
    settingsSaveTimer.current = setTimeout(() => {
      settingsSaveTimer.current = null;
      const data = pendingSettings.current;
      pendingSettings.current = null;
      if (data) saveSettings({ data });
    }, 400);
  }, [
    bitrate,
    bitrateType,
    sampleRate,
    channels,
    speed,
    audioLanguage,
  ]);

  // TTS title mode is a standalone setting (not part of audio profiles). Save
  // it independently so applying/saving a profile can never overwrite it.
  useEffect(() => {
    if (!settingsApplied.current) return;
    if (ttsTitleMode === (serverTtsTitleMode ?? "off")) return;
    pendingTtsTitleMode.current = ttsTitleMode;
    if (ttsTitleSaveTimer.current) return;
    ttsTitleSaveTimer.current = setTimeout(() => {
      ttsTitleSaveTimer.current = null;
      const mode = pendingTtsTitleMode.current;
      pendingTtsTitleMode.current = null;
      if (mode) saveSettings({ data: { ttsTitleMode: mode } as SettingsUpdate });
    }, 400);
  }, [ttsTitleMode, serverTtsTitleMode]);

  // Flush pending saves if the page unmounts inside the debounce window.
  useEffect(() => () => {
    if (settingsSaveTimer.current) {
      clearTimeout(settingsSaveTimer.current);
      settingsSaveTimer.current = null;
    }
    const data = pendingSettings.current;
    pendingSettings.current = null;
    if (data) saveSettings({ data });
    if (ttsTitleSaveTimer.current) {
      clearTimeout(ttsTitleSaveTimer.current);
      ttsTitleSaveTimer.current = null;
    }
    const ttsMode = pendingTtsTitleMode.current;
    pendingTtsTitleMode.current = null;
    if (ttsMode) saveSettings({ data: { ttsTitleMode: ttsMode } as SettingsUpdate });
  }, []);

  const pickerProfiles = useMemo(() => withOriginalQualityProfile(audioProfiles), [audioProfiles]);
  const isOriginalQualitySelected = isOriginalQualityProfile(selectedAudioProfileName);

  const saveAudioProfile = async (name: string) => {
    const normalizedName = name.trim();
    if (isOriginalQualityProfile(normalizedName)) {
      throw new Error("This is a built-in profile and cannot be overwritten.");
    }
    const matchingIndex = audioProfiles.findIndex(
      (profile) => profile.name.trim().toLocaleLowerCase() === normalizedName.toLocaleLowerCase(),
    );
    if (matchingIndex < 0 && audioProfiles.length >= 12) {
      throw new Error("You can save up to 12 profiles. Delete one before adding another.");
    }

    const profile: AudioProfile = {
      name: normalizedName,
      bitrate: bitrate as AudioProfile["bitrate"],
      bitrateType,
      sampleRate: sampleRate as AudioProfile["sampleRate"],
      channels: channels as AudioProfile["channels"],
      speed: speed as AudioProfile["speed"],
      audioLanguage,
      color: getAudioProfileColor({ bitrate }),
    } as AudioProfile;
    const nextProfiles = [...audioProfiles];
    if (matchingIndex >= 0) nextProfiles[matchingIndex] = profile;
    else nextProfiles.push(profile);

    await saveSettingsMutation.mutateAsync({ data: { audioProfiles: nextProfiles } });
    setAudioProfiles(nextProfiles);
  };

  const deleteAudioProfile = async (name: string) => {
    if (isOriginalQualityProfile(name)) return;
    const nextProfiles = audioProfiles.filter(
      (profile) => profile.name.trim().toLocaleLowerCase() !== name.trim().toLocaleLowerCase(),
    );
    await saveSettingsMutation.mutateAsync({ data: { audioProfiles: nextProfiles } });
    setAudioProfiles(nextProfiles);
  };

  const selectedAudioProfile = pickerProfiles.find(
    (profile) => profile.name === selectedAudioProfileName
      && (isOriginalQualityProfile(profile)
        || (profile.bitrate === bitrate
          && profile.bitrateType === bitrateType
          && profile.sampleRate === sampleRate
          && profile.channels === channels
          && profile.speed === speed
          && profile.audioLanguage === audioLanguage)),
  );

  const applyAudioProfile = (profile: AudioProfile) => {
    if (isOriginalQualityProfile(profile)) {
      saveSettings({ data: { originalQuality: true } as SettingsUpdate });
      setSpeed(1);
      setAudioLanguage("original");
      return;
    }
    saveSettings({ data: { originalQuality: false } as SettingsUpdate });
    setBitrate(profile.bitrate);
    setBitrateType(profile.bitrateType);
    setSampleRate(profile.sampleRate);
    setChannels(profile.channels);
    setSpeed(profile.speed);
    setAudioLanguage(profile.audioLanguage);
  };

  const markDownloaded = (id: number) => {
    setDownloadedIds(prev => {
      const next = new Set(prev);
      next.add(id);
      localStorage.setItem(DOWNLOADED_KEY, JSON.stringify([...next]));
      return next;
    });
  };

  const { data: conversions, isLoading, isFetching } = useConversions();
  const { mutate: createConversion, isPending } = useCreateConversion();
  const { mutate: deleteAll, isPending: isDeleting } = useDeleteAllConversions();
  const { mutate: deleteOne, isPending: isDeletingOne, variables: deletingOneId } = useDeleteConversion();
  const { mutate: cancelConversion, isPending: isCancelPending, variables: cancellingId } = useCancelConversion();
  const { mutate: retryConversion, isPending: isRetryPending, variables: retryingConversionId } = useRetryConversion();
  const { mutateAsync: checkPlaylist, isPending: isChecking } = usePlaylistInfo();
  const { mutate: bulkDownload, isPending: isZipping } = useBulkDownload();
  const { mutate: renameConversion, isPending: isRenaming, variables: renamingId } = useRenameConversion();
  const {
    startUpload,
    cancelUpload,
    isUploading,
    isCancelling,
    activeJobId,
    jobStatus,
    statusError: uploadStatusError,
    clearJob,
  } = useArchiveUpload();
  const archiveUploadObservedThisPageRef = useRef(false);
  const [archivePlaylist, setArchivePlaylist] = useState<Conversion | null>(null);
  const [lastArchiveResult, setLastArchiveResult] = useState<ArchiveJobStatus | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const { data: groups, isLoading: groupsLoading, error: groupsError, refetch: refetchGroups, isFetching: groupsFetching } = useConversionGroups();
  const createGroup = useCreateGroup();
  const updateGroup = useUpdateGroup();
  const dissolveGroup = useDissolveGroup();
  const deleteGroupContents = useDeleteGroupContents();
  const archiveGroup = useArchiveGroup();
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(new Set());
  const [groupsSectionExpanded, setGroupsSectionExpanded] = useState(false);
  const [groupPanel, setGroupPanel] = useState(false);
  const [groupTargetId, setGroupTarget] = useState<string>("new");
  // A group can disappear after ungrouping here or from another open page.
  // Render and submit the same valid target instead of a stale deleted ID.
  const groupTarget = groupTargetId === "new" || groups?.some(group => group.id === groupTargetId)
    ? groupTargetId
    : "new";
  const [groupName, setGroupName] = useState("");
  const [groupColor, setGroupColor] = useState<string>(GROUP_COLORS[0]);
  const { data: diskSpace } = useDiskSpace();
  const diskSpaceDisplay = getDiskSpaceDisplay(diskSpace);
  const temporaryDiskSpaceDisplay = getDiskSpaceDisplay(diskSpace?.temporaryStorage);
  const googleShellMode = dbSettings?.googleShellMode === true;
  const { data: iaCredentials } = useIACredentials();
  const { toast } = useToast();
  const itemRetry = useRetryConversionItem();
  const moveToPersistent = useMoveToPersistent();
  const handleMoveToPersistent = (id: number) => {
    moveToPersistent.mutate(id, {
      onSuccess: () => toast({
        title: "Moved to persistent storage",
        description: "The file is now stored on the persistent home disk.",
      }),
      onError: (error) => toast({
        title: "Could not move file",
        description: error.message,
        variant: "destructive",
      }),
    });
  };
  const handleRetryItem = (id: number, index: number) => {
    itemRetry.mutate({ id, index }, {
      onSuccess: () => toast({ title: "Audio retry started", description: "Running separately. Your original batch is unchanged." }),
      onError: (error) => toast({ title: "Could not retry audio", description: error.message, variant: "destructive" }),
    });
  };

  const handleRetryConversion = (id: number) => {
    retryConversion(id, {
      onSuccess: ({ resumedItems }) => {
        refetchGroups();
        toast({
          title: resumedItems > 0 ? "Resuming saved work" : "Retry started",
          description: resumedItems > 0 ? `${resumedItems} completed item(s) will be kept.` : "The conversion is running again.",
        });
      },
      onError: (error) => toast({ title: "Could not retry", description: error.message, variant: "destructive" }),
    });
  };

  // Only announce terminal results observed in this page session. A persisted
  // terminal job restored after refresh is cleared silently so old failures
  // cannot keep producing the same toast.
  useEffect(() => {
    if (!jobStatus) return;
    if (jobStatus.status === "uploading") {
      archiveUploadObservedThisPageRef.current = true;
      return;
    }

    const shouldNotify = shouldNotifyArchiveTerminalStatus(
      jobStatus.status,
      archiveUploadObservedThisPageRef.current,
    );
    archiveUploadObservedThisPageRef.current = false;
    if (shouldNotify) setLastArchiveResult(jobStatus);

    if (jobStatus.status === "done") {
      const url = jobStatus.iaPageUrl;
      localStorage.setItem(LAST_IA_URL_KEY, url);
      if (shouldNotify && jobStatus.failed > 0) {
        toast({
          title: `Uploaded ${jobStatus.completed}; ${jobStatus.failed} failed`,
          description: "Some files could not be uploaded. No retry was started.",
          variant: "destructive",
        });
      } else if (shouldNotify) {
        toast({
          title: `Uploaded ${jobStatus.completed} file(s) to Archive.org`,
          description: "The item page takes 2–5 minutes to go live. Check your Archive.org account to confirm.",
        });
      }
    } else if (shouldNotify && jobStatus.status === "error") {
      toast({ title: "Archive.org upload failed", description: jobStatus.error ?? "Unknown error", variant: "destructive" });
    } else if (shouldNotify && jobStatus.status === "cancelled") {
      toast({ title: "Archive.org upload cancelled", description: "Completed files were kept." });
    }
    clearJob();
    setSelectedIds(new Set());
  }, [jobStatus, clearJob, toast]);

  const startConversion = (
    urlToConvert: string,
    selectedItems?: number[],
    sourceUrls?: string[],
    title?: string,
    sourceEntries?: { url: string; title: string }[],
    playlistQueueHint?: boolean,
  ) => {
    createConversion(
      {
        youtubeUrl: urlToConvert, bitrate, bitrateType, sampleRate, channels, speed,
        downloadServer, audioLanguage,
        ...(isOriginalQualitySelected ? { originalQuality: true } : {}),
        ...(selectedItems ? { selectedItems } : {}),
        ...(sourceUrls && sourceUrls.length > 0 ? { sourceUrls } : {}),
        ...(title?.trim() ? { title: title.trim() } : {}),
        ...(sourceEntries ? { sourceEntries } : {}),
        ...(playlistQueueHint ? { playlistQueueHint: true } : {}),
      } as Parameters<typeof createConversion>[0],
      {
        onSuccess: () => {
          setUrl("");
          setPlaylistPreview(null);
          toast({ title: "Conversion started", description: "Processing in the background." });
        },
        onError: (err) => {
          toast({ title: "Error", description: err.message, variant: "destructive" });
        },
      }
    );
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const urls = [...new Set(parseConversionUrls(url))];
    if (urls.length === 0) return;
    if (urls.some(candidate => !/^https?:\/\/\S+$/i.test(candidate))) {
      toast({ title: "Check the URLs", description: "Use full http:// or https:// links separated by commas or new lines.", variant: "destructive" });
      return;
    }
    if (urls.length > 150) {
      toast({ title: "Too many URLs", description: "Submit up to 150 links in one ZIP job.", variant: "destructive" });
      return;
    }
    if (urls.length > 1) {
      if (urls.some(isYouTubeCollectionUrl)) {
        toast({
          title: "Submit playlists or channels separately",
          description: "They need to be expanded into their video links first. Submit each collection on its own to download it correctly.",
          variant: "destructive",
        });
        return;
      }
      startConversion(urls[0], undefined, urls);
      return;
    }
    const trimmed = urls[0];

    if (!previewsAndStatsEnabled) {
      setPlaylistPreview(null);
      setChannelChooser(null);
      startConversion(trimmed);
      return;
    }

    if (isYouTubeChannelUrl(trimmed)) {
      setChannelChooser({ url: trimmed });
      setPlaylistPreview(null);
      return;
    }

    try {
      const info = await checkPlaylist({ url: trimmed });
      if (info.isPlaylist && info.entries.length > 1) {
        if (playlistDownloadMode === "all") {
          startConversion(trimmed, undefined, undefined, info.name?.trim() || undefined, undefined, true);
        } else {
          setPlaylistPreview({
            url: trimmed,
            entries: info.entries,
            selected: new Set(info.entries.map((_, i) => i)),
          });
        }
        return;
      }
    } catch {
      // Fall back to direct conversion if check fails
    }

    startConversion(trimmed);
  };

  const handleDeleteSelected = () => {
    const ids = visibleSelectedIds;
    if (ids.length === 0) return;
    if (!confirmDelete) {
      setConfirmDeleteKey(selectionKey);
      setTimeout(() => setConfirmDeleteKey(k => (k === selectionKey ? null : k)), 4000);
      return;
    }
    setConfirmDeleteKey(null);
    deleteAll(ids, {
      onSuccess: (data) => {
        refetchGroups();
        toast({ title: "Deleted", description: `Removed ${data.deleted} file${data.deleted !== 1 ? "s" : ""}.` });
        setSelectedIds(new Set());
      },
      onError: () => {
        toast({ title: "Error deleting", variant: "destructive" });
      },
    });
  };

  const handleDeleteOne = (id: number) => {
    deleteOne(id, {
      onSuccess: () => {
        refetchGroups();
        setSelectedIds(prev => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      },
      onError: () => {
        toast({ title: "Error deleting", variant: "destructive" });
      },
    });
  };

  const handleDownloadSelected = () => {
    const ids = visibleSelectedDoneIds;
    if (ids.length === 0) {
      toast({ title: "Nothing to bundle", description: "Select at least one completed file.", variant: "destructive" });
      return;
    }
    bulkDownload(ids, {
      onSuccess: (data) => {
        toast({ title: "Bundle ready", description: `Combined ${data.bundledCount} file${data.bundledCount !== 1 ? "s" : ""} into a new archive.` });
        setSelectedIds(new Set());
      },
      onError: (err) => {
        toast({ title: "Download failed", description: err.message, variant: "destructive" });
      },
    });
  };

  const handleArchiveSelected = () => {
    const ids = visibleSelectedDoneIds;
    if (ids.length === 0) {
      toast({ title: "Select at least one completed file", variant: "destructive" });
      return;
    }
    if (dbSettings?.archiveUploadMode === "playlist") {
      const playlist = conversions?.find((conversion) => conversion.id === ids[0]);
      if (ids.length !== 1 || !playlist?.isPlaylist) {
        toast({ title: "Select one completed playlist ZIP", description: "Use Normal upload mode in Settings to upload other selections.", variant: "destructive" });
        return;
      }
      setArchivePlaylist(playlist);
      return;
    }
    archiveUploadObservedThisPageRef.current = true;
    startUpload({ ids }, {
      onError: (err: any) => {
        archiveUploadObservedThisPageRef.current = false;
        toast({ title: "Archive.org upload failed", description: err.message, variant: "destructive" });
      },
    });
  };

  const uploadArchivePlaylist = (metadata: ArchivePlaylistMetadata) => {
    if (!archivePlaylist) return;
    archiveUploadObservedThisPageRef.current = true;
    startUpload({ ids: [archivePlaylist.id], metadata }, {
      onSuccess: () => setArchivePlaylist(null),
      onError: (error: Error) => {
        archiveUploadObservedThisPageRef.current = false;
        toast({ title: "Archive.org upload failed", description: error.message, variant: "destructive" });
      },
    });
  };

  const handleCancelArchiveUpload = () => {
    if (!activeJobId) return;
    cancelUpload(
      { jobId: activeJobId },
      {
        onError: (err: Error) => toast({ title: "Could not cancel upload", description: err.message, variant: "destructive" }),
      },
    );
  };

  const toggleSelectId = (id: number) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const togglePlaylistItem = (idx: number) => {
    if (!playlistPreview) return;
    const next = new Set(playlistPreview.selected);
    if (next.has(idx)) next.delete(idx); else next.add(idx);
    setPlaylistPreview({ ...playlistPreview, selected: next });
  };

  const togglePlaylistAll = () => {
    if (!playlistPreview) return;
    const allSelected = playlistPreview.selected.size === playlistPreview.entries.length;
    setPlaylistPreview({
      ...playlistPreview,
      selected: allSelected ? new Set() : new Set(playlistPreview.entries.map((_, i) => i)),
    });
  };

  const confirmPlaylist = () => {
    if (!playlistPreview || playlistPreview.selected.size === 0) return;
    const indices = [...playlistPreview.selected].sort((a, b) => a - b);
    const isAll = indices.length === playlistPreview.entries.length;
    startConversion(playlistPreview.url, isAll ? undefined : indices, undefined, undefined, undefined, true);
  };

  const confirmChannelSelection = async () => {
    if (!channelChooser || isLoadingChannel) return;
    const count = Number(channelLimit);
    if (!Number.isSafeInteger(count) || count < 1) {
      toast({
        title: "Enter a video count",
        description: "Use a positive whole number.",
        variant: "destructive",
      });
      return;
    }
    setIsLoadingChannel(true);
    try {
      const info = await checkPlaylist({
        url: channelChooser.url,
        channelSort,
        limit: count,
      });
      if (!info.entries.length) {
        throw new Error("No public, non-members-only videos were found for that channel tab.");
      }
      const sourceUrls = info.entries.slice(0, count).map((entry) => entry.url);
      const channelName = info.name?.trim() || "YouTube channel";
      const zipTitle = channelSort === "popular"
        ? `${channelName} -Top${sourceUrls.length}`
        : `${channelName} - Last ${sourceUrls.length}`;
      setChannelChooser(null);
      startConversion(channelChooser.url, undefined, sourceUrls, zipTitle, info.entries.slice(0, count));
    } catch (err: any) {
      toast({
        title: "Could not read channel videos",
        description: err?.message ?? "Try again in a moment.",
        variant: "destructive",
      });
    } finally {
      setIsLoadingChannel(false);
    }
  };

  const activeJobs = conversions?.filter(c =>
    ["pending", "downloading", "converting", "zipping"].includes(c.status)
  ) ?? [];
  const activity = useActivity(progressUpdatesMode === "realtime" && activeJobs.length > 0);
  const retryItemsByParent = useMemo(() => {
    const items = new Map<number, Conversion[]>();
    for (const item of conversions ?? []) {
      if (item.retryOfConversionId == null) continue;
      const siblings = items.get(item.retryOfConversionId) ?? [];
      siblings.push(item);
      items.set(item.retryOfConversionId, siblings);
    }
    return items;
  }, [conversions]);
  const history = conversions?.filter(c =>
    ["done", "error", "cancelled"].includes(c.status)
  ) ?? [];
  const groupsReady = !!groups && !groupsError;
  const historyById = useMemo(() => new Map(history.map(h => [h.id, h])), [conversions]);
  const groupOf = useMemo(() => {
    const m = new Map<number, string>();
    groups?.forEach(g => g.conversionIds.forEach(id => {
      if (historyById.get(id)?.status === "done") m.set(id, g.id);
    }));
    return m;
  }, [groups, historyById]);
  const ungroupedHistory = history.filter(h => !groupOf.has(h.id));
  const groupMembers = (groupId: string): Conversion[] => {
    const g = groups?.find(x => x.id === groupId);
    return (g?.conversionIds ?? []).map(id => historyById.get(id)).filter((c): c is Conversion => c?.status === "done");
  };
  const groupVisibility = groups?.map(g => ({
    id: g.id,
    memberIds: groupMembers(g.id).map(member => member.id),
  })) ?? [];
  // Only terminal cards visible in both the outer section and their own group are selectable.
  const visibleIdSet = groupsReady
    ? getVisibleHistoryIds(ungroupedHistory.map(h => h.id), groupVisibility, groupsSectionExpanded, expandedGroups)
    : new Set<number>();
  const selectableHistoryIds = [...visibleIdSet];
  const visibleSelectedIds = [...selectedIds].filter(id => visibleIdSet.has(id));
  const visibleSelectedDoneIds = visibleSelectedIds.filter(id => historyById.get(id)?.status === "done");
  const selectedDoneCount = visibleSelectedDoneIds.length;
  const groupableIds = visibleSelectedDoneIds.filter(id => !groupOf.has(id));
  const selectionKey = [...visibleSelectedIds].sort((x, y) => x - y).join(",");
  const confirmDelete = confirmDeleteKey !== null && confirmDeleteKey === selectionKey && selectionKey !== "";
  const allHistorySelected = selectableHistoryIds.length > 0 && selectableHistoryIds.every(id => selectedIds.has(id));
  const allGroupsExpanded = !!groups?.length && groups.every(group => expandedGroups.has(group.id));

  useEffect(() => {
    setConfirmDeleteKey(null);
  }, [selectionKey]);

  const toggleSelectAll = () => {
    if (allHistorySelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(selectableHistoryIds));
    }
  };

  const toggleGroup = (groupId: string) => {
    const isOpen = expandedGroups.has(groupId);
    if (isOpen) {
      setSelectedIds(prev => removeHiddenGroupSelections(prev, groupVisibility, [groupId]));
    }
    setExpandedGroups(prev => updateExpandedGroupIds(prev, [groupId], !isOpen));
  };

  const toggleGroupMembersSelection = (groupId: string) => {
    const memberIds = groupMembers(groupId).map(member => member.id);
    const allSelected = memberIds.length > 0 && memberIds.every(id => selectedIds.has(id));
    setSelectedIds(prev => toggleGroupSelection(prev, memberIds));
    if (!allSelected) {
      setGroupsSectionExpanded(true);
      setExpandedGroups(prev => new Set(prev).add(groupId));
    }
  };

  const toggleGroupsSection = () => {
    if (groupsSectionExpanded) {
      const newlyHiddenGroupIds = groupVisibility
        .filter(group => expandedGroups.has(group.id))
        .map(group => group.id);
      setSelectedIds(prev => removeHiddenGroupSelections(prev, groupVisibility, newlyHiddenGroupIds));
    }
    setGroupsSectionExpanded(prev => !prev);
  };

  const toggleAllGroups = () => {
    if (!groups?.length) return;
    const groupIds = groups.map(group => group.id);
    const shouldExpand = !allGroupsExpanded;
    if (!shouldExpand) {
      const newlyHiddenGroupIds = groupIds.filter(id => expandedGroups.has(id));
      setSelectedIds(prev => removeHiddenGroupSelections(prev, groupVisibility, newlyHiddenGroupIds));
    }
    setExpandedGroups(prev => updateExpandedGroupIds(prev, groupIds, shouldExpand));
  };

  const submitGroup = () => {
    if (groupableIds.length === 0) return;
    const ids = groupableIds;
    const done = (title: string) => {
      toast({ title, description: `${ids.length} file${ids.length !== 1 ? "s" : ""}. Files are unchanged.` });
      setSelectedIds(prev => new Set([...prev].filter(id => !ids.includes(id))));
      setGroupPanel(false);
    };
    const onError = (err: unknown) => toast({ title: "Could not group", description: errorMessage(err, "Try again."), variant: "destructive" });
    if (groupTarget === "new") {
      const name = groupName.trim();
      if (!name) return;
      createGroup.mutate({ data: { name, color: groupColor, conversionIds: ids } }, {
        onSuccess: () => { done(`Group "${name}" created`); setGroupName(""); },
        onError,
      });
    } else {
      updateGroup.mutate({ id: groupTarget, data: { addConversionIds: ids } }, {
        onSuccess: (g) => done(`Added to "${g.name}"`),
        onError,
      });
    }
  };

  const removeFromGroup = (groupId: string, id: number) => {
    updateGroup.mutate({ id: groupId, data: { removeConversionIds: [id] } }, {
      onSuccess: () => {
        setSelectedIds(prev => { const n = new Set(prev); n.delete(id); return n; });
        toast({ title: "Removed from group", description: "The file is kept in History." });
      },
      onError: (err) => toast({ title: "Could not remove", description: errorMessage(err, "Try again."), variant: "destructive" }),
    });
  };

  const saveGroup = (groupId: string, name: string, color: string) => {
    updateGroup.mutate({ id: groupId, data: { name, color } }, {
      onError: (err) => toast({ title: "Could not save group", description: errorMessage(err, "Try again."), variant: "destructive" }),
    });
  };

  const dissolve = (groupId: string) => {
    const memberIds = new Set(groups?.find(g => g.id === groupId)?.conversionIds ?? []);
    dissolveGroup.mutate({ id: groupId }, {
      onSuccess: () => {
        setSelectedIds(prev => new Set([...prev].filter(id => !memberIds.has(id))));
        setExpandedGroups(prev => { const n = new Set(prev); n.delete(groupId); return n; });
        toast({ title: "Group removed", description: "All files are kept in History." });
      },
      onError: (err) => toast({ title: "Could not ungroup", description: errorMessage(err, "Try again."), variant: "destructive" }),
    });
  };

  const deleteGroupContentsPermanently = (groupId: string) => {
    deleteGroupContents.mutate({ id: groupId }, {
      onSuccess: result => {
        const removedIds = new Set(result.deletedIds);
        setSelectedIds(prev => new Set([...prev].filter(id => !removedIds.has(id))));
        setDownloadedIds(prev => {
          const next = new Set([...prev].filter(id => !removedIds.has(id)));
          try { localStorage.setItem(DOWNLOADED_KEY, JSON.stringify([...next])); } catch {}
          return next;
        });
        if (result.groupDeleted) {
          setExpandedGroups(prev => {
            const next = new Set(prev);
            next.delete(groupId);
            return next;
          });
        }
        if (result.failed.length > 0) {
          toast({
            title: "Some group files could not be deleted",
            description: `${result.deletedRecords} deleted; ${result.failed.length} kept. ${result.failed[0].error}`,
            variant: "destructive",
          });
        } else {
          toast({
            title: result.groupDeleted ? "Group permanently deleted" : "Group contents deleted",
            description: `${result.deletedRecords} file record(s) removed; ${result.deletedFiles} saved file item(s) deleted.`,
          });
        }
      },
      onError: err => toast({
        title: "Could not delete group files",
        description: errorMessage(err, "Try again."),
        variant: "destructive",
      }),
    });
  };

  const archiveGroupToZip = (groupId: string) => {
    archiveGroup.mutate({ id: groupId }, {
      onSuccess: result => {
        const sourceIds = new Set(result.conversion.bundleSourceIds ?? []);
        setSelectedIds(prev => new Set([...prev].filter(id => !sourceIds.has(id))));
        setGroupsSectionExpanded(true);
        setExpandedGroups(prev => new Set(prev).add(groupId));
        toast({
          title: "Group ZIP started",
          description: `${result.archivedCount} file(s). The original files will be removed only after the ZIP passes validation.`,
        });
      },
      onError: error => toast({
        title: "Could not create group ZIP",
        description: errorMessage(error, "Original files were not changed."),
        variant: "destructive",
      }),
    });
  };

  const isGroupArchiveRunning = (groupId: string) =>
    (archiveGroup.isPending && archiveGroup.variables?.id === groupId)
    || Boolean(conversions?.some((job) =>
      job.youtubeUrl === `group-archive://${groupId}` && job.status === "zipping"));

  const isLockedByGroupArchive = (conversionId: number) =>
    Boolean(conversions?.some((job) =>
      job.youtubeUrl.startsWith("group-archive://")
      && job.status === "zipping"
      && job.bundleSourceIds?.includes(conversionId)));

  const renderHistoryCard = (job: Conversion, groupId?: string) => (
    <ConversionCard
      key={job.id}
      conversion={job}
      showStats={previewsAndStatsEnabled}
      itemRetries={retryItemsByParent.get(job.id)}
      onRetryItem={(index) => handleRetryItem(job.id, index)}
      retryingItemIndex={itemRetry.isPending && itemRetry.variables?.id === job.id ? itemRetry.variables.index : undefined}
      isDownloaded={downloadedIds.has(job.id)}
      onDownload={() => markDownloaded(job.id)}
      selectable={!isLockedByGroupArchive(job.id) && job.status !== "zipping"}
      selected={selectedIds.has(job.id)}
      onToggleSelect={() => toggleSelectId(job.id)}
      onDelete={isLockedByGroupArchive(job.id) || job.status === "zipping" ? undefined : () => handleDeleteOne(job.id)}
      isDeleting={isDeletingOne && deletingOneId === job.id}
      onRetry={job.youtubeUrl.startsWith("group-archive://") ? undefined : () => handleRetryConversion(job.id)}
      isRetrying={isRetryPending && retryingConversionId === job.id}
      onRename={job.youtubeUrl.startsWith("group-archive://") || isLockedByGroupArchive(job.id)
        ? undefined
        : (newTitle) => renameConversion({ id: job.id, title: newTitle })}
      isRenaming={isRenaming && (renamingId as any)?.id === job.id}
      onRemoveFromGroup={groupId && !isGroupArchiveRunning(groupId) ? () => removeFromGroup(groupId, job.id) : undefined}
      isRemovingFromGroup={!!groupId && updateGroup.isPending && updateGroup.variables?.id === groupId
        && !!updateGroup.variables?.data.removeConversionIds?.includes(job.id)}
      onMoveToPersistent={job.status === "done" && job.storageMode === "temporary"
        ? () => handleMoveToPersistent(job.id)
        : undefined}
      isMovingToPersistent={moveToPersistent.isPending && moveToPersistent.variables === job.id}
    />
  );

  // Never retain a selection after a card becomes hidden or active.
  useEffect(() => {
    if (selectedIds.size === 0 || !conversions) return;
    const filtered = [...selectedIds].filter(id => visibleIdSet.has(id));
    if (filtered.length !== selectedIds.size) setSelectedIds(new Set(filtered));
  }, [conversions, groups, expandedGroups, groupsReady, groupsSectionExpanded]);

  const selectClass = "w-full pl-4 pr-10 py-3 rounded-xl bg-background border border-border/80 focus:border-primary focus:ring-2 focus:ring-primary/20 appearance-none font-medium text-sm transition-all";
  const submittedUrlCount = parseConversionUrls(url).length;

  // Archive upload progress label
  const archiveProgressLabel = isUploading && jobStatus
    ? `${jobStatus.percent}% (${jobStatus.completed}/${jobStatus.total})`
    : isUploading
    ? "Starting..."
    : null;

  return (
    <div className="min-h-screen bg-background">
      <ArchivePlaylistUploadDialog
        open={archivePlaylist !== null}
        onOpenChange={(open) => { if (!open) setArchivePlaylist(null); }}
        playlistTitle={archivePlaylist?.title ?? "Audio playlist"}
        trackCount={archivePlaylist?.itemCount}
        isSaving={isUploading}
        onSubmit={uploadArchivePlaylist}
      />
      {uploadStatusError && (
        <p role="alert" className="mx-auto max-w-5xl break-words px-3 py-2 text-xs text-destructive">
          Could not refresh Archive.org upload status: {uploadStatusError}. The upload may still be running.
        </p>
      )}
      <div className="max-w-4xl mx-auto px-3 sm:px-5 py-3 sm:py-6">
        <ArchiveUploadResults
          job={jobStatus?.status === "uploading" ? jobStatus : lastArchiveResult}
          onDismiss={() => setLastArchiveResult(null)}
        />

        {/* Header */}
        <header className="mb-3">
          <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-2.5">
            <div className="flex items-center gap-3 min-w-0">
              <BrandMark className="h-9 w-9 shrink-0" />
              <div className="flex min-w-0 items-center gap-2">
                <h1 className="text-base font-bold text-foreground tracking-tight">MP3Coffee</h1>
                <span
                  className="shrink-0 rounded-full border border-border/60 bg-muted/60 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-muted-foreground"
                  data-testid="text-app-version"
                  aria-label={`Version ${__APP_VERSION__}`}
                >
                  v{__APP_VERSION__}
                </span>
              </div>
            </div>
            <div className="flex items-center gap-2">
              <Link
                href="/settings"
                data-testid="link-connection-settings"
                aria-label="Connection settings"
                title="Connection settings"
                className="flex-shrink-0 inline-flex items-center gap-2 rounded-xl border border-border/60 px-2.5 py-2 text-xs font-semibold text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <Settings2 className="w-4 h-4" aria-hidden="true" />
                <span className="hidden sm:inline">Settings</span>
              </Link>
              <button
                type="button"
                onClick={toggleDark}
                title={darkMode ? "Switch to light mode" : "Switch to dark mode"}
                aria-label={darkMode ? "Switch to light mode" : "Switch to dark mode"}
                data-testid="button-toggle-theme"
                className="flex-shrink-0 p-2.5 rounded-xl border border-border/60 text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </header>

        {/* Convert form */}
        <div className="bg-card border border-border/60 rounded-2xl p-2.5 sm:p-4 mb-3 shadow-sm">
          <div className="mb-2 flex min-w-0 flex-nowrap items-center gap-2">
            <span
              className="inline-flex min-w-0 flex-1 items-center truncate rounded-full border border-border/50 bg-muted/70 px-2.5 py-1 text-[10px] font-semibold text-muted-foreground sm:text-[11px]"
              aria-label={isOriginalQualitySelected
                ? "Current output settings: MP3 original quality"
                : `Current output settings: ${bitrate} kbps ${bitrateType.toUpperCase()}, ${sampleRate} hertz, ${channels === 1 ? "mono" : "stereo"}`}
              title={isOriginalQualitySelected
                ? "MP3 · Original quality (ignores compression settings)"
                : `MP3 · ${bitrate} kbps · ${sampleRate.toLocaleString()} Hz · ${channels === 1 ? "Mono" : "Stereo"}`}
            >
              {isOriginalQualitySelected
                ? "MP3 · Original quality"
                : `MP3 · ${bitrate} kbps · ${sampleRate.toLocaleString()} Hz · ${channels === 1 ? "Mono" : "Stereo"}`}
            </span>
            <AudioProfilePicker
              profiles={pickerProfiles}
              current={{ bitrate, bitrateType, sampleRate, channels, speed, audioLanguage }}
              selectedProfileName={selectedAudioProfileName}
              onSelectedProfileNameChange={setSelectedAudioProfileName}
              isLoading={!settingsHydrated}
              onSelect={applyAudioProfile}
            />
          </div>
          <form onSubmit={handleSubmit} aria-label="Convert a link" data-testid="form-conversion">
            <div className="flex flex-wrap gap-2.5 mb-3 sm:flex-nowrap sm:flex-row-reverse">
              <div className="relative w-full sm:w-auto sm:flex-1">
                <div className="absolute inset-y-0 left-3.5 flex items-center pointer-events-none text-muted-foreground">
                  <Link2 className="w-4 h-4" />
                </div>
                <textarea
                  id="conversion-url"
                  data-testid="input-conversion-urls"
                  required
                  rows={1}
                  aria-label="URL or multiple URLs"
                  autoComplete="off"
                  spellCheck={false}
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="Paste a link or multiple links"
                  className={`w-full pl-10 ${(ttsTitleMode === "playlist-only" || ttsTitleMode === "playlist-and-files") ? "pr-14" : ttsTitleMode === "per-file" ? "pr-10" : "pr-4"} py-2.5 sm:py-3 rounded-xl bg-background border border-border/80 text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all text-sm resize-y min-h-11`}
                />
                {ttsTitleMode === "per-file" && (
                  <div
                    className="absolute inset-y-0 right-3 flex items-center text-muted-foreground"
                    title="Per-file TTS active"
                    aria-label="Per-file TTS active"
                    data-testid="indicator-tts-per-file"
                  >
                    <Volume2 className="w-4 h-4" aria-hidden="true" />
                  </div>
                )}
                {(ttsTitleMode === "playlist-only" || ttsTitleMode === "playlist-and-files") && (
                  <div
                    className="absolute inset-y-0 right-3 flex items-center gap-1 text-muted-foreground"
                    title={ttsTitleMode === "playlist-and-files" ? "Playlist + files TTS active" : "Playlist TTS active"}
                    aria-label={ttsTitleMode === "playlist-and-files" ? "Playlist and files TTS active" : "Playlist TTS active"}
                    data-testid="indicator-tts-playlist"
                  >
                    <Volume2 className="w-4 h-4" aria-hidden="true" />
                    <ListMusic className="w-4 h-4" aria-hidden="true" />
                  </div>
                )}
              </div>
              <div
                className="order-2 ml-auto flex h-11 shrink-0 items-center gap-1.5 self-start rounded-xl border border-border/80 bg-background pl-2.5 pr-2 text-muted-foreground sm:order-none sm:ml-0 sm:self-auto"
                title="TTS title mode"
              >
                {ttsTitleMode === "off"
                  ? <VolumeX className="h-4 w-4 shrink-0 opacity-70" aria-hidden="true" />
                  : <Volume2 className="h-4 w-4 shrink-0" aria-hidden="true" />}
                <span className="relative">
                  <select
                    aria-label="TTS title mode"
                    data-testid="select-tts-title-mode"
                    value={ttsTitleMode}
                    onChange={(event) => setTtsTitleMode(event.target.value as "off" | "per-file" | "playlist-only" | "playlist-and-files")}
                    className="h-10 w-[116px] cursor-pointer appearance-none truncate bg-transparent pl-0.5 pr-5 text-xs font-medium text-foreground outline-none"
                  >
                    <option value="off">Off</option>
                    <option value="per-file">Per-file</option>
                    <option value="playlist-only">Playlist</option>
                    <option value="playlist-and-files">Playlist + files</option>
                  </select>
                  <ChevronDown className="pointer-events-none absolute right-0 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                </span>
              </div>
              <button
                type="submit"
                data-testid="button-start-conversion"
                aria-label={submittedUrlCount > 1 ? "Convert links to ZIP" : "Convert to MP3"}
                title={submittedUrlCount > 1 ? "Convert links to ZIP" : "Convert to MP3"}
                disabled={isPending || isChecking || !url.trim()}
                className="flex h-11 w-[92px] shrink-0 self-start order-1 items-center justify-center gap-2 rounded-xl bg-primary px-3 font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2 sm:order-none"
              >
                {(isPending || isChecking)
                  ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                  : submittedUrlCount > 1
                    ? <Archive className="h-4 w-4" aria-hidden="true" />
                    : <Headphones className="h-4 w-4" aria-hidden="true" />}
                <span>Go</span>
              </button>
            </div>
            <div className="flex flex-wrap items-center justify-end gap-2 mt-2 text-xs text-muted-foreground">
              {submittedUrlCount > 1 && (
                <span role="status" aria-live="polite" className="inline-flex items-center rounded-full bg-primary/10 px-2.5 py-1 font-semibold text-primary">
                  {submittedUrlCount} links · ZIP output
                </span>
              )}
            </div>

            {/* Advanced toggle */}
            <div className="mt-2 flex w-full items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => setShowAdvanced(!showAdvanced)}
                aria-expanded={showAdvanced}
                aria-controls={showAdvanced ? "advanced-settings" : undefined}
                data-testid="button-toggle-advanced-settings"
                className="flex items-center gap-1.5 rounded-lg py-1.5 pr-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
              >
                <Settings2 className="w-3.5 h-3.5" />
                {showAdvanced ? "Hide" : "Show"} settings
                <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showAdvanced ? "rotate-180" : ""}`} />
              </button>
              {showAdvanced && (
                <AudioProfileActions
                  selectedProfile={selectedAudioProfile}
                  disableDelete={isOriginalQualitySelected}
                  isLoading={!settingsLoaded}
                  onSave={saveAudioProfile}
                  onDelete={deleteAudioProfile}
                  onSelectedProfileNameChange={setSelectedAudioProfileName}
                />
              )}
            </div>

            {showAdvanced && (
                <div id="advanced-settings" className="mt-2 grid grid-cols-2 gap-2 border-t border-border/50 pt-2.5 sm:grid-cols-3 lg:grid-cols-6">
                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1.5">Audio quality</label>
                  <div className="relative">
                    <select aria-label="Bitrate" data-testid="select-bitrate" value={bitrate} onChange={(e) => setBitrate(Number(e.target.value))} className={selectClass}>
                      <option value={8}>8 kbps</option>
                      <option value={16}>16 kbps</option>
                      <option value={24}>24 kbps</option>
                      <option value={32}>32 kbps</option>
                      <option value={64}>64 kbps</option>
                      <option value={128}>128 kbps</option>
                      <option value={192}>192 kbps</option>
                      <option value={320}>320 kbps</option>
                    </select>
                    <ChevronDown className="w-3.5 h-3.5 absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1.5">Bitrate mode</label>
                  <div className="relative">
                    <select aria-label="Bitrate type" data-testid="select-bitrate-type" value={bitrateType} onChange={(e) => setBitrateType(e.target.value as "abr" | "vbr" | "cbr")} className={selectClass}>
                      <option value="abr">Average</option>
                      <option value="vbr">Variable</option>
                      <option value="cbr">Constant</option>
                    </select>
                    <ChevronDown className="w-3.5 h-3.5 absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1.5">Sample Rate</label>
                  <div className="relative">
                    <select aria-label="Sample rate" data-testid="select-sample-rate" value={sampleRate} onChange={(e) => setSampleRate(Number(e.target.value))} className={selectClass}>
                      <option value={8000}>8000 Hz</option>
                      <option value={11025}>11025 Hz</option>
                      <option value={22050}>22050 Hz</option>
                      <option value={44100}>44100 Hz</option>
                      <option value={48000}>48000 Hz</option>
                    </select>
                    <ChevronDown className="w-3.5 h-3.5 absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1.5">Channels</label>
                  <div className="relative">
                    <select aria-label="Audio channels" data-testid="select-audio-channels" value={channels} onChange={(e) => setChannels(Number(e.target.value))} className={selectClass}>
                      <option value={1}>Mono</option>
                      <option value={2}>Stereo</option>
                    </select>
                    <ChevronDown className="w-3.5 h-3.5 absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                  </div>
                </div>

                <div>
                  <label className="block text-xs font-semibold text-foreground mb-1.5">Speed</label>
                  <div className="relative">
                    <select aria-label="Playback speed" data-testid="select-playback-speed" value={speed} onChange={(e) => setSpeed(Number(e.target.value))} className={selectClass}>
                      <option value={1.0}>1.0×</option>
                      <option value={1.1}>1.1×</option>
                      <option value={1.2}>1.2×</option>
                      <option value={1.25}>1.25×</option>
                      <option value={1.3}>1.3×</option>
                      <option value={1.5}>1.5×</option>
                      <option value={1.75}>1.75×</option>
                      <option value={2.0}>2.0×</option>
                      <option value={2.5}>2.5×</option>
                      <option value={3.0}>3.0×</option>
                    </select>
                    <ChevronDown className="w-3.5 h-3.5 absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                  </div>
                </div>
                <div>
                  <label className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <Languages className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
                    Audio language
                  </label>
                  <div className="relative">
                    <select
                      aria-label="Audio track or language"
                      data-testid="select-audio-language"
                      value={audioLanguage}
                      onChange={(e) => setAudioLanguage(e.target.value)}
                      className={selectClass}
                    >
                      {AUDIO_LANGUAGES.map(l => (
                        <option key={l.value} value={l.value}>{l.label}</option>
                      ))}
                    </select>
                    <ChevronDown className="w-3.5 h-3.5 absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                  </div>
                </div>
              </div>
            )}

          </form>
        </div>

        {/* YouTube channel chooser */}
        {previewsAndStatsEnabled && channelChooser && (
          <div className="bg-card border border-primary/40 rounded-2xl p-5 mb-6 shadow-sm">
            <div className="flex items-start justify-between gap-4 mb-4">
              <div>
                <div className="flex items-center gap-2 mb-1">
                  <ListVideo className="w-4 h-4 text-primary" />
                  <h3 className="font-semibold text-sm text-foreground">Choose channel videos</h3>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setChannelChooser(null)}
                data-testid="button-close-channel-selector"
                className="text-muted-foreground hover:text-foreground p-1 rounded-md hover:bg-muted transition-colors"
                title="Cancel"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 mb-4" role="tablist" aria-label="Channel video order">
              <button
                type="button"
                role="tab"
                aria-selected={channelSort === "latest"}
                onClick={() => setChannelSort("latest")}
                data-testid="button-channel-order-latest"
                className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-3 text-sm font-semibold transition-colors ${
                  channelSort === "latest"
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border/70 text-muted-foreground hover:border-primary/50 hover:text-foreground"
                }`}
              >
                <Clock3 className="w-4 h-4" />
                Latest
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={channelSort === "popular"}
                onClick={() => setChannelSort("popular")}
                data-testid="button-channel-order-popular"
                className={`flex items-center justify-center gap-2 rounded-xl border px-3 py-3 text-sm font-semibold transition-colors ${
                  channelSort === "popular"
                    ? "border-primary bg-primary/10 text-primary"
                    : "border-border/70 text-muted-foreground hover:border-primary/50 hover:text-foreground"
                }`}
              >
                <TrendingUp className="w-4 h-4" />
                Most popular
              </button>
            </div>

            <label className="block text-xs font-semibold text-foreground mb-1.5" htmlFor="channel-video-count">
              Number of videos
            </label>
            <input
              id="channel-video-count"
              data-testid="input-channel-video-count"
              type="number"
              min={1}
              step={1}
              value={channelLimit}
              onChange={(e) => setChannelLimit(e.target.value)}
              aria-describedby="text-channel-video-count-help"
              className="w-full px-4 py-3 rounded-xl bg-background border border-border/80 text-foreground focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all text-sm"
            />
            <p id="text-channel-video-count-help" className="mt-1.5 text-xs text-muted-foreground">
              Any positive whole number; there is no fixed maximum.
            </p>
            <div className="flex gap-3 mt-4">
              <button
                type="button"
                onClick={confirmChannelSelection}
                data-testid="button-convert-channel"
                disabled={isLoadingChannel || isPending || !hasValidChannelLimit}
                className="flex-1 px-4 py-2.5 rounded-xl font-semibold bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-2 text-sm"
              >
                {isLoadingChannel ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                {isLoadingChannel ? "Finding videos..." : `Convert ${channelLimit || "—"} video${channelLimit === "1" ? "" : "s"}`}
              </button>
              <button
                type="button"
                onClick={() => setChannelChooser(null)}
                data-testid="button-cancel-channel-selection"
                disabled={isLoadingChannel}
                className="px-4 py-2.5 rounded-xl font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-colors text-sm disabled:opacity-50"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Playlist preview */}
        {previewsAndStatsEnabled && playlistPreview && (
          <div className="bg-card border border-primary/40 rounded-2xl p-5 mb-6 shadow-sm">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <ListVideo className="w-4 h-4 text-primary" />
                <h3 className="font-semibold text-sm text-foreground">
                  Playlist · {playlistPreview.entries.length} tracks
                </h3>
                <span className="px-2 py-0.5 rounded-full bg-primary/10 text-primary text-xs font-bold">
                  {playlistPreview.selected.size} selected
                </span>
              </div>
              <button
                onClick={() => setPlaylistPreview(null)}
                data-testid="button-close-playlist-preview"
                className="text-muted-foreground hover:text-foreground p-1 rounded-md hover:bg-muted transition-colors"
                title="Cancel"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={togglePlaylistAll}
              data-testid="button-toggle-playlist-selection"
              className="flex items-center gap-1.5 text-sm font-medium text-primary hover:text-primary/80 mb-3"
            >
              {playlistPreview.selected.size === playlistPreview.entries.length
                ? <><CheckSquare className="w-4 h-4" /> Deselect all</>
                : <><Square className="w-4 h-4" /> Select all</>}
            </button>

            <div className="max-h-72 overflow-y-auto border border-border/50 rounded-lg divide-y divide-border/40">
              {playlistPreview.entries.map((entry, idx) => {
                const checked = playlistPreview.selected.has(idx);
                return (
                  <label
                    key={idx}
                    className="flex items-center gap-3 px-3 py-2 hover:bg-muted/50 cursor-pointer transition-colors"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => togglePlaylistItem(idx)}
                      data-testid={`checkbox-playlist-track-${idx}`}
                      className="w-4 h-4 rounded text-primary focus:ring-primary"
                    />
                    <span className="text-xs text-muted-foreground font-mono w-8 flex-shrink-0">
                      {String(idx + 1).padStart(2, "0")}
                    </span>
                    <span className={`text-sm truncate ${checked ? "text-foreground" : "text-muted-foreground"}`}>
                      {entry.title || `Track ${idx + 1}`}
                    </span>
                  </label>
                );
              })}
            </div>

            <div className="flex gap-3 mt-4">
              <button
                onClick={confirmPlaylist}
                data-testid="button-convert-playlist-selection"
                disabled={playlistPreview.selected.size === 0 || isPending}
                className="flex-1 px-4 py-2.5 rounded-xl font-semibold bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-2 text-sm"
              >
                {isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                Convert {playlistPreview.selected.size} track{playlistPreview.selected.size !== 1 ? "s" : ""}
              </button>
              <button
                onClick={() => setPlaylistPreview(null)}
                data-testid="button-cancel-playlist-selection"
                className="px-4 py-2.5 rounded-xl font-medium text-muted-foreground hover:text-foreground hover:bg-muted transition-colors text-sm"
              >
                Cancel
              </button>
            </div>
          </div>
        )}

        {/* Disk space summary and usage */}
        {diskSpaceDisplay && (
          <div
            className="mb-5 flex flex-col gap-1.5 rounded-xl border border-border/50 bg-card/70 px-2.5 py-2 text-xs text-muted-foreground"
            data-testid="disk-space-summary"
            aria-label={[
              diskSpaceDisplay.storageScope === "cloud-shell-home" ? "Cloud Shell home storage" : "Filesystem storage",
              diskSpaceDisplay.uploadsDirBytes !== null ? `${formatBytes(diskSpaceDisplay.uploadsDirBytes)} in converted files` : "",
              diskSpaceDisplay.freeBytes !== null ? `${formatBytes(diskSpaceDisplay.freeBytes)} free` : "",
              diskSpaceDisplay.usedBytes !== null ? `${formatBytes(diskSpaceDisplay.usedBytes)} used` : "",
              diskSpaceDisplay.totalBytes !== null ? `${formatBytes(diskSpaceDisplay.totalBytes)} total` : "",
            ].filter(Boolean).join(", ")}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-1.5">
                <HardDrive className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span className="truncate font-medium text-foreground">
                  {googleShellMode
                    ? "Persistent"
                    : diskSpaceDisplay.storageScope === "cloud-shell-home" ? "Cloud Shell" : "Disk"}
                </span>
                {diskSpaceDisplay.uploadsDirBytes !== null && (
                  <span className="truncate tabular-nums" data-testid="disk-app-usage">
                    {formatBytes(diskSpaceDisplay.uploadsDirBytes)} in files
                  </span>
                )}
              </div>
              {diskSpaceDisplay.freeBytes !== null && (
                <span className="shrink-0 tabular-nums text-foreground/80" data-testid="disk-free-space">
                  {formatBytes(diskSpaceDisplay.freeBytes)} free
                </span>
              )}
            </div>
            {diskSpaceDisplay.usagePercent !== null && (
              <div
                role="progressbar"
                aria-label="Disk usage"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={diskSpaceDisplay.usagePercent}
                aria-valuetext={`${diskSpaceDisplay.usagePercent}% used`}
                data-testid="disk-usage-progress"
                className="h-2 w-full overflow-hidden rounded-full bg-muted"
              >
                <div
                  className={`h-full rounded-full transition-[width] duration-300 ${
                    diskSpaceDisplay.usagePercent >= 90
                      ? "bg-destructive"
                      : diskSpaceDisplay.usagePercent >= 75
                        ? "bg-amber-500"
                        : "bg-primary"
                  }`}
                  style={{ width: `${diskSpaceDisplay.usagePercent}%` }}
                />
              </div>
            )}
            {diskSpaceDisplay.usagePercent !== null
              && diskSpaceDisplay.usedBytes !== null
              && diskSpaceDisplay.totalBytes !== null && (
                <p className="text-[11px] leading-tight text-muted-foreground/80" data-testid="disk-scope-caption">
                  {diskSpaceDisplay.storageScope === "cloud-shell-home" ? "Home folder" : "Disk"}{" "}
                  {formatBytes(diskSpaceDisplay.usedBytes)} of {formatBytes(diskSpaceDisplay.totalBytes)} used ·{" "}
                  <span className="font-semibold tabular-nums text-foreground" data-testid="disk-usage-percent">
                    {diskSpaceDisplay.usagePercent}%
                  </span>
                </p>
              )}
            {googleShellMode && temporaryDiskSpaceDisplay && (
              <div
                className="mt-0.5 flex flex-col gap-1 border-t border-border/40 pt-1.5"
                data-testid="temporary-disk-space-summary"
                aria-label={[
                  "Ephemeral /tmp storage",
                  temporaryDiskSpaceDisplay.uploadsDirBytes !== null ? `${formatBytes(temporaryDiskSpaceDisplay.uploadsDirBytes)} in gmp3 temp files` : "",
                  temporaryDiskSpaceDisplay.freeBytes !== null ? `${formatBytes(temporaryDiskSpaceDisplay.freeBytes)} free` : "",
                  temporaryDiskSpaceDisplay.usedBytes !== null ? `${formatBytes(temporaryDiskSpaceDisplay.usedBytes)} used` : "",
                  temporaryDiskSpaceDisplay.totalBytes !== null ? `${formatBytes(temporaryDiskSpaceDisplay.totalBytes)} total` : "",
                ].filter(Boolean).join(", ")}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <HardDrive className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate font-medium text-foreground">Ephemeral</span>
                    {temporaryDiskSpaceDisplay.uploadsDirBytes !== null && (
                      <span className="truncate tabular-nums" data-testid="temporary-app-usage">
                        {formatBytes(temporaryDiskSpaceDisplay.uploadsDirBytes)} in temp files
                      </span>
                    )}
                  </div>
                  {temporaryDiskSpaceDisplay.freeBytes !== null && (
                    <span className="shrink-0 tabular-nums text-foreground/80" data-testid="temporary-free-space">
                      {formatBytes(temporaryDiskSpaceDisplay.freeBytes)} free
                    </span>
                  )}
                </div>
                {temporaryDiskSpaceDisplay.usagePercent !== null && (
                  <div
                    role="progressbar"
                    aria-label="Ephemeral storage usage"
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-valuenow={temporaryDiskSpaceDisplay.usagePercent}
                    aria-valuetext={`${temporaryDiskSpaceDisplay.usagePercent}% used`}
                    data-testid="temporary-disk-usage-progress"
                    className="h-2 w-full overflow-hidden rounded-full bg-muted"
                  >
                    <div
                      className={`h-full rounded-full transition-[width] duration-300 ${
                        temporaryDiskSpaceDisplay.usagePercent >= 90
                          ? "bg-destructive"
                          : temporaryDiskSpaceDisplay.usagePercent >= 75
                            ? "bg-amber-500"
                            : "bg-primary"
                      }`}
                      style={{ width: `${temporaryDiskSpaceDisplay.usagePercent}%` }}
                    />
                  </div>
                )}
                {temporaryDiskSpaceDisplay.usagePercent !== null
                  && temporaryDiskSpaceDisplay.usedBytes !== null
                  && temporaryDiskSpaceDisplay.totalBytes !== null && (
                    <p className="text-[11px] leading-tight text-muted-foreground/80" data-testid="temporary-scope-caption">
                      Container disk {formatBytes(temporaryDiskSpaceDisplay.usedBytes)} of{" "}
                      {formatBytes(temporaryDiskSpaceDisplay.totalBytes)} used ·{" "}
                      <span className="font-semibold tabular-nums text-foreground" data-testid="temporary-disk-usage-percent">
                        {temporaryDiskSpaceDisplay.usagePercent}%
                      </span>
                    </p>
                  )}
              </div>
            )}
          </div>
        )}

        {/* Persistent actions toolbar — visible whenever there's history */}
        {history.length > 0 && (
          <div aria-label="History actions" className="bg-card border border-border/60 rounded-2xl px-3 py-3 sm:px-4 mb-6 flex items-center gap-2 flex-wrap">
            {/* Select all toggle */}
            <button
              onClick={toggleSelectAll}
              data-testid="button-toggle-select-all-history"
              disabled={selectableHistoryIds.length === 0}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium text-muted-foreground hover:text-foreground hover:bg-muted/60 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {allHistorySelected ? (
                <><CheckCheck className="w-3.5 h-3.5" /> Deselect all</>
              ) : (
                <><CheckSquare className="w-3.5 h-3.5" /> Select all</>
              )}
              {selectableHistoryIds.length > 0 && (
                <span className="ml-1 px-1.5 py-0.5 rounded-full bg-muted text-muted-foreground text-xs font-semibold">
                  {visibleSelectedIds.length}/{selectableHistoryIds.length}
                </span>
              )}
            </button>

            <div className="w-px h-5 bg-border/60 mx-1" />

            {/* Download selected */}
            <button
              onClick={handleDownloadSelected}
              data-testid="button-zip-selected"
              disabled={isZipping || selectedDoneCount === 0}
              title={selectedDoneCount === 0 ? "Select completed files first" : `Bundle ${selectedDoneCount} file(s) into a ZIP`}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {isZipping ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
              Zip Files
              {selectedDoneCount > 0 && <span className="ml-0.5 text-xs opacity-70">({selectedDoneCount})</span>}
            </button>

            {/* Archive.org */}
            <button
              onClick={handleArchiveSelected}
              data-testid="button-archive-selected"
              disabled={isUploading || selectedDoneCount === 0}
              title={selectedDoneCount === 0 ? "Select completed files first" : `Upload ${selectedDoneCount} file(s) to Archive.org`}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium text-muted-foreground hover:text-amber-600 hover:bg-amber-50 dark:hover:bg-amber-900/20 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              {isUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Archive className="w-3.5 h-3.5" />}
              Archive.org
              {archiveProgressLabel && (
                <span className="ml-0.5 text-xs font-semibold text-amber-600">{archiveProgressLabel}</span>
              )}
              {!archiveProgressLabel && selectedDoneCount > 0 && (
                <span className="ml-0.5 text-xs opacity-70">({selectedDoneCount})</span>
              )}
            </button>
            {isUploading && activeJobId && (
              <button
                onClick={handleCancelArchiveUpload}
                data-testid="button-cancel-archive-upload"
                disabled={isCancelling}
                title="Stop the active Archive.org upload"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium text-destructive hover:bg-destructive/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isCancelling ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <X className="w-3.5 h-3.5" />}
                {isCancelling ? "Stopping…" : "Cancel upload"}
              </button>
            )}
            {/* Delete selected */}
            <button
              onClick={handleDeleteSelected}
              data-testid="button-delete-selected-history"
              disabled={isDeleting || visibleSelectedIds.length === 0}
              title={visibleSelectedIds.length === 0 ? "Select files to delete" : "Delete selected files"}
              className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors disabled:opacity-40 disabled:cursor-not-allowed ${
                confirmDelete
                  ? "bg-destructive text-destructive-foreground"
                  : "text-muted-foreground hover:text-destructive hover:bg-destructive/10"
              }`}
            >
              {isDeleting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
              {confirmDelete ? "Confirm delete" : "Delete"}
              {visibleSelectedIds.length > 0 && !confirmDelete && (
                <span className="ml-0.5 text-xs opacity-70">({visibleSelectedIds.length})</span>
              )}
            </button>

            <button
              onClick={() => setGroupPanel(v => !v)}
              data-testid="button-open-group-panel"
              disabled={!groupsReady || groupableIds.length === 0}
              aria-expanded={groupPanel}
              title={groupableIds.length === 0 ? "Select completed ungrouped files" : "Group selected files"}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium text-muted-foreground hover:text-primary hover:bg-primary/10 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <FolderPlus className="w-3.5 h-3.5" />
              Group
              {groupableIds.length > 0 && <span className="ml-0.5 text-xs opacity-70">({groupableIds.length})</span>}
            </button>

            {groupPanel && groupableIds.length > 0 && (
              <div className="w-full mt-1 pt-3 border-t border-border/50 flex flex-col sm:flex-row sm:items-center gap-2" data-testid="panel-group">
                <div className="relative sm:w-48">
                  <select
                    aria-label="Group target"
                    data-testid="select-group-target"
                    value={groupTarget}
                    onChange={e => setGroupTarget(e.target.value)}
                    className={selectClass + " py-2"}
                  >
                    <option value="new">New group</option>
                    {groups?.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
                  </select>
                  <ChevronDown className="w-3.5 h-3.5 absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                </div>
                {groupTarget === "new" && (
                  <>
                    <input
                      value={groupName}
                      onChange={e => setGroupName(e.target.value)}
                      onKeyDown={e => { if (e.key === "Enter") submitGroup(); }}
                      maxLength={80}
                      placeholder="Group name"
                      aria-label="New group name"
                      data-testid="input-new-group-name"
                      className="flex-1 min-w-0 px-3 py-2 rounded-xl bg-background border border-border/80 text-sm focus:outline-none focus:border-primary"
                    />
                    <ColorPicker value={groupColor} onChange={setGroupColor} idPrefix="new-group" />
                  </>
                )}
                <button
                  onClick={submitGroup}
                  data-testid="button-submit-group"
                  disabled={createGroup.isPending || updateGroup.isPending || (groupTarget === "new" && !groupName.trim())}
                  className="px-4 py-2 rounded-xl text-sm font-semibold bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 flex items-center justify-center gap-1.5"
                >
                  {(createGroup.isPending || updateGroup.isPending) && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  {groupTarget === "new" ? "Create" : "Add"}
                </button>
              </div>
            )}
          </div>
        )}

        {/* Content */}
        {isLoading ? (
          <div className="flex justify-center py-16 text-muted-foreground">
            <Loader2 className="w-8 h-8 animate-spin" />
          </div>
        ) : (
          <div className="space-y-8">

            {/* Active jobs */}
            {activeJobs.length > 0 && (
              <section>
                <div className="flex items-center gap-2 mb-3">
                  <ListVideo className="w-4 h-4 text-primary" />
                  <h2 className="text-sm font-semibold text-foreground uppercase tracking-wide">
                    Processing
                  </h2>
                  <span className="px-2 py-0.5 rounded-full bg-primary/10 text-primary text-xs font-bold">
                    {activeJobs.length}
                  </span>
                  {progressUpdatesMode === "realtime" && activity.data && (
                    <span
                      className="ml-auto inline-flex flex-wrap items-center gap-x-1.5 rounded-full border border-border/60 bg-muted/50 px-2 py-0.5 text-[10px] font-medium text-muted-foreground"
                      data-testid="live-activity-strip"
                    >
                      <span>Downloading {activity.data.activeDownloads}</span>
                      <span>· {formatBytes(activity.data.downloadSpeedBps)}/s</span>
                      <span>· FFmpeg {activity.data.activeConversions}</span>
                    </span>
                  )}
                </div>
                <div className="space-y-3">
                  {activeJobs.map(job => (
                    <ConversionCard
                      key={job.id}
                      conversion={job}
                      showStats={previewsAndStatsEnabled}
                      itemRetries={retryItemsByParent.get(job.id)}
                      onRetryItem={(index) => handleRetryItem(job.id, index)}
                      retryingItemIndex={itemRetry.isPending && itemRetry.variables?.id === job.id ? itemRetry.variables.index : undefined}
                      isDownloaded={downloadedIds.has(job.id)}
                      onDownload={() => markDownloaded(job.id)}
                      onCancel={job.youtubeUrl.startsWith("group-archive://")
                        ? undefined
                        : () => cancelConversion(job.id)}
                      isCancelling={isCancelPending && cancellingId === job.id}
                      onRename={job.youtubeUrl.startsWith("group-archive://")
                        ? undefined
                        : (newTitle) => renameConversion({ id: job.id, title: newTitle })}
                      isRenaming={isRenaming && (renamingId as any)?.id === job.id}
                    />
                  ))}
                </div>
              </section>
            )}

            {/* History */}
            {(history.length > 0 || (groups?.length ?? 0) > 0) && (
              <section>
                <div className="flex items-center gap-2 mb-3">
                  <History className="w-4 h-4 text-muted-foreground" />
                  <h2 className="text-sm font-semibold text-foreground uppercase tracking-wide">
                    History
                  </h2>
                  <span className="px-2 py-0.5 rounded-full bg-muted text-muted-foreground text-xs font-bold">
                    {history.length}
                  </span>
                </div>
                {groupsLoading ? (
                  <div className="space-y-3" aria-busy="true" aria-label="Loading history">
                    {[0, 1, 2].map(i => <div key={i} className="h-20 rounded-2xl bg-muted/60 animate-pulse" />)}
                  </div>
                ) : !groupsReady ? (
                  <div role="alert" className="flex flex-wrap items-center gap-3 p-4 rounded-2xl border border-destructive/30 bg-destructive/5 text-sm text-destructive">
                    <AlertCircle className="w-4 h-4" />
                    <span className="flex-1">Could not load groups.</span>
                    <button
                      onClick={() => refetchGroups()}
                      disabled={groupsFetching}
                      data-testid="button-retry-groups"
                      className="px-3 py-1.5 rounded-lg border border-destructive/40 font-medium hover:bg-destructive/10 disabled:opacity-50 flex items-center gap-1.5"
                    >
                      {groupsFetching && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      Retry
                    </button>
                  </div>
                ) : (
                  <div className="space-y-3">
                    {!!groups!.length && (
                      <section
                        aria-label="Completed groups"
                        data-testid="history-groups-section"
                        className="rounded-2xl border border-border/60 bg-card/50 p-2.5 sm:p-3"
                      >
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <button
                            type="button"
                            onClick={toggleGroupsSection}
                            aria-expanded={groupsSectionExpanded}
                            aria-controls="completed-history-groups"
                            aria-label={`${groupsSectionExpanded ? "Hide" : "Show"} completed groups`}
                            data-testid="button-toggle-all-groups-section"
                            className="flex min-w-0 items-center gap-2 rounded-lg px-2 py-2 text-left text-sm font-semibold text-foreground hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                          >
                            <FolderOpen className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                            <span>Completed groups</span>
                            <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-bold text-muted-foreground">
                              {groups!.length}
                            </span>
                            <ChevronDown
                              className={`ml-1 h-4 w-4 shrink-0 text-muted-foreground transition-transform ${groupsSectionExpanded ? "rotate-180" : ""}`}
                              aria-hidden="true"
                            />
                          </button>
                          {groupsSectionExpanded && (
                            <button
                              type="button"
                              onClick={toggleAllGroups}
                              data-testid="button-toggle-all-individual-groups"
                              aria-label={`${allGroupsExpanded ? "Collapse" : "Expand"} all completed groups`}
                              className="min-h-10 rounded-lg border border-border/70 px-3 py-2 text-sm font-medium text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                            >
                              {allGroupsExpanded ? "Collapse all" : "Expand all"}
                            </button>
                          )}
                        </div>
                        <div id="completed-history-groups" hidden={!groupsSectionExpanded} className="mt-3 space-y-3">
                          {groups!.map(g => (
                            <ConversionGroupSection
                              key={g.id}
                              group={g}
                              members={groupMembers(g.id)}
                              expanded={expandedGroups.has(g.id)}
                              onToggle={() => toggleGroup(g.id)}
                              onSave={(name, color) => saveGroup(g.id, name, color)}
                              isSaving={updateGroup.isPending && updateGroup.variables?.id === g.id && !!updateGroup.variables?.data.name}
                              onDissolve={() => dissolve(g.id)}
                              isDissolving={dissolveGroup.isPending && dissolveGroup.variables?.id === g.id}
                              selectedMemberCount={groupMembers(g.id).filter(member => selectedIds.has(member.id)).length}
                              onToggleSelectAll={() => toggleGroupMembersSelection(g.id)}
                              onDeleteContents={() => deleteGroupContentsPermanently(g.id)}
                              isDeletingContents={deleteGroupContents.isPending && deleteGroupContents.variables?.id === g.id}
                              onArchive={() => archiveGroupToZip(g.id)}
                              isArchiving={isGroupArchiveRunning(g.id)}
                              renderCard={(c) => renderHistoryCard(c, g.id)}
                            />
                          ))}
                        </div>
                      </section>
                    )}
                    {ungroupedHistory.map(job => renderHistoryCard(job))}
                  </div>
                )}
              </section>
            )}

            {!isLoading && conversions?.length === 0 && (
              <div className="text-center py-16 text-muted-foreground">
                <Music className="w-12 h-12 mx-auto mb-4 opacity-20" />
                <p className="text-sm">No conversions yet.</p>
              </div>
            )}
          </div>
        )}

        {/* Archive account link is managed in Settings → Archive */}
        <footer className="mt-12 pt-6 border-t border-border/40 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-muted-foreground">
          <span className="opacity-50">MP3Coffee · yt-dlp powered</span>
        </footer>

      </div>
    </div>
  );
}
