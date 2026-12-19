// Keep yt-dlp's built-in YouTube client selection and fallback logic intact.
export const YOUTUBE_INCOMPLETE_READ_FALLBACK_ARGS: string[] = [];

export function isYtDlpIncompleteReadError(message: string): boolean {
  return /(?:Got error:\s*)?\d+\s+bytes read,\s*\d+\s+more expected/i.test(message);
}

export function isYtDlpRecoverableNetworkError(message: string): boolean {
  return isYtDlpIncompleteReadError(message)
    || /RemoteDisconnected|remote end closed connection|Connection aborted|Connection reset by peer|timed?\s*out|temporary failure|network is unreachable|HTTP Error 5\d\d/i.test(message)
    // Transient DNS resolver failures (systemd-resolved/glibc occasionally
    // return EAI_NONAME for a moment, especially under concurrent downloads).
    || /Name or service not known|Temporary failure in name resolution|nodename nor servname provided|No address associated with hostname|getaddrinfo failed|Could not resolve host|EAI_AGAIN|ENOTFOUND/i.test(message)
    // aria2c's c-ares resolver can fail transiently under parallel downloads
    // (observed exit 19 / "Domain name not found" while system DNS works).
    || /aria2c exited with code (?:19|6|2|29)\b/i.test(message)
    || /Name resolution\b.*failed|Domain name not found/i.test(message);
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

export function shouldRetryYouTubeCandidateWithoutCookies(message: string): boolean {
  return shouldTryLargerYouTubeSource(message)
    && /requested format.*not available|HTTP Error 403/i.test(message);
}

export async function runYouTubeAudioAttempts(
  attempts: Array<{ label: string; format: string }>,
  download: (attempt: { label: string; format: string }) => Promise<string>,
  onFailure: (attempt: { label: string; format: string }, message: string) => void,
): Promise<string> {
  let lastError: unknown = new Error("No YouTube audio candidates were configured.");
  for (const attempt of attempts) {
    try {
      return await download(attempt);
    } catch (error) {
      lastError = error;
      const message = error instanceof Error ? error.message : String(error);
      onFailure(attempt, message);
      if (!shouldTryLargerYouTubeSource(message)) throw error;
    }
  }
  throw lastError;
}
