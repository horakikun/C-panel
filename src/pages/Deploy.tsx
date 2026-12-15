import { useEffect, useState } from "react";
import { AlertTriangle, ArrowUpCircle, Boxes, Check, Container, FileCode2, GitBranch, GitMerge, Loader2, Rocket, Server, Terminal } from "lucide-react";
import { fmtDateTime } from "../data/mock";
import { cn } from "../utils/cn";
import { Badge, Button, Card, CardHeader, CopyButton, Field, Input, KV, PageHeader, Stat } from "../components/ui";

interface BuildInfo {
  version?: string;
  commit?: string;
  branch?: string;
  built?: string;
  repo?: string;
}

type Check =
  | { status: "idle" }
  | { status: "checking" }
  | { status: "current"; sha: string; msg: string; date: string }
  | { status: "available"; sha: string; msg: string; date: string; installed: string }
  | { status: "unknown"; sha: string; msg: string; date: string }
  | { status: "error"; message: string };

const REPO_KEY = "horeki-repo";

function parseGithub(url: string) {
  const m = url.trim().match(/github\.com[/:]([^/\s]+)\/([^/\s?#]+)/);
  return m ? { owner: m[1], repo: m[2].replace(/\.git$/, "") } : null;
}

function Cmd({ label, cmd, note, className }: { label: string; cmd: string; note?: string; className?: string }) {
  return (
    <div className={cn("rounded-xl border border-line bg-field", className)}>
      <div className="flex items-center justify-between gap-3 px-3 py-2 border-b border-line">
        <p className="text-xs font-medium text-fg-2 flex items-center gap-2 min-w-0">
          <Terminal className="h-3.5 w-3.5 text-accent shrink-0" />
          <span className="truncate">{label}</span>
        </p>
        <CopyButton text={cmd} size="sm" />
      </div>
      <pre className="px-3 py-2.5 text-[12px] font-mono text-fg whitespace-pre-wrap break-all m-0 leading-relaxed">{cmd}</pre>
      {note && <p className="px-3 pb-2.5 text-[11px] text-fg-3 leading-snug">{note}</p>}
    </div>
  );
}

function Step({ n, title, children }: { n: number; title: string; children: React.ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="grid h-7 w-7 shrink-0 place-items-center rounded-full bg-accent text-white text-xs font-semibold">{n}</span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-fg mt-0.5">{title}</p>
        <div className="mt-2">{children}</div>
      </div>
    </li>
  );
}

export function DeployPage() {
  const [info, setInfo] = useState<BuildInfo | null | "loading">("loading");
  const [repo, setRepo] = useState(() => {
    try {
      return localStorage.getItem(REPO_KEY) ?? "";
    } catch {
      return "";
    }
  });
  const [check, setCheck] = useState<Check>({ status: "idle" });

  useEffect(() => {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 4000);
    (async () => {
      try {
        const r = await fetch("version.json", { cache: "no-store", signal: ctrl.signal });
        if (!r.ok) throw new Error(String(r.status));
        if ((r.headers.get("content-type") ?? "").includes("text/html")) throw new Error("html");
        const j = (await r.json()) as BuildInfo;
        setInfo(j);
        if (j.repo) {
          setRepo(j.repo);
          try {
            localStorage.setItem(REPO_KEY, j.repo);
          } catch {
            /* ignore */
          }
        }
      } catch {
        setInfo(null);
      } finally {
        clearTimeout(t);
      }
    })();
    return () => {
      ctrl.abort();
      clearTimeout(t);
    };
  }, []);

  const gh = parseGithub(repo);
  const saveRepo = (v: string) => {
    setRepo(v);
    setCheck({ status: "idle" });
    try {
      localStorage.setItem(REPO_KEY, v);
    } catch {
      /* ignore */
    }
  };

  const checkUpdates = async () => {
    if (!gh) {
      setCheck({ status: "error", message: "Enter the github.com repository URL on the right first." });
      return;
    }
    setCheck({ status: "checking" });
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    try {
      const branch = bi?.branch && bi.branch !== "unknown" ? bi.branch : "main";
      const r = await fetch(`https://api.github.com/repos/${gh.owner}/${gh.repo}/commits/${encodeURIComponent(branch)}`, {
        signal: ctrl.signal,
        headers: { Accept: "application/vnd.github+json" },
      });
      if (r.status === 404) throw new Error("Repository or branch not found — it may be private. Private repos can't be checked from a browser.");
      if (r.status === 403) throw new Error("GitHub API rate limit reached (60 requests per hour per IP). Try again in a few minutes.");
      if (!r.ok) throw new Error(`GitHub answered HTTP ${r.status}.`);
      const j = await r.json();
      const sha = String(j?.sha ?? "");
      const msg = String(j?.commit?.message ?? "").split("\n")[0];
      const date = String(j?.commit?.committer?.date ?? "");
      const installed = (bi?.commit ?? "").toLowerCase();
      if (!installed) setCheck({ status: "unknown", sha, msg, date });
      else if (sha.toLowerCase().startsWith(installed)) setCheck({ status: "current", sha, msg, date });
      else setCheck({ status: "available", sha, msg, date, installed });
    } catch (e) {
      const m = e instanceof Error ? e.message : "";
      setCheck({ status: "error", message: m && !/abort/i.test(m) ? m : "Couldn't reach api.github.com from this browser (timeout or offline)." });
    } finally {
      clearTimeout(t);
    }
  };

  const loading = info === "loading";
  const bi = info && info !== "loading" ? info : null;
  const origin = typeof window !== "undefined" ? window.location.origin : "";
  const gitUrl = gh ? `https://github.com/${gh.owner}/${gh.repo}.git` : "https://github.com/YOUR-USER/horeki-cpanel.git";
  const dirName = gh ? gh.repo : "horeki-cpanel";
  const cloneCmd = `git clone ${gitUrl} && cd ${dirName} && sudo bash deploy/install.sh`;
  const curlCmd = `curl -fsSL https://raw.githubusercontent.com/${gh ? `${gh.owner}/${gh.repo}` : "YOUR-USER/horeki-cpanel"}/main/deploy/install.sh \\\n  | sudo REPO_URL=${gitUrl} bash`;

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Server"
        title="Deploy & updates"
        subtitle="How this panel runs on your server, and how a new build lands — one command, no hand-edits."
        actions={
          <Button variant="outline" icon={check.status === "checking" ? Loader2 : ArrowUpCircle} onClick={checkUpdates} disabled={check.status === "checking"}>
            {check.status === "checking" ? "Checking…" : "Check for updates"}
          </Button>
        }
      />

      <div className="grid gap-4 sm:grid-cols-3">
        <Stat
          label="Installed build"
          value={loading ? "…" : bi ? bi.version ?? bi.commit?.slice(0, 7) ?? "—" : "Local build"}
          sub={loading ? "reading version.json" : bi ? `commit ${String(bi.commit ?? "").slice(0, 7)} · built ${bi.built ? fmtDateTime(bi.built) : "unknown"}` : "build info appears once installed on a server"}
          icon={Rocket}
          tone={bi ? "ok" : "neutral"}
          className="anim-fade-up"
        />
        <Stat label="Branch" value={bi?.branch && bi.branch !== "unknown" ? bi.branch : "—"} sub={bi?.repo ? bi.repo.replace(/^https?:\/\//, "") : "set the repository below"} icon={GitBranch} tone="accent" className="anim-fade-up" style={{ animationDelay: "60ms" }} />
        <Stat label="Panel URL" value={<span className="text-lg">{origin.replace(/^https?:\/\//, "") || "—"}</span>} sub={origin.startsWith("https") ? "HTTPS" : "HTTP — add a domain to enable HTTPS"} icon={Server} tone={origin.startsWith("https") ? "ok" : "warn"} className="anim-fade-up" style={{ animationDelay: "120ms" }} />
      </div>

      {check.status !== "idle" && (
        <Card className={cn("anim-fade-up p-4 flex items-start gap-3", check.status === "available" && "border-accent/50", check.status === "error" && "border-warn/40", check.status === "current" && "border-ok/40")}>
          {check.status === "checking" && <Loader2 className="h-4.5 w-4.5 animate-spin text-accent mt-0.5 shrink-0" />}
          {check.status === "current" && <Check className="h-4.5 w-4.5 text-ok mt-0.5 shrink-0" />}
          {(check.status === "available" || check.status === "unknown") && <ArrowUpCircle className="h-4.5 w-4.5 text-accent mt-0.5 shrink-0" />}
          {check.status === "error" && <AlertTriangle className="h-4.5 w-4.5 text-warn mt-0.5 shrink-0" />}
          <div className="min-w-0 flex-1">
            {check.status === "checking" && <p className="text-sm text-fg-2">Asking GitHub for the latest commit…</p>}
            {check.status === "current" && (
              <p className="text-sm text-fg">
                You're up to date — <span className="font-mono">{check.sha.slice(0, 7)}</span> · {check.msg} <span className="text-fg-3">({fmtDateTime(check.date)})</span>
              </p>
            )}
            {check.status === "available" && (
              <div>
                <p className="text-sm text-fg">
                  Update available — <span className="font-mono">{check.sha.slice(0, 7)}</span> · {check.msg} <span className="text-fg-3">({fmtDateTime(check.date)})</span>
                </p>
                <p className="text-xs text-fg-3 mt-1">
                  Server runs <span className="font-mono">{check.installed.slice(0, 7)}</span>. Run <span className="font-mono text-fg">sudo horeki update</span> on the server (or push with auto-deploy on) and reload this page.
                </p>
              </div>
            )}
            {check.status === "unknown" && (
              <p className="text-sm text-fg">
                Latest on GitHub is <span className="font-mono">{check.sha.slice(0, 7)}</span> · {check.msg}. This is a local build, so there's nothing installed to compare against.
              </p>
            )}
            {check.status === "error" && <p className="text-sm text-warn">{check.message}</p>}
          </div>
        </Card>
      )}

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <CardHeader title="Shipping an update" subtitle="Every change goes through git — the server never gets hand-edited" icon={GitMerge} actions={<Badge tone="accent">recommended</Badge>} />
          <ol className="px-5 pb-5 space-y-5">
            <Step n={1} title="Push the new code from your machine">
              <Cmd label="laptop" cmd={'git add . && git commit -m "update" && git push'} />
            </Step>
            <Step n={2} title="Pull and rebuild on the server">
              <Cmd label="server · SSH" cmd="sudo horeki update" note="git pull → npm build into dist.new → atomic swap → nginx reload. The previous build is kept as dist.prev." />
            </Step>
            <Step n={3} title="Something looks wrong? Go back in one second">
              <Cmd label="server" cmd="sudo horeki rollback" />
            </Step>
          </ol>
        </Card>

        <Card className="anim-fade-up" style={{ animationDelay: "60ms" }}>
          <CardHeader title="This build" subtitle="From dist/version.json, written at build time" icon={Boxes} />
          <div className="px-5 pb-5">
            {loading ? (
              <div className="space-y-2">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="h-4 rounded shimmer" />
                ))}
              </div>
            ) : bi ? (
              <div className="rounded-xl border border-line bg-field px-4 py-1">
                <KV k="Version" v={bi.version ?? "—"} mono />
                <KV k="Commit" v={String(bi.commit ?? "").slice(0, 12)} mono />
                <KV k="Branch" v={bi.branch ?? "—"} />
                <KV k="Built" v={bi.built ? fmtDateTime(bi.built) : "—"} />
                <KV k="Repository" v={bi.repo ? bi.repo.replace(/^https?:\/\//, "") : "—"} />
                <KV k="Server helper" v="horeki status | update | rollback | logs | uninstall" mono />
              </div>
            ) : (
              <div className="rounded-xl border border-dashed border-line-2 p-4 text-center">
                <Terminal className="h-5 w-5 text-accent mx-auto" />
                <p className="text-sm font-medium text-fg mt-2">Running from your machine</p>
                <p className="text-xs text-fg-3 mt-1 leading-relaxed">Build info is only written when the panel is installed on a server (or built by GitHub Actions). The commands below still work.</p>
              </div>
            )}
            <div className="mt-4 rounded-xl border border-line bg-field p-3">
              <p className="text-xs font-medium text-fg mb-2">Files on the server</p>
              <ul className="text-[11px] font-mono text-fg-3 space-y-1">
                <li>/opt/horeki/app — code (git checkout)</li>
                <li>/opt/horeki/app/dist — what nginx serves</li>
                <li>/etc/nginx/sites-available/horeki.conf</li>
                <li>/etc/horeki.conf — read by the horeki command</li>
              </ul>
            </div>
          </div>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 anim-fade-up">
          <CardHeader title="Install on a new Ubuntu server" subtitle="Fresh 22.04 / 24.04 — nginx, Node.js, build and site in one go" icon={Server} />
          <div className="px-5 pb-5 space-y-3">
            <Field label="Repository" hint="Saved in this browser. Installer and update commands below use it.">
              <Input value={repo} onChange={(e) => saveRepo(e.target.value)} placeholder="https://github.com/YOUR-USER/horeki-cpanel" className="font-mono text-xs" />
            </Field>
            <Cmd label="1 · clone + install" cmd={cloneCmd} note="Installs nginx + Node 22, builds, writes the nginx site. Prints the URL at the end. Safe to re-run." />
            <Cmd label="2 · with a domain (HTTPS via Let's Encrypt)" cmd="sudo bash deploy/install.sh --domain panel.example.com" note="Create the DNS A record first. Certificate, HTTP→HTTPS redirect and auto-renew are configured for you." />
            <Cmd label="without cloning (one line)" cmd={curlCmd} />
            <Cmd label="port 80 busy? use another" cmd="sudo bash deploy/install.sh --port 8080" />
          </div>
        </Card>

        <div className="space-y-4">
          <Card className="anim-fade-up" style={{ animationDelay: "60ms" }}>
            <CardHeader title="Auto-deploy" subtitle="GitHub Actions builds on every push" icon={GitMerge} actions={<Badge tone="neutral">.github/workflows/deploy.yml</Badge>} />
            <div className="px-5 pb-5 space-y-3 text-xs text-fg-2">
              <p>Set a repository variable <span className="font-mono text-fg">DEPLOY_METHOD</span> under Settings → Secrets and variables → Actions:</p>
              <ul className="space-y-1.5">
                <li className="flex items-start gap-2"><Check className="h-3.5 w-3.5 text-ok mt-0.5 shrink-0" /><span><span className="font-mono text-fg">pages</span> — free hosting at <span className="font-mono">user.github.io/repo</span>, nothing else to set.</span></li>
                <li className="flex items-start gap-2"><Check className="h-3.5 w-3.5 text-ok mt-0.5 shrink-0" /><span><span className="font-mono text-fg">ssh</span> — rsyncs <span className="font-mono">dist/</span> to your server. Needs secret <span className="font-mono text-fg">SSH_PRIVATE_KEY</span> and variables <span className="font-mono text-fg">DEPLOY_USER</span>, <span className="font-mono text-fg">DEPLOY_HOST</span>, <span className="font-mono text-fg">DEPLOY_PATH</span>.</span></li>
              </ul>
              <p className="text-[11px] text-fg-3">Without the variable only the build runs — nothing is deployed.</p>
            </div>
          </Card>

          <Card className="anim-fade-up" style={{ animationDelay: "120ms" }}>
            <CardHeader title="Docker" subtitle="When aaPanel or 1Panel already owns nginx" icon={Container} />
            <div className="px-5 pb-5 space-y-2">
              <Cmd label="own port, no conflicts" cmd={`git clone ${gitUrl} && cd ${dirName} && docker compose up -d --build`} note="Serves on :8080. Update: git pull && docker compose up -d --build" />
            </div>
          </Card>
        </div>
      </div>

      <Card className="anim-fade-up">
        <CardHeader title="Where things live in the code" subtitle="One request from you = one file to change" icon={FileCode2} />
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px]">
            <tbody>
              {[
                ["Login page, branding, username/password form", "src/pages/Login.tsx"],
                ["Colours, glass effect, radius, dark/light theme", "src/index.css (design tokens at the top)"],
                ["Sidebar, topbar, ⌘K search, new page entries", "src/pages/Shell.tsx"],
                ["Domain add wizard, DNS editor, domain drawer", "src/pages/Domains.tsx"],
                ["SSL wizard, TLS policy, certificate details", "src/pages/SSL.tsx"],
                ["Database wizard, users, query console", "src/pages/Databases.tsx"],
                ["AI providers, attach flow, chat UI", "src/pages/AI.tsx · src/components/ai.tsx"],
                ["What the AI answers", "src/components/ai.tsx → buildReply()"],
                ["Formatting helpers, DNS template, AI provider catalog", "src/data/mock.ts"],
                ["All panel actions — where a real backend plugs in", "src/store.tsx"],
                ["Buttons, modals, tables, toggles", "src/components/ui.tsx"],
                ["Installer, update command", "deploy/install.sh · deploy/horeki"],
              ].map(([what, where]) => (
                <tr key={where} className="border-b border-line last:border-0">
                  <td className="px-5 py-2.5 text-sm text-fg-2 w-1/2">{what}</td>
                  <td className="px-5 py-2.5 text-xs font-mono text-fg">{where}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
