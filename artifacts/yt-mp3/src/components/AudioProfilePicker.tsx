import { useEffect } from "react";
import type { AudioProfile } from "@workspace/api-client-react";
import { Headphones } from "lucide-react";
import { getAudioProfileColor } from "@/lib/audio-profile-colors";
import { isOriginalQualityProfile } from "@/lib/audio-profiles";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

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
  selectedProfileName: string;
  isLoading: boolean;
  onSelect: (profile: AudioProfile) => void;
  onSelectedProfileNameChange: (name: string) => void;
}

function sameAudioSettings(profile: AudioProfile, current: AudioProfileValues) {
  return profile.bitrate === current.bitrate
    && profile.bitrateType === current.bitrateType
    && profile.sampleRate === current.sampleRate
    && profile.channels === current.channels
    && profile.speed === current.speed
    && profile.audioLanguage === current.audioLanguage;
}

const PROFILE_ITEM_PREFIX = "profile:";

export function AudioProfilePicker({
  profiles,
  current,
  selectedProfileName,
  isLoading,
  onSelect,
  onSelectedProfileNameChange,
}: AudioProfilePickerProps) {
  const selectedByName = profiles.find((profile) => profile.name === selectedProfileName);
  const selectedProfile = selectedByName
    && (isOriginalQualityProfile(selectedByName) || sameAudioSettings(selectedByName, current))
    ? selectedByName
    : profiles.find((profile) => !isOriginalQualityProfile(profile) && sameAudioSettings(profile, current));

  useEffect(() => {
    if (isLoading) return;
    const selected = profiles.find((profile) => profile.name === selectedProfileName);
    if (selected && (isOriginalQualityProfile(selected) || sameAudioSettings(selected, current))) return;
    const matching = profiles.find(
      (profile) => !isOriginalQualityProfile(profile) && sameAudioSettings(profile, current),
    );
    if (matching?.name !== selectedProfileName) {
      onSelectedProfileNameChange(matching?.name ?? "");
    }
  }, [
    isLoading,
    profiles,
    current.audioLanguage,
    current.bitrate,
    current.bitrateType,
    current.channels,
    current.sampleRate,
    current.speed,
    selectedProfileName,
    onSelectedProfileNameChange,
  ]);

  return (
    <div className="flex shrink-0 items-center" data-testid="audio-profile-picker">
      <label className="sr-only" htmlFor="audio-profile-select">Audio profile</label>
      <Select
        value={selectedProfile ? `${PROFILE_ITEM_PREFIX}${selectedProfile.name}` : ""}
        disabled={isLoading}
        onValueChange={(value) => {
          if (!value.startsWith(PROFILE_ITEM_PREFIX)) return;
          const name = value.slice(PROFILE_ITEM_PREFIX.length);
          const profile = profiles.find((item) => item.name === name);
          if (!profile) return;
          onSelectedProfileNameChange(profile.name);
          onSelect(profile);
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
        <SelectContent align="start" className="max-h-56 min-w-[150px] border-border/70 bg-popover shadow-sm">
          {profiles.map((profile) => (
            <SelectItem
              key={profile.name}
              value={`${PROFILE_ITEM_PREFIX}${profile.name}`}
              data-testid={`option-audio-profile-${profile.name}`}
              className="py-1.5 pl-2 pr-8 text-xs"
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <ProfileHeadphoneIcon profile={profile} />
                <span className="truncate">{profile.name}</span>
              </span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

function ProfileHeadphoneIcon({ profile }: { profile: Pick<AudioProfile, "bitrate"> }) {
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
