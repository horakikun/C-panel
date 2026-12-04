import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, AtSign, Check, Cpu, Fingerprint, Globe, HardDrive, KeyRound, Lock, MemoryStick, Moon, Network, Server, ShieldCheck, Sparkles, Sun, Zap } from "lucide-react";
import { usePanel } from "../store";
import { Badge, Button, Checkbox, Field, IconBtn, Input, Logo, Modal, PasswordInput } from "../components/ui";
import { Sparkline } from "../components/charts";

const SPECS_LIST = [
  { icon: Cpu, label: "Engine", value: "Live Linux /proc & Nginx API" },
  { icon: MemoryStick, label: "Architecture", value: "Zero-bloat Node.js + React" },
  { icon: HardDrive, label: "Web Stack", value: "Nginx vHosts · PHP-FPM · Reverse Proxy" },
  { icon: Network, label: "Deployment", value: "LXD / VPS / Bare-Metal Ready" },
  { icon: ShieldCheck, label: "Security", value: "Token Auth · Let's Encrypt SSL" },
  { icon: Sparkles, label: "AI ready", value: "OpenAI · Anthropic · Gemini · Ollama" },
];

export function Login() {
  const p = usePanel();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [errors, setErrors] = useState<{ u?: string; p?: string; auth?: string }>({});
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [serverHost, setServerHost] = useState("server");
  const [apiOnline, setApiOnline] = useState(false);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((d) => {
        if (d?.ok) {
          setApiOnline(true);
          if (d.hostname) setServerHost(d.hostname);
        }
      })
      .catch(() => setApiOnline(false));
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const errs: typeof errors = {};
    if (!username.trim()) errs.u = "Enter your admin username";
    if (!password) errs.p = "Enter your password";
    setErrors(errs);
    if (Object.keys(errs).length || loading) return;

    setLoading(true);
    try {
      await p.login(username.trim(), password, remember);
      setDone(true);
    } catch (err: any) {
      setErrors({ auth: err?.message || "Invalid username or password" });
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen app-bg relative overflow-hidden">
      <div className="noise" />
      <div className="orb h-[380px] w-[380px] -left-32 -top-24" style={{ background: "var(--ambient-1)" }} />
      <div className="orb h-[320px] w-[320px] -right-20 bottom-0" style={{ background: "var(--ambient-2)", animationDelay: "-12s" }} />

      <div className="absolute top-5 right-5 z-10">
        <IconBtn icon={p.theme === "dark" ? Sun : Moon} label="Toggle theme" className="border border-line-2 bg-field" onClick={() => p.setTheme(p.theme === "dark" ? "light" : "dark")} />
      </div>

      <div className="relative z-[1] mx-auto grid w-full max-w-6xl gap-10 px-6 py-10 lg:grid-cols-[1.05fr_minmax(400px,0.9fr)] items-center min-h-screen">
        <section className="hidden lg:block anim-fade-up">
          <div className="flex items-center gap-3">
            <Logo size={42} />
            <div>
              <p className="font-semibold tracking-tight text-fg text-lg leading-none">Horeki c-Panel</p>
              <p className="text-xs text-fg-3 mt-1">Open-Source Self-Hosted Control Panel</p>
            </div>
            <Badge tone="accent" className="ml-2">Live API</Badge>
          </div>

          <h2 className="mt-10 text-[44px] xl:text-[52px] font-semibold tracking-tight leading-[1.08] text-fg">
            Hosting control,
            <br />
            rebuilt around <span className="text-accent">your own AI.</span>
          </h2>
          <p className="mt-5 text-[15px] leading-relaxed text-fg-2 max-w-xl">
            Sign in to manage live Nginx virtual hosts, SSL certificates, databases, and real-time server telemetry directly on your Linux host.
          </p>

          <div className="mt-8 grid grid-cols-2 gap-3">
            {SPECS_LIST.map((s, i) => (
              <div key={s.label} className="glass rounded-xl p-3.5 flex items-center gap-3 anim-fade-up" style={{ animationDelay: `${120 + i * 60}ms` }}>
                <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-accent/12 text-accent">
                  <s.icon className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                  <p className="text-[11px] uppercase tracking-wider text-fg-3">{s.label}</p>
                  <p className="text-sm font-medium text-fg truncate">{s.value}</p>
                </div>
              </div>
            ))}
          </div>

          <div className="mt-4 glass rounded-2xl p-4 anim-fade-up" style={{ animationDelay: "520ms" }}>
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <span className={`h-2 w-2 rounded-full ${apiOnline ? "bg-ok live-dot" : "bg-warn"}`} />
                <p className="text-sm font-medium text-fg">
                  {apiOnline ? "Backend daemon connected" : "Connecting to backend daemon..."}
                </p>
              </div>
              <p className="text-xs text-fg-3 tabular">Node · {serverHost}</p>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-4">
              {[
                { label: "Daemon", v: apiOnline ? "Online" : "Offline", data: [20, 22, 21, 23, 22, 24], color: "var(--accent)" },
                { label: "Nginx", v: "Active", data: [40, 41, 40, 42, 41, 41], color: "var(--info)" },
                { label: "Telemetry", v: "2s poll", data: [30, 35, 32, 38, 34, 36], color: "var(--ok)" },
              ].map((s) => (
                <div key={s.label} className="min-w-0">
                  <div className="flex items-baseline justify-between">
                    <span className="text-[11px] text-fg-3">{s.label}</span>
                    <span className="text-sm font-semibold tabular text-fg">{s.v}</span>
                  </div>
                  <Sparkline data={s.data} color={s.color} height={34} className="mt-1" />
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="anim-fade-up" style={{ animationDelay: "140ms" }}>
          <div className="glass-2 rounded-3xl p-7 sm:p-9 relative overflow-hidden">
            <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/40 to-transparent" />
            <div className="flex items-center gap-3 mb-7 lg:hidden">
              <Logo size={40} />
              <p className="font-semibold tracking-tight text-fg text-lg">Horeki c-Panel</p>
            </div>

            <h1 className="text-2xl font-semibold tracking-tight text-fg">Sign in</h1>
            <p className="text-sm text-fg-3 mt-1">
              Sign in to <span className="text-fg-2 font-medium">{serverHost}</span> control panel.
            </p>

            {errors.auth && (
              <div className="mt-4 rounded-xl border border-bad/40 bg-bad/10 px-3.5 py-2.5 text-xs text-bad">
                {errors.auth}
              </div>
            )}

            <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
              <Field label="Username" error={errors.u}>
                <Input icon={AtSign} placeholder="admin" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
              </Field>
              <Field
                label="Password"
                error={errors.p}
                right={
                  <button type="button" onClick={() => setResetOpen(true)} className="text-xs text-accent hover:underline">
                    Reset via CLI?
                  </button>
                }
              >
                <PasswordInput value={password} onChange={setPassword} placeholder="••••••••••" autoComplete="current-password" />
              </Field>
              <div className="flex items-center justify-between pt-1">
                <Checkbox checked={remember} onChange={setRemember} label="Keep me signed in" />
                <span className="text-[11px] text-fg-3 inline-flex items-center gap-1">
                  <Lock className="h-3 w-3" /> {apiOnline ? "API Ready" : "Checking API"}
                </span>
              </div>
              <Button type="submit" size="lg" className="w-full" loading={loading}>
                {done ? (
                  <>
                    <Check className="h-4 w-4" /> Signed in
                  </>
                ) : (
                  <>
                    Sign in to panel <ArrowRight className="h-4 w-4" />
                  </>
                )}
              </Button>
            </form>

            <div className="divider-text my-6">first sign-in</div>
            <div className="rounded-xl border border-dashed border-line-2 p-3 text-xs text-fg-2 leading-relaxed">
              <p className="flex items-center gap-1.5 font-medium text-fg"><KeyRound className="h-3.5 w-3.5 text-accent" /> Generated password</p>
              <p className="mt-1">
                A fresh install has no default password. Read it on the server:
              </p>
              <code className="mt-1.5 block rounded-lg bg-field px-2 py-1 font-mono text-[11px] text-fg-2 break-all">
                sudo cat /opt/horeki/data/initial-admin-password
              </code>
              <p className="mt-1.5 text-fg-3">Username <span className="font-mono text-fg-2">admin</span>. You will be asked to set your own password immediately after signing in.</p>
            </div>

            <div className="mt-6 grid grid-cols-3 gap-2 text-[11px] text-fg-3">
              <span className="flex items-center gap-1.5 justify-center">
                <ShieldCheck className="h-3.5 w-3.5 text-ok" /> Token Auth
              </span>
              <span className="flex items-center gap-1.5 justify-center">
                <Fingerprint className="h-3.5 w-3.5 text-accent" /> Self-Hosted
              </span>
              <span className="flex items-center gap-1.5 justify-center">
                <Globe className="h-3.5 w-3.5 text-info" /> Nginx Proxy
              </span>
            </div>
          </div>

          <div className="mt-4 flex items-center justify-center gap-4 text-[11px] text-fg-3">
            <span className="inline-flex items-center gap-1.5">
              <Server className="h-3 w-3" /> Host: {serverHost}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Zap className="h-3 w-3" /> Node.js 22 · Nginx
            </span>
          </div>
        </section>
      </div>

      <Modal
        open={resetOpen}
        onClose={() => setResetOpen(false)}
        title="Reset admin password"
        description="Reset directly on your server via SSH/LXC."
        size="sm"
        icon={Lock}
        footer={<Button onClick={() => setResetOpen(false)}>Close</Button>}
      >
        <div className="rounded-xl border border-line bg-field p-4 text-xs text-fg-2 space-y-2">
          <p>Run this command inside your server terminal to reset state:</p>
          <code className="block rounded bg-black/40 p-2 font-mono text-fg">rm -f /opt/horeki/data/state.json && systemctl restart horeki-api</code>
        </div>
      </Modal>
    </div>
  );
}
/* ───────── Forced password change (fresh install) ─────────
 *
 * The API refuses every other endpoint while the admin is still on the
 * generated first-boot password (403 PASSWORD_CHANGE_REQUIRED), so this screen
 * cannot be skipped — it is the only way into the panel.
 */
export function ChangePasswordGate() {
  const p = usePanel();
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const longEnough = next.length >= 12;
  const matches = next === again;
  const different = next.length > 0 && next !== current;
  const canSubmit = longEnough && matches && different && current.length > 0 && !busy;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      await p.changePassword(current, next);
      p.toast("Password updated", "The generated password no longer works", "ok");
    } catch (err: any) {
      setError(err?.message || "Could not update the password");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen app-bg relative overflow-hidden">
      <div className="noise" />
      <div className="orb h-[360px] w-[360px] -left-28 -top-24" style={{ background: "var(--ambient-1)" }} />
      <div className="relative z-[1] mx-auto flex min-h-screen w-full max-w-md flex-col justify-center px-6 py-10">
        <div className="flex items-center gap-3 anim-fade-up">
          <Logo size={38} />
          <div>
            <p className="font-semibold tracking-tight text-fg leading-none">Horeki c-Panel</p>
            <p className="text-xs text-fg-3 mt-1">Secure the installation</p>
          </div>
        </div>

        <form onSubmit={submit} className="mt-6 glass-card p-6 anim-fade-up" style={{ animationDelay: "60ms" }}>
          <div className="flex items-start gap-3">
            <span className="grid h-9 w-9 shrink-0 place-items-center rounded-lg bg-warn/12 text-warn">
              <KeyRound className="h-4 w-4" />
            </span>
            <div>
              <h1 className="text-base font-semibold text-fg">Set a new admin password</h1>
              <p className="text-xs text-fg-3 mt-1 leading-relaxed">
                You signed in with the password this server generated at install time. Choose your own — the panel stays locked until you do.
              </p>
            </div>
          </div>

          <div className="mt-5 space-y-4">
            <Field label="Generated password (current)">
              <PasswordInput value={current} onChange={setCurrent} placeholder="password from initial-admin-password" autoComplete="current-password" />
            </Field>
            <Field label="New password" hint="At least 12 characters. Stored as a salted scrypt hash in /opt/horeki/data/state.json.">
              <PasswordInput value={next} onChange={setNext} placeholder="new password" autoComplete="new-password" />
            </Field>
            <Field
              label="Repeat new password"
              error={again.length > 0 && !matches ? "The two passwords do not match" : undefined}
            >
              <PasswordInput value={again} onChange={setAgain} placeholder="repeat" autoComplete="new-password" />
            </Field>

            <div className="flex flex-wrap gap-1.5 text-[11px]">
              <Badge tone={longEnough ? "ok" : "neutral"}>12+ characters</Badge>
              <Badge tone={matches ? "ok" : "neutral"}>matches</Badge>
              <Badge tone={different ? "ok" : "neutral"}>different from current</Badge>
            </div>

            {error && (
              <p className="rounded-xl border border-bad/35 bg-bad/8 px-3 py-2 text-[11.5px] text-bad leading-relaxed">{error}</p>
            )}

            <Button type="submit" size="lg" className="w-full" loading={busy} disabled={!canSubmit}>
              Save password & continue <ArrowRight className="h-4 w-4" />
            </Button>
            <button
              type="button"
              onClick={() => p.logout()}
              className="w-full text-center text-xs text-fg-3 hover:text-fg"
            >
              Sign out instead
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
