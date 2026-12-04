export const YOUTUBE_INCOMPLETE_READ_FALLBACK_ARGS = [
  "--extractor-args",
  "youtube:player_client=default,web_embedded,-android_vr",
];

export function isYtDlpIncompleteReadError(message: string): boolean {
  return /(?:Got error:\s*)?\d+\s+bytes read,\s*\d+\s+more expected/i.test(message);
}

export function isYtDlpRecoverableNetworkError(message: string): boolean {
  return isYtDlpIncompleteReadError(message)
    || /RemoteDisconnected|remote end closed connection|Connection aborted|Connection reset by peer|timed?\s*out|temporary failure|network is unreachable|HTTP Error 5\d\d/i.test(message);
}

export function parseYtDlpDownloadProgress(line: string): number | null {
  // Larger formats are handled separately; progress always stays bounded.
  const match = line.trim().match(/^\[download\]\s+(\d+(?:\.\d+)?)%/i);
  if (!match) return null;
  const progress = Number(match[1]);
  if (!Number.isFinite(progress) || progress < 0 || progress > 100) return null;
  return progress;
}

export function shouldTryLargerYouTubeSource(message: string): boolean {
  if (/sign in|cookies|login|private video|not available in your country|no space left|permission denied|unsupported url|not found.*(?:ffmpeg|yt-dlp)/i.test(message)) return false;
  return isYtDlpRecoverableNetworkError(message)
    || /HTTP Error (?:403|404|410)|requested format.*not available/i.test(message);
}
