import { useEffect, useState, type FormEvent, type MouseEvent } from "react";
import type { AudioProfile } from "@workspace/api-client-react";
import { BookmarkPlus, Loader2, Trash2 } from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

interface AudioProfileActionsProps {
  selectedProfile?: AudioProfile;
  isLoading: boolean;
  disableDelete?: boolean;
  onSave: (name: string) => Promise<void>;
  onDelete: (name: string) => Promise<void>;
  onSelectedProfileNameChange: (name: string) => void;
}

function describeError(error: unknown) {
  return error instanceof Error ? error.message : "Could not update the audio profile.";
}

export function AudioProfileActions({
  selectedProfile,
  isLoading,
  disableDelete = false,
  onSave,
  onDelete,
  onSelectedProfileNameChange,
}: AudioProfileActionsProps) {
  const [saveOpen, setSaveOpen] = useState(false);
  const [profileName, setProfileName] = useState("");
  const [profileError, setProfileError] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);

  useEffect(() => {
    if (!saveOpen) return;
    setProfileName(selectedProfile?.name ?? "");
    setProfileError("");
  }, [saveOpen, selectedProfile?.name]);

  const saveProfile = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalizedName = profileName.trim();
    if (!normalizedName || isSaving) return;
    setProfileError("");
    setIsSaving(true);
    try {
      await onSave(normalizedName);
      onSelectedProfileNameChange(normalizedName);
      setSaveOpen(false);
    } catch (error) {
      setProfileError(describeError(error));
    } finally {
      setIsSaving(false);
    }
  };

  const deleteProfile = async (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    if (!selectedProfile || isDeleting) return;
    setIsDeleting(true);
    setProfileError("");
    try {
      await onDelete(selectedProfile.name);
      onSelectedProfileNameChange("");
      setDeleteOpen(false);
    } catch (error) {
      setProfileError(describeError(error));
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <>
      <div className="flex shrink-0 items-center gap-1" data-testid="audio-profile-actions">
        <button
          type="button"
          onClick={() => setSaveOpen(true)}
          aria-label="Save current audio profile"
          title="Save current audio profile"
          data-testid="button-save-audio-profile"
          disabled={isLoading || isSaving}
          className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border/70 text-muted-foreground transition-colors hover:border-primary/40 hover:bg-primary/5 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
        >
          <BookmarkPlus className="h-4 w-4" aria-hidden="true" />
        </button>
        {selectedProfile && !disableDelete && (
          <button
            type="button"
            onClick={() => { setProfileError(""); setDeleteOpen(true); }}
            aria-label={`Delete ${selectedProfile.name} audio profile`}
            title="Delete selected audio profile"
            data-testid="button-delete-audio-profile"
            disabled={isDeleting}
            className="inline-flex h-8 w-8 items-center justify-center rounded-lg border border-border/70 text-muted-foreground transition-colors hover:border-destructive/40 hover:bg-destructive/5 hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50"
          >
            <Trash2 className="h-4 w-4" aria-hidden="true" />
          </button>
        )}
      </div>

      <Dialog open={saveOpen} onOpenChange={(open) => { if (!isSaving) setSaveOpen(open); }}>
        <DialogContent className="sm:max-w-sm rounded-2xl border-border/60 bg-card">
          <form onSubmit={saveProfile} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Save audio profile</DialogTitle>
              <DialogDescription>
                Save audio quality, language, speed, sample rate, and channels for quick reuse.
              </DialogDescription>
            </DialogHeader>
            <div>
              <label htmlFor="audio-profile-name" className="mb-1.5 block text-xs font-semibold">Profile name</label>
              <input
                id="audio-profile-name"
                autoFocus
                required
                minLength={1}
                maxLength={40}
                value={profileName}
                onChange={(event) => setProfileName(event.target.value)}
                placeholder="e.g. Voice, Music, Archive"
                data-testid="input-audio-profile-name"
                className="h-10 w-full rounded-lg border border-input bg-background px-3 text-sm text-foreground outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/20"
              />
            </div>
            {profileError && <p role="alert" className="text-sm text-destructive">{profileError}</p>}
            <DialogFooter className="gap-2">
              <button
                type="button"
                onClick={() => setSaveOpen(false)}
                disabled={isSaving}
                className="rounded-lg border border-border/60 px-4 py-2 text-sm font-medium text-muted-foreground hover:text-foreground disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!profileName.trim() || isSaving}
                data-testid="button-confirm-save-audio-profile"
                className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
              >
                {isSaving && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
                {isSaving ? "Saving" : selectedProfile ? "Update profile" : "Save profile"}
              </button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleteOpen} onOpenChange={(open) => { if (!isDeleting) setDeleteOpen(open); }}>
        <AlertDialogContent className="rounded-2xl border-border/60 bg-card">
          <AlertDialogHeader>
            <AlertDialogTitle>Delete audio profile?</AlertDialogTitle>
            <AlertDialogDescription>
              “{selectedProfile?.name}” will be removed from saved profiles. Current audio settings will not change.
            </AlertDialogDescription>
          </AlertDialogHeader>
          {profileError && <p role="alert" className="text-sm text-destructive">{profileError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={isDeleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={(event) => { void deleteProfile(event); }}
              disabled={isDeleting || !selectedProfile}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {isDeleting ? "Deleting" : "Delete profile"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
