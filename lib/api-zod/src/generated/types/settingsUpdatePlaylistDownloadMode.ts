export type SettingsUpdatePlaylistDownloadMode =
  (typeof SettingsUpdatePlaylistDownloadMode)[keyof typeof SettingsUpdatePlaylistDownloadMode];

export const SettingsUpdatePlaylistDownloadMode = {
  all: "all",
  select: "select",
} as const;
