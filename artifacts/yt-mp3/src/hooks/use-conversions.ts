import { useQuery, useMutation, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { useState, useCallback } from "react";
import {
  getGetSettingsQueryKey,
  useGetSettings,
  useUpdateSettings,
  useCancelArchiveUpload,
  startArchiveUpload,
  type Conversion,
  type CreateConversionRequest,
  type ErrorResponse,
  type Settings,
  type ArchivePlaylistMetadata,
  type ArchiveUploadRequest,
} from "@workspace/api-client-react";

export function useConversions() {
  const queryClient = useQueryClient();
  const { data: settings } = useGetSettings();
  const pollingMs = settings?.progressUpdatesMode === "realtime" ? 2_000 : 15_000;

  return useQuery({
    queryKey: ["conversions"],
    queryFn: async () => {
      const previous = queryClient.getQueryData<Conversion[]>(["conversions"]);
      const res = await fetch("/api/conversions");
      if (!res.ok) throw new Error("Failed to fetch conversions");
      const conversions = (await res.json()) as Conversion[];
      const previousStatuses = new Map(previous?.map((conversion) => [conversion.id, conversion.status]));
      const completedConversion = conversions.some((conversion) => {
        const wasActive = ["pending", "downloading", "converting", "zipping"].includes(
          previousStatuses.get(conversion.id) ?? "",
        );
        return wasActive && !["pending", "downloading", "converting", "zipping"].includes(conversion.status);
      });
      if (completedConversion) {
        void queryClient.invalidateQueries({ queryKey: ["disk-space"] });
      }
      return conversions;
    },
    refetchInterval: (query) => {
      const data = query.state.data;
      const hasActive = data?.some(c =>
        ["pending", "downloading", "converting", "zipping"].includes(c.status)
      );
      return hasActive ? pollingMs : false;
    },
    staleTime: pollingMs === 2_000 ? 1_000 : 10_000,
    refetchIntervalInBackground: false,
    // Keep showing previous data while a background refetch is in-flight so the
    // list never disappears or flickers (which looks like a page refresh to users).
    placeholderData: keepPreviousData,
  });
}

export type ActivitySnapshot = {
  activeDownloads: number;
  activeConversions: number;
  downloadSpeedBps: number;
  updatedAt: number;
};

export function useActivity(enabled = true) {
  return useQuery({
    queryKey: ["activity"],
    queryFn: async () => {
      const res = await fetch("/api/activity");
      if (!res.ok) throw new Error("Failed to fetch activity");
      return (await res.json()) as ActivitySnapshot;
    },
    enabled,
    refetchInterval: enabled ? 2_000 : false,
    refetchIntervalInBackground: false,
    staleTime: 1_000,
  });
}

export function useCreateConversion() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (data: CreateConversionRequest & { downloadServer?: string; audioLanguage?: string }) => {
      const res = await fetch("/api/conversions", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });

      if (!res.ok) {
        let errMessage = "Failed to create conversion";
        try {
          const errorData = (await res.json()) as ErrorResponse;
          errMessage = errorData.error || errMessage;
        } catch {}
        throw new Error(errMessage);
      }

      return (await res.json()) as Conversion;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["conversions"] });
      queryClient.invalidateQueries({ queryKey: ["disk-space"] });
    },
  });
}

export function useCancelConversion() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`/api/conversions/${id}/cancel`, { method: "POST" });
      if (!res.ok) throw new Error("Failed to cancel");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["conversions"] });
    },
  });
}

export function useRetryConversion() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`/api/conversions/${id}/retry`, { method: "POST" });
      if (!res.ok) {
        let error = "Failed to retry conversion";
        try {
          const data = (await res.json()) as ErrorResponse;
          error = data.error || error;
        } catch {}
        throw new Error(error);
      }
      return (await res.json()) as { ok: boolean; id: number; resumedItems: number };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["conversions"] });
      queryClient.invalidateQueries({ queryKey: ["disk-space"] });
    },
  });
}

export function useRetryConversionItem() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, index }: { id: number; index: number }) => {
      const response = await fetch(`/api/conversions/${id}/items/${index}/retry`, { method: "POST" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not retry this audio");
      return result as Conversion;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["conversions"] });
    },
  });
}

export function usePlaylistInfo() {
  return useMutation({
    mutationFn: async ({
      url,
      channelSort,
      limit,
    }: {
      url: string;
      channelSort?: "latest" | "popular";
      limit?: number;
    }) => {
      const ctrl = new AbortController();
      // Must outwait the server's 25s scan cap: it always responds (with a
      // fallback) at 25s, so a shorter client timeout only made slow-but-valid
      // scans (e.g. Archive.org) fail client-side first.
      const timer = setTimeout(() => ctrl.abort(), 35_000); // 35s client timeout
      try {
        const params = new URLSearchParams({ url });
        if (channelSort) params.set("channelSort", channelSort);
        if (limit != null) params.set("limit", String(limit));
        const res = await fetch(`/api/playlist-info?${params.toString()}`, { signal: ctrl.signal });
        if (!res.ok) {
          let message = "Failed to check URL";
          try {
            const data = (await res.json()) as ErrorResponse;
            message = data.error || message;
          } catch {}
          throw new Error(message);
        }
        return (await res.json()) as {
          isPlaylist: boolean;
          entries: { id: string; title: string; url: string }[];
          name?: string | null;
        };
      } finally {
        clearTimeout(timer);
      }
    },
  });
}

export function useBulkDownload() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (ids: number[]) => {
      const res = await fetch("/api/conversions/bulk-download", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      if (!res.ok) {
        let msg = "Failed to bundle";
        try { const j = (await res.json()) as ErrorResponse; msg = j.error || msg; } catch {}
        throw new Error(msg);
      }
      return (await res.json()) as { bundle: Conversion; bundledCount: number };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["conversions"] });
      queryClient.invalidateQueries({ queryKey: ["disk-space"] });
    },
  });
}

export function useDeleteConversion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`/api/conversions/${id}`, { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to delete");
      return res.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["conversions"] });
      queryClient.invalidateQueries({ queryKey: ["disk-space"] });
    },
  });
}

export function useMoveToPersistent() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (id: number) => {
      const res = await fetch(`/api/conversions/${id}/move-to-persistent`, { method: "POST" });
      let payload: { error?: string; conversion?: Conversion } | null = null;
      try { payload = (await res.json()) as { error?: string; conversion?: Conversion }; } catch {}
      if (!res.ok) throw new Error(payload?.error || "Failed to move file to persistent storage");
      return payload as { ok: boolean; conversion: Conversion };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["conversions"] });
      queryClient.invalidateQueries({ queryKey: ["disk-space"] });
    },
  });
}

export function useRenameConversion() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id, title }: { id: number; title: string }) => {
      const res = await fetch(`/api/conversions/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ title }),
      });
      if (!res.ok) throw new Error("Failed to rename");
      return (await res.json()) as Conversion;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["conversions"] });
    },
  });
}

export function useDeleteAllConversions() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: async (ids?: number[]) => {
      const res = await fetch("/api/conversions", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids: ids ?? [] }),
      });
      if (!res.ok) throw new Error("Failed to delete");
      return (await res.json()) as { deleted: number };
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["conversions"] });
      queryClient.invalidateQueries({ queryKey: ["disk-space"] });
    },
  });
}

export interface CookiesStatus {
  configured: boolean;
  sizeBytes?: number;
  lineCount?: number;
  updatedAt?: string;
}

export function useCookiesStatus() {
  return useQuery({
    queryKey: ["cookies-status"],
    queryFn: async () => {
      const res = await fetch("/api/cookies");
      if (!res.ok) throw new Error("Failed to fetch cookies status");
      return (await res.json()) as CookiesStatus;
    },
  });
}

export function useUploadCookies() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (cookies: string) => {
      const res = await fetch("/api/cookies", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cookies }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Failed to save cookies");
      return data as CookiesStatus;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["cookies-status"] });
    },
  });
}

export function useDeleteCookies() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/cookies", { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to clear cookies");
      return (await res.json()) as CookiesStatus;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["cookies-status"] });
    },
  });
}

export interface IACredentialsStatus {
  configured: boolean;
}

export function useIACredentials() {
  return useQuery({
    queryKey: ["ia-credentials"],
    queryFn: async () => {
      const res = await fetch("/api/archive/credentials");
      if (!res.ok) throw new Error("Failed to fetch IA credentials");
      return (await res.json()) as IACredentialsStatus;
    },
  });
}

export function useSaveIACredentials() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ access, secret }: { access: string; secret: string }) => {
      const res = await fetch("/api/archive/credentials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ access, secret }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error ?? "Failed to save credentials");
      return data as IACredentialsStatus;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["ia-credentials"] }),
  });
}

export function useDeleteIACredentials() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async () => {
      const res = await fetch("/api/archive/credentials", { method: "DELETE" });
      if (!res.ok) throw new Error("Failed to clear credentials");
      return (await res.json()) as IACredentialsStatus;
    },
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["ia-credentials"] }),
  });
}

// ─── Archive Upload (background job with progress polling) ────────────────────

export interface ArchiveJobStatus {
  status: "uploading" | "done" | "error" | "cancelled";
  attempts: number;
  maxAttempts: number;
  total: number;
  completed: number;
  failed: number;
  percent: number;
  currentFilePercent?: number;
  currentFileNumber?: number | null;
  uploadSpeedBps?: number | null;
  activity?: string | null;
  results: Array<{ id: number; title: string; url: string; trackIndex?: number; error?: string }>;
  iaPageUrl: string;
  identifier: string;
  error?: string;
}

export interface ArchiveUploadStart {
  jobId: string;
  iaPageUrl: string;
  identifier: string;
  total: number;
}

export type ArchiveUploadMetadata = ArchivePlaylistMetadata;

const ACTIVE_ARCHIVE_JOB_KEY = "yt-mp3-active-archive-upload";

export function useArchiveUpload() {
  const queryClient = useQueryClient();
  const { data: settings } = useGetSettings();
  const archivePollMs = settings?.progressUpdatesMode === "realtime" ? 2_000 : 10_000;
  const [activeJobId, setActiveJobIdState] = useState<string | null>(() => {
    try {
      return typeof window === "undefined" ? null : window.localStorage.getItem(ACTIVE_ARCHIVE_JOB_KEY);
    } catch {
      return null;
    }
  });
  const setActiveJobId = useCallback((jobId: string | null) => {
    setActiveJobIdState(jobId);
    try {
      if (jobId) window.localStorage.setItem(ACTIVE_ARCHIVE_JOB_KEY, jobId);
      else window.localStorage.removeItem(ACTIVE_ARCHIVE_JOB_KEY);
    } catch {}
  }, []);

  const startMutation = useMutation({
    mutationFn: async ({ ids, metadata }: ArchiveUploadRequest) => {
      return startArchiveUpload({ ids, ...(metadata ? { metadata } : {}) });
    },
    onSuccess: (data) => {
      setActiveJobId(data.jobId);
      queryClient.invalidateQueries({ queryKey: ["archive-job", data.jobId] });
    },
  });
  const cancelMutation = useCancelArchiveUpload({
    mutation: {
      onSuccess: (_data, variables) => {
        queryClient.invalidateQueries({ queryKey: ["archive-job", variables.jobId] });
      },
    },
  });

  const { data: jobStatus, error: statusError } = useQuery({
    queryKey: ["archive-job", activeJobId],
    queryFn: async () => {
      const res = await fetch(`/api/archive/status/${activeJobId}`);
      if (!res.ok) throw new Error("Failed to get upload status");
    return (await res.json()) as ArchiveJobStatus;
    },
    enabled: !!activeJobId,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data || data.status === "uploading") return archivePollMs;
      return false;
    },
  });

  const clearJob = useCallback(() => setActiveJobId(null), []);

  const isUploading = startMutation.isPending || (!!activeJobId && (!jobStatus || jobStatus.status === "uploading"));

  return {
    startUpload: startMutation.mutate,
    isPending: startMutation.isPending,
    cancelUpload: cancelMutation.mutate,
    isCancelling: cancelMutation.isPending,
    isUploading,
    activeJobId,
    statusError: statusError instanceof Error ? statusError.message : statusError ? "Upload status could not be fetched." : null,
    jobStatus: jobStatus && statusError
      ? { ...jobStatus, error: `Could not refresh upload status: ${statusError instanceof Error ? statusError.message : "network error"}. The server may still be uploading; use Cancel to stop.` }
      : jobStatus,
    clearJob,
  };
}

export function useDiskSpace() {
  return useQuery({
    queryKey: ["disk-space"],
    queryFn: async () => {
      const res = await fetch("/api/disk-space");
      if (!res.ok) throw new Error("Failed to fetch disk space");
      return (await res.json()) as {
        freeBytes: number;
        totalBytes: number;
        usedBytes: number;
        uploadsDirBytes: number;
        storageScope?: "cloud-shell-home" | "filesystem";
        temporaryStorage?: {
          freeBytes: number;
          totalBytes: number;
          usedBytes: number;
          uploadsDirBytes: number;
          storageScope?: "filesystem";
        };
      };
    },
    // Refresh on mount and after mutations only. Periodic disk polling looked
    // like an unsolicited page refresh on Cloud Shell's mobile view.
    refetchInterval: false,
  });
}

export type AppSettings = Settings;

export function useSettings() {
  return useGetSettings();
}

export function useSaveSettings() {
  const queryClient = useQueryClient();
  return useUpdateSettings({
    mutation: {
      onSuccess: (data, variables) => {
        // Merge the fields this request actually changed over the previous
        // cache so a slower/older response cannot clobber a newer save (e.g.
        // TTS mode racing with an unrelated debounced settings save).
        queryClient.setQueryData(getGetSettingsQueryKey(), (previous: AppSettings | undefined) =>
          previous ? { ...previous, ...(variables?.data ?? {}) } : data,
        );
      },
    },
  });
}
