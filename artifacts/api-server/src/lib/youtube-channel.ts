// Channel lists are deliberately fetched signed out. Never send account
// cookies: membership access must not make a restricted track count as public.
type Json = Record<string, unknown>;
export type ChannelSort = "latest" | "popular";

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

export interface ChannelVideo {
  id: string;
  title: string;
  url: string;
  availability: "public" | "unknown";
  viewCount?: string;
}
export interface ChannelVideos {
  entries: ChannelVideo[];
  name?: string;
}

const object = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Json : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
function at(value: unknown, ...path: string[]): unknown {
  return path.reduce<unknown>((current, key) => object(current)[key], value);
}
function text(value: unknown): string {
  if (typeof value === "string") return value;
  const obj = object(value);
  return String(obj.simpleText ?? obj.content ?? array(obj.runs).map((run) => object(run).text ?? "").join(""));
}
function nodes(value: unknown, key: string): Json[] {
  if (!value || typeof value !== "object") return [];
  if (Array.isArray(value)) return value.flatMap((item) => nodes(item, key));
  const obj = object(value);
  return Object.entries(obj).flatMap(([name, child]) =>
    name === key ? [object(child)] : nodes(child, key));
}

export function channelCacheKey(url: string, sort: ChannelSort, limit: number): string {
  const parsed = new URL(url);
  const path = parsed.pathname.replace(/\/(?:videos|featured|shorts|streams)\/?$/i, "").replace(/\/+$/, "");
  return `public-channel-sort-v2:${path}:${sort}:${limit}`;
}

const restrictedAvailability = new Set([
  "subscriber_only", "members_only", "premium_only", "private", "unlisted",
  "needs_auth", "needs_subscription", "unavailable", "deleted",
]);
export function isPublicListingEntry(entry: Json): boolean {
  const availability = typeof entry.availability === "string" ? entry.availability.toLowerCase() : "";
  if (restrictedAvailability.has(availability)) return false;
  if (entry.isPlayable === false || entry.isUnplayable === true || entry.upcomingEventData
    || entry.is_live === true || entry.live_status === "is_upcoming" || entry.live_status === "is_live") return false;
  const title = text(entry.title).trim();
  return !/^\[?(?:private video|deleted video|unavailable video)\]?$/i.test(title);
}

export function parseChannelVideo(value: unknown): ChannelVideo | null {
  const item = object(value);
  const content = object(at(item, "richItemRenderer", "content"));
  const modern = object(content.lockupViewModel ?? item.lockupViewModel);
  const legacy = object(content.videoRenderer ?? item.videoRenderer ?? item.playlistVideoRenderer);
  const renderer = Object.keys(modern).length ? modern : legacy;
  if (renderer === modern && modern.contentType !== "LOCKUP_CONTENT_TYPE_VIDEO") return null;
  const id = String(renderer.contentId ?? renderer.videoId ?? "");
  if (!/^[\w-]{11}$/.test(id) || !isPublicListingEntry(renderer)) return null;
  const title = text(at(modern, "metadata", "lockupMetadataViewModel", "title") ?? legacy.title).trim();
  if (!title || !isPublicListingEntry({ title })) return null;
  const badges = ["badgeViewModel", "thumbnailBadgeViewModel", "metadataBadgeRenderer"]
    .flatMap((key) => nodes(renderer, key));
  const badgeText = badges.map((badge) => [
    badge.badgeStyle, badge.style, badge.label, badge.text, badge.tooltip,
    at(badge, "icon", "iconType"), at(badge, "rendererContext", "accessibilityContext", "label"),
  ].map(text).join(" ")).join(" ");
  if (/MEMBERS_ONLY|BADGE_MEMBERS_ONLY|PREMIUM|PRIVACY_PRIVATE|PRIVACY_UNLISTED|members[\s-]*only|private video|deleted video|unavailable|upcoming|LIVE_NOW|BADGE_STYLE_LIVE/i.test(badgeText)) return null;
  const metadata = at(modern, "metadata", "lockupMetadataViewModel", "metadata");
  const views = text(legacy.viewCountText)
    || nodes(metadata, "text").map(text).find((value) => /\bviews?\b|^[\d.,]+\s*[KMB]$/i.test(value));
  return {
    id, title, url: `https://www.youtube.com/watch?v=${id}`,
    // An unsigned channel listing establishes public visibility, but YouTube
    // often omits the explicit availability field. Do not mislabel unknown as
    // members-only or claim a per-video player check that was never performed.
    availability: renderer.availability === "public" ? "public" : "unknown",
    ...(views ? { viewCount: views } : {}),
  };
}

interface SortChip { selected: boolean; command: Json }
function sortChip(value: unknown, sort: ChannelSort): SortChip | null {
  const label = sort === "popular" ? "Popular" : "Latest";
  const chips = [...nodes(value, "chipViewModel"), ...nodes(value, "chipCloudChipRenderer")];
  const chip = chips.find((candidate) => text(candidate.text).trim() === label);
  if (!chip) return null;
  return {
    selected: chip.selected === true || chip.isSelected === true,
    command: object(at(chip, "tapCommand", "innertubeCommand") ?? chip.navigationEndpoint),
  };
}
function commandBody(command: Json): Json | null {
  const token = at(command, "continuationCommand", "token");
  if (typeof token === "string") return { continuation: token };
  const browse = object(command.browseEndpoint);
  return typeof browse.browseId === "string" ? browse : null;
}

export function initialChannelPage(html: string): { data: Json; grid: Json; version: string; name?: string } {
  const raw = html.match(/(?:var\s+ytInitialData\s*=|window\["ytInitialData"\]\s*=)\s*(\{.*?\});\s*<\/script>/s)?.[1];
  if (!raw) throw new Error("YouTube did not return a readable public channel page.");
  const data = object(JSON.parse(raw));
  const tabs = array(at(data, "contents", "twoColumnBrowseResultsRenderer", "tabs"));
  const tab = tabs.map((value) => object(object(value).tabRenderer)).find((value) => value.selected === true);
  const grid = object(at(tab, "content", "richGridRenderer"));
  if (!Object.keys(grid).length) throw new Error("YouTube did not return the channel Videos tab.");
  const version = html.match(/"INNERTUBE_CONTEXT_CLIENT_VERSION"\s*:\s*"([^"]+)"/)?.[1];
  if (!version) throw new Error("YouTube public browse configuration is unavailable.");
  const name = text(at(data, "metadata", "channelMetadataRenderer", "title"))
    || text(at(data, "header", "pageHeaderRenderer", "pageTitle"));
  return { data, grid, version, ...(name ? { name } : {}) };
}

export function channelPageItems(value: unknown): unknown[] {
  const grid = object(value);
  if (Array.isArray(grid.contents)) return grid.contents;
  const commands = [
    ...nodes(value, "reloadContinuationItemsCommand"),
    ...nodes(value, "appendContinuationItemsAction"),
  ];
  const items = commands.flatMap((command) => array(command.continuationItems));
  if (items.length) return items;
  return array(at(value, "continuationContents", "richGridContinuation", "contents"));
}
export function nextChannelPage(items: unknown[]): string | undefined {
  for (const item of items) {
    const continuation = object(object(item).continuationItemRenderer);
    const token = at(continuation, "continuationEndpoint", "continuationCommand", "token")
      ?? at(continuation, "button", "buttonRenderer", "command", "continuationCommand", "token");
    if (typeof token === "string") return token;
  }
  return undefined;
}

export async function collectPublicChannelVideos(
  first: unknown[],
  limit: number,
  getNext: (token: string) => Promise<unknown[]>,
): Promise<ChannelVideo[]> {
  const entries: ChannelVideo[] = [];
  const seenVideos = new Set<string>();
  const seenTokens = new Set<string>();
  let items = first;
  while (true) {
    for (const item of items) {
      const video = parseChannelVideo(item);
      if (!video || seenVideos.has(video.id)) continue;
      seenVideos.add(video.id);
      entries.push(video);
      if (entries.length === limit) return entries;
    }
    const token = nextChannelPage(items);
    if (!token) return entries;
    if (seenTokens.has(token)) throw new Error("YouTube repeated a channel page; could not finish the public-video selection.");
    seenTokens.add(token);
    items = await getNext(token);
  }
}

type Fetcher = typeof fetch;
export async function fetchPublicChannelVideos(
  url: string, sort: ChannelSort, limit: number,
  fetcher: Fetcher = fetch,
): Promise<ChannelVideos> {
  const signal = AbortSignal.timeout(20_000);
  const parsed = new URL(url);
  // Ignore legacy sort query strings: the actual selected chip is authoritative.
  parsed.search = "";
  parsed.searchParams.set("hl", "en");
  parsed.searchParams.set("gl", "US");
  const headers = { "Accept-Language": "en-US,en;q=0.9" };
  const response = await fetcher(parsed.toString(), { signal, headers });
  if (!response.ok) throw new Error(`YouTube channel page returned HTTP ${response.status}.`);
  const initial = initialChannelPage(await response.text());
  const browse = async (body: Json): Promise<Json> => {
    const response = await fetcher("https://www.youtube.com/youtubei/v1/browse?prettyPrint=false", {
      method: "POST", signal,
      headers: {
        ...headers, "Content-Type": "application/json",
        "X-Youtube-Client-Name": "1", "X-Youtube-Client-Version": initial.version,
      },
      body: JSON.stringify({
        context: { client: { clientName: "WEB", clientVersion: initial.version, hl: "en", gl: "US" } },
        ...body,
      }),
    });
    if (!response.ok) throw new Error(`YouTube channel continuation returned HTTP ${response.status}.`);
    const data = object(await response.json());
    if (data.error) throw new Error("YouTube rejected the public channel continuation.");
    return data;
  };
  const chip = sortChip(initial.grid.header, sort);
  let items: unknown[];
  if (chip?.selected) {
    items = channelPageItems(initial.grid);
  } else {
    const command = chip && commandBody(chip.command);
    if (!command) {
      // Some empty/small channels have no chip bar; never treat Latest as
      // Popular merely because a query string requested popular.
      if (sort === "latest" && !sortChip(initial.grid.header, "popular")) {
        items = channelPageItems(initial.grid);
      } else {
        throw new Error(`YouTube's ${sort === "popular" ? "Popular" : "Latest"} ordering is unavailable. No other ordering was substituted.`);
      }
    } else {
      const sorted = await browse(command);
      if (!sortChip(sorted, sort)?.selected) {
        throw new Error(`YouTube did not confirm the ${sort} ordering. No other ordering was substituted.`);
      }
      items = channelPageItems(sorted);
    }
  }
  return {
    entries: await collectPublicChannelVideos(items, limit, async (token) => channelPageItems(await browse({ continuation: token }))),
    name: initial.name,
  };
}
