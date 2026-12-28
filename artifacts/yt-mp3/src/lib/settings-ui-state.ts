export const SETTINGS_TABS = [
  { value: "general", label: "General", mobileLabel: "General", testId: "tab-settings-general" },
  { value: "network", label: "Network", mobileLabel: "Network", testId: "tab-settings-network" },
  { value: "conversion", label: "Conversion", mobileLabel: "Convert", testId: "tab-settings-conversion" },
  { value: "archive-system", label: "Archive & System", mobileLabel: "System", testId: "tab-settings-archive-system" },
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]["value"];

export type SettingsLoadStatusParams = {
  isLoading: boolean;
  isError: boolean;
  hasData: boolean;
};

export function getSettingsLoadStatus({ isLoading, isError, hasData }: SettingsLoadStatusParams): "loading" | "error" | "ready" {
  if (hasData) return "ready";
  if (isError) return "error";
  if (isLoading) return "loading";
  return "loading";
}

export type ConnectionSaveStatusParams = {
  isSaving: boolean;
  hasError: boolean;
  errorMessage: string;
  isSaved: boolean;
  isValid: boolean;
};

export type ConnectionSaveStatus =
  | { state: "saving"; message: string }
  | { state: "error"; message: string }
  | { state: "saved"; message: string }
  | { state: "invalid"; message: string }
  | { state: "idle"; message: string };

export function getConnectionSaveStatus({
  isSaving,
  hasError,
  errorMessage,
  isSaved,
  isValid,
}: ConnectionSaveStatusParams): ConnectionSaveStatus {
  if (isSaving) return { state: "saving", message: "Saving…" };
  if (hasError) return { state: "error", message: errorMessage || "Failed to save settings." };
  if (isSaved) return { state: "saved", message: "Settings saved" };
  if (!isValid) return { state: "invalid", message: "Values must be whole numbers between 1 and 16." };
  return { state: "idle", message: "" };
}
