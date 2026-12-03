import { useEffect, useState, type FormEvent, type MouseEvent } from "react";
import type { AudioProfile } from "@workspace/api-client-react";
import { BookmarkPlus, Headphones, Loader2, Trash2 } from "lucide-react";
import { getAudioProfileColor } from "@/lib/audio-profile-colors";
import { Select, SelectContent, SelectGroup, SelectItem, SelectSeparator, SelectTrigger, SelectValue } from "@/components/ui/select";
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

type AudioProfileValues = {
  bitrate: number;
  bitrateType: AudioProfile["bitrateType"];
  sampleRate: number;
  channels: number;
  speed: number;
  audioLanguage: string;
};

interface AudioProfilePickerProps {
  profiles: AudioProfile[];
  current: AudioProfileValues;
  isLoading: boolean;
  onSelect: (profile: AudioProfile) => void;
  onSave: (name: string) => Promise<void>;
  onDelete: (name: string) => Promise<void>;
}

function sameAudioSettings(profile: AudioProfile, current: AudioProfileValues) {
  return profile.bitrate === current.bitrate
    && profile.bitrateType === current.bitrateType
    && profile.sampleRate === current.sampleRate
    && profile.channels === current.channels
    && profile.speed === current.speed
    && profile.audioLanguage === current.audioLanguage;
}

function describeError(error: unknown) {
  return error instanceof Error ? error.message : "Could not save the audio profile.";
}

const PROFILE_ITEM_PREFIX = "profile:";
const SAVE_PROFILE_ACTION = "action:save-profile";
const DELETE_PROFILE_ACTION = "action:delete-profile";

export function AudioProfilePicker({
  profiles,
  current,
  isLoading,
  onSelect,
  onSave,
  onDelete,
}: AudioProfilePickerProps) {
  const [saveOpen, setSaveOpen] = useState(false);
  const [profileName, setProfileName] = useState("");
  const [profileError, setProfileError] = useState("");
  const [isSaving, setIsSaving] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [isDeleting, setIsDeleting] = useState(false);
  const [selectedName, setSelectedName] = useState("");
  const selectedProfile = profiles.find(
    (profile) => profile.name === selectedName && sameAudioSettings(profile, current),
  ) ?? profiles.find((profile) => sameAudioSettings(profile, current));

  useEffect(() => {
    const selected = profiles.find((profile) => profile.name === selectedName);
    if (selected && sameAudioSettings(selected, current)) return;
    const matching = profiles.find((profile) => sameAudioSettings(profile, current));
    if (matching?.name !== selectedName) setSelectedName(matching?.name ?? "");
  }, [
    profiles,
    current.audioLanguage,
    current.bitrate,
    current.bitrateType,
    current.channels,
    current.sampleRate,
    current.speed,
    selectedName,
  ]);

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
      setSelectedName(normalizedName);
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
      setSelectedName("");
      setDeleteOpen(false);
    } catch (error) {
      setProfileError(describeError(error));
      setDeleteOpen(false);
    } finally {
      setIsDeleting(false);
    }
  };

  return (
    <>
      <div className="flex shrink-0 items-center gap-1.5" data-testid="audio-profile-picker">
        <label className="sr-only" htmlFor="audio-profile-select">Audio profile</label>
        <Select
          value={selectedProfile ? `${PROFILE_ITEM_PREFIX}${selectedProfile.name}` : ""}
          disabled={isLoading}
          onValueChange={(value) => {
            if (value === SAVE_PROFILE_ACTION) {
              setSaveOpen(true);
              return;
            }
            if (value === DELETE_PROFILE_ACTION) {
              setProfileError("");
              setDeleteOpen(true);
              return;
            }
            if (!value.startsWith(PROFILE_ITEM_PREFIX)) return;
            const name = value.slice(PROFILE_ITEM_PREFIX.length);
            const profile = profiles.find((item) => item.name === name);
            if (profile) {
              setSelectedName(profile.name);
              onSelect(profile);
            }
          }}
        >
          <SelectTrigger
            id="audio-profile-select"
            aria-label="Choose an audio profile"
            data-testid="select-audio-profile"
            className="h-8 w-[112px] rounded-lg border-border/70 bg-background px-2 text-[11px] font-medium shadow-sm transition-colors hover:border-primary/40 hover:bg-muted/30 focus:ring-2 focus:ring-primary/20 sm:w-[136px]"
          >
            <SelectValue placeholder={isLoading ? "Loading…" : "Custom"}>
              {selectedProfile && (
                <span className="flex min-w-0 items-center gap-1.5">
                  <ProfileHeadphoneIcon profile={selectedProfile} />
                  <span className="truncate">{selectedProfile.name}</span>
                </span>
              )}
            </SelectValue>
          </SelectTrigger>
          <SelectContent align="start" className="max-h-64 min-w-[150px] border-border/70 bg-popover/95 shadow-lg backdrop-blur">
            <SelectGroup
              aria-label="Audio profile actions"
              className="sticky top-0 z-10 flex items-center justify-center gap-1 bg-popover px-2 py-1.5"
            >
              <SelectItem
                value={SAVE_PROFILE_ACTION}
                aria-label="Save current audio profile"
                title="Save current audio profile"
                data-testid="menu-save-audio-profile"
                className="h-8 w-8 justify-center rounded-md border border-border/60 bg-background/70 px-0 py-1 text-muted-foreground hover:text-foreground"
              >
                <BookmarkPlus className="h-4 w-4" aria-hidden="true" />
                <span className="sr-only">Save current settings</span>
              </SelectItem>
              {selectedProfile && (
                <SelectItem
                  value={DELETE_PROFILE_ACTION}
                  aria-label="Delete selected audio profile"
                  title="Delete selected audio profile"
                  data-testid="menu-delete-audio-profile"
                  className="h-8 w-8 justify-center rounded-md border border-border/60 bg-background/70 px-0 py-1 text-muted-foreground hover:text-destructive"
                >
                  <Trash2 className="h-4 w-4" aria-hidden="true" />
                  <span className="sr-only">Delete selected profile</span>
                </SelectItem>
              )}
            </SelectGroup>
            {profiles.length > 0 && <SelectSeparator className="my-1" />}
            {profiles.map((profile) => (
              <SelectItem key={profile.name} value={`${PROFILE_ITEM_PREFIX}${profile.name}`} data-testid={`option-audio-profile-${profile.name}`} className="py-1.5 pl-2 pr-8 text-xs">
                <span className="flex min-w-0 items-center gap-1.5">
                  <ProfileHeadphoneIcon profile={profile} />
                  <span className="truncate">{profile.name}</span>
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {profileError && <p role="alert" className="mt-1 text-right text-[11px] text-destructive">{profileError}</p>}

      <Dialog open={saveOpen} onOpenChange={(open) => { if (!isSaving) setSaveOpen(open); }}>
        <DialogContent className="sm:max-w-sm rounded-2xl border-border/60 bg-card">
          <form onSubmit={saveProfile} className="space-y-4">
            <DialogHeader>
              <DialogTitle>Save audio profile</DialogTitle>
              <DialogDescription>
                Save audio quality, language, speed, sample rate, and channels for quick reuse after reopening the app.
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
              “{selectedProfile?.name}” will be removed from the saved profiles. Your current audio settings will not change.
            </AlertDialogDescription>
          </AlertDialogHeader>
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

function ProfileHeadphoneIcon({ profile }: { profile: Pick<AudioProfile, "name" | "color"> }) {
  const color = getAudioProfileColor(profile);

  return (
    <span
      className="inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-md border"
      style={{ color, backgroundColor: `${color}1a`, borderColor: `${color}38` }}
      aria-hidden="true"
    >
      <Headphones className="h-3.5 w-3.5" strokeWidth={2.4} />
    </span>
  );
}
