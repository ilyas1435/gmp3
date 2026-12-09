export interface FlatPlaylistEntry {
  id: string;
  title: string;
  url: string;
}

/**
 * Parse yt-dlp `--flat-playlist --dump-json` output.
 *
 * Each playlist entry is emitted as one JSON object per line. JSON is used
 * instead of a `--print` delimiter because some sources (notably Archive.org)
 * embed tabs and newlines inside titles, e.g. `"1-\tمقدمة في الكتاب"`. A
 * tab-delimited parse would shift fields and end up treating the title as the
 * entry URL, which yt-dlp then rejects with "is not a valid URL".
 */
export function parseFlatPlaylistJson(output: string): FlatPlaylistEntry[] {
  const entries: FlatPlaylistEntry[] = [];
  for (const line of output.split("\n")) {
    if (!line.trim()) continue;
    let item: Record<string, unknown>;
    try {
      item = JSON.parse(line) as Record<string, unknown>;
    } catch {
      // Ignore diagnostics or partial/non-JSON lines.
      continue;
    }
    if (!item || typeof item !== "object") continue;
    const id = typeof item.id === "string" ? item.id : "";
    const url = typeof item.url === "string" && item.url
      ? item.url
      : typeof item.webpage_url === "string"
        ? item.webpage_url
        : "";
    if (!id || !url) continue;
    const rawTitle = typeof item.title === "string" ? item.title : "";
    // Collapse embedded control whitespace so titles stay readable and never
    // leak into filenames as literal tabs/newlines.
    const title = rawTitle.replace(/[\t\r\n]+/g, " ").trim();
    entries.push({ id, title, url });
  }
  return entries;
}
