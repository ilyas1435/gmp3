import { lazy, Suspense, useEffect, useState } from "react";
import { Switch, Route, Router as WouterRouter } from "wouter";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import Home from "@/pages/home";
import NotFound from "@/pages/not-found";
import { Lock, Loader2 } from "lucide-react";

const Settings = lazy(() => import("@/pages/settings"));

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
      refetchOnReconnect: false,
      staleTime: 5_000,
    },
  },
});

function Router() {
  return (
    <Switch>
      <Route path="/" component={Home} />
      <Route path="/settings" component={Settings} />
      <Route component={NotFound} />
    </Switch>
  );
}

type SecurityStatus = { enabled: boolean; passwordSet: boolean; authenticated: boolean };

function LoginGate({ onAuthed }: { onAuthed: () => void }) {
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await fetch("/api/security/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Login failed");
      onAuthed();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-[100dvh] bg-background text-foreground flex items-center justify-center px-4">
      <div className="w-full max-w-sm rounded-2xl border border-border/60 bg-card p-5 shadow-sm">
        <div className="flex items-center gap-3 mb-4">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-primary/10 text-primary">
            <Lock className="h-5 w-5" aria-hidden="true" />
          </div>
          <div>
            <h1 className="text-base font-bold tracking-tight">MP3Coffee</h1>
            <p className="text-xs text-muted-foreground">Enter password to continue</p>
          </div>
        </div>
        <form onSubmit={submit} className="space-y-3">
          <label className="block">
            <span className="block text-xs font-semibold mb-1">Password</span>
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              autoFocus
              className="w-full rounded-xl border border-border/80 bg-background px-3 py-2.5 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
              placeholder="Password"
            />
          </label>
          {error && <p role="alert" className="text-xs text-destructive">{error}</p>}
          <button
            type="submit"
            disabled={loading || !password}
            className="w-full inline-flex min-h-10 items-center justify-center gap-2 rounded-xl bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
          >
            {loading ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : null}
            Unlock
          </button>
        </form>
      </div>
    </div>
  );
}

function AuthGate({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<SecurityStatus | null>(null);
  const [error, setError] = useState("");

  const check = async () => {
    try {
      const res = await fetch("/api/security/status");
      if (!res.ok) throw new Error("status check failed");
      const data = (await res.json()) as SecurityStatus;
      setStatus(data);
      setError("");
    } catch {
      // If status endpoint is unreachable, don't block the app (keeps old behavior on network blips).
      setStatus({ enabled: false, passwordSet: false, authenticated: true });
      setError("");
    }
  };

  useEffect(() => { void check(); }, []);

  // Also react to 401 AUTH_REQUIRED from API calls
  useEffect(() => {
    const onAuthRequired = () => { void check(); };
    window.addEventListener("gmp3:auth-required", onAuthRequired);
    return () => window.removeEventListener("gmp3:auth-required", onAuthRequired);
  }, []);

  if (!status) {
    return (
      <div className="min-h-[100dvh] bg-background text-foreground flex items-center justify-center">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-hidden="true" />
      </div>
    );
  }

  if (status.enabled && !status.authenticated) {
    return <LoginGate onAuthed={() => { void check(); queryClient.clear(); }} />;
  }

  return <>{children}</>;
}

// Global fetch wrapper to detect auth-required responses
const originalFetch = window.fetch.bind(window);
window.fetch = async (...args) => {
  const res = await originalFetch(...args);
  if (res.status === 401) {
    try {
      const clone = res.clone();
      const data = await clone.json();
      if (data?.code === "AUTH_REQUIRED") {
        window.dispatchEvent(new Event("gmp3:auth-required"));
      }
    } catch {}
  }
  return res;
};

function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <WouterRouter base={import.meta.env.BASE_URL?.replace(/\/$/, "") || ""}>
          <AuthGate>
            <Suspense fallback={<div className="p-4 text-sm text-muted-foreground">Loading…</div>}>
              <Router />
            </Suspense>
          </AuthGate>
        </WouterRouter>
        <Toaster />
      </TooltipProvider>
    </QueryClientProvider>
  );
}

export default App;
