/**
 * Split pasted URL lists without treating commas inside a URL as separators.
 * A comma separates links only when the next token starts with an HTTP URL.
 */
export function parseConversionUrls(input: string): string[] {
  return input
    .split(/\r?\n/)
    .flatMap((line) => line.split(/,(?=\s*https?:\/\/)/i))
    .map((value) => value.trim().replace(/,+$/, ""))
    .filter(Boolean);
}

export function isYouTubeCollectionUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    if (!/^(?:www\.|m\.|music\.)?youtube\.com$/i.test(parsed.hostname)) return false;
    return /^\/playlist\/?$/i.test(parsed.pathname)
      || /^\/(?:@[^/]+|channel\/[^/]+|c\/[^/]+|user\/[^/]+)(?:\/(?:videos|featured|shorts|streams|podcasts))?\/?$/i.test(parsed.pathname);
  } catch {
    return false;
  }
}
