import { Component, useEffect, useMemo, useState, type ReactNode } from "react";
import { PanelProvider, usePanel } from "./store";
import { Login } from "./pages/Login";
import { Shell } from "./pages/Shell";
import { Overview } from "./pages/Overview";
import { Domains } from "./pages/Domains";
import { SSL } from "./pages/SSL";
import { Databases } from "./pages/Databases";
import { AIPage } from "./pages/AI";
import { Files } from "./pages/Files";
import { ProjectsPage } from "./pages/Projects";
import { AnalyticsPage } from "./pages/Analytics";
import { SecurityPage } from "./pages/Security";
import { CustomizePage } from "./pages/Customize";
import { BackupsPage, CronPage, EmailPage, SettingsPage, SoftwarePage } from "./pages/Extras";
import { LogsPage } from "./pages/Monitoring";
import { CloudflarePage } from "./pages/Cloudflare";
import { TerminalPage } from "./pages/Terminal";
import { AppsPage } from "./pages/Apps";
import { DockerPage } from "./pages/Docker";
import { AIChatDrawer } from "./components/ai";
import { Button, Logo, ToneIcon } from "./components/ui";

function reportCrash(source: string, message: string, stack?: string) {
  try {
    fetch("/api/diagnostics/report", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source, message, stack: stack || "", page: window.location.pathname }),
      keepalive: true,
    }).catch(() => {});
  } catch { /* ignore */ }
}

class ErrorBoundary extends Component<{ children: ReactNode; full?: boolean }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  componentDidCatch(error: Error) {
    reportCrash("frontend:ErrorBoundary", error.message, error.stack);
  }
  render() {
    if (this.state.error) {
      return (
        <div className={`${this.props.full ? "min-h-screen" : "py-20"} app-bg flex items-center justify-center p-6`}>
          <div className="glass-2 rounded-2xl p-8 max-w-md w-full text-center">
            <Logo size={40} className="mx-auto" />
            <h1 className="mt-4 text-lg font-semibold text-fg">Something went wrong</h1>
            <p className="text-sm text-fg-3 mt-2 break-words">{this.state.error.message}</p>
            <p className="text-xs text-fg-3 mt-1">Crash report automatically logged to Security & Diagnostics.</p>
            <Button
              className="mt-5"
              onClick={() => {
                this.setState({ error: null });
                try {
                  window.location.reload();
                } catch {
                  /* ignore */
                }
              }}
            >
              Reload panel
            </Button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function Toasts() {
  const { toasts, dismissToast } = usePanel();
  return (
    <div className="fixed bottom-4 right-4 z-[100] flex flex-col gap-2 w-[340px] max-w-[calc(100vw-2rem)]">
      {toasts.map((t) => (
        <div key={t.id} className="glass-2 rounded-xl px-4 py-3 flex items-start gap-3 anim-toast">
          <ToneIcon tone={t.tone} className="mt-0.5" />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-fg">{t.title}</p>
            {t.desc && <p className="text-xs text-fg-3 mt-0.5 leading-snug">{t.desc}</p>}
          </div>
          <button onClick={() => dismissToast(t.id)} className="text-fg-3 hover:text-fg text-lg leading-none" aria-label="Dismiss">
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

function ResourceLimitAlert() {
  const p = usePanel();
  const [dismissed, setDismissed] = useState<Set<string>>(() => {
    const s = new Set<string>();
    for (const k of ["disk", "ram", "cpu"]) {
      if (sessionStorage.getItem(`horeki:resource-alert:${k}`)) s.add(k);
    }
    return s;
  });

  useEffect(() => {
    if (!p.loggedIn || p.user.role !== "subuser") return;
    const over: string[] = [];
    if ((p.liveStats?.disk?.percent ?? 0) >= 90) over.push("disk");
    if ((p.liveStats?.memory?.percent ?? 0) >= 90) over.push("ram");
    const cpuPct = p.liveStats?.cpu?.usagePercent;
    if (cpuPct !== null && cpuPct !== undefined && cpuPct >= 90) over.push("cpu");
    setDismissed((prev) => {
      const next = new Set(prev);
      for (const k of ["disk", "ram", "cpu"]) {
        if (!over.includes(k)) next.delete(k);
      }
      return next;
    });
  }, [p.liveStats, p.user.role]);

  const overNow = useMemo(() => {
    if (!p.loggedIn || p.user.role !== "subuser") return [];
    const res: Array<{ key: string; label: string; value: number }> = [];
    const diskPct = p.liveStats?.disk?.percent;
    if (typeof diskPct === "number" && diskPct >= 90) {
      res.push({ key: "disk", label: "Disk", value: diskPct });
    }
    const memPct = p.liveStats?.memory?.percent;
    if (typeof memPct === "number" && memPct >= 90) {
      res.push({ key: "ram", label: "RAM", value: memPct });
    }
    const cpuPct = p.liveStats?.cpu?.usagePercent;
    if (typeof cpuPct === "number" && cpuPct >= 90) {
      res.push({ key: "cpu", label: "CPU", value: cpuPct });
    }
    return res.filter((r) => !dismissed.has(r.key));
  }, [p.liveStats, p.user, dismissed]);

  if (overNow.length === 0) return null;

  const handleDismiss = () => {
    setDismissed((prev) => {
      const next = new Set(prev);
      for (const r of overNow) next.add(r.key);
      return next;
    });
    for (const r of overNow) {
      try { sessionStorage.setItem(`horeki:resource-alert:${r.key}`, "1"); } catch { /* ignore */ }
    }
  };

  return (
    <div className="fixed inset-0 z-[200] flex items-center justify-center bg-black/50 p-4">
      <div className="glass-2 rounded-2xl p-6 max-w-md w-full text-center">
        <h2 className="text-lg font-semibold text-fg">Resource Limit Alert</h2>
        <p className="text-sm text-fg-3 mt-2">
          ⚠️ Your {overNow.map((r) => r.label.toLowerCase()).join("/")} usage has reached{" "}
          {Math.max(...overNow.map((r) => r.value))}% of your allotted quota. Please clean up files or upgrade your plan.
        </p>
        <Button onClick={handleDismiss}>Dismiss</Button>
      </div>
    </div>
  );
}

function Root() {
  const p = usePanel();
  useEffect(() => {
    const onErr = (e: ErrorEvent) => reportCrash("frontend:window.onerror", e.message, e.error?.stack);
    const onRej = (e: PromiseRejectionEvent) => reportCrash("frontend:unhandledrejection", String(e.reason));
    window.addEventListener("error", onErr);
    window.addEventListener("unhandledrejection", onRej);
    return () => {
      window.removeEventListener("error", onErr);
      window.removeEventListener("unhandledrejection", onRej);
    };
  }, []);

  if (!p.loggedIn) return <Login />;
  const isSubuser = p.user.role === "subuser";
  const blockedSubuser =
    isSubuser &&
    Array.isArray(p.user.allowedModules) &&
    p.page !== "overview" &&
    !p.user.allowedModules.includes(p.page);

  let page: ReactNode;
  if (blockedSubuser) {
    page = (
      <div className="glass rounded-2xl p-8 max-w-lg mx-auto text-center space-y-3">
        <h1 className="text-lg font-semibold text-fg">Module Not Enabled</h1>
        <p className="text-sm text-fg-3">
          This section is not enabled for tenant <span className="font-mono text-fg">{p.user.username}</span>.
        </p>
        <Button onClick={() => p.navigate("overview")}>Back to Overview</Button>
      </div>
    );
  } else {
    switch (p.page) {
      case "domains":
        page = <Domains />;
        break;
      case "projects":
        page = <ProjectsPage />;
        break;
      case "analytics":
        page = <AnalyticsPage />;
        break;
      case "databases":
        page = <Databases />;
        break;
      case "files":
        page = <Files />;
        break;
      case "ai":
        page = <AIPage />;
        break;
      case "email":
        page = <EmailPage />;
        break;
      case "ssl":
        page = <SSL />;
        break;
      case "backups":
        page = <BackupsPage />;
        break;
      case "security":
        page = <SecurityPage />;
        break;
      case "docker":
        page = <DockerPage />;
        break;
      case "software":
        page = <SoftwarePage />;
        break;
      case "cron":
        page = <CronPage />;
        break;
      case "logs":
        page = <LogsPage />;
        break;
      case "terminal":
        page = <TerminalPage />;
        break;
      case "cloudflare":
        page = <CloudflarePage />;
        break;
      case "customize":
        page = <CustomizePage />;
        break;
      case "settings":
        page = <SettingsPage />;
        break;
      case "apps":
        page = <AppsPage />;
        break;
      default:
        page = <Overview />;
    }
  }
  return (
    <>
      <Shell>
        <ErrorBoundary key={p.page}>{page}</ErrorBoundary>
      </Shell>
      <ResourceLimitAlert />
    </>
  );
}

export default function App() {
  return (
    <ErrorBoundary full>
      <PanelProvider>
        <Root />
        <Toasts />
        <AIChatDrawer />
      </PanelProvider>
    </ErrorBoundary>
  );
}
