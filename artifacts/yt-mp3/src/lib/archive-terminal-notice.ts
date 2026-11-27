export type ArchiveJobTerminalStatus = "done" | "error" | "cancelled";

export function shouldNotifyArchiveTerminalStatus(
  status: "uploading" | ArchiveJobTerminalStatus,
  observedUploadInCurrentPage: boolean,
): status is ArchiveJobTerminalStatus {
  return status !== "uploading" && observedUploadInCurrentPage;
}
