const QUALITY_COLORS = [
  { max: 32, color: "#22c55e" },
  { max: 64, color: "#14b8a6" },
  { max: 96, color: "#0ea5e9" },
  { max: 128, color: "#3b82f6" },
  { max: 160, color: "#6366f1" },
  { max: 192, color: "#f59e0b" },
  { max: 256, color: "#f97316" },
  { max: Number.POSITIVE_INFINITY, color: "#ef4444" },
] as const;

export function getAudioProfileColor(profile: { bitrate: number }): string {
  const bitrate = Number(profile.bitrate);
  return QUALITY_COLORS.find((step) => bitrate <= step.max)?.color ?? QUALITY_COLORS[0].color;
}
