import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Loader2 } from "lucide-react";
import type { ArchivePlaylistMetadata } from "@workspace/api-client-react";

export type { ArchivePlaylistMetadata } from "@workspace/api-client-react";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  playlistTitle: string;
  sourceUrl: string;
  trackCount?: number | null;
  isSaving: boolean;
  onSubmit: (metadata: ArchivePlaylistMetadata) => void;
}

const fieldClass =
  "w-full rounded-lg border border-border/80 bg-background px-3 py-2 text-sm text-foreground focus:border-primary focus:outline-none focus:ring-2 focus:ring-primary/20";

export function ArchivePlaylistUploadDialog({
  open,
  onOpenChange,
  playlistTitle,
  sourceUrl,
  trackCount,
  isSaving,
  onSubmit,
}: Props) {
  const [title, setTitle] = useState("");
  const [source, setSource] = useState("");
  const [creator, setCreator] = useState("");
  const [description, setDescription] = useState("");

  useEffect(() => {
    if (!open) return;
    setTitle(playlistTitle);
    setSource(sourceUrl);
    setCreator("");
    setDescription("Playlist uploaded with MP3Coffee.");
  }, [open, playlistTitle, sourceUrl]);

  const canSubmit = title.trim().length > 0
    && title.trim().length <= 180
    && source.trim().length > 0
    && source.trim().length <= 2048
    && creator.trim().length <= 300
    && description.trim().length <= 2000;

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!canSubmit || isSaving) return;
    onSubmit({
      title: title.trim(),
      sourceUrl: source.trim(),
      creator: creator.trim(),
      description: description.trim(),
    });
  };

  return (
    <Dialog open={open} onOpenChange={(value) => { if (!isSaving) onOpenChange(value); }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto rounded-2xl border-border/60 bg-card sm:max-w-lg">
        <form onSubmit={submit} className="space-y-4">
          <DialogHeader>
            <DialogTitle>Upload playlist to Archive.org</DialogTitle>
            <DialogDescription>
              {typeof trackCount === "number" ? `${trackCount} MP3 tracks will be uploaded in order.` : "The MP3 tracks will be uploaded in order."}
              {" "}Temporary extracted files are removed; your original ZIP remains unchanged.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-3">
            <div>
              <label htmlFor="archive-playlist-title" className="mb-1 block text-xs font-semibold">Playlist name</label>
              <input
                id="archive-playlist-title"
                data-testid="input-archive-playlist-title"
                value={title}
                onChange={(event) => setTitle(event.target.value)}
                maxLength={180}
                required
                dir="auto"
                className={fieldClass}
              />
            </div>
            <div>
              <label htmlFor="archive-playlist-source" className="mb-1 block text-xs font-semibold">Source link</label>
              <input
                id="archive-playlist-source"
                data-testid="input-archive-playlist-source"
                type="url"
                value={source}
                onChange={(event) => setSource(event.target.value)}
                maxLength={2048}
                placeholder="https://..."
                required
                className={fieldClass}
              />
            </div>
            <div>
              <label htmlFor="archive-playlist-creator" className="mb-1 block text-xs font-semibold">Creator (optional)</label>
              <input
                id="archive-playlist-creator"
                data-testid="input-archive-playlist-creator"
                value={creator}
                onChange={(event) => setCreator(event.target.value)}
                maxLength={300}
                dir="auto"
                className={fieldClass}
              />
            </div>
            <div>
              <label htmlFor="archive-playlist-description" className="mb-1 block text-xs font-semibold">Description</label>
              <textarea
                id="archive-playlist-description"
                data-testid="input-archive-playlist-description"
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                maxLength={2000}
                rows={3}
                dir="auto"
                className={`${fieldClass} resize-y`}
              />
            </div>
          </div>

          <DialogFooter className="gap-2">
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              disabled={isSaving}
              className="rounded-lg border border-border px-4 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="submit"
              data-testid="button-confirm-archive-playlist"
              disabled={!canSubmit || isSaving}
              className="inline-flex items-center justify-center gap-2 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground disabled:opacity-50"
            >
              {isSaving && <Loader2 className="h-4 w-4 animate-spin" />}
              Upload tracks
            </button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
