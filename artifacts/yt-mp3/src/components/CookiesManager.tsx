import { useEffect, useState } from "react";
import { Cookie, ChevronDown, Loader2, CheckCircle2, Trash2, ExternalLink } from "lucide-react";
import { useCookiesStatus, useUploadCookies, useDeleteCookies } from "@/hooks/use-conversions";
import { useToast } from "@/hooks/use-toast";

interface Props {
  defaultOpen?: boolean;
  initiallyOpen?: boolean;
}

export function CookiesManager({ defaultOpen = false, initiallyOpen = false }: Props) {
  const { data: status, isLoading: isStatusLoading, isError: isStatusError, error: statusError, refetch: refetchStatus } = useCookiesStatus();
  const { mutate: upload, isPending: isUploading } = useUploadCookies();
  const { mutate: clear, isPending: isClearing } = useDeleteCookies();
  const { toast } = useToast();
  const [open, setOpen] = useState(defaultOpen || initiallyOpen);
  const [text, setText] = useState("");

  // Auto-open if a bot-detection error appears later (and the user hasn't interacted).
  useEffect(() => {
    if (defaultOpen) setOpen(true);
  }, [defaultOpen]);

  const configured = !!status?.configured;

  const handleSave = () => {
    const trimmed = text.trim();
    if (!trimmed) {
      toast({ title: "Paste your cookies first", variant: "destructive" });
      return;
    }
    upload(trimmed, {
      onSuccess: (s) => {
        toast({ title: "Cookies saved", description: `${s.lineCount ?? 0} cookies stored. Conversions will now use them.` });
        setText("");
      },
      onError: (err: any) => {
        toast({ title: "Couldn't save cookies", description: err.message, variant: "destructive" });
      },
    });
  };

  const handleClear = () => {
    clear(undefined, {
      onSuccess: () => toast({ title: "Cookies cleared" }),
      onError: () => toast({ title: "Failed to clear cookies", variant: "destructive" }),
    });
  };

  return (
    <div className="border border-border/40 rounded-xl bg-card/50">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={open ? "cookies-manager-content" : undefined}
        data-testid="button-toggle-cookies-manager"
        className="w-full flex items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-muted/40 transition-colors rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Cookie className="w-4 h-4 text-muted-foreground flex-shrink-0" />
          <span className="font-medium text-foreground">YouTube cookies</span>
          {isStatusLoading ? (
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">Loading…</span>
          ) : isStatusError ? (
            <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">Status unavailable</span>
          ) : configured ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-xs font-semibold">
              <CheckCircle2 className="w-3 h-3" />
              Active{status?.lineCount ? ` · ${status.lineCount}` : ""}
            </span>
          ) : (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-muted text-muted-foreground text-xs font-medium">
              Not configured
            </span>
          )}
        </div>
        <ChevronDown className={`w-4 h-4 text-muted-foreground transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div id="cookies-manager-content" className="px-4 pb-4 space-y-3 border-t border-border/40">
          {isStatusError && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-destructive/5 p-2 text-xs text-destructive">
              <span>{statusError instanceof Error ? statusError.message : "Could not load cookies status."}</span>
              <button type="button" onClick={() => void refetchStatus()} data-testid="button-retry-cookies-status" className="font-semibold underline">
                Retry
              </button>
            </div>
          )}
          <a
            href="https://chromewebstore.google.com/detail/get-cookiestxt-locally/cclelndahbckbenkjhflpdbgdldlbecc"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            Get cookies file <ExternalLink className="w-3 h-3" />
          </a>

          <details className="rounded-lg border border-border/60 bg-background/50 px-3 py-2 text-[11px] leading-4">
            <summary className="cursor-pointer font-semibold text-foreground">
              Export YouTube cookies using yt-dlp’s official guide
            </summary>
            <ol className="mt-2 list-decimal space-y-1.5 pl-4 text-muted-foreground">
              <li>Use this only when YouTube requires sign-in, such as for age-restricted or members-only videos.</li>
              <li>Open a new private/incognito window, sign in to YouTube, then visit <code className="break-all text-foreground">https://www.youtube.com/robots.txt</code> in the same tab.</li>
              <li>Export the <code className="text-foreground">youtube.com</code> cookies with <strong className="text-foreground">Get cookies.txt LOCALLY</strong> for Chrome, or <a className="text-primary underline" href="https://addons.mozilla.org/en-US/firefox/addon/cookies-txt/" target="_blank" rel="noopener noreferrer">cookies.txt for Firefox</a>. Avoid similarly named extensions that are not “LOCALLY”.</li>
              <li>Close that private window after exporting. Do not open the session again; YouTube may rotate its cookies.</li>
              <li>Paste the exported Mozilla/Netscape-format file below, then save it. Use cookies only when necessary and keep requests moderate; yt-dlp warns account use can lead to temporary or permanent bans.</li>
            </ol>
            <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
              <a
                href="https://github.com/yt-dlp/yt-dlp/wiki/extractors#exporting-youtube-cookies"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-primary hover:underline"
              >
                yt-dlp Extractors guide <ExternalLink className="h-3 w-3" />
              </a>
              <a
                href="https://github.com/yt-dlp/yt-dlp/wiki/FAQ#how-do-i-pass-cookies-to-yt-dlp"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-primary hover:underline"
              >
                yt-dlp FAQ <ExternalLink className="h-3 w-3" />
              </a>
            </div>
            <p className="mt-2 break-words text-destructive">
              Cookies contain your login session. Only paste them into a private, trusted copy of MP3Coffee; never share or commit the file.
            </p>
          </details>

          <label htmlFor="cookies-file-content" className="block text-xs font-semibold text-foreground">Cookies.txt contents</label>
          <textarea
            id="cookies-file-content"
            data-testid="input-cookies-file-content"
            value={text}
            onChange={(e) => setText(e.target.value)}
            placeholder="# Netscape HTTP Cookie File&#10;.youtube.com&#9;TRUE&#9;/&#9;TRUE&#9;1234567890&#9;COOKIE_NAME&#9;cookie_value&#10;..."
            spellCheck={false}
            className="w-full min-h-[110px] px-3 py-2 rounded-lg bg-background border border-border/80 focus:border-primary focus:ring-2 focus:ring-primary/20 font-mono text-xs text-foreground placeholder:text-muted-foreground/60 resize-y focus-visible:outline-none"
          />

          <div className="flex items-center gap-2 flex-wrap">
            <button
              type="button"
              onClick={handleSave}
              data-testid="button-save-cookies"
              disabled={isUploading || !text.trim()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-primary text-primary-foreground hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {isUploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Cookie className="w-3.5 h-3.5" />}
              {configured ? "Replace cookies" : "Save cookies"}
            </button>
            {configured && (
              <button
                type="button"
                onClick={handleClear}
                data-testid="button-clear-cookies"
                disabled={isClearing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-border/60 text-muted-foreground hover:text-destructive hover:border-destructive/40 hover:bg-destructive/5 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {isClearing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                Clear
              </button>
            )}
            {status?.updatedAt && (
              <span className="text-xs text-muted-foreground ml-auto">
                Last updated {new Date(status.updatedAt).toLocaleString()}
              </span>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
