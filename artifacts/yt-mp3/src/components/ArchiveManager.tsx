import { useState } from "react";
import { Archive, ChevronDown, Loader2, CheckCircle2, Trash2, ExternalLink, Key } from "lucide-react";
import {
  useIACredentials,
  useSaveIACredentials,
  useDeleteIACredentials,
  useSettings,
  useSaveSettings,
} from "@/hooks/use-conversions";
import { useToast } from "@/hooks/use-toast";

interface Props {
  defaultOpen?: boolean;
}

export function ArchiveManager({ defaultOpen = false }: Props) {
  const { data: status, isLoading: isStatusLoading, isError: isStatusError, error: statusError, refetch: refetchStatus } = useIACredentials();
  const { mutate: save, isPending: isSaving } = useSaveIACredentials();
  const { mutate: clear, isPending: isClearing } = useDeleteIACredentials();
  const { data: settings } = useSettings();
  const { mutate: saveSettings, isPending: isSavingMode } = useSaveSettings();
  const { toast } = useToast();
  const [open, setOpen] = useState(defaultOpen);
  const [access, setAccess] = useState("");
  const [secret, setSecret] = useState("");

  const configured = !!status?.configured;

  const handleSave = () => {
    if (!access.trim() || !secret.trim()) {
      toast({ title: "Enter both Access Key and Secret Key", variant: "destructive" });
      return;
    }
    save({ access: access.trim(), secret: secret.trim() }, {
      onSuccess: () => {
        toast({ title: "Archive.org credentials saved" });
        setAccess("");
        setSecret("");
      },
      onError: (err: any) => toast({ title: "Failed to save credentials", description: err.message, variant: "destructive" }),
    });
  };

  const handleClear = () => {
    clear(undefined, {
      onSuccess: () => toast({ title: "Archive.org credentials cleared" }),
      onError: () => toast({ title: "Failed to clear credentials", variant: "destructive" }),
    });
  };

  const handleUploadModeChange = (value: string) => {
    if (value !== "normal" && value !== "playlist") return;
    saveSettings({ data: { archiveUploadMode: value } }, {
      onSuccess: () => toast({
        title: value === "playlist" ? "Playlist upload mode saved" : "Normal upload mode saved",
      }),
      onError: (error: Error) => toast({
        title: "Could not save upload mode",
        description: error.message,
        variant: "destructive",
      }),
    });
  };

  return (
    <div className="border border-border/40 rounded-xl bg-card/50">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-expanded={open}
        aria-controls={open ? "archive-manager-content" : undefined}
        data-testid="button-toggle-archive-manager"
        className="w-full flex items-center justify-between gap-3 px-4 py-3 text-sm hover:bg-muted/40 transition-colors rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
      >
        <div className="flex items-center gap-2 min-w-0">
          <Archive className="w-4 h-4 text-muted-foreground flex-shrink-0" />
          <span className="font-medium text-foreground">Archive.org backup</span>
          {isStatusLoading ? (
            <span className="rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">Loading…</span>
          ) : isStatusError ? (
            <span className="rounded-full bg-destructive/10 px-2 py-0.5 text-xs font-medium text-destructive">Status unavailable</span>
          ) : configured ? (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 text-xs font-semibold">
              <CheckCircle2 className="w-3 h-3" />
              Configured
            </span>
          ) : (
            <span className="px-2 py-0.5 rounded-full bg-muted text-muted-foreground text-xs font-medium">
              Not configured
            </span>
          )}
        </div>
        <ChevronDown className={`w-4 h-4 text-muted-foreground transition-transform flex-shrink-0 ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div id="archive-manager-content" className="px-4 pb-4 space-y-3 border-t border-border/40">
          {isStatusError && (
            <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-destructive/5 p-2 text-xs text-destructive">
              <span>{statusError instanceof Error ? statusError.message : "Could not load Archive.org status."}</span>
              <button type="button" onClick={() => void refetchStatus()} data-testid="button-retry-archive-status" className="font-semibold underline">
                Retry
              </button>
            </div>
          )}
          <a
            href="https://archive.org/account/s3.php"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
          >
            Get Archive.org keys <ExternalLink className="w-3 h-3" />
          </a>

          <div className="rounded-lg border border-border/60 bg-background/60 p-3">
            <label htmlFor="archive-upload-mode" className="mb-1 block text-xs font-semibold text-foreground">
              Upload mode
            </label>
            <select
              id="archive-upload-mode"
              data-testid="select-archive-upload-mode"
              value={settings?.archiveUploadMode ?? "normal"}
              onChange={(event) => handleUploadModeChange(event.target.value)}
              disabled={isSavingMode || !settings}
              className="w-full rounded-lg border border-border/80 bg-background px-3 py-2 text-xs text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
            >
              <option value="normal">Normal — upload MP3 or ZIP as-is</option>
              <option value="playlist">Playlist — extract and upload ordered MP3s</option>
            </select>
            <p className="mt-1.5 text-[11px] leading-4 text-muted-foreground">
              Playlist mode accepts one completed playlist ZIP and asks for its title and source link before upload.
            </p>
          </div>

          <form
            onSubmit={(event) => { event.preventDefault(); handleSave(); }}
            className="space-y-3"
          >
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <div>
                <label htmlFor="archive-access-key" className="mb-1 block text-xs font-semibold text-foreground">Access Key</label>
                <input
                  id="archive-access-key"
                  data-testid="input-archive-access-key"
                  type="text"
                  value={access}
                  onChange={(e) => setAccess(e.target.value)}
                  placeholder="your-access-key"
                  autoComplete="off"
                  className="w-full rounded-lg border border-border/80 bg-background px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>
              <div>
                <label htmlFor="archive-secret-key" className="mb-1 block text-xs font-semibold text-foreground">Secret Key</label>
                <input
                  id="archive-secret-key"
                  data-testid="input-archive-secret-key"
                  type="password"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  placeholder="your-secret-key"
                  autoComplete="new-password"
                  className="w-full rounded-lg border border-border/80 bg-background px-3 py-2 text-xs text-foreground placeholder:text-muted-foreground/60 focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="submit"
                data-testid="button-save-archive-credentials"
                disabled={isSaving || (!access.trim() && !secret.trim())}
                className="inline-flex items-center gap-1.5 rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {isSaving ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Key className="h-3.5 w-3.5" />}
                {configured ? "Update keys" : "Save keys"}
              </button>
              {configured && (
              <button
                type="button"
                onClick={handleClear}
                data-testid="button-clear-archive-credentials"
                disabled={isClearing}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg border border-border/60 text-muted-foreground hover:text-destructive hover:border-destructive/40 hover:bg-destructive/5 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
              >
                {isClearing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                Clear
              </button>
              )}
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
