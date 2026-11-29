import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { Conversion } from "@workspace/api-client-react";
import {
  getListConversionGroupsQueryKey,
  useListConversionGroups,
  useCreateConversionGroup,
  useUpdateConversionGroup,
  useDeleteConversionGroup,
  useDeleteConversionGroupContents,
} from "@workspace/api-client-react";

export const GROUP_COLORS = ["#6d5df5", "#0e9f8e", "#e0832b", "#d6456f", "#3b82c4", "#8a9a2b", "#9b59b6", "#7a7f8c"];

export function useConversionGroups() {
  return useListConversionGroups({
    query: { queryKey: getListConversionGroupsQueryKey(), staleTime: 3_000 },
  });
}

function useInvalidateGroups() {
  const queryClient = useQueryClient();
  return () => {
    queryClient.invalidateQueries({ queryKey: getListConversionGroupsQueryKey() });
    queryClient.invalidateQueries({ queryKey: ["conversions"] });
  };
}

export function useCreateGroup() {
  const invalidate = useInvalidateGroups();
  return useCreateConversionGroup({ mutation: { onSettled: invalidate } });
}

export function useUpdateGroup() {
  const invalidate = useInvalidateGroups();
  return useUpdateConversionGroup({ mutation: { onSettled: invalidate } });
}

export function useDissolveGroup() {
  const invalidate = useInvalidateGroups();
  return useDeleteConversionGroup({ mutation: { onSettled: invalidate } });
}

export function useDeleteGroupContents() {
  const invalidate = useInvalidateGroups();
  return useDeleteConversionGroupContents({ mutation: { onSettled: invalidate } });
}

export function useArchiveGroup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async ({ id }: { id: string }): Promise<{
      conversion: Conversion;
      archivedCount: number;
      requiredBytes: number;
    }> => {
      const response = await fetch(`/api/conversion-groups/${encodeURIComponent(id)}/archive`, {
        method: "POST",
      });
      const body = await response.json();
      if (!response.ok) throw new Error(body.error || "Could not create the group ZIP.");
      return body;
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: getListConversionGroupsQueryKey() });
      queryClient.invalidateQueries({ queryKey: ["conversions"] });
      queryClient.invalidateQueries({ queryKey: ["disk-space"] });
    },
  });
}

export function errorMessage(err: unknown, fallback: string): string {
  const e = err as { data?: { error?: string }; message?: string } | null;
  return e?.data?.error || e?.message || fallback;
}
