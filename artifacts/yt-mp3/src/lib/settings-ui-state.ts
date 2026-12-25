export const SETTINGS_TABS = [
  { value: "overview", label: "Overview & General", mobileLabel: "Overview", testId: "tab-settings-overview" },
  { value: "speed", label: "Speed & Concurrency", mobileLabel: "Speed", testId: "tab-settings-speed" },
  { value: "sources", label: "Sources & Proxy", mobileLabel: "Sources", testId: "tab-settings-sources" },
  { value: "system", label: "System & Updates", mobileLabel: "System", testId: "tab-settings-system" },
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
