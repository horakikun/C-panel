import { useEffect, useState, type FormEvent } from "react";
import { ArrowRight, AtSign, Check, Cpu, Fingerprint, Globe, HardDrive, Lock, MemoryStick, Moon, Network, Server, ShieldCheck, Sparkles, Sun, Zap } from "lucide-react";
import { usePanel } from "../store";
import { SPECS } from "../data/mock";
import { Badge, Button, Checkbox, Field, IconBtn, Input, Logo, Modal, PasswordInput } from "../components/ui";
import { Sparkline } from "../components/charts";

const SPECS_LIST = [
  { icon: Cpu, label: "Processor", value: "AMD EPYC 7B13 · 8 vCPU / 16 threads" },
  { icon: MemoryStick, label: "Memory", value: "32 GB DDR4 ECC · 4 GB swap" },
  { icon: HardDrive, label: "Storage", value: "2 × 1 TB NVMe · RAID 1 · 7k MB/s" },
  { icon: Network, label: "Network", value: "10 Gbps uplink · 5 TB / month" },
  { icon: ShieldCheck, label: "Security", value: "Let's Encrypt SSL · auto-renew · Fail2ban" },
  { icon: Sparkles, label: "AI ready", value: "OpenAI · Anthropic · Gemini · Ollama" },
];

const push = (a: number[], v: number) => [...a.slice(1), Math.round(v * 10) / 10];
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function Login() {
  const p = usePanel();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [errors, setErrors] = useState<{ u?: string; p?: string }>({});
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetUser, setResetUser] = useState("");
  const [resetSent, setResetSent] = useState(false);

  const [stats, setStats] = useState(() => ({
    cpu: Array.from({ length: 28 }, (_, i) => 30 + Math.sin(i / 3) * 8 + Math.random() * 6),
    mem: Array.from({ length: 28 }, (_, i) => 50 + Math.sin(i / 5) * 3 + Math.random() * 2),
    net: Array.from({ length: 28 }, (_, i) => 60 + Math.sin(i / 4) * 25 + Math.random() * 12),
  }));
  useEffect(() => {
    const id = setInterval(() => {
      setStats((s) => ({
        cpu: push(s.cpu, clamp((s.cpu[s.cpu.length - 1] ?? 30) + (Math.random() - 0.5) * 9, 12, 80)),
        mem: push(s.mem, clamp((s.mem[s.mem.length - 1] ?? 50) + (Math.random() - 0.5) * 2, 40, 70)),
        net: push(s.net, clamp((s.net[s.net.length - 1] ?? 60) + (Math.random() - 0.5) * 24, 15, 130)),
      }));
    }, 1600);
    return () => clearInterval(id);
  }, []);

  const submit = (e: FormEvent) => {
    e.preventDefault();
    const errs: typeof errors = {};
    if (!username.trim()) errs.u = "Enter your hosting username";
    if (password.length < 4) errs.p = "Password must be at least 4 characters";
    setErrors(errs);
    if (Object.keys(errs).length || loading) return;
    setLoading(true);
    setTimeout(() => {
      setLoading(false);
      setDone(true);
      setTimeout(() => p.login(username.trim(), remember), 650);
    }, 1100);
  };

  const last = (a: number[]) => a[a.length - 1] ?? 0;

  return (
    <div className="min-h-screen app-bg relative overflow-hidden">
      <div className="noise" />
      <div className="orb h-[380px] w-[380px] -left-32 -top-24" style={{ background: "var(--ambient-1)" }} />
      <div className="orb h-[320px] w-[320px] -right-20 bottom-0" style={{ background: "var(--ambient-2)", animationDelay: "-12s" }} />

      <div className="absolute top-5 right-5 z-10">
        <IconBtn icon={p.theme === "dark" ? Sun : Moon} label="Toggle theme" className="border border-line-2 bg-field" onClick={() => p.setTheme(p.theme === "dark" ? "light" : "dark")} />
      </div>

      <div className="relative z-[1] mx-auto grid w-full max-w-6xl gap-10 px-6 py-10 lg:grid-cols-[1.05fr_minmax(400px,0.9fr)] items-center min-h-screen">
        {/* ── Brand / specs ── */}
        <section className="hidden lg:block anim-fade-up">
          <div className="flex items-center gap-3">
            <Logo size={42} />
            <div>
              <p className="font-semibold tracking-tight text-fg text-lg leading-none">Horeki c-Panel</p>
              <p className="text-xs text-fg-3 mt-1">v{SPECS.panel} · Premium hosting control</p>
            </div>
            <Badge tone="accent" className="ml-2">Glass UI</Badge>
          </div>

          <h2 className="mt-10 text-[44px] xl:text-[52px] font-semibold tracking-tight leading-[1.08] text-fg">
            Hosting control,
            <br />
            rebuilt around <span className="text-accent">your own AI.</span>
          </h2>
          <p className="mt-5 text-[15px] leading-relaxed text-fg-2 max-w-xl">
            Sign in, attach an assistant from OpenAI, Anthropic, Gemini or a local Ollama, then manage domains, SSL and databases with an AI that sees the same server you do.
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
                <span className="h-2 w-2 rounded-full bg-ok live-dot" />
                <p className="text-sm font-medium text-fg">All systems operational</p>
              </div>
              <p className="text-xs text-fg-3 tabular">Uptime {SPECS.uptimeDays}d 6h · {SPECS.hostname}</p>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-4">
              {[
                { label: "CPU load", v: `${Math.round(last(stats.cpu))}%`, data: stats.cpu, color: "var(--accent)" },
                { label: "Memory", v: `${Math.round(last(stats.mem))}%`, data: stats.mem, color: "var(--info)" },
                { label: "Network", v: `${Math.round(last(stats.net))} Mb/s`, data: stats.net, color: "var(--ok)" },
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

        {/* ── Login card ── */}
        <section className="anim-fade-up" style={{ animationDelay: "140ms" }}>
          <div className="glass-2 rounded-3xl p-7 sm:p-9 relative overflow-hidden">
            <div className="absolute inset-x-0 top-0 h-px bg-gradient-to-r from-transparent via-white/40 to-transparent" />
            <div className="flex items-center gap-3 mb-7 lg:hidden">
              <Logo size={40} />
              <p className="font-semibold tracking-tight text-fg text-lg">Horeki c-Panel</p>
            </div>

            <h1 className="text-2xl font-semibold tracking-tight text-fg">Sign in</h1>
            <p className="text-sm text-fg-3 mt-1">
              Use your hosting <span className="text-fg-2 font-medium">username</span> — not an email address.
            </p>

            <form onSubmit={submit} className="mt-6 space-y-4" noValidate>
              <Field label="Username" error={errors.u}>
                <Input icon={AtSign} placeholder="e.g. admin" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus />
              </Field>
              <Field
                label="Password"
                error={errors.p}
                right={
                  <button type="button" onClick={() => setResetOpen(true)} className="text-xs text-accent hover:underline">
                    Forgot password?
                  </button>
                }
              >
                <PasswordInput value={password} onChange={setPassword} placeholder="••••••••••" autoComplete="current-password" />
              </Field>
              <div className="flex items-center justify-between pt-1">
                <Checkbox checked={remember} onChange={setRemember} label="Keep me signed in" />
                <span className="text-[11px] text-fg-3 inline-flex items-center gap-1">
                  <Lock className="h-3 w-3" /> IP 45.13.209.18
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

            <div className="divider-text my-6">prototype access</div>
            <button
              type="button"
              onClick={() => {
                setUsername("admin");
                setPassword("horeki2026");
                setErrors({});
              }}
              className="w-full rounded-xl border border-dashed border-line-2 p-3 text-xs text-fg-2 hover:border-accent/60 hover:text-fg transition"
            >
              Tap to fill <span className="font-mono text-fg">admin</span> · <span className="font-mono text-fg">horeki2026</span> — or any username & password
            </button>

            <div className="mt-6 grid grid-cols-3 gap-2 text-[11px] text-fg-3">
              <span className="flex items-center gap-1.5 justify-center">
                <ShieldCheck className="h-3.5 w-3.5 text-ok" /> IP-guarded login
              </span>
              <span className="flex items-center gap-1.5 justify-center">
                <Fingerprint className="h-3.5 w-3.5 text-accent" /> 2FA ready
              </span>
              <span className="flex items-center gap-1.5 justify-center">
                <Globe className="h-3.5 w-3.5 text-info" /> TLS 1.3 session
              </span>
            </div>
          </div>

          <div className="mt-4 flex items-center justify-center gap-4 text-[11px] text-fg-3">
            <span className="inline-flex items-center gap-1.5">
              <Server className="h-3 w-3" /> {SPECS.location}
            </span>
            <span className="inline-flex items-center gap-1.5">
              <Zap className="h-3 w-3" /> {SPECS.web} · {SPECS.php}
            </span>
          </div>
        </section>
      </div>

      <Modal
        open={resetOpen}
        onClose={() => {
          setResetOpen(false);
          setResetSent(false);
        }}
        title="Reset password"
        description="We'll send a reset link to the recovery email on file."
        size="sm"
        icon={Lock}
        footer={
          resetSent ? (
            <Button onClick={() => { setResetOpen(false); setResetSent(false); }}>Done</Button>
          ) : (
            <>
              <Button variant="ghost" onClick={() => setResetOpen(false)}>Cancel</Button>
              <Button
                onClick={() => {
                  if (!resetUser.trim()) return;
                  setResetSent(true);
                }}
                disabled={!resetUser.trim()}
              >
                Send reset link
              </Button>
            </>
          )
        }
      >
        {resetSent ? (
          <div className="rounded-xl border border-ok/30 bg-ok/8 p-4 text-sm text-fg flex items-start gap-3">
            <Check className="h-4 w-4 text-ok mt-0.5" />
            <div>
              Reset link sent for <span className="font-medium">{resetUser}</span>. Check the recovery mailbox — it expires in 30 minutes.
            </div>
          </div>
        ) : (
          <Field label="Username" hint="A link will be emailed to the address configured in Settings → Profile.">
            <Input icon={AtSign} value={resetUser} onChange={(e) => setResetUser(e.target.value)} placeholder="admin" />
          </Field>
        )}
      </Modal>
    </div>
  );
}
