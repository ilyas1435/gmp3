import { useEffect, useRef, useState } from "react";
import type { SettingsUpdate } from "@workspace/api-client-react";
import { Check, Loader2, Save } from "lucide-react";
import { useSaveSettings, useSettings } from "@/hooks/use-conversions";

type NetworkValues = {
  youtubeFragmentConcurrency: number;
  otherHttpConnections: number;
  aria2cEnabled: boolean;
  aria2cSplits: number;
  youtubeProxyEnabled: boolean;
  youtubeProxyUrl: string;
};
type SettingsSnapshot = NonNullable<ReturnType<typeof useSettings>["data"]>;

const MAX = 16;
const DEFAULT_VALUES: NetworkValues = {
  youtubeFragmentConcurrency: 6,
  otherHttpConnections: 8,
  aria2cEnabled: false,
  aria2cSplits: 4,
  youtubeProxyEnabled: false,
  youtubeProxyUrl: "socks5://127.0.0.1:40000",
};

function getValues(settings: SettingsSnapshot): NetworkValues {
  return {
    youtubeFragmentConcurrency: settings.youtubeFragmentConcurrency ?? DEFAULT_VALUES.youtubeFragmentConcurrency,
    otherHttpConnections: settings.otherHttpConnections ?? DEFAULT_VALUES.otherHttpConnections,
    aria2cEnabled: settings.aria2cEnabled ?? DEFAULT_VALUES.aria2cEnabled,
    aria2cSplits: settings.aria2cSplits ?? DEFAULT_VALUES.aria2cSplits,
    youtubeProxyEnabled: settings.youtubeProxyEnabled ?? DEFAULT_VALUES.youtubeProxyEnabled,
    youtubeProxyUrl: settings.youtubeProxyUrl ?? DEFAULT_VALUES.youtubeProxyUrl,
  };
}

function sameValues(left: NetworkValues, right: NetworkValues) {
  return left.youtubeFragmentConcurrency === right.youtubeFragmentConcurrency
    && left.otherHttpConnections === right.otherHttpConnections
    && left.aria2cEnabled === right.aria2cEnabled
    && left.aria2cSplits === right.aria2cSplits
    && left.youtubeProxyEnabled === right.youtubeProxyEnabled
    && left.youtubeProxyUrl === right.youtubeProxyUrl;
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

const inputClass =
  "h-9 w-16 rounded-md border border-input bg-background px-2 text-center font-mono text-xs font-semibold tabular-nums text-foreground outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-50";

const switchClass = (enabled: boolean, pending: boolean) =>
  `inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 ${enabled ? "text-primary" : "text-muted-foreground"}`;

function Switch({ checked, onChange, disabled, testId, label }: {
  checked: boolean;
  onChange: () => void;
  disabled: boolean;
  testId: string;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={`${label}. ${checked ? "Enabled" : "Disabled"}`}
      data-testid={testId}
      onClick={onChange}
      disabled={disabled}
      className={switchClass(checked, disabled)}
    >
      <span>{disabled ? "Saving…" : checked ? "Enabled" : "Disabled"}</span>
      <span className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${checked ? "bg-primary" : "bg-muted-foreground/30"}`}>
        <span className={`inline-block h-3 w-3 rounded-full bg-white shadow transition-transform ${checked ? "translate-x-[1.125rem]" : "translate-x-1"}`} />
      </span>
    </button>
  );
}

export function NetworkSettingsPanel() {
  const settingsQuery = useSettings();
  const saveMutation = useSaveSettings();
  const initialized = useRef(false);
  const [values, setValues] = useState<NetworkValues>(DEFAULT_VALUES);
  const [savedValues, setSavedValues] = useState<NetworkValues | null>(null);
  const [savedMessage, setSavedMessage] = useState(false);
  const [saveError, setSaveError] = useState("");

  useEffect(() => {
    if (!settingsQuery.data || initialized.current) return;
    const next = getValues(settingsQuery.data);
    initialized.current = true;
    setValues(next);
    setSavedValues(next);
  }, [settingsQuery.data]);

  const proxyUrl = values.youtubeProxyUrl.trim();
  const proxyUrlValid = !values.youtubeProxyEnabled || !proxyUrl || /^https?:\/\/|^socks5h?:\/\/|^socks4a?:\/\//i.test(proxyUrl);
  const isValid = Number.isInteger(values.youtubeFragmentConcurrency) && values.youtubeFragmentConcurrency >= 1 && values.youtubeFragmentConcurrency <= MAX
    && Number.isInteger(values.otherHttpConnections) && values.otherHttpConnections >= 1 && values.otherHttpConnections <= MAX
    && Number.isInteger(values.aria2cSplits) && values.aria2cSplits >= 1 && values.aria2cSplits <= MAX
    && proxyUrlValid;
  const hasChanges = !!savedValues && !sameValues(values, savedValues);

  const updateValue = <K extends keyof NetworkValues>(key: K, value: NetworkValues[K]) => {
    setValues((current) => ({ ...current, [key]: value }));
    setSavedMessage(false);
    setSaveError("");
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!settingsQuery.data || !isValid || !hasChanges || saveMutation.isPending) return;
    setSaveError("");
    setSavedMessage(false);
    saveMutation.mutate(
      { data: { ...values, youtubeProxyUrl: values.youtubeProxyUrl.trim() } as unknown as SettingsUpdate },
      {
        onSuccess: (settings) => {
          const next = getValues(settings);
          setValues(next);
          setSavedValues(next);
          setSavedMessage(true);
        },
        onError: (error) => {
          setSaveError(errorText(error));
          setSavedMessage(false);
        },
      },
    );
  };

  return (
    <div className="space-y-3" data-testid="panel-settings-network">
      <section className="space-y-1">
        <h2 className="text-base font-bold tracking-tight">Network</h2>
        <p className="text-[11px] leading-4 text-muted-foreground">Connections per download for YouTube and other sites (not simultaneous tracks).</p>
      </section>

      <form onSubmit={handleSubmit} className="space-y-3" data-testid="form-connection-settings">
        <section className="rounded-lg border border-border/60 bg-card p-3 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold">YouTube fragments</h3>
              <p className="text-[11px] text-muted-foreground">yt-dlp -N for fragmented/HLS streams.</p>
            </div>
            <input
              id="youtubeFragmentConcurrency"
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX}
              step={1}
              value={values.youtubeFragmentConcurrency}
              onChange={(event) => updateValue("youtubeFragmentConcurrency", Number(event.target.value))}
              aria-label="YouTube fragment concurrency"
              aria-invalid={!Number.isInteger(values.youtubeFragmentConcurrency) || values.youtubeFragmentConcurrency < 1 || values.youtubeFragmentConcurrency > MAX}
              data-testid="input-youtube-fragment-concurrency"
              disabled={!settingsQuery.data || saveMutation.isPending}
              className={inputClass}
            />
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-border/50 pt-3">
            <div>
              <h3 className="text-sm font-semibold">Other sites connections</h3>
              <p className="text-[11px] text-muted-foreground">aria2c connections (-x/-s) for Archive.org and direct files.</p>
            </div>
            <input
              id="otherHttpConnections"
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX}
              step={1}
              value={values.otherHttpConnections}
              onChange={(event) => updateValue("otherHttpConnections", Number(event.target.value))}
              aria-label="Other sites HTTP connections"
              aria-invalid={!Number.isInteger(values.otherHttpConnections) || values.otherHttpConnections < 1 || values.otherHttpConnections > MAX}
              data-testid="input-other-http-connections"
              disabled={!settingsQuery.data || saveMutation.isPending}
              className={inputClass}
            />
          </div>
        </section>

        <section className="rounded-lg border border-border/60 bg-card p-3 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold">aria2c for other sites</h3>
              <p className="text-[11px] text-muted-foreground">Used with yt-dlp for non-YouTube sites; YouTube stays native.</p>
            </div>
            <Switch
              checked={values.aria2cEnabled}
              onChange={() => updateValue("aria2cEnabled", !values.aria2cEnabled)}
              disabled={!settingsQuery.data || saveMutation.isPending}
              testId="switch-aria2c-enabled"
              label="aria2c for other sites"
            />
          </div>
          <div className="flex items-center justify-between gap-3 border-t border-border/50 pt-3">
            <div>
              <h3 className="text-sm font-semibold">aria2c splits</h3>
              <p className="text-[11px] text-muted-foreground">Splits per other-site yt-dlp download (1–4 recommended).</p>
            </div>
            <input
              id="aria2cSplits"
              type="number"
              inputMode="numeric"
              min={1}
              max={MAX}
              step={1}
              value={values.aria2cSplits}
              onChange={(event) => updateValue("aria2cSplits", Number(event.target.value))}
              aria-label="aria2c splits"
              aria-invalid={!Number.isInteger(values.aria2cSplits) || values.aria2cSplits < 1 || values.aria2cSplits > MAX}
              data-testid="input-aria2c-splits"
              disabled={!settingsQuery.data || saveMutation.isPending}
              className={inputClass}
            />
          </div>
        </section>

        <section className="rounded-lg border border-border/60 bg-card p-3 space-y-3">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold">Proxy (YouTube / Archive WARP)</h3>
              <p className="text-[11px] text-muted-foreground">Routes YouTube and Archive.org requests through this proxy.</p>
            </div>
            <Switch
              checked={values.youtubeProxyEnabled}
              onChange={() => updateValue("youtubeProxyEnabled", !values.youtubeProxyEnabled)}
              disabled={!settingsQuery.data || saveMutation.isPending}
              testId="switch-youtube-proxy-enabled"
              label="Proxy (YouTube / Archive WARP)"
            />
          </div>
          <div className="border-t border-border/50 pt-3">
            <label className="block text-xs font-semibold" htmlFor="youtubeProxyUrl">Proxy URL</label>
            <input
              id="youtubeProxyUrl"
              type="text"
              value={values.youtubeProxyUrl}
              onChange={(event) => updateValue("youtubeProxyUrl", event.target.value)}
              placeholder="socks5://127.0.0.1:40000"
              data-testid="input-youtube-proxy-url"
              aria-invalid={!proxyUrlValid}
              disabled={!settingsQuery.data || saveMutation.isPending || !values.youtubeProxyEnabled}
              className="mt-1 h-9 w-full rounded-md border border-input bg-background px-2.5 font-mono text-xs text-foreground outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/20 disabled:opacity-50"
            />
            <p className="mt-1 text-[10px] text-muted-foreground">http, https, socks4, or socks5 URL.</p>
          </div>
        </section>

        <div className="flex flex-col gap-2 border-t border-border/60 pt-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-h-5 text-xs" aria-live="polite">
            {saveError && <span role="alert" className="text-destructive" data-testid="status-network-settings-error-save">{saveError}</span>}
            {savedMessage && !saveMutation.isPending && (
              <span role="status" className="inline-flex items-center gap-1 text-primary" data-testid="status-network-settings-saved">
                <Check className="h-3.5 w-3.5" aria-hidden="true" /> Network settings saved
              </span>
            )}
          </div>
          <button
            type="submit"
            disabled={!settingsQuery.data || !hasChanges || !isValid || saveMutation.isPending}
            data-testid="button-save-connection-settings"
            className="inline-flex min-h-9 items-center justify-center gap-2 rounded-lg bg-primary px-3 py-2 text-xs font-semibold text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-45"
          >
            {saveMutation.isPending ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Save className="h-3.5 w-3.5" aria-hidden="true" />}
            {saveMutation.isPending ? "Saving…" : "Save network settings"}
          </button>
        </div>
      </form>
    </div>
  );
}
