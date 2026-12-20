import { lazy, Suspense, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import {
  Activity,
  Archive,
  ArrowLeft,
  Check,
  CircleAlert,
  Cookie,
  Cpu,
  HardDrive,
  Loader2,
  Lock,
  ListChecks,
  LogOut,
  Moon,
  Network,
  RefreshCw,
  RotateCcw,
  Settings2,
  Shield,
  SlidersHorizontal,
  Sun,
  Youtube,
} from "lucide-react";
import { useSettings, useSaveSettings } from "@/hooks/use-conversions";
import { BrandMark } from "@/components/BrandMark";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { getConnectionSaveStatus, getSettingsLoadStatus, SETTINGS_TABS, type SettingsTab } from "@/lib/settings-ui-state";

const UpdatePanel = lazy(() => import("@/components/UpdatePanel"));
const ArchiveManager = lazy(() =>
  import("@/components/ArchiveManager").then((module) => ({ default: module.ArchiveManager })));
const ArchiveAccountLinkSettings = lazy(() =>
  import("@/components/ArchiveAccountLinkSettings").then((module) => ({ default: module.ArchiveAccountLinkSettings })));
const CookiesManager = lazy(() =>
  import("@/components/CookiesManager").then((module) => ({ default: module.CookiesManager })));
const AdvancedSettingsPanel = lazy(() =>
  import("@/components/AdvancedSettingsPanel").then((module) => ({ default: module.AdvancedSettingsPanel })));
const PerformanceSettingsPanel = lazy(() =>
  import("@/components/PerformanceSettingsPanel").then((module) => ({ default: module.PerformanceSettingsPanel })));
const SettingsSummaryPanel = lazy(() =>
  import("@/components/SettingsSummaryPanel").then((module) => ({ default: module.SettingsSummaryPanel })));
const MonitoringPanel = lazy(() =>
  import("@/components/MonitoringPanel").then((module) => ({ default: module.default })));

function PanelLoading() {
  return (
    <div role="status" className="flex items-center gap-2 px-2 py-3 text-xs text-muted-foreground">
      <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
      Loading…
    </div>
  );
}

const SETTINGS_TAB_ICONS = {
  summary: ListChecks,
  connection: Network,
  advanced: Settings2,
  performance: Cpu,
  archive: Archive,
  cookies: Cookie,
  security: Shield,
  updates: RefreshCw,
  monitoring: Activity,
} satisfies Record<SettingsTab, typeof Network>;

const THEME_KEY = "mp3conv-theme";
const SETTING_KEYS = [
  "youtubeFragmentConcurrency",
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
    detail: "Parallel fragments (-N) for fragmented/HLS/live YouTube streams; normal audio is one file",
    testId: "input-youtube-fragment-concurrency",
  },
  {
    key: "otherFragmentConcurrency",
    label: "Fragment concurrency",
    detail: "Parallel fragments (-N) for fragmented/HLS streams on other sites",
    testId: "input-other-fragment-concurrency",
  },
  {
    key: "otherHttpConnections",
    label: "HTTP connections (aria2c)",
    detail: "aria2c -x/-s splits for Archive.org and direct downloads (not YouTube)",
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
  const shellModeSaveMutation = useSaveSettings();
  const initialized = useRef(false);
  const [darkMode, setDarkMode] = useState(getInitialDark);
  const [cookieSaveError, setCookieSaveError] = useState("");
  const [cookieSavedMessage, setCookieSavedMessage] = useState(false);
  const [shellModeError, setShellModeError] = useState("");
  const [shellModeSavedMessage, setShellModeSavedMessage] = useState(false);
  const cookiesEnabled = settingsQuery.data?.cookiesEnabled ?? false;
  const googleShellMode = settingsQuery.data?.googleShellMode ?? false;
  const [values, setValues] = useState<Values>({
    youtubeFragmentConcurrency: "",
    otherFragmentConcurrency: "",
    otherHttpConnections: "",
  });
  const [savedValues, setSavedValues] = useState<Values | null>(null);
  const [savedMessage, setSavedMessage] = useState(false);

  // Security (site password)
  const [securityStatus, setSecurityStatus] = useState<{enabled:boolean; passwordSet:boolean; authenticated:boolean} | null>(null);
  const [securityLoading, setSecurityLoading] = useState(false);
  const [securityError, setSecurityError] = useState("");
  const [securityMessage, setSecurityMessage] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");

  const loadSecurityStatus = async () => {
    setSecurityLoading(true);
    setSecurityError("");
    try {
      const res = await fetch("/api/security/status");
      if (!res.ok) throw new Error("Failed to load security status");
      setSecurityStatus(await res.json());
    } catch (e) {
      setSecurityError(e instanceof Error ? e.message : "Failed to load security status");
    } finally {
      setSecurityLoading(false);
    }
  };

  useEffect(() => { void loadSecurityStatus(); }, []);

  useEffect(() => {
    applyTheme(darkMode);
  }, [darkMode]);

  useEffect(() => {
    const settings = settingsQuery.data;
    if (!settings || initialized.current) return;
    const next = {
      youtubeFragmentConcurrency: String(settings.youtubeFragmentConcurrency),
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
  const loadStatus = getSettingsLoadStatus({
    isLoading: settingsQuery.isLoading,
    isError: settingsQuery.isError,
    hasData: !!settingsQuery.data,
  });
  const saveStatus = getConnectionSaveStatus({
    isSaving: saveMutation.isPending,
    hasError: saveMutation.isError,
    errorMessage: saveMutation.error ? errorText(saveMutation.error) : "",
    isSaved: savedMessage,
    isValid: allValid,
  });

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
          otherFragmentConcurrency: Number(values.otherFragmentConcurrency),
          otherHttpConnections: Number(values.otherHttpConnections),
        },
      },
      {
        onSuccess: (settings) => {
          const next = {
            youtubeFragmentConcurrency: String(settings.youtubeFragmentConcurrency),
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

  const toggleGoogleShellMode = () => {
    if (!settingsQuery.data || shellModeSaveMutation.isPending) return;
    setShellModeError("");
    setShellModeSavedMessage(false);
    shellModeSaveMutation.mutate(
      { data: { googleShellMode: !googleShellMode } },
      {
        onSuccess: () => setShellModeSavedMessage(true),
        onError: (error) => setShellModeError(errorText(error)),
      },
    );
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

  const handleSetPassword = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSecurityError("");
    setSecurityMessage("");
    if (newPassword.length < 4) { setSecurityError("Password must be at least 4 characters."); return; }
    if (newPassword !== confirmPassword) { setSecurityError("Passwords do not match."); return; }
    setSecurityLoading(true);
    try {
      const res = await fetch("/api/security/password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: newPassword, currentPassword: currentPassword || undefined, enable: true }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to save password");
      setSecurityStatus(data);
      setNewPassword("");
      setConfirmPassword("");
      setCurrentPassword("");
      setSecurityMessage("Password protection enabled.");
    } catch (e) {
      setSecurityError(e instanceof Error ? e.message : "Failed to save password");
    } finally {
      setSecurityLoading(false);
    }
  };

  const handleDisableSecurity = async () => {
    setSecurityError("");
    setSecurityMessage("");
    setSecurityLoading(true);
    try {
      const res = await fetch("/api/security/disable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: currentPassword || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to disable password protection");
      setSecurityStatus(data);
      setCurrentPassword("");
      setSecurityMessage("Password protection disabled.");
    } catch (e) {
      setSecurityError(e instanceof Error ? e.message : "Failed to disable password protection");
    } finally {
      setSecurityLoading(false);
    }
  };

  const handleEnableSecurity = async () => {
    setSecurityError("");
    setSecurityMessage("");
    setSecurityLoading(true);
    try {
      const res = await fetch("/api/security/enable", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password: currentPassword || undefined }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to enable password protection");
      setSecurityStatus(data);
      setCurrentPassword("");
      setSecurityMessage("Password protection enabled.");
    } catch (e) {
      setSecurityError(e instanceof Error ? e.message : "Failed to enable password protection");
    } finally {
      setSecurityLoading(false);
    }
  };

  const handleSecurityLogout = async () => {
    setSecurityError("");
    setSecurityMessage("");
    setSecurityLoading(true);
    try {
      const res = await fetch("/api/security/logout", { method: "POST" });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Failed to log out");
      setSecurityStatus(data);
      setSecurityMessage("Logged out.");
    } catch (e) {
      setSecurityError(e instanceof Error ? e.message : "Failed to log out");
    } finally {
      setSecurityLoading(false);
    }
  };

  return (
    <main className="min-h-[100dvh] bg-background text-foreground">
      <div className="mx-auto max-w-3xl px-2.5 py-2.5 sm:px-4 sm:py-4">
        <header className="flex items-center justify-between gap-2 border-b border-border/60 pb-2.5">
          <Link
            href="/"
            data-testid="link-back-converter"
            className="inline-flex min-w-0 items-center gap-2 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
          >
              <BrandMark className="h-8 w-8 shrink-0" />
            <span className="min-w-0">
              <span className="block text-[13px] font-bold tracking-tight">MP3Coffee</span>
              <span className="block text-[11px] text-muted-foreground">Back to converter</span>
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
              className="rounded-lg border border-border/70 p-2 text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
          </div>
        </header>

        <Tabs defaultValue="connection" className="mt-1.5 text-xs" data-testid="settings-tabs">
          <TabsList aria-label="Settings sections" className="grid h-auto min-h-10 w-full grid-cols-4 sm:grid-cols-7 gap-0.5 rounded-lg p-0.5">
            {SETTINGS_TABS.map((tab) => {
              const Icon = SETTINGS_TAB_ICONS[tab.value];
              return (
                <TabsTrigger
                  key={tab.value}
                  value={tab.value}
                  aria-label={tab.label}
                  title={tab.label}
                  data-testid={tab.testId}
                className="min-h-8 min-w-0 gap-0.5 px-0.5 text-[10px] sm:gap-1 sm:px-1 sm:text-xs"
                >
                <Icon className="h-3 w-3 shrink-0" aria-hidden="true" />
                  <span className="hidden truncate sm:inline">{tab.label}</span>
                  <span className="truncate sm:hidden">{tab.mobileLabel}</span>
                </TabsTrigger>
              );
            })}
          </TabsList>

          <TabsContent value="connection" className="mt-1.5 space-y-1.5">
            <section className="border-b border-border/50 pb-2 pt-0.5">
              <div className="mb-0.5 flex items-center gap-1.5 text-[9px] font-semibold uppercase tracking-[0.12em] text-primary">
                <SlidersHorizontal className="h-3 w-3" aria-hidden="true" />
                <span>Connection</span>
              </div>
              <h1 className="text-base font-bold leading-tight tracking-tight sm:text-lg">Connection settings</h1>
              <p className="mt-0.5 text-[11px] leading-4 text-muted-foreground">Tune parallel downloads for YouTube and other sites separately.</p>
            </section>

        <section
          className="rounded-lg border border-border/60 bg-card px-2.5 py-2"
          aria-label="Google Shell Mode setting"
          data-testid="section-google-shell-mode"
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex min-w-0 items-start gap-2">
              <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                <HardDrive className="h-4 w-4" aria-hidden="true" />
              </span>
              <div className="min-w-0">
                <h2 className="text-sm font-semibold tracking-tight">Google Shell Mode</h2>
                <p className="text-[11px] leading-4 text-muted-foreground">
                  Store new downloads in ephemeral /tmp storage. Completed files can be moved to persistent storage.
                </p>
              </div>
            </div>
            {settingsQuery.data && (
              <button
                type="button"
                role="switch"
                aria-checked={googleShellMode}
                aria-label={`Google Shell Mode. ${googleShellMode ? "Enabled" : "Disabled"}`}
                data-testid="switch-google-shell-mode"
                onClick={toggleGoogleShellMode}
                disabled={shellModeSaveMutation.isPending}
                className={`inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 ${
                  googleShellMode ? "text-primary" : "text-muted-foreground"
                }`}
              >
                <span>{shellModeSaveMutation.isPending ? "Saving…" : googleShellMode ? "Enabled" : "Disabled"}</span>
                <span className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${googleShellMode ? "bg-primary" : "bg-muted-foreground/30"}`}>
                  <span className={`inline-block h-3 w-3 rounded-full bg-white shadow transition-transform ${googleShellMode ? "translate-x-[1.125rem]" : "translate-x-1"}`} />
                </span>
              </button>
            )}
          </div>
          {shellModeError && (
            <p role="alert" data-testid="status-google-shell-mode-error" className="mt-1.5 text-xs text-destructive">{shellModeError}</p>
          )}
          {shellModeSavedMessage && !shellModeSaveMutation.isPending && (
            <p role="status" data-testid="status-google-shell-mode-saved" className="mt-1.5 inline-flex items-center gap-1 text-xs text-primary">
              <Check className="h-3.5 w-3.5" aria-hidden="true" /> Google Shell Mode saved
            </p>
          )}
        </section>

        {loadStatus === "loading" && (
          <div className="space-y-2" aria-label="Loading connection settings" data-testid="status-settings-loading">
            <div className="h-24 animate-pulse rounded-lg border border-border/60 bg-card" />
            <div className="h-24 animate-pulse rounded-lg border border-border/60 bg-card" />
          </div>
        )}

        {loadStatus === "error" && (
          <div className="min-w-0 rounded-xl border border-destructive/30 bg-destructive/5 p-3" role="alert" data-testid="status-settings-error">
            <div className="flex min-w-0 items-start gap-2">
              <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
              <div className="min-w-0 flex-1">
                <h2 className="text-sm font-semibold">Settings could not be loaded</h2>
                <p className="mt-1 break-words text-xs text-muted-foreground [overflow-wrap:anywhere]">{errorText(settingsQuery.error)}</p>
                <button
                  type="button"
                  onClick={retrySettings}
                  data-testid="button-retry-settings"
                  className="mt-2 inline-flex min-h-8 items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs font-semibold hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                  Try again
                </button>
              </div>
            </div>
          </div>
        )}

        {initialized.current && (
            <form onSubmit={handleSubmit} className="space-y-2" data-testid="form-connection-settings">
            <fieldset className="overflow-hidden rounded-lg border border-border/70 bg-card shadow-sm">
              <legend className="sr-only">YouTube connection controls</legend>
              <div className="flex flex-col gap-1 border-b border-border/60 px-2 py-1.5 sm:flex-row sm:items-center sm:justify-between sm:px-2.5">
                <div className="flex items-center gap-2">
                  <span className="flex h-7 w-7 items-center justify-center rounded-md bg-primary/10 text-primary">
                    <Youtube className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div>
                    <h2 className="text-sm font-semibold tracking-tight">YouTube</h2>
                    <p className="text-[11px] text-muted-foreground">Applied to YouTube downloads</p>
                  </div>
                </div>
                <span className="hidden w-fit rounded-full border border-border/70 px-2 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wider text-muted-foreground sm:inline-flex">
                  Provider 01
                </span>
              </div>
              <div className="grid gap-x-3 sm:grid-cols-2 sm:px-3">
                {fields.slice(0, 1).map((field, index) => (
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

            <fieldset className="overflow-hidden rounded-lg border border-border/70 bg-card shadow-sm">
              <legend className="sr-only">Other sites connection controls</legend>
              <div className="flex flex-col gap-1 border-b border-border/60 px-2 py-1.5 sm:flex-row sm:items-center sm:justify-between sm:px-2.5">
                <div className="flex items-center gap-2">
                  <span className="flex h-7 w-7 items-center justify-center rounded-md bg-accent text-accent-foreground">
                    <Network className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div>
                    <h2 className="text-sm font-semibold tracking-tight">Other sites</h2>
                    <p className="text-[11px] text-muted-foreground">A separate profile for every other source</p>
                  </div>
                </div>
                <span className="hidden w-fit rounded-full border border-border/70 px-2 py-0.5 font-mono text-[9px] font-semibold uppercase tracking-wider text-muted-foreground sm:inline-flex">
                  Provider 02
                </span>
              </div>
              <div className="grid gap-x-3 sm:grid-cols-2 sm:px-3">
                {fields.slice(1).map((field, index) => (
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

            <div className="flex flex-col gap-1 rounded-lg border border-border/60 bg-muted/40 px-2 py-1.5 sm:flex-row sm:items-start">
              <span className="mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-card text-muted-foreground">
                <CircleAlert className="h-3.5 w-3.5" aria-hidden="true" />
              </span>
              <div className="space-y-0.5 text-[11px] leading-4 text-muted-foreground" data-testid="text-connection-guidance">
                <p>Defaults: YouTube 6 and other sites 8 fragments per download. Try 12 if needed; higher values can trigger throttling, especially on YouTube. These affect each download, not how many videos run at once. Maximum: 16. Archive.org/direct downloads also use the Other-site HTTP setting for aria2c splits.</p>
              </div>
            </div>

            <div className="flex flex-col-reverse items-stretch justify-between gap-1.5 border-t border-border/60 pt-2 sm:flex-row sm:items-center">
              <Link
                href="/"
                data-testid="link-cancel-settings"
                className="inline-flex min-h-8 items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-semibold text-muted-foreground transition-colors hover:bg-muted/70 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary sm:justify-start"
              >
                <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                Back to converter
              </Link>
              <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center">
                <span role="status" aria-live="polite" data-testid="status-settings-saved" className={`min-h-4 min-w-0 break-words text-center text-xs [overflow-wrap:anywhere] sm:text-right ${saveStatus.state === "error" ? "text-destructive" : "text-muted-foreground"}`}>
                  {saveStatus.state === "saved" ? (
                    <span className="inline-flex items-center gap-1.5 text-primary"><Check className="h-4 w-4" aria-hidden="true" /> {saveStatus.message}</span>
                  ) : saveStatus.message}
                </span>
                <button
                  type="submit"
                  disabled={!allValid || !hasChanges || saveMutation.isPending}
                  data-testid="button-save-connection-settings"
                    className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-45 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-offset-2"
                >
                  {saveMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Check className="h-4 w-4" aria-hidden="true" />}
                  {saveStatus.state === "saving" ? "Saving" : "Save settings"}
                </button>
              </div>
            </div>
          </form>
        )}

          </TabsContent>

          <TabsContent
            forceMount
            value="summary"
            className="hidden data-[state=active]:block mt-3"
            data-testid="panel-settings-summary-tab"
          >
            <Suspense fallback={<PanelLoading />}>
              <SettingsSummaryPanel />
            </Suspense>
          </TabsContent>

          <TabsContent
            forceMount
            value="advanced"
            className="hidden data-[state=active]:block mt-3"
            data-testid="panel-settings-advanced-tab"
          >
            <Suspense fallback={<PanelLoading />}>
              <AdvancedSettingsPanel />
            </Suspense>
          </TabsContent>

          <TabsContent
            forceMount
            value="performance"
            className="hidden data-[state=active]:block mt-3"
            data-testid="panel-settings-performance-tab"
          >
            <Suspense fallback={<PanelLoading />}>
              <PerformanceSettingsPanel />
            </Suspense>
          </TabsContent>

          <TabsContent forceMount value="archive" className="hidden data-[state=active]:block mt-2 space-y-2" data-testid="panel-settings-archive">
            <section className="space-y-1">
              <h2 className="text-base font-bold tracking-tight">Archive.org backup</h2>
              <p className="text-[11px] leading-4 text-muted-foreground">Manage the credentials used when you back up audio files.</p>
            </section>
            <Suspense fallback={<PanelLoading />}>
              <ArchiveAccountLinkSettings />
              <ArchiveManager defaultOpen />
            </Suspense>
          </TabsContent>

          <TabsContent forceMount value="cookies" className="hidden data-[state=active]:block mt-2 space-y-2" data-testid="panel-settings-cookies">
            <section className="space-y-1">
              <h2 className="text-base font-bold tracking-tight">YouTube cookies</h2>
              <p className="text-[11px] leading-4 text-muted-foreground">Choose whether conversions use your saved cookies file.</p>
            </section>

            <section className="rounded-lg border border-border/60 bg-card px-2.5 py-2" aria-label="Cookies usage setting">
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
                    className={`inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded-md px-1.5 text-[11px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary disabled:opacity-50 ${
                      cookiesEnabled ? "text-primary" : "text-muted-foreground"
                    }`}
                  >
                    <span>{cookieSaveMutation.isPending ? "Saving…" : cookiesEnabled ? "Enabled" : "Disabled"}</span>
                    <span className={`relative inline-flex h-5 w-9 items-center rounded-full transition-colors ${cookiesEnabled ? "bg-primary" : "bg-muted-foreground/30"}`}>
                      <span className={`inline-block h-3 w-3 rounded-full bg-white shadow transition-transform ${cookiesEnabled ? "translate-x-[1.125rem]" : "translate-x-1"}`} />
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
            <Suspense fallback={<PanelLoading />}>
              <CookiesManager initiallyOpen />
            </Suspense>
          </TabsContent>

          <TabsContent forceMount value="security" className="hidden data-[state=active]:block mt-2 space-y-2" data-testid="panel-settings-security">
            <section className="space-y-1">
              <h2 className="text-base font-bold tracking-tight">Security</h2>
              <p className="text-[11px] leading-4 text-muted-foreground">
                Protect this website with a password. When enabled, anyone opening the public URL must enter the password.
              </p>
            </section>

            <section className="rounded-lg border border-border/60 bg-card px-2.5 py-2.5 space-y-3" aria-label="Website password protection">
              <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2">
                  <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary">
                    <Lock className="h-4 w-4" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold tracking-tight">Password protection</h3>
                    <p className="text-[11px] leading-4 text-muted-foreground">
                      {securityStatus?.enabled ? "Enabled. A password is required to access the site." : "Disabled. Anyone with the URL can access the site."}
                    </p>
                  </div>
                </div>
                <span className={`inline-flex shrink-0 items-center rounded-full px-2 py-1 text-[10px] font-semibold ${securityStatus?.enabled ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"}`}>
                  {securityStatus?.enabled ? "Enabled" : "Disabled"}
                </span>
              </div>

              {securityError && <p role="alert" className="text-xs text-destructive">{securityError}</p>}
              {securityMessage && <p role="status" className="text-xs text-primary inline-flex items-center gap-1"><Check className="h-3.5 w-3.5" aria-hidden="true" />{securityMessage}</p>}

              <form onSubmit={handleSetPassword} className="space-y-2">
                {securityStatus?.enabled && (
                  <label className="block">
                    <span className="block text-xs font-semibold mb-1">Current password (required to change/disable)</span>
                    <input
                      type="password"
                      value={currentPassword}
                      onChange={(e) => setCurrentPassword(e.target.value)}
                      autoComplete="current-password"
                      className="w-full rounded-md border border-border/70 bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                      placeholder="Current password"
                    />
                  </label>
                )}
                <label className="block">
                  <span className="block text-xs font-semibold mb-1">{securityStatus?.passwordSet ? "New password" : "Password"}</span>
                  <input
                    type="password"
                    value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    autoComplete="new-password"
                    className="w-full rounded-md border border-border/70 bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    placeholder="Choose a password (min 4 chars)"
                    minLength={4}
                  />
                </label>
                <label className="block">
                  <span className="block text-xs font-semibold mb-1">Confirm password</span>
                  <input
                    type="password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    autoComplete="new-password"
                    className="w-full rounded-md border border-border/70 bg-background px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                    placeholder="Confirm password"
                    minLength={4}
                  />
                </label>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={securityLoading || !newPassword}
                    className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground shadow-sm transition-colors hover:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-45"
                  >
                    {securityLoading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Shield className="h-4 w-4" aria-hidden="true" />}
                    {securityStatus?.passwordSet ? "Change password & enable" : "Set password & enable"}
                  </button>

                  {securityStatus?.enabled ? (
                    <button
                      type="button"
                      onClick={handleDisableSecurity}
                      disabled={securityLoading}
                      className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-border px-4 py-2 text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-45"
                    >
                      Disable protection
                    </button>
                  ) : securityStatus?.passwordSet ? (
                    <button
                      type="button"
                      onClick={handleEnableSecurity}
                      disabled={securityLoading}
                      className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-border px-4 py-2 text-xs font-semibold text-foreground hover:bg-muted disabled:opacity-45"
                    >
                      Enable protection
                    </button>
                  ) : null}

                  {securityStatus?.authenticated && securityStatus?.enabled && (
                    <button
                      type="button"
                      onClick={handleSecurityLogout}
                      disabled={securityLoading}
                      className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-lg border border-border px-4 py-2 text-xs font-semibold text-muted-foreground hover:bg-muted disabled:opacity-45"
                    >
                      <LogOut className="h-4 w-4" aria-hidden="true" />
                      Log out
                    </button>
                  )}
                </div>
              </form>

              <p className="text-[11px] leading-4 text-muted-foreground">
                Note: the password is stored as a secure hash on this server. If you forget it, disable protection by clearing <code className="font-mono">accessPasswordEnabled/accessPasswordHash</code> from the app state file on the server.
              </p>
            </section>
          </TabsContent>

          <TabsContent
            forceMount
            value="updates"
            className="hidden data-[state=active]:block mt-2"
            data-testid="panel-settings-updates"
          >
            <Suspense fallback={<PanelLoading />}>
              <UpdatePanel />
            </Suspense>
          </TabsContent>

          <TabsContent
            forceMount
            value="monitoring"
            className="hidden data-[state=active]:block mt-2 space-y-2"
            data-testid="panel-settings-monitoring"
          >
            <section className="space-y-1">
              <h2 className="text-base font-bold tracking-tight">System Monitoring</h2>
              <p className="text-[11px] leading-4 text-muted-foreground">
                Observe live downloads, processes, and system resources in real time.
              </p>
            </section>
            <Suspense fallback={<PanelLoading />}>
              <MonitoringPanel />
            </Suspense>
          </TabsContent>
        </Tabs>

        <footer className="mt-3 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 border-t border-border/50 pt-2 text-[10px] text-muted-foreground">
          <span>Settings</span>
          <span>Saved settings are shared with the converter.</span>
        </footer>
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
    <div className={`flex items-center justify-between gap-2 py-1 ${divided ? "border-t border-border/50 sm:border-t-0" : ""}`}>
      <div className="min-w-0">
        <label htmlFor={field.key} className="block text-xs font-semibold">{field.label}</label>
        <p id={`${field.key}-detail`} className="mt-0.5 text-[10px] leading-3.5 text-muted-foreground">{field.detail}</p>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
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
          className="h-7 w-12 rounded-md border border-input bg-background px-1 text-center font-mono text-xs font-semibold tabular-nums text-foreground outline-none transition-colors focus:border-primary focus:ring-2 focus:ring-primary/20 aria-[invalid=true]:border-destructive"
        />
        <span id={`${field.key}-range`} className="text-[10px] font-mono text-muted-foreground">/ {MAX_NETWORK_SETTING}</span>
      </div>
    </div>
  );
}
