import { createHmac, randomBytes } from "node:crypto";

/**
 * Audiomack support.
 *
 * yt-dlp's built-in Audiomack extractor still targets the retired
 * `www.audiomack.com/api/music/url/...` endpoint, which now redirects to the
 * homepage and returns HTML, so yt-dlp dies with "Failed to parse JSON".
 *
 * The current site talks to `https://api.audiomack.com/v1`, which requires
 * OAuth 1.0a (HMAC-SHA1) signing with the web app's public consumer key. This
 * module reproduces that handshake to resolve a song page to a signed stream
 * URL, which the normal direct-media download path can then fetch.
 */

const AUDIOMACK_API_BASE = "https://api.audiomack.com/v1";
const DEFAULT_CONSUMER_KEY = "audiomack-web";
const DEFAULT_CONSUMER_SECRET = "bd8a07e9f23fbe9d808646b730f89b8e";
const USER_AGENT = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Safari/537.36";

export interface AudiomackSongRef {
  artist: string;
  slug: string;
}

export interface AudiomackSong {
  id: string;
  title: string;
  artist?: string;
  duration?: number;
  streamUrl: string;
}

/**
 * Match Audiomack song URLs in both shapes the site accepts:
 *   /<artist>/song/<slug>
 *   /song/<artist>/<slug>
 * Album/playlist URLs return null.
 */
export function parseAudiomackSongUrl(rawUrl: string): AudiomackSongRef | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (host !== "audiomack.com") return null;

  const parts = url.pathname.split("/").filter(Boolean).map((part) => {
    try { return decodeURIComponent(part); } catch { return part; }
  });
  const songIndex = parts.indexOf("song");
  if (songIndex === -1) return null;

  let artist: string | undefined;
  let slug: string | undefined;
  if (songIndex === 0) {
    artist = parts[1];
    slug = parts[2];
  } else if (songIndex === 1) {
    artist = parts[0];
    slug = parts[2];
  } else {
    return null;
  }
  if (!artist || !slug) return null;
  return { artist, slug };
}

export interface OAuth1Options {
  consumerKey: string;
  consumerSecret: string;
  timestamp?: number;
  nonce?: string;
}

/** RFC 3986 percent-encoding (encodeURIComponent leaves !'()* unescaped). */
function percentEncode(value: string): string {
  return encodeURIComponent(value).replace(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`);
}

/**
 * Build an OAuth 1.0a (HMAC-SHA1) signed GET URL. Exported for tests.
 */
export function buildOAuth1SignedUrl(
  baseUrl: string,
  query: Record<string, string>,
  options: OAuth1Options,
): string {
  const oauthParams: Record<string, string> = {
    oauth_consumer_key: options.consumerKey,
    oauth_signature_method: "HMAC-SHA1",
    oauth_timestamp: String(options.timestamp ?? Math.floor(Date.now() / 1000)),
    oauth_nonce: options.nonce ?? randomBytes(16).toString("hex"),
    oauth_version: "1.0",
  };
  const allParams: Record<string, string> = { ...oauthParams, ...query };
  const normalized = Object.keys(allParams)
    .sort()
    .map((key) => `${percentEncode(key)}=${percentEncode(allParams[key])}`)
    .join("&");
  const baseString = ["GET", percentEncode(baseUrl), percentEncode(normalized)].join("&");
  const signingKey = `${percentEncode(options.consumerSecret)}&`;
  const signature = createHmac("sha1", signingKey).update(baseString).digest("base64");
  const finalParams = new URLSearchParams({ ...allParams, oauth_signature: signature });
  return `${baseUrl}?${finalParams.toString()}`;
}

function consumerCredentials(): { key: string; secret: string } {
  return {
    key: process.env.GMP3_AUDIOMACK_CONSUMER_KEY || DEFAULT_CONSUMER_KEY,
    secret: process.env.GMP3_AUDIOMACK_CONSUMER_SECRET || DEFAULT_CONSUMER_SECRET,
  };
}

async function audiomackApiGet<T>(
  path: string,
  query: Record<string, string> = {},
): Promise<T> {
  const credentials = consumerCredentials();
  const url = buildOAuth1SignedUrl(
    `${AUDIOMACK_API_BASE}/${path}`,
    query,
    { consumerKey: credentials.key, consumerSecret: credentials.secret },
  );
  const response = await fetch(url, {
    headers: {
      "User-Agent": USER_AGENT,
      "Accept": "application/json",
      "Origin": "https://audiomack.com",
      "Referer": "https://audiomack.com/",
    },
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) {
    throw new Error(`Audiomack API returned HTTP ${response.status}`);
  }
  return await response.json() as T;
}

/** Resolve an Audiomack song page to metadata plus a signed stream URL. */
export async function resolveAudiomackSong(rawUrl: string): Promise<AudiomackSong> {
  const ref = parseAudiomackSongUrl(rawUrl);
  if (!ref) throw new Error("Not an Audiomack song URL");

  const metadata = await audiomackApiGet<{ results?: Record<string, unknown> | null }>(
    `music/song/${encodeURIComponent(ref.artist)}/${encodeURIComponent(ref.slug)}`,
  );
  const song = metadata.results;
  if (!song || song.error) {
    throw new Error("Audiomack could not find this track (it may be private or removed)");
  }
  const id = song.id;
  if (id === undefined || id === null) {
    throw new Error("Audiomack did not return a track id");
  }

  const play = await audiomackApiGet<{ signedUrl?: string }>(`music/play/${encodeURIComponent(String(id))}`);
  if (!play.signedUrl) {
    throw new Error("Audiomack did not return a stream URL for this track");
  }

  const duration = Number(song.duration);
  return {
    id: String(id),
    title: String(song.title ?? ref.slug),
    artist: song.artist ? String(song.artist) : undefined,
    duration: Number.isFinite(duration) && duration > 0 ? duration : undefined,
    streamUrl: play.signedUrl,
  };
}
