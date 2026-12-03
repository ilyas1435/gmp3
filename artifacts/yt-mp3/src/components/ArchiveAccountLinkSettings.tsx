import { useState, type FormEvent } from "react";
import { Check, ExternalLink, Link2, Save } from "lucide-react";
import { getArchiveAccountUrl, saveArchiveAccountUrl } from "@/lib/archive-account-link";

export function ArchiveAccountLinkSettings() {
  const [value, setValue] = useState(getArchiveAccountUrl);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState("");
  let previewUrl = "#";
  try {
    const parsed = new URL(value);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") previewUrl = value;
  } catch {}

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const trimmed = value.trim();
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new Error("Enter an http:// or https:// link.");
      }
      saveArchiveAccountUrl(trimmed);
      setValue(trimmed);
      setSaved(true);
      setError("");
    } catch (cause) {
      setSaved(false);
      setError(cause instanceof Error ? cause.message : "Could not save this link.");
    }
  };

  return (
    <section className="rounded-lg border border-border/60 bg-card px-3 py-2.5" data-testid="settings-archive-account-link">
      <div className="mb-2 flex items-start gap-2">
        <Link2 className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
        <div className="min-w-0">
          <h3 className="text-sm font-semibold">Archive.org account link</h3>
          <p className="text-[11px] leading-4 text-muted-foreground">Set the account page shown on the home screen.</p>
        </div>
      </div>
      <form onSubmit={submit} className="flex flex-col gap-2 sm:flex-row">
        <input
          data-testid="input-archive-account-link"
          type="url"
          required
          value={value}
          onChange={(event) => { setValue(event.target.value); setSaved(false); setError(""); }}
          placeholder="https://archive.org/details/@username"
          className="h-8 min-w-0 flex-1 rounded-md border border-input bg-background px-2.5 text-xs text-foreground outline-none focus:border-primary focus:ring-2 focus:ring-primary/20"
        />
        <button
          type="submit"
          data-testid="button-save-archive-account-link"
          className="inline-flex h-8 shrink-0 items-center justify-center gap-1.5 rounded-md border border-border/70 px-2.5 text-xs font-medium text-muted-foreground transition-colors hover:border-primary/40 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
        >
          {saved ? <Check className="h-3.5 w-3.5" aria-hidden="true" /> : <Save className="h-3.5 w-3.5" aria-hidden="true" />}
          {saved ? "Saved" : "Save link"}
        </button>
      </form>
      {error && <p role="alert" className="mt-1.5 text-[11px] text-destructive">{error}</p>}
      <a
        href={previewUrl}
        data-testid="link-archive-account-preview"
        target="_blank"
        rel="noopener noreferrer"
        className="mt-2 inline-flex max-w-full items-center gap-1 truncate text-[11px] text-muted-foreground hover:text-foreground"
      >
        <span className="truncate">{value || "Archive.org account"}</span>
        <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
      </a>
    </section>
  );
}
