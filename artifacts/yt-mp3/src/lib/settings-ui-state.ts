export const SETTINGS_TABS = [
  { value: "summary", label: "Summary", mobileLabel: "Summary", testId: "tab-settings-summary" },
  { value: "connection", label: "Connection", mobileLabel: "Connect", testId: "tab-settings-connection" },
  { value: "advanced", label: "Advanced", mobileLabel: "Advanced", testId: "tab-settings-advanced" },
  { value: "performance", label: "Performance", mobileLabel: "Perf", testId: "tab-settings-performance" },
  { value: "archive", label: "Archive.org", mobileLabel: "Archive", testId: "tab-settings-archive" },
  { value: "cookies", label: "Cookies", mobileLabel: "Cookies", testId: "tab-settings-cookies" },
  { value: "security", label: "Security", mobileLabel: "Secure", testId: "tab-settings-security" },
  { value: "updates", label: "Updates", mobileLabel: "Updates", testId: "tab-settings-updates" },
  { value: "monitoring", label: "Monitoring", mobileLabel: "Monitor", testId: "tab-settings-monitoring" },
] as const;

export type SettingsTab = (typeof SETTINGS_TABS)[number]["value"];
export type SettingsLoadStatus = "loading" | "error" | "ready";
export type ConnectionSaveStatus = {
  state: "saving" | "saved" | "error" | "invalid" | "idle";
  message: string;
};

export function getSettingsLoadStatus(input: {
  isLoading: boolean;
  isError: boolean;
  hasData: boolean;
}): SettingsLoadStatus {
  if (input.isLoading && !input.hasData) return "loading";
  if (input.isError && !input.hasData) return "error";
  return "ready";
}

export function getConnectionSaveStatus(input: {
  isSaving: boolean;
  hasError: boolean;
  errorMessage: string;
  isSaved: boolean;
  isValid: boolean;
}): ConnectionSaveStatus {
  if (input.isSaving) return { state: "saving", message: "Saving your connection settings…" };
  if (input.isSaved) return { state: "saved", message: "Saved" };
  if (input.hasError) return { state: "error", message: input.errorMessage };
  if (!input.isValid) return { state: "invalid", message: "Enter a whole number from 1 to 16 for each setting." };
  return { state: "idle", message: "" };
}
