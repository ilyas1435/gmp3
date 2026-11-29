export type SettingsPlaylistDownloadMode =
  (typeof SettingsPlaylistDownloadMode)[keyof typeof SettingsPlaylistDownloadMode];

export const SettingsPlaylistDownloadMode = {
  all: "all",
  select: "select",
} as const;
