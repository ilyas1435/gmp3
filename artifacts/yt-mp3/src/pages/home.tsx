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
  useArchiveUpload,
  useIACredentials,
  useSettings,
  useSaveSettings,
} from "@/hooks/use-conversions";
import { ConversionCard } from "@/components/ConversionCard";
import { ConversionGroupSection, ColorPicker } from "@/components/ConversionGroupSection";
import { StorageCleanupPanel } from "@/components/StorageCleanupPanel";
import { useConversionGroups, useCreateGroup, useUpdateGroup, useDissolveGroup, useDeleteGroupContents, useArchiveGroup, errorMessage, GROUP_COLORS } from "@/hooks/use-conversion-groups";
import { getVisibleHistoryIds, removeHiddenGroupSelections, toggleGroupSelection, updateExpandedGroupIds } from "@/lib/history-group-visibility";
import { ArchiveManager } from "@/components/ArchiveManager";
import { CookiesManager } from "@/components/CookiesManager";
import { AudioProfilePicker } from "@/components/AudioProfilePicker";
import {
  Loader2, Music, Settings2, Link2, ChevronDown, History, ListVideo,
  HardDrive, Trash2, Download, X, CheckSquare, Square, CheckCheck, Archive,
  Server, ExternalLink, Pencil, Check, Moon, Sun, Languages, Clock3, TrendingUp, FolderPlus, FolderOpen, AlertCircle,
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
const IA_ACCOUNT_URL_KEY = "mp3conv-ia-account-url";
const DEFAULT_IA_ACCOUNT_URL = "https://archive.org/details/@ilyas143555";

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

const DOWNLOAD_SERVERS = [
  { value: "best",              label: "Automatic" },
  { value: "android_testsuite", label: "Android test" },
  { value: "ios",               label: "iPhone / iPad" },
  { value: "android",           label: "Android" },
  { value: "mweb",              label: "Mobile web" },
  { value: "tv",                label: "TV" },
  { value: "direct",            label: "Direct" },
] as const;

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
  const saveSettingsMutation = useSaveSettings();
  const { mutate: saveSettings } = saveSettingsMutation;
  const settingsApplied = useRef(false);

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
  const [playlistConcurrency, setPlaylistConcurrency] = useState(2);
  const [audioProfiles, setAudioProfiles] = useState<AudioProfile[]>([]);
  const [cookiesEnabled, setCookiesEnabled] = useState<boolean>(false);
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
  const [lastIaUrl, setLastIaUrl] = useState<string>(() => localStorage.getItem(LAST_IA_URL_KEY) ?? "");
  const [iaAccountUrl, setIaAccountUrl] = useState<string>(
    () => localStorage.getItem(IA_ACCOUNT_URL_KEY) ?? DEFAULT_IA_ACCOUNT_URL,
  );
  const [editingIaUrl, setEditingIaUrl] = useState(false);
  const [iaUrlDraft, setIaUrlDraft] = useState("");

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
    if (dbSettings.cookiesEnabled != null) setCookiesEnabled(dbSettings.cookiesEnabled);
    if (dbSettings.audioLanguage) setAudioLanguage(dbSettings.audioLanguage);
    if (dbSettings.playlistDownloadMode) setPlaylistDownloadMode(dbSettings.playlistDownloadMode);
    if (dbSettings.playlistConcurrency != null) setPlaylistConcurrency(dbSettings.playlistConcurrency);
    setAudioProfiles(dbSettings.audioProfiles ?? []);
  }, [settingsLoaded, dbSettings]);

  // Persist settings to DB on change (after initial hydration)
  useEffect(() => {
    if (!settingsApplied.current) return;
    saveSettings({
      data: {
        bitrate,
        bitrateType,
        sampleRate,
        channels,
        speed,
        downloadServer,
        cookiesEnabled,
        audioLanguage,
        playlistDownloadMode,
        playlistConcurrency,
      } as SettingsUpdate,
    });
  }, [
    bitrate,
    bitrateType,
    sampleRate,
    channels,
    speed,
    downloadServer,
    cookiesEnabled,
    audioLanguage,
    playlistDownloadMode,
    playlistConcurrency,
  ]);

  const saveAudioProfile = async (name: string) => {
    const normalizedName = name.trim();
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
    };
    const nextProfiles = [...audioProfiles];
    if (matchingIndex >= 0) nextProfiles[matchingIndex] = profile;
    else nextProfiles.push(profile);

    await saveSettingsMutation.mutateAsync({ data: { audioProfiles: nextProfiles } });
    setAudioProfiles(nextProfiles);
  };

  const deleteAudioProfile = async (name: string) => {
    const nextProfiles = audioProfiles.filter(
      (profile) => profile.name.trim().toLocaleLowerCase() !== name.trim().toLocaleLowerCase(),
    );
    await saveSettingsMutation.mutateAsync({ data: { audioProfiles: nextProfiles } });
    setAudioProfiles(nextProfiles);
  };

  const applyAudioProfile = (profile: AudioProfile) => {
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

  const { data: conversions, isLoading } = useConversions();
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
    retryUpload,
    cancelUpload,
    isUploading,
    isRetrying,
    isCancelling,
    activeJobId,
    jobStatus,
    clearJob,
  } = useArchiveUpload();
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
  const { data: iaCredentials } = useIACredentials();
  const { toast } = useToast();
  const itemRetry = useRetryConversionItem();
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

  // Show toast when archive upload finishes
  useEffect(() => {
    if (!jobStatus) return;
    if (jobStatus.status === "done") {
      const url = jobStatus.iaPageUrl;
      setLastIaUrl(url);
      localStorage.setItem(LAST_IA_URL_KEY, url);
      if (jobStatus.failed > 0) {
        toast({
          title: `Uploaded ${jobStatus.completed}; ${jobStatus.failed} failed`,
          description: "Retry the failed files to continue this same Archive.org upload.",
          variant: "destructive",
        });
        return;
      }
      toast({
        title: `Uploaded ${jobStatus.completed} file(s) to Archive.org`,
        description: `The item page takes 2–5 minutes to go live. Check your Archive.org account to confirm.`,
      });
      clearJob();
      setSelectedIds(new Set());
    } else if (jobStatus.status === "error") {
      toast({ title: "Archive.org upload failed", description: jobStatus.error ?? "Unknown error", variant: "destructive" });
    } else if (jobStatus.status === "cancelled") {
      toast({ title: "Archive.org upload cancelled", description: "Completed files were kept. Resume the remaining files when ready." });
    }
  }, [jobStatus?.status]);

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
    const urls = [...new Set(url.split(",").map(value => value.trim()).filter(Boolean))];
    if (urls.length === 0) return;
    if (urls.some(candidate => !/^https?:\/\/\S+$/i.test(candidate))) {
      toast({ title: "Check the URLs", description: "Use full http:// or https:// links separated by commas.", variant: "destructive" });
      return;
    }
    if (urls.length > 150) {
      toast({ title: "Too many URLs", description: "Submit up to 150 links in one ZIP job.", variant: "destructive" });
      return;
    }
    if (urls.length > 1) {
      startConversion(urls[0], undefined, urls);
      return;
    }
    const trimmed = urls[0];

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
    startUpload(ids, {
      onError: (err: any) => toast({ title: "Archive.org upload failed", description: err.message, variant: "destructive" }),
    });
  };

  const handleRetryArchiveUpload = () => {
    if (!activeJobId) return;
    retryUpload(activeJobId, {
      onError: (err: Error) => toast({ title: "Retry failed", description: err.message, variant: "destructive" }),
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
          description: `${result.archivedCount} file(s). Originals are removed only after the ZIP passes validation.`,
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
      itemRetries={conversions?.filter((child) => child.retryOfConversionId === job.id)}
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
    />
  );

  // Never retain a selection after a card becomes hidden or active.
  useEffect(() => {
    if (selectedIds.size === 0 || !conversions) return;
    const filtered = [...selectedIds].filter(id => visibleIdSet.has(id));
    if (filtered.length !== selectedIds.size) setSelectedIds(new Set(filtered));
  }, [conversions, groups, expandedGroups, groupsReady, groupsSectionExpanded]);

  const selectClass = "w-full pl-4 pr-10 py-3 rounded-xl bg-background border border-border/80 focus:border-primary focus:ring-2 focus:ring-primary/20 appearance-none font-medium text-sm transition-all";
  const submittedUrlCount = url.split(",").map(value => value.trim()).filter(Boolean).length;

  // Archive upload progress label
  const archiveProgressLabel = isUploading && jobStatus
    ? `${jobStatus.percent}% (${jobStatus.completed}/${jobStatus.total})`
    : isUploading
    ? "Starting..."
    : null;

  return (
    <div className="min-h-screen bg-background">
      <div className="max-w-4xl mx-auto px-3 sm:px-5 py-3 sm:py-6">

        {/* Header */}
        <header className="mb-3">
          <div className="flex items-center justify-between gap-2 border-b border-border/50 pb-2.5">
            <div className="flex items-center gap-3 min-w-0">
              <div className="flex items-center justify-center p-2 bg-primary/10 text-primary rounded-xl flex-shrink-0">
                <Music className="w-5 h-5" aria-hidden="true" />
              </div>
              <div className="flex min-w-0 items-center gap-2">
                <h1 className="text-base font-bold text-foreground tracking-tight">MP3 Converter</h1>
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
          <div className="pt-3">
            <h2 className="text-xl sm:text-2xl font-bold text-foreground tracking-tight">
              Turn a link into audio.
            </h2>
          </div>
        </header>

        {/* Convert form */}
        <div className="bg-card border border-border/60 rounded-2xl p-2.5 sm:p-4 mb-3 shadow-sm">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-x-2 gap-y-1.5">
            <h2 className="shrink-0 text-base font-semibold text-foreground tracking-tight">Convert a link</h2>
            <AudioProfilePicker
              profiles={audioProfiles}
              current={{ bitrate, bitrateType, sampleRate, channels, speed, audioLanguage }}
              isLoading={!settingsLoaded}
              onSelect={applyAudioProfile}
              onSave={saveAudioProfile}
              onDelete={deleteAudioProfile}
            />
          </div>
          <div className="mb-2">
            <span
              className="inline-flex w-fit items-center rounded-full bg-muted/70 border border-border/50 px-2.5 py-1 text-[11px] font-semibold text-muted-foreground"
              aria-label={`Current output settings: ${bitrate} kbps ${bitrateType.toUpperCase()}, ${sampleRate} hertz, ${channels === 1 ? "mono" : "stereo"}`}
            >
              MP3 · {bitrate} kbps · {sampleRate.toLocaleString()} Hz · {channels === 1 ? "Mono" : "Stereo"}
            </span>
          </div>
          <form onSubmit={handleSubmit} data-testid="form-conversion">
            <div className="flex flex-col sm:flex-row gap-2.5 mb-3">
              <div className="relative flex-1">
                <div className="absolute inset-y-0 left-3.5 flex items-center pointer-events-none text-muted-foreground">
                  <Link2 className="w-4 h-4" />
                </div>
                <textarea
                  id="conversion-url"
                  data-testid="input-conversion-urls"
                  required
                  rows={1}
                  aria-label="URL or comma-separated URLs"
                  autoComplete="off"
                  spellCheck={false}
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder="Paste a link or multiple links"
                  className="w-full pl-10 pr-4 py-2.5 sm:py-3 rounded-xl bg-background border border-border/80 text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all text-sm resize-y min-h-11"
                />
              </div>
              <button
                type="submit"
                data-testid="button-start-conversion"
                disabled={isPending || isChecking || !url.trim()}
                className="w-full sm:w-auto min-h-11 px-5 py-2.5 sm:py-3 rounded-xl font-semibold bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center justify-center gap-2 text-sm flex-shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
              >
                {(isPending || isChecking) ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
                {submittedUrlCount > 1 ? "Convert to ZIP" : "Convert to MP3"}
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
            <button
              type="button"
              onClick={() => setShowAdvanced(!showAdvanced)}
              aria-expanded={showAdvanced}
              aria-controls={showAdvanced ? "advanced-settings" : undefined}
              data-testid="button-toggle-advanced-settings"
              className="mt-2 flex items-center gap-1.5 rounded-lg py-1.5 pr-2 text-sm font-medium text-muted-foreground hover:text-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              <Settings2 className="w-3.5 h-3.5" />
              {showAdvanced ? "Hide" : "Show"} settings
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showAdvanced ? "rotate-180" : ""}`} />
            </button>

            {showAdvanced && (
                <div id="advanced-settings" className="mt-2 pt-2.5 border-t border-border/50 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
                <div className="col-span-2 sm:col-span-3 lg:col-span-6 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1.5">Playlist download</label>
                    <div className="relative">
                      <select
                        aria-label="Playlist download mode"
                        data-testid="select-playlist-download-mode"
                        value={playlistDownloadMode}
                        onChange={(event) => setPlaylistDownloadMode(event.target.value as PlaylistDownloadMode)}
                        className={selectClass}
                      >
                        <option value="all">Download entire playlist automatically</option>
                        <option value="select">Review and select tracks</option>
                      </select>
                      <ChevronDown className="w-3.5 h-3.5 absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-foreground mb-1.5">Parallel playlists</label>
                    <div className="relative">
                      <select
                        aria-label="Parallel playlists"
                        data-testid="select-playlist-concurrency"
                        value={playlistConcurrency}
                        onChange={(event) => setPlaylistConcurrency(Number(event.target.value))}
                        className={selectClass}
                      >
                        {[1, 2, 3, 4].map((count) => (
                          <option key={count} value={count}>{count} at a time</option>
                        ))}
                      </select>
                      <ChevronDown className="w-3.5 h-3.5 absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                    </div>
                  </div>
                  <p className="text-[11px] leading-4 text-muted-foreground sm:col-span-2">
                    Higher playlist counts use more Cloud Shell CPU, network, and storage.
                  </p>
                </div>
                <div className="col-span-2 sm:col-span-3 lg:col-span-6">
                  <label className="block text-xs font-semibold text-foreground mb-1.5 flex items-center gap-1.5">
                    <Server className="w-3.5 h-3.5 text-muted-foreground" />
                    YouTube mode
                  </label>
                  <div className="relative">
                    <select
                      aria-label="Download server"
                      data-testid="select-download-server"
                      value={downloadServer}
                      onChange={(e) => setDownloadServer(e.target.value)}
                      className={selectClass}
                    >
                      {DOWNLOAD_SERVERS.map(s => (
                        <option key={s.value} value={s.value}>{s.label}</option>
                      ))}
                    </select>
                    <ChevronDown className="w-3.5 h-3.5 absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                  </div>
                </div>

                {/* Audio Language / Dubbing */}
                <div className="col-span-2 sm:col-span-3 lg:col-span-6">
                  <label className="block text-xs font-semibold text-foreground mb-1.5 flex items-center gap-1.5">
                    <Languages className="w-3.5 h-3.5 text-muted-foreground" />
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

                {/* Cookies file section */}
                <div className="col-span-2 sm:col-span-3 lg:col-span-6 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-foreground">Cookies File</span>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        role="switch"
                        aria-checked={cookiesEnabled}
                        aria-label={`Use a cookies.txt file. ${cookiesEnabled ? "Enabled" : "Disabled"}`}
                        data-testid="switch-cookies-enabled"
                        onClick={() => setCookiesEnabled(!cookiesEnabled)}
                        className={`inline-flex items-center gap-2 rounded-lg py-1 text-xs text-muted-foreground transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary ${
                          cookiesEnabled ? "text-primary" : ""
                        }`}
                      >
                        <span>{cookiesEnabled ? "Enabled" : "Disabled"}</span>
                        <span className={`relative inline-flex h-6 w-10 items-center rounded-full transition-colors ${cookiesEnabled ? "bg-primary" : "bg-muted-foreground/30"}`}>
                        <span
                          className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white shadow transition-transform ${
                            cookiesEnabled ? "translate-x-[1.125rem]" : "translate-x-1"
                          }`}
                        />
                        </span>
                      </button>
                    </div>
                  </div>
                  <CookiesManager />
                </div>
                <StorageCleanupPanel />
              </div>
            )}

          </form>
          <div className="mt-5 border-t border-border/50 pt-4">
            <ArchiveManager />
          </div>
        </div>

        {/* YouTube channel chooser */}
        {channelChooser && (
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
        {playlistPreview && (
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

        {/* Disk space bar */}
        {diskSpace && (
          <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm text-muted-foreground mb-5 px-3 py-2.5 rounded-xl bg-card/70 border border-border/50">
            <HardDrive className="w-4 h-4" />
            <span>
              <span className="font-medium text-foreground">{formatBytes(diskSpace.freeBytes)}</span> free
              {diskSpace.uploadsDirBytes > 0 && (
                <span className="text-xs ml-1.5">
                  · {formatBytes(diskSpace.uploadsDirBytes)} in converted files
                </span>
              )}
            </span>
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
            {jobStatus?.status === "uploading" && activeJobId && (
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
            {jobStatus && jobStatus.status !== "uploading" && (jobStatus.failed > 0 || jobStatus.status === "error" || jobStatus.status === "cancelled") && jobStatus.attempts < jobStatus.maxAttempts && (
              <button
                onClick={handleRetryArchiveUpload}
                data-testid="button-retry-archive-upload"
                disabled={isUploading || isRetrying}
                title="Retry failed files in the same Archive.org item"
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-sm font-medium text-amber-700 hover:bg-amber-50 dark:text-amber-400 dark:hover:bg-amber-900/20 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {isRetrying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Archive className="w-3.5 h-3.5" />}
                {jobStatus.status === "cancelled" ? "Resume upload" : `Retry failed (${jobStatus.failed || jobStatus.total})`}
              </button>
            )}
            {jobStatus && jobStatus.status !== "uploading" && (jobStatus.failed > 0 || jobStatus.status === "error" || jobStatus.status === "cancelled") && jobStatus.attempts >= jobStatus.maxAttempts && (
              <span className="px-2 py-1 text-xs text-muted-foreground" role="status">
                Retry limit reached · start a new upload
              </span>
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
                </div>
                <div className="space-y-3">
                  {activeJobs.map(job => (
                    <ConversionCard
                      key={job.id}
                      conversion={job}
                      itemRetries={conversions?.filter((child) => child.retryOfConversionId === job.id)}
                      onRetryItem={(index) => handleRetryItem(job.id, index)}
                      retryingItemIndex={itemRetry.isPending && itemRetry.variables?.id === job.id ? itemRetry.variables.index : undefined}
                      isDownloaded={downloadedIds.has(job.id)}
                      onDownload={() => markDownloaded(job.id)}
                      onCancel={() => cancelConversion(job.id)}
                      isCancelling={isCancelPending && cancellingId === job.id}
                      onRename={(newTitle) => renameConversion({ id: job.id, title: newTitle })}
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

        {/* Footer — Archive.org account link (editable) */}
        <footer className="mt-12 pt-6 border-t border-border/40 flex flex-col sm:flex-row items-center justify-between gap-3 text-xs text-muted-foreground">
          <div className="flex items-center gap-3 flex-wrap">
            <Archive className="w-3.5 h-3.5 flex-shrink-0" />
            {editingIaUrl ? (
              <form
                className="flex items-center gap-1.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  const trimmed = iaUrlDraft.trim();
                  if (trimmed) {
                    setIaAccountUrl(trimmed);
                    localStorage.setItem(IA_ACCOUNT_URL_KEY, trimmed);
                  }
                  setEditingIaUrl(false);
                }}
              >
                <input
                  data-testid="input-archive-account-link"
                  autoFocus
                  type="url"
                  value={iaUrlDraft}
                  onChange={(e) => setIaUrlDraft(e.target.value)}
                  placeholder="https://archive.org/details/@username"
                  className="w-64 px-2 py-0.5 rounded border border-border bg-background text-xs text-foreground focus:outline-none focus:border-primary"
                />
                <button type="submit" data-testid="button-save-archive-account-link" className="text-primary hover:text-primary/80 p-0.5" title="Save">
                  <Check className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => setEditingIaUrl(false)}
                  data-testid="button-cancel-archive-account-link"
                  className="hover:text-foreground p-0.5"
                  title="Cancel"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </form>
            ) : (
              <div className="flex items-center gap-1.5">
                <a
                  href={iaAccountUrl}
                  data-testid="link-archive-account"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex items-center gap-1 hover:text-amber-600 transition-colors"
                >
                  Archive.org Account
                  <ExternalLink className="w-3 h-3" />
                </a>
                <button
                  onClick={() => { setIaUrlDraft(iaAccountUrl); setEditingIaUrl(true); }}
                  data-testid="button-edit-archive-account-link"
                  className="hover:text-foreground p-0.5 rounded transition-colors"
                  title="Edit Archive.org account link"
                >
                  <Pencil className="w-3 h-3" />
                </button>
              </div>
            )}
            {lastIaUrl && !editingIaUrl && (
              <a
                href={lastIaUrl}
                data-testid="link-last-archive-upload"
                target="_blank"
                rel="noopener noreferrer"
                className="flex items-center gap-1 hover:text-amber-600 transition-colors"
              >
                Last upload ↗
              </a>
            )}
          </div>
          <span className="opacity-50">MP3 Converter · yt-dlp powered</span>
        </footer>

      </div>
    </div>
  );
}
