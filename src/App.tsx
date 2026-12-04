import { Component, type ReactNode } from "react";
import { PanelProvider, usePanel } from "./store";
import { ChangePasswordGate, Login } from "./pages/Login";
import { Shell } from "./pages/Shell";
import { Overview } from "./pages/Overview";
import { Domains } from "./pages/Domains";
import { SSL } from "./pages/SSL";
import { CloudflarePage } from "./pages/Cloudflare";
import { Databases } from "./pages/Databases";
import { AIPage } from "./pages/AI";
import { Files } from "./pages/Files";
import { DeployPage } from "./pages/Deploy";
import { BackupsPage, CommunityInstallerPage, CronPage, EmailPage, LogsPage, SettingsPage, SoftwarePage } from "./pages/Extras";
import { AIChatDrawer } from "./components/ai";
import { WebTerminal } from "./components/WebTerminal";
import { Button, Logo, ToneIcon } from "./components/ui";

class ErrorBoundary extends Component<{ children: ReactNode; full?: boolean }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) {
    return { error };
  }
  render() {
    if (this.state.error) {
      return (
        <div className={`${this.props.full ? "min-h-screen" : "py-20"} app-bg flex items-center justify-center p-6`}>
          <div className="glass-2 rounded-2xl p-8 max-w-md w-full text-center">
            <Logo size={40} className="mx-auto" />
            <h1 className="mt-4 text-lg font-semibold text-fg">Something went wrong</h1>
            <p className="text-sm text-fg-3 mt-2 break-words">{this.state.error.message}</p>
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

function Root() {
  const p = usePanel();
  if (!p.loggedIn) return <Login />;
  // Fresh install: the seed password must be replaced before anything else.
  if (p.mustChangePassword) return <ChangePasswordGate />;
  let page: ReactNode;
  switch (p.page) {
    case "domains":
      page = <Domains />;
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
    case "software":
      page = <SoftwarePage />;
      break;
    case "cron":
      page = <CronPage />;
      break;
    case "logs":
      page = (
        <div className="space-y-6">
          <WebTerminal />
          <LogsPage />
        </div>
      );
      break;
    case "settings":
      page = <SettingsPage />;
      break;
    case "deploy":
      page = <DeployPage />;
      break;
    case "cloudflare":
      page = <CloudflarePage />;
      break;
    case "community":
      page = <CommunityInstallerPage />;
      break;
    default:
      page = <Overview />;
  }
  return (
    <Shell>
      <ErrorBoundary key={p.page}>{page}</ErrorBoundary>
    </Shell>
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