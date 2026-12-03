export const IA_ACCOUNT_URL_KEY = "mp3conv-ia-account-url";
export const DEFAULT_IA_ACCOUNT_URL = "https://archive.org/details/@ilyas143555";

export function getArchiveAccountUrl(): string {
  try {
    const saved = localStorage.getItem(IA_ACCOUNT_URL_KEY);
    if (!saved) return DEFAULT_IA_ACCOUNT_URL;
    const parsed = new URL(saved);
    return parsed.protocol === "https:" || parsed.protocol === "http:"
      ? saved
      : DEFAULT_IA_ACCOUNT_URL;
  } catch {
    return DEFAULT_IA_ACCOUNT_URL;
  }
}

export function saveArchiveAccountUrl(url: string): void {
  localStorage.setItem(IA_ACCOUNT_URL_KEY, url);
}
