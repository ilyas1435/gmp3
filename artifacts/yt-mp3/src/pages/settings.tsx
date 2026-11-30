import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import {
  Archive,
  ArrowLeft,
  Check,
  ChevronRight,
  CircleAlert,
  Cookie,
  Loader2,
  Moon,
  Network,
  RefreshCw,
  RotateCcw,
  Settings2,
  SlidersHorizontal,
  Sun,
  Youtube,
} from "lucide-react";
import { useSettings, useSaveSettings } from "@/hooks/use-conversions";
import { BrandMark } from "@/components/BrandMark";
import { AdvancedSettingsPanel } from "@/components/AdvancedSettingsPanel";
import { ArchiveManager } from "@/components/ArchiveManager";
import { CookiesManager } from "@/components/CookiesManager";
import UpdatePanel from "@/components/UpdatePanel";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

const THEME_KEY = "mp3conv-theme";
const SETTING_KEYS = [
  "youtubeFragmentConcurrency",
  "youtubeHttpConnections",
  "otherFragmentConcurrency",
  "otherHttpConnections",
] as const;
type SettingKey = (typeof SETTING_KEYS)[number];
type Values = Record<SettingKey, string>;
const MAX_NETWORK_SETTING = 16;

const fields: { key: SettingKey; label: string; detail: string; testId: string }[] = [
  {
    key: "youtubeFragmentConcurrency",
    label: "Fragment concurrency",
    detail: "Parallel fragments for YouTube streams",
    testId: "input-youtube-fragment-concurrency",
  },
  {
    key: "youtubeHttpConnections",
    label: "HTTP connections",
    detail: "Connections used by aria2c for HTTP/FTP",
    testId: "input-youtube-http-connections",
  },
  {
    key: "otherFragmentConcurrency",
    label: "Fragment concurrency",
    detail: "Parallel fragments for other sites",
    testId: "input-other-fragment-concurrency",
  },
  {
    key: "otherHttpConnections",
    label: "HTTP connections",
    detail: "Connections used by aria2c for HTTP/FTP",
    testId: "input-other-http-connections",
  },
];

function getInitialDark() {
  try {
    const saved = localStorage.getItem(THEME_KEY);
    if (saved !== null) return saved === "dark";
  } catch {}
  return true;
}

function applyTheme(dark: boolean) {
  document.documentElement.classList.toggle("dark", dark);
  try {
    localStorage.setItem(THEME_KEY, dark ? "dark" : "light");
  } catch {}
}

function errorText(error: unknown) {
  return error instanceof Error ? error.message : "Something went wrong. Please try again.";
}

export default function Settings() {
  const settingsQuery = useSettings();
  const saveMutation = useSaveSettings();
  const cookieSaveMutation = useSaveSettings();
  const initialized = useRef(false);
  const [darkMode, setDarkMode] = useState(getInitialDark);
  const [cookieSaveError, setCookieSaveError] = useState("");
  const [cookieSavedMessage, setCookieSavedMessage] = useState(false);
  const cookiesEnabled = settingsQuery.data?.cookiesEnabled ?? false;
  const [values, setValues] = useState<Values>({
    youtubeFragmentConcurrency: "",
    youtubeHttpConnections: "",
    otherFragmentConcurrency: "",
    otherHttpConnections: "",
  });
  const [savedValues, setSavedValues] = useState<Values | null>(null);
  const [savedMessage, setSavedMessage] = useState(false);

  useEffect(() => {
    applyTheme(darkMode);
  }, [darkMode]);

  useEffect(() => {
    const settings = settingsQuery.data;
    if (!settings || initialized.current) return;
    const next = {
      youtubeFragmentConcurrency: String(settings.youtubeFragmentConcurrency),
      youtubeHttpConnections: String(settings.youtubeHttpConnections),
      otherFragmentConcurrency: String(settings.otherFragmentConcurrency),
      otherHttpConnections: String(settings.otherHttpConnections),
    };
    initialized.current = true;
    setValues(next);
    setSavedValues(next);
  }, [settingsQuery.data]);

  const validity = useMemo(() => Object.fromEntries(
    SETTING_KEYS.map((key) => {
      const value = Number(values[key]);
      return [key, values[key].trim() !== "" && Number.isInteger(value) && value >= 1 && value <= MAX_NETWORK_SETTING];
    }),
  ) as Record<SettingKey, boolean>, [values]);
  const allValid = SETTING_KEYS.every((key) => validity[key]);
  const hasChanges = !!savedValues && SETTING_KEYS.some((key) => values[key] !== savedValues[key]);

  const updateValue = (key: SettingKey, value: string) => {
    setValues((current) => ({ ...current, [key]: value }));
    setSavedMessage(false);
  };

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!allValid || saveMutation.isPending) return;
    saveMutation.mutate(
      {
        data: {
          youtubeFragmentConcurrency: Number(values.youtubeFragmentConcurrency),
          youtubeHttpConnections: Number(values.youtubeHttpConnections),
          otherFragmentConcurrency: Number(values.otherFragmentConcurrency),
          otherHttpConnections: Number(values.otherHttpConnections),
        },
      },
      {
        onSuccess: (settings) => {
          const next = {
            youtubeFragmentConcurrency: String(settings.youtubeFragmentConcurrency),
            youtubeHttpConnections: String(settings.youtubeHttpConnections),
            otherFragmentConcurrency: String(settings.otherFragmentConcurrency),
            otherHttpConnections: String(settings.otherHttpConnections),
          };
          setValues(next);
          setSavedValues(next);
          setSavedMessage(true);
        },
        onError: () => setSavedMessage(false),
      },
    );
  };

  const retrySettings = () => {
    void settingsQuery.refetch();
  };

  const toggleCookiesEnabled = () => {
    if (!settingsQuery.data || cookieSaveMutation.isPending) return;
    setCookieSaveError("");
    setCookieSavedMessage(false);
    cookieSaveMutation.mutate(
      { data: { cookiesEnabled: !cookiesEnabled } },
      {
        onSuccess: () => setCookieSavedMessage(true),
        onError: (error) => setCookieSaveError(errorText(error)),
      },
    );
  };

  return (
    <main className="min-h-[100dvh] bg-background text-foreground">
      <div className="mx-auto max-w-5xl px-3 py-3 sm:px-5 sm:py-5">
        <header className="flex items-center justify-between gap-3 border-b border-border/60 pb-3">
          <Link
            href="/"
            data-testid="link-back-converter"
            className="inline-flex min-w-0 items-center gap-3 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
              <BrandMark className="h-9 w-9 shrink-0" />
            <span className="min-w-0">
              <span className="block text-sm font-bold tracking-tight">MP3Coffee</span>
              <span className="block text-xs text-muted-foreground">Back to converter</span>
            </span>
          </Link>
          <div className="flex items-center gap-2">
            <span
              className="rounded-full border border-border/70 px-2 py-1 font-mono text-[10px] font-semibold text-muted-foreground"
              aria-label={`Version ${__APP_VERSION__}`}
              data-testid="version-badge"
            >
              v{__APP_VERSION__}
            </span>
            <span className="hidden text-[10px] font-bold uppercase tracking-[0.18em] text-muted-foreground sm:block">
              Preferences
            </span>
            <button
              type="button"
              onClick={() => setDarkMode((previous) => !previous)}
              title={darkMode ? "Switch to light mode" : "Switch to dark mode"}
              aria-label={darkMode ? "Switch to light mode" : "Switch to dark mode"}
              data-testid="button-toggle-theme"
              className="rounded-xl border border-border/70 p-2.5 text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </header>

        <Tabs defaultValue="connection" className="mt-3" data-testid="settings-tabs">
          <TabsList aria-label="Settings sections" className="grid h-auto min-h-11 w-full grid-cols-5 gap-1 rounded-xl p-1">
            <TabsTrigger value="connection" data-testid="tab-settings-connection" className="min-w-0 min-h-9 gap-1 px-0.5 text-[10px] sm:gap-1.5 sm:px-1.5 sm:text-sm">
              <Network className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden truncate sm:inline">Connection</span><span className="truncate sm:hidden">Connect</span>
            </TabsTrigger>
            <TabsTrigger value="advanced" data-testid="tab-settings-advanced" className="min-w-0 min-h-9 gap-1 px-0.5 text-[10px] sm:gap-1.5 sm:px-1.5 sm:text-sm">
              <Settings2 className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="truncate">Advanced</span>
            </TabsTrigger>
            <TabsTrigger value="archive" data-testid="tab-settings-archive" className="min-w-0 min-h-9 gap-1 px-0.5 text-[10px] sm:gap-1.5 sm:px-1.5 sm:text-sm">
              <Archive className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden truncate sm:inline">Archive.org</span><span className="truncate sm:hidden">Archive</span>
            </TabsTrigger>
            <TabsTrigger value="cookies" data-testid="tab-settings-cookies" className="min-w-0 min-h-9 gap-1 px-0.5 text-[10px] sm:gap-1.5 sm:px-1.5 sm:text-sm">
              <Cookie className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="truncate">Cookies</span>
            </TabsTrigger>
            <TabsTrigger value="updates" data-testid="tab-settings-updates" className="min-w-0 min-h-9 gap-1 px-0.5 text-[10px] sm:gap-1.5 sm:px-1.5 sm:text-sm">
              <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="truncate">Updates</span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="connection" className="mt-3">
        <section className="grid gap-3 pb-3 pt-4 sm:pt-5 lg:grid-cols-[minmax(0,1fr)_220px] lg:gap-6">
          <div>
            <div className="mb-3 flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.14em] text-primary">
              <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
              <span>Connection settings</span>
            </div>
            <h1 className="max-w-2xl text-xl font-bold leading-tight tracking-tight sm:text-2xl">
              Connection settings
            </h1>
            <p className="mt-1 max-w-xl text-sm leading-5 text-muted-foreground">
              Tune parallel work for YouTube and other sites separately.
            </p>
          </div>
            <aside className="relative hidden min-h-36 overflow-hidden rounded-xl border border-border/70 bg-card p-4 lg:block" aria-label="Connection profile illustration">
            <div className="absolute -right-4 -top-7 h-36 w-36 rounded-full border border-primary/20" />
            <div className="absolute -right-1 top-0 h-28 w-28 rounded-full border border-primary/15" />
            <div className="relative flex h-full flex-col justify-between">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
                <Network className="h-5 w-5" aria-hidden="true" />
              </div>
              <div>
                <p className="font-mono text-2xl font-semibold tracking-tight">01—08</p>
                <p className="mt-1 text-xs text-muted-foreground">Bounded by the server</p>
              </div>
              <div className="flex gap-1.5" aria-hidden="true">
                {[1, 2, 3, 4, 5, 6, 7, 8].map((bar) => (
                  <span
                    key={bar}
                    className={`h-1.5 flex-1 rounded-full ${bar < 6 ? "bg-primary/70" : "bg-muted"}`}
                  />
                ))}
              </div>
            </div>
          </aside>
        </section>

        {settingsQuery.isLoading && (
          <div className="space-y-3" aria-label="Loading connection settings" data-testid="status-settings-loading">
            <div className="h-32 animate-pulse rounded-xl border border-border/60 bg-card" />
            <div className="h-32 animate-pulse rounded-xl border border-border/60 bg-card" />
          </div>
        )}

        {settingsQuery.isError && !settingsQuery.data && (
          <div className="rounded-2xl border border-destructive/30 bg-destructive/5 p-5 sm:p-6" role="alert" data-testid="status-settings-error">
            <div className="flex items-start gap-3">
              <CircleAlert className="mt-0.5 h-5 w-5 shrink-0 text-destructive" aria-hidden="true" />
              <div className="flex-1">
                <h2 className="font-semibold">Settings could not be loaded</h2>
                <p className="mt-1 text-sm text-muted-foreground">{errorText(settingsQuery.error)}</p>
                <button
                  type="button"
                  onClick={retrySettings}
                  data-testid="button-retry-settings"
                  className="mt-4 inline-flex items-center gap-2 rounded-lg border border-border px-3 py-2 text-sm font-semibold hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Try again
                </button>
              </div>
            </div>
          </div>
        )}

        {initialized.current && (
          <form onSubmit={handleSubmit} className="space-y-3" data-testid="form-connection-settings">
            <fieldset className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-sm">
              <legend className="sr-only">YouTube connection controls</legend>
              <div className="flex flex-col gap-2 border-b border-border/60 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:px-4">
                <div className="flex items-center gap-3">
                  <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
                    <Youtube className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div>
                    <h2 className="font-semibold tracking-tight">YouTube</h2>
                    <p className="text-xs text-muted-foreground">Applied to YouTube downloads</p>
                  </div>
                </div>
                <span className="hidden w-fit rounded-full border border-border/70 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-muted-foreground sm:inline-flex">
                  Provider 01
                </span>
              </div>
              <div className="grid gap-x-4 sm:grid-cols-2 sm:px-4">
                {fields.slice(0, 2).map((field, index) => (
                  <NumberField
                    key={field.key}
                    field={field}
                    value={values[field.key]}
                    valid={validity[field.key]}
                    onChange={(value) => updateValue(field.key, value)}
                    divided={index > 0}
                  />
                ))}
              </div>
            </fieldset>

            <fieldset className="overflow-hidden rounded-xl border border-border/70 bg-card shadow-sm">
              <legend className="sr-only">Other sites connection controls</legend>
              <div className="flex flex-col gap-2 border-b border-border/60 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:px-4">
                <div className="flex items-center gap-3">
                  <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-accent text-accent-foreground">
                    <Network className="h-5 w-5" aria-hidden="true" />
                  </span>
                  <div>
                    <h2 className="font-semibold tracking-tight">Other sites</h2>
                    <p className="text-xs text-muted-foreground">A separate profile for every other source</p>
                  </div>
                </div>
                <span className="hidden w-fit rounded-full border border-border/70 px-2.5 py-1 font-mono text-[10px] font-semibold uppercase tracking-wider text-muted-foreground sm:inline-flex">
                  Provider 02
                </span>
              </div>
              <div className="grid gap-x-4 sm:grid-cols-2 sm:px-4">
                {fields.slice(2).map((field, index) => (
                  <NumberField
                    key={field.key}
                    field={field}
                    value={values[field.key]}
                    valid={validity[field.key]}
                    onChange={(value) => updateValue(field.key, value)}
                    divided={index > 0}
                  />
                ))}
              </div>
            </fieldset>

            <div className="flex flex-col gap-2 rounded-xl border border-border/60 bg-muted/40 px-3 py-2.5 sm:flex-row sm:items-start">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-card text-muted-foreground">
                <CircleAlert className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="space-y-1 text-xs leading-5 text-muted-foreground" data-testid="text-connection-guidance">
                <p>Defaults stay at 8. Try 12 if needed; higher values can trigger throttling, especially on YouTube. These affect each download, not how many videos run at once. Maximum: 16.</p>
              </div>
            </div>

            <div className="flex flex-col-reverse items-stretch justify-between gap-2 border-t border-border/60 pt-3 sm:flex-row sm:items-center">
              <Link
                href="/"
                data-testid="link-cancel-settings"
                className="inline-flex items-center justify-center gap-2 rounded-lg px-3 py-2.5 text-sm font-semibold text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:justify-start"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                Back to converter
              </Link>
              <div className="flex flex-col items-stretch gap-3 sm:flex-row sm:items-center">
                <span role="status" aria-live="polite" data-testid="status-settings-saved" className="min-h-5 text-center text-sm text-muted-foreground sm:text-right">
                  {saveMutation.isPending ? "Saving your connection settings…" : savedMessage ? (
                    <span className="inline-flex items-center gap-1.5 text-primary"><Check className="h-4 w-4" aria-hidden="true" /> Saved</span>
                  ) : saveMutation.isError ? (
                    <span className="text-destructive">{errorText(saveMutation.error)}</span>
                  ) : !allValid ? "Enter a whole number from 1 to 16 for each setting." : ""}
                </span>
                <button
                  type="submit"
                  disabled={!allValid || !hasChanges || saveMutation.isPending}
                  data-testid="button-save-connection-settings"
                  className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                >
                  {saveMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}
                  {saveMutation.isPending ? "Saving" : "Save settings"}
                </button>
              </div>
            </div>
          </form>
        )}

          </TabsContent>

          <TabsContent value="advanced" className="mt-3" data-testid="panel-settings-advanced-tab">
            <AdvancedSettingsPanel />
          </TabsContent>

          <TabsContent value="archive" className="mt-3 space-y-3" data-testid="panel-settings-archive">
            <section className="space-y-1">
              <h2 className="text-lg font-bold tracking-tight">Archive.org backup</h2>
              <p className="text-xs leading-4 text-muted-foreground">Manage the credentials used when you back up audio files.</p>
            </section>
            <ArchiveManager />
          </TabsContent>

          <TabsContent value="cookies" className="mt-3 space-y-3" data-testid="panel-settings-cookies">
            <section className="space-y-1">
              <h2 className="text-lg font-bold tracking-tight">YouTube cookies</h2>
              <p className="text-xs leading-4 text-muted-foreground">Choose whether conversions use your saved cookies file.</p>
            </section>
            <section className="rounded-xl border border-border/60 bg-card px-3 py-2.5" aria-label="Cookies usage setting">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <h3 className="text-sm font-semibold">Use cookies for YouTube</h3>
                  <p className="text-[11px] text-muted-foreground">Applies to future YouTube downloads.</p>
                </div>
                {settingsQuery.data && (
                  <button
                    type="button"
                    role="switch"
                    aria-checked={cookiesEnabled}
                    aria-label={`Use a cookies.txt file. ${cookiesEnabled ? "Enabled" : "Disabled"}`}
                    data-testid="switch-cookies-enabled"
                    onClick={toggleCookiesEnabled}
                    disabled={cookieSaveMutation.isPending}
                    className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg px-2 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 ${cookiesEnabled ? "text-primary" : "text-muted-foreground"}`}
                  >
                    <span>{cookieSaveMutation.isPending ? "Saving…" : cookiesEnabled ? "Enabled" : "Disabled"}</span>
                    <span className={`relative inline-flex h-6 w-10 items-center rounded-full transition-colors ${cookiesEnabled ? "bg-primary" : "bg-muted-foreground/30"}`}>
                      <span className={`inline-block h-3.5 w-3.5 rounded-full bg-white shadow transition-transform ${cookiesEnabled ? "translate-x-[1.125rem]" : "translate-x-1"}`} />
                    </span>
                  </button>
                )}
              </div>
              {settingsQuery.isLoading && (
                <p role="status" data-testid="status-cookie-setting-loading" className="mt-2 text-xs text-muted-foreground">Loading cookie settings…</p>
              )}
              {settingsQuery.isError && !settingsQuery.data && (
                <div role="alert" data-testid="status-cookie-setting-error" className="mt-2 flex flex-wrap items-center justify-between gap-2 text-xs text-destructive">
                  <span>{errorText(settingsQuery.error)}</span>
                  <button type="button" onClick={retrySettings} data-testid="button-retry-cookie-setting" className="font-semibold underline">Retry</button>
                </div>
              )}
              {cookieSaveError && <p role="alert" data-testid="status-cookie-setting-save-error" className="mt-2 text-xs text-destructive">{cookieSaveError}</p>}
              {cookieSavedMessage && !cookieSaveMutation.isPending && (
                <p role="status" data-testid="status-cookie-setting-saved" className="mt-2 inline-flex items-center gap-1 text-xs text-primary">
                  <Check className="h-3.5 w-3.5" aria-hidden="true" /> Cookie setting saved
                </p>
              )}
            </section>
            <CookiesManager defaultOpen />
          </TabsContent>

          <TabsContent value="updates" className="mt-3" data-testid="panel-settings-updates">
            <UpdatePanel />
          </TabsContent>

        <footer className="mt-6 flex items-center justify-between border-t border-border/50 pt-4 text-xs text-muted-foreground">
          <span>Connection profile</span>
          <span className="inline-flex items-center gap-1.5">
            Settings are shared with the converter
            <ChevronRight className="h-3.5 w-3.5" aria-hidden="true" />
          </span>
        </footer>
        </Tabs>
      </div>
    </main>
  );
}

function NumberField({
  field,
  value,
  valid,
  onChange,
  divided,
}: {
  field: (typeof fields)[number];
  value: string;
  valid: boolean;
  onChange: (value: string) => void;
  divided: boolean;
}) {
  return (
    <div className={`flex items-center justify-between gap-3 py-2.5 ${divided ? "border-t border-border/50 sm:border-t-0" : ""}`}>
      <div className="min-w-0">
        <label htmlFor={field.key} className="block text-sm font-semibold">{field.label}</label>
        <p id={`${field.key}-detail`} className="mt-0.5 text-xs leading-4 text-muted-foreground">{field.detail}</p>
      </div>
      <div className="flex shrink-0 items-center gap-2">
        <input
          id={field.key}
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_NETWORK_SETTING}
          step={1}
          required
          value={value}
          onChange={(event) => onChange(event.target.value)}
          aria-invalid={!valid}
          aria-describedby={`${field.key}-detail ${field.key}-range`}
          data-testid={field.testId}
          className="h-10 w-[4.25rem] rounded-lg border border-input bg-background px-2 text-center font-mono text-base font-semibold tabular-nums text-foreground outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/20 aria-[invalid=true]:border-destructive"
        />
        <span id={`${field.key}-range`} className="text-[10px] font-mono text-muted-foreground">/ {MAX_NETWORK_SETTING}</span>
      </div>
    </div>
  );
}
