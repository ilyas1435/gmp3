export const YOUTUBE_INCOMPLETE_READ_FALLBACK_ARGS = [
  "--extractor-args",
  "youtube:player_client=default,web_embedded,-android_vr",
];

export function isYtDlpIncompleteReadError(message: string): boolean {
  return /(?:Got error:\s*)?\d+\s+bytes read,\s*\d+\s+more expected/i.test(message);
}
