export interface SoundCloudPlaylistEntry {
  id: string;
  title: string;
  url: string;
}

export interface SoundCloudPlaylistMetadata {
  entries: SoundCloudPlaylistEntry[];
  name: string;
}

type JsonObject = Record<string, unknown>;

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function isSoundCloudUrl(value: string): boolean {
  try {
    const hostname = new URL(value).hostname.toLowerCase();
    return hostname === "snd.sc"
      || hostname === "soundcloud.com"
      || hostname.endsWith(".soundcloud.com");
  } catch {
    return false;
  }
}

export function normalizeSoundCloudText(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;

  const normalized = value
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f-\u009f]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();

  if (!normalized || /^(?:n\/?a|none|null|undefined|no title)$/i.test(normalized)) {
    return undefined;
  }
  return normalized;
}

export function normalizeSoundCloudTitle(
  value: unknown,
  fallback = "Untitled SoundCloud track",
): string {
  if (typeof value === "string") return normalizeSoundCloudText(value) ?? fallback;
  if (!isJsonObject(value)) return fallback;

  for (const candidate of [
    value.title,
    value.fulltitle,
    value.track,
    value.name,
    value.album,
  ]) {
    const title = normalizeSoundCloudText(candidate);
    if (title) return title;
  }
  return fallback;
}

export function parseSoundCloudJsonOutput(output: string): JsonObject | undefined {
  const text = output.replace(/^\uFEFF/, "").trim();
  if (!text) return undefined;

  try {
    const parsed: unknown = JSON.parse(text);
    return isJsonObject(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function entryUrl(value: unknown, baseUrl: string): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  try {
    const parsed = new URL(value.trim(), baseUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined;
    return parsed.toString();
  } catch {
    return undefined;
  }
}

function entryId(value: unknown, fallback: string): string {
  if (typeof value === "string" && normalizeSoundCloudText(value)) return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return fallback;
}

export function normalizeSoundCloudPlaylistInfo(
  value: unknown,
  sourceUrl: string,
): SoundCloudPlaylistMetadata | null {
  if (!isJsonObject(value) || !Array.isArray(value.entries)) return null;

  const entries = value.entries.flatMap((rawEntry, index): SoundCloudPlaylistEntry[] => {
    if (!isJsonObject(rawEntry)) return [];
    const url = entryUrl(rawEntry.webpage_url, sourceUrl)
      ?? entryUrl(rawEntry.original_url, sourceUrl)
      ?? entryUrl(rawEntry.url, sourceUrl);
    if (!url) return [];
    return [{
      id: entryId(rawEntry.id, url),
      title: normalizeSoundCloudTitle(rawEntry, `SoundCloud track ${index + 1}`),
      url,
    }];
  });

  if (entries.length === 0) return null;
  return {
    entries,
    name: normalizeSoundCloudTitle(
      {
        title: value.title,
        playlist_title: value.playlist_title,
        name: value.name,
        album: value.album,
      },
      `SoundCloud playlist (${entries.length} tracks)`,
    ),
  };
}
