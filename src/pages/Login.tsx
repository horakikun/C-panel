import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, AtSign, Check, Cpu, Fingerprint, Globe, HardDrive, Lock, MemoryStick, Moon, Network, Server, ShieldCheck, Sparkles, Sun, Zap } from "lucide-react";
import { usePanel } from "../store";
import { Badge, Button, Checkbox, Field, IconBtn, Input, Logo, Modal, PasswordInput } from "../components/ui";

type PanelInfo = { hostname: string; os: string; arch: string; cpu: string; cores: number; ramGb: number; node: string; panel: string; twoFactor: boolean };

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
  const [apiOnline, setApiOnline] = useState(false);
  const [totp, setTotp] = useState("");
  const [panelInfo, setPanelInfo] = useState<PanelInfo | null>(null);

  useEffect(() => {
    fetch("/api/health")
      .then((r) => r.json())
      .then((d) => {
        if (d?.ok) setApiOnline(true);
      })
      .catch(() => setApiOnline(false));
    fetch("/api/panel/info")
      .then((r) => r.json())
      .then((d) => {
        if (d?.ok) setPanelInfo(d as PanelInfo);
      })
      .catch(() => {});
  }, []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const errs: typeof errors = {};
    if (!username.trim()) errs.u = "Enter your admin username";
    if (password.length < 4) errs.p = "Password must be at least 4 characters";
    setErrors(errs);
    if (Object.keys(errs).length || loading) return;

    setLoading(true);
    try {
      await p.login(username.trim(), password, remember, totp.trim() || undefined);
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
              <p className="text-xs text-fg-3 tabular">Self-Hosted Node</p>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-4">
              {[
                { label: "Host", v: panelInfo?.hostname || (apiOnline ? "connected" : "offline") },
                { label: "System", v: panelInfo ? `${panelInfo.os.split(" ")[0]} · ${panelInfo.arch}` : "—" },
                { label: "Resources", v: panelInfo ? `${panelInfo.cores} vCPU · ${panelInfo.ramGb} GB` : "—" },
              ].map((s) => (
                <div key={s.label} className="min-w-0">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-[11px] text-fg-3">{s.label}</span>
                    <span className="text-sm font-semibold tabular text-fg truncate">{s.v}</span>
                  </div>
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
              Sign in to your Horeki control panel.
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
              {panelInfo?.twoFactor && (
                <Field label="Two-factor code" hint="Open your authenticator app for the 6-digit code.">
                  <Input icon={Fingerprint} placeholder="123456" inputMode="numeric" maxLength={6} value={totp} onChange={(e) => setTotp(e.target.value.replace(/\D/g, ""))} autoComplete="one-time-code" />
                </Field>
              )}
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
              <Server className="h-3 w-3" /> Horeki c-Panel
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Zap className="h-3 w-3" /> {panelInfo ? `Node ${panelInfo.node}` : "Node.js"} · Nginx
            </span>
          </div>
        </section>
      </div>

      <Modal
        open={resetOpen}
        onClose={() => setResetOpen(false)}
        title="Reset admin password"
        description="Safely update only the admin password via SSH without deleting panel state."
        size="sm"
        icon={Lock}
        footer={<Button onClick={() => setResetOpen(false)}>Close</Button>}
      >
        <div className="rounded-xl border border-line bg-field p-4 text-xs text-fg-2 space-y-2">
          <p>Run this command on your server to reset the admin password and clear active sessions:</p>
          <code className="block rounded bg-black/40 p-2 font-mono text-fg break-all">
            node /opt/horeki/app/src/server/index.js --reset-password &apos;YourNewStrongPassword&apos; &amp;&amp; systemctl restart horeki-api
          </code>
          <p className="text-[11px] text-fg-3">Domains, databases, mailboxes, and SFTP accounts are preserved.</p>
        </div>
      </Modal>
    </div>
  );
}