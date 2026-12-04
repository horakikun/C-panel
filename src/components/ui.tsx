import { useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type ElementType, type HTMLAttributes, type InputHTMLAttributes, type ReactNode } from "react";
import { AlertTriangle, Check, CheckCircle2, ChevronDown, Circle, Copy, Eye, EyeOff, Info, Loader2, X, XCircle } from "lucide-react";
import { cn } from "../utils/cn";

export type IconType = ElementType;
export type Tone = "ok" | "warn" | "bad" | "info" | "accent" | "neutral";

export const toneText: Record<Tone, string> = {
  ok: "text-ok",
  warn: "text-warn",
  bad: "text-bad",
  info: "text-info",
  accent: "text-accent",
  neutral: "text-fg-2",
};
export const toneSoft: Record<Tone, string> = {
  ok: "bg-ok/12 text-ok",
  warn: "bg-warn/12 text-warn",
  bad: "bg-bad/12 text-bad",
  info: "bg-info/12 text-info",
  accent: "bg-accent/12 text-accent",
  neutral: "bg-hover text-fg-2",
};

/* ───────── Brand ───────── */
export function Logo({ size = 36, className }: { size?: number; className?: string }) {
  const id = useId().replace(/:/g, "");
  return (
    <svg width={size} height={size} viewBox="0 0 40 40" className={cn("shrink-0", className)} aria-label="Horeki">
      <defs>
        <linearGradient id={`lg${id}`} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" stopColor="#9a6bff" />
          <stop offset="1" stopColor="#5b3df5" />
        </linearGradient>
      </defs>
      <rect x="1" y="1" width="38" height="38" rx="11" fill={`url(#lg${id})`} />
      <rect x="10.5" y="11" width="4.6" height="18" rx="2.3" fill="#fff" />
      <rect x="24.9" y="11" width="4.6" height="18" rx="2.3" fill="#fff" />
      <rect x="14" y="17.8" width="12" height="4.4" rx="2.2" fill="#fff" />
      <circle cx="32.5" cy="7.5" r="3.4" fill="#34d399" stroke="var(--bg)" strokeWidth="1.6" />
    </svg>
  );
}

/* ───────── Buttons ───────── */
type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "outline" | "ghost" | "subtle" | "danger";
  size?: "sm" | "md" | "lg" | "icon" | "icon-sm";
  icon?: IconType;
  loading?: boolean;
};
export function Button({ variant = "primary", size = "md", icon: Icon, loading, className, children, disabled, ...rest }: ButtonProps) {
  const variants = {
    primary: "bg-accent text-white hover:bg-accent-2 shadow-[0_10px_30px_-10px_var(--accent)]",
    outline: "border border-line-2 text-fg hover:bg-hover",
    ghost: "text-fg-2 hover:text-fg hover:bg-hover",
    subtle: "bg-hover text-fg border border-line hover:border-line-2",
    danger: "bg-bad/12 text-bad border border-bad/30 hover:bg-bad/20",
  };
  const sizes = {
    sm: "h-8 px-3 text-xs",
    md: "h-10 px-4 text-sm",
    lg: "h-12 px-5 text-sm",
    icon: "h-9 w-9",
    "icon-sm": "h-8 w-8",
  };
  return (
    <button
      className={cn(
        "inline-flex items-center justify-center gap-2 rounded-xl font-medium transition-all duration-200 active:scale-[0.97] disabled:opacity-50 disabled:pointer-events-none select-none whitespace-nowrap",
        variants[variant],
        sizes[size],
        className
      )}
      disabled={disabled || loading}
      {...rest}
    >
      {loading ? <Loader2 className="h-4 w-4 animate-spin" /> : Icon ? <Icon className={cn("shrink-0", size === "sm" || size === "icon-sm" ? "h-3.5 w-3.5" : "h-4 w-4")} /> : null}
      {children}
    </button>
  );
}

export function IconBtn({ icon: Icon, label, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconType; label: string }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-xl text-fg-2 hover:text-fg hover:bg-hover transition active:scale-95", className)}
      {...rest}
    >
      <Icon className="h-4 w-4" />
    </button>
  );
}

/* ───────── Surfaces ───────── */
export function Card({ className, children, hover, ...rest }: HTMLAttributes<HTMLDivElement> & { hover?: boolean }) {
  return (
    <div className={cn("glass rounded-2xl", hover && "glass-hover", className)} {...rest}>
      {children}
    </div>
  );
}

export function CardHeader({ title, subtitle, actions, icon: Icon, className }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; icon?: IconType; className?: string }) {
  return (
    <div className={cn("flex items-start justify-between gap-3 px-5 pt-5 pb-3", className)}>
      <div className="flex items-start gap-3 min-w-0">
        {Icon && (
          <span className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-accent/12 text-accent">
            <Icon className="h-4 w-4" />
          </span>
        )}
        <div className="min-w-0">
          <h3 className="text-[15px] font-semibold text-fg leading-tight">{title}</h3>
          {subtitle && <p className="text-xs text-fg-3 mt-0.5">{subtitle}</p>}
        </div>
      </div>
      {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}

export function Stat({ label, value, sub, icon: Icon, tone = "accent", onClick, className, style }: { label: string; value: ReactNode; sub?: ReactNode; icon?: IconType; tone?: Tone; onClick?: () => void; className?: string; style?: CSSProperties }) {
  return (
    <Card hover={!!onClick} onClick={onClick} style={style} className={cn("p-4 flex items-center gap-4", onClick && "cursor-pointer", className)}>
      {Icon && (
        <span className={cn("grid h-10 w-10 shrink-0 place-items-center rounded-xl", toneSoft[tone])}>
          <Icon className="h-4.5 w-4.5" />
        </span>
      )}
      <div className="min-w-0">
        <p className="text-xs text-fg-3">{label}</p>
        <p className="text-xl font-semibold tracking-tight tabular text-fg leading-tight mt-0.5 truncate">{value}</p>
        {sub && <p className="text-xs text-fg-3 mt-0.5 truncate">{sub}</p>}
      </div>
    </Card>
  );
}

export function Badge({ tone = "neutral", dot, pulse, className, children }: { tone?: Tone; dot?: boolean; pulse?: boolean; className?: string; children: ReactNode }) {
  const tones: Record<Tone, string> = {
    ok: "bg-ok/12 text-ok border-ok/25",
    warn: "bg-warn/12 text-warn border-warn/25",
    bad: "bg-bad/12 text-bad border-bad/25",
    info: "bg-info/12 text-info border-info/25",
    accent: "bg-accent/14 text-accent border-accent/30",
    neutral: "bg-glass text-fg-2 border-line",
  };
  return (
    <span className={cn("inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium whitespace-nowrap", tones[tone], className)}>
      {dot && <span className={cn("h-1.5 w-1.5 rounded-full bg-current", pulse && "animate-pulse")} />}
      {children}
    </span>
  );
}

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="rounded-md border border-line-2 bg-field px-1.5 py-0.5 text-[10px] font-medium text-fg-3 font-mono">{children}</kbd>;
}

export function Avatar({ name, size = 32, className }: { name: string; size?: number; className?: string }) {
  const initials = name.split(/\s+/).map((s) => s[0]).join("").slice(0, 2).toUpperCase();
  return (
    <span
      className={cn("grid shrink-0 place-items-center rounded-full bg-gradient-to-br from-[#9a6bff] to-[#5b3df5] text-white font-semibold", className)}
      style={{ width: size, height: size, fontSize: size * 0.38 }}
    >
      {initials}
    </span>
  );
}

/* ───────── Form controls ───────── */
export const fieldCls =
  "w-full h-10 rounded-xl border border-line bg-field px-3 text-sm text-fg placeholder:text-fg-3 outline-none transition-all duration-200 hover:border-line-2 focus:border-accent/60 focus:ring-2 focus:ring-accent/20 disabled:opacity-60";

export function Field({ label, hint, error, children, className, right }: { label: ReactNode; hint?: ReactNode; error?: string; children: ReactNode; className?: string; right?: ReactNode }) {
  return (
    <label className={cn("block", className)}>
      <div className="mb-1.5 flex items-center justify-between gap-2 text-xs font-medium text-fg-2">
        <span>{label}</span>
        {right}
      </div>
      {children}
      {error ? (
        <p className="mt-1.5 text-xs text-bad flex items-center gap-1">
          <AlertTriangle className="h-3 w-3" />
          {error}
        </p>
      ) : hint ? (
        <p className="mt-1.5 text-xs text-fg-3">{hint}</p>
      ) : null}
    </label>
  );
}

export function Input({ icon: Icon, className, ...rest }: InputHTMLAttributes<HTMLInputElement> & { icon?: IconType }) {
  return (
    <div className="relative">
      {Icon && <Icon className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-fg-3" />}
      <input className={cn(fieldCls, Icon && "pl-9", className)} {...rest} />
    </div>
  );
}

export function PasswordInput({ value, onChange, placeholder, className, autoComplete }: { value: string; onChange: (v: string) => void; placeholder?: string; className?: string; autoComplete?: string }) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <input
        type={show ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete={autoComplete}
        className={cn(fieldCls, "pr-10 font-mono tracking-wide", className)}
      />
      <button type="button" onClick={() => setShow((s) => !s)} className="absolute right-2 top-1/2 -translate-y-1/2 grid h-7 w-7 place-items-center rounded-lg text-fg-3 hover:text-fg hover:bg-hover" aria-label={show ? "Hide" : "Show"}>
        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}

export function Select({ value, onChange, options, className, h }: { value: string; onChange: (v: string) => void; options: { value: string; label: string }[]; className?: string; h?: "sm" | "md" }) {
  return (
    <div className={cn("relative", className)}>
      <select value={value} onChange={(e) => onChange(e.target.value)} className={cn(fieldCls, "appearance-none pr-9 cursor-pointer", h === "sm" && "h-8 text-xs")}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 h-4 w-4 text-fg-3" />
    </div>
  );
}

export function Toggle({ checked, onChange, label, description, disabled, size = "md", className }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; description?: ReactNode; disabled?: boolean; size?: "sm" | "md"; className?: string }) {
  const sw = (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={cn(
        "relative inline-flex shrink-0 items-center rounded-full border transition-colors duration-200",
        size === "sm" ? "h-5 w-9" : "h-6 w-11",
        checked ? "bg-accent border-accent" : "bg-field border-line-2",
        disabled && "opacity-50 cursor-not-allowed"
      )}
    >
      <span
        className={cn(
          "absolute left-0.5 rounded-full bg-white shadow transition-transform duration-200",
          size === "sm" ? "h-3.5 w-3.5" : "h-4.5 w-4.5",
          checked ? (size === "sm" ? "translate-x-4" : "translate-x-5") : "translate-x-0"
        )}
      />
    </button>
  );
  if (!label) return sw;
  return (
    <div className={cn("flex items-center justify-between gap-4 py-2", className)}>
      <div className="min-w-0">
        <p className="text-sm text-fg">{label}</p>
        {description && <p className="text-xs text-fg-3 mt-0.5">{description}</p>}
      </div>
      {sw}
    </div>
  );
}

export function Checkbox({ checked, onChange, label, className }: { checked: boolean; onChange: (v: boolean) => void; label?: ReactNode; className?: string }) {
  return (
    <label className={cn("inline-flex items-center gap-2 cursor-pointer select-none text-sm text-fg-2 hover:text-fg", className)}>
      <input type="checkbox" className="sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span className={cn("grid h-4.5 w-4.5 shrink-0 place-items-center rounded-md border transition", checked ? "bg-accent border-accent text-white" : "bg-field border-line-2")}>
        {checked && <Check className="h-3 w-3" strokeWidth={3} />}
      </span>
      {label}
    </label>
  );
}

export function RadioCard({ selected, onClick, title, description, icon: Icon, badge, className, right }: { selected: boolean; onClick: () => void; title: ReactNode; description?: ReactNode; icon?: IconType; badge?: ReactNode; className?: string; right?: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        "w-full text-left rounded-xl border p-3.5 transition-all flex items-start gap-3",
        selected ? "border-accent/60 bg-accent/8 shadow-[0_0_0_1px_var(--accent)]" : "border-line bg-field hover:border-line-2 hover:bg-hover",
        className
      )}
    >
      {Icon && (
        <span className={cn("grid h-9 w-9 shrink-0 place-items-center rounded-lg transition", selected ? "bg-accent text-white" : "bg-hover text-fg-2")}>
          <Icon className="h-4 w-4" />
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2 text-sm font-medium text-fg">
          {title}
          {badge}
        </span>
        {description && <span className="block text-xs text-fg-3 mt-0.5">{description}</span>}
      </span>
      {right ?? (
        <span className={cn("mt-1 grid h-4 w-4 shrink-0 place-items-center rounded-full border transition", selected ? "border-accent bg-accent text-white" : "border-line-2")}>
          {selected && <Check className="h-2.5 w-2.5" strokeWidth={4} />}
        </span>
      )}
    </button>
  );
}

export function StrengthMeter({ value }: { value: number }) {
  const labels = ["", "Weak", "Fair", "Strong", "Very strong"];
  const colors = ["bg-bad", "bg-bad", "bg-warn", "bg-ok", "bg-ok"];
  return (
    <div className="flex items-center gap-2 mt-1.5">
      <div className="flex gap-1 flex-1">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={cn("h-1 flex-1 rounded-full transition", i < value ? colors[value] : "bg-field border border-line")} />
        ))}
      </div>
      <span className="text-[11px] text-fg-3 w-20 text-right">{labels[value] || "—"}</span>
    </div>
  );
}

/* ───────── Overlay ───────── */
/**
 * Shared overlay behaviour: Escape closes, the page behind cannot scroll, and —
 * the part that matters for performance — the page behind stops painting.
 *
 * `content-visibility: hidden` on the app root takes the entire dashboard out of
 * layout/paint while a dialog is open. Without it, a background that re-renders
 * on a timer (the panel polls /api/stats every 2 s) keeps compositing animated
 * layers *underneath* the dialog's backdrop-filter, which is what made dialogs
 * feel like they freezes the tab.
 */
/** How many dialogs/drawers are open right now (0 = none). */
export const overlayDepth = { current: 0 };

function useOverlay(open: boolean, onClose: () => void) {
  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    const body = document.body;
    const root = document.getElementById("root");
    const prevOverflow = body.style.overflow;
    const prevVisibility = root?.style.contentVisibility ?? "";
    body.style.overflow = "hidden";
    if (root) root.style.contentVisibility = "hidden";
    overlayDepth.current += 1;
    // Flag read by index.css: toasts lose their blur while a dialog is open.
    document.documentElement.dataset.overlayOpen = "true";
    return () => {
      window.removeEventListener("keydown", h);
      body.style.overflow = prevOverflow;
      if (root) root.style.contentVisibility = prevVisibility;
      overlayDepth.current = Math.max(0, overlayDepth.current - 1);
      if (overlayDepth.current === 0) delete document.documentElement.dataset.overlayOpen;
    };
  }, [open, onClose]);
}

export function Modal({ open, onClose, title, description, children, footer, size = "md", icon: Icon }: { open: boolean; onClose: () => void; title: ReactNode; description?: ReactNode; children: ReactNode; footer?: ReactNode; size?: "sm" | "md" | "lg" | "xl"; icon?: IconType }) {
  useOverlay(open, onClose);
  if (!open) return null;
  const sizes = { sm: "max-w-md", md: "max-w-lg", lg: "max-w-2xl", xl: "max-w-4xl" };
  return (
    <div className="fixed inset-0 z-[90] flex items-end sm:items-center justify-center p-0 sm:p-6">
      {/* A flat scrim on purpose: a full-viewport backdrop blur here is exactly
          the repaint that makes the browser report "this page is slowing down". */}
      <div className="absolute inset-0 bg-black/65 anim-fade-in" onClick={onClose} />
      <div role="dialog" className={cn("relative w-full glass-2 rounded-t-3xl sm:rounded-2xl anim-scale-in flex flex-col max-h-[92vh]", sizes[size])}>
        <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-3 border-b border-line">
          <div className="flex items-start gap-3 min-w-0">
            {Icon && (
              <span className="grid h-9 w-9 shrink-0 place-items-center rounded-xl bg-accent/12 text-accent">
                <Icon className="h-4.5 w-4.5" />
              </span>
            )}
            <div className="min-w-0">
              <h2 className="text-base font-semibold text-fg">{title}</h2>
              {description && <p className="text-xs text-fg-3 mt-0.5">{description}</p>}
            </div>
          </div>
          <button onClick={onClose} className="grid h-8 w-8 shrink-0 place-items-center rounded-lg text-fg-3 hover:text-fg hover:bg-hover" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <div className="px-6 py-5 overflow-y-auto">{children}</div>
        {footer && <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-line bg-base-2/40 rounded-b-2xl">{footer}</div>}
      </div>
    </div>
  );
}

export function ConfirmModal({ open, onClose, onConfirm, title, description, confirmLabel = "Delete", loading }: { open: boolean; onClose: () => void; onConfirm: () => void; title: string; description?: ReactNode; confirmLabel?: string; loading?: boolean }) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={title}
      icon={AlertTriangle}
      size="sm"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="danger" onClick={onConfirm} loading={loading}>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="text-sm text-fg-2 leading-relaxed">{description}</div>
    </Modal>
  );
}

export function Drawer({ open, onClose, title, subtitle, children, width = "max-w-2xl", footer, headerExtra }: { open: boolean; onClose: () => void; title: ReactNode; subtitle?: ReactNode; children: ReactNode; width?: string; footer?: ReactNode; headerExtra?: ReactNode }) {
  useOverlay(open, onClose);
  if (!open) return null;
  return (
    <div className="fixed inset-0 z-[85]">
      <div className="absolute inset-0 bg-black/55 anim-fade-in" onClick={onClose} />
      <aside className={cn("absolute right-0 top-0 h-full w-full glass-2 border-l border-line-2 anim-slide-right flex flex-col", width)} style={{ backdropFilter: "none", WebkitBackdropFilter: "none" }}>
        <div className="flex items-start justify-between gap-4 px-6 pt-5 pb-4 border-b border-line">
          <div className="min-w-0">
            <h2 className="text-base font-semibold text-fg truncate">{title}</h2>
            {subtitle && <p className="text-xs text-fg-3 mt-0.5">{subtitle}</p>}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {headerExtra}
            <button onClick={onClose} className="grid h-8 w-8 place-items-center rounded-lg text-fg-3 hover:text-fg hover:bg-hover" aria-label="Close">
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
        <div className="flex-1 overflow-y-auto px-6 py-5">{children}</div>
        {footer && <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-line">{footer}</div>}
      </aside>
    </div>
  );
}

/* ───────── Navigation & structure ───────── */
export function Tabs<T extends string>({ tabs, value, onChange, className }: { tabs: { id: T; label: string; count?: number }[]; value: T; onChange: (v: T) => void; className?: string }) {
  return (
    <div className={cn("inline-flex items-center gap-1 rounded-xl border border-line bg-field p-1 overflow-x-auto max-w-full", className)}>
      {tabs.map((t) => (
        <button
          key={t.id}
          onClick={() => onChange(t.id)}
          className={cn(
            "px-3 h-8 rounded-lg text-xs font-medium transition-all whitespace-nowrap flex items-center gap-1.5 shrink-0",
            value === t.id ? "bg-accent text-white shadow-sm" : "text-fg-2 hover:text-fg hover:bg-hover"
          )}
        >
          {t.label}
          {t.count !== undefined && <span className={cn("rounded-md px-1.5 text-[10px] tabular", value === t.id ? "bg-white/20" : "bg-hover text-fg-3")}>{t.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function Stepper({ steps, current }: { steps: string[]; current: number }) {
  return (
    <ol className="flex items-center gap-2">
      {steps.map((s, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li key={s} className={cn("flex items-center gap-2 min-w-0", i < steps.length - 1 ? "flex-1" : "flex-none")}>
            <span
              className={cn(
                "grid h-7 w-7 shrink-0 place-items-center rounded-full border text-xs font-semibold transition-all",
                done && "bg-accent border-accent text-white",
                active && "border-accent text-accent bg-accent/10",
                !done && !active && "border-line-2 text-fg-3"
              )}
            >
              {done ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : i + 1}
            </span>
            <span className={cn("text-xs font-medium truncate hidden sm:block", active ? "text-fg" : "text-fg-3")}>{s}</span>
            {i < steps.length - 1 && <span className={cn("h-px flex-1 mx-1 min-w-[16px]", done ? "bg-accent" : "bg-line-2")} />}
          </li>
        );
      })}
    </ol>
  );
}

export function TaskList({ tasks, current }: { tasks: string[]; current: number }) {
  return (
    <ul className="space-y-2">
      {tasks.map((t, i) => {
        const done = i < current;
        const active = i === current;
        return (
          <li
            key={t}
            className={cn(
              "flex items-center gap-3 rounded-xl border px-3 py-2.5 text-sm transition-all",
              done ? "border-ok/25 bg-ok/8 text-fg" : active ? "border-accent/40 bg-accent/8 text-fg" : "border-line text-fg-3"
            )}
          >
            {done ? <CheckCircle2 className="h-4 w-4 text-ok shrink-0" /> : active ? <Loader2 className="h-4 w-4 animate-spin text-accent shrink-0" /> : <Circle className="h-4 w-4 shrink-0" />}
            <span className="flex-1">{t}</span>
            {done && <span className="text-[11px] text-fg-3 tabular">done</span>}
            {active && <span className="text-[11px] text-accent">running…</span>}
          </li>
        );
      })}
    </ul>
  );
}

export function Progress({ value, tone = "accent", className, size = "md" }: { value: number; tone?: Tone; className?: string; size?: "sm" | "md" }) {
  const colors: Record<Tone, string> = { accent: "bg-accent", ok: "bg-ok", warn: "bg-warn", bad: "bg-bad", info: "bg-info", neutral: "bg-fg-3" };
  return (
    <div className={cn("w-full rounded-full bg-field border border-line overflow-hidden", size === "sm" ? "h-1.5" : "h-2", className)}>
      <div className={cn("h-full rounded-full transition-all duration-700", colors[tone])} style={{ width: `${Math.max(0, Math.min(100, value))}%` }} />
    </div>
  );
}

export function PageHeader({ title, subtitle, actions, eyebrow }: { title: ReactNode; subtitle?: ReactNode; actions?: ReactNode; eyebrow?: string }) {
  return (
    <div className="flex flex-col gap-4 md:flex-row md:items-end md:justify-between anim-fade-up">
      <div className="min-w-0">
        {eyebrow && <p className="text-[11px] font-semibold text-accent uppercase tracking-[0.14em] mb-1.5">{eyebrow}</p>}
        <h1 className="text-2xl font-semibold tracking-tight text-fg">{title}</h1>
        {subtitle && <p className="text-sm text-fg-3 mt-1">{subtitle}</p>}
      </div>
      {actions && <div className="flex items-center gap-2 flex-wrap">{actions}</div>}
    </div>
  );
}

export function KV({ k, v, mono, className }: { k: ReactNode; v: ReactNode; mono?: boolean; className?: string }) {
  return (
    <div className={cn("flex items-center justify-between gap-4 py-2 border-b border-line last:border-0", className)}>
      <span className="text-xs text-fg-3 shrink-0">{k}</span>
      <span className={cn("text-xs text-fg text-right truncate", mono && "font-mono")}>{v}</span>
    </div>
  );
}

export function Th({ children, className }: { children?: ReactNode; className?: string }) {
  return <th className={cn("text-left text-[11px] font-semibold uppercase tracking-wider text-fg-3 px-4 py-2.5 border-b border-line whitespace-nowrap", className)}>{children}</th>;
}
export function Td({ children, className }: { children?: ReactNode; className?: string }) {
  return <td className={cn("px-4 py-3 text-sm text-fg-2 border-b border-line align-middle", className)}>{children}</td>;
}

export function EmptyState({ icon: Icon, title, description, action, className, compact }: { icon?: IconType; title: string; description?: string; action?: ReactNode; className?: string; compact?: boolean }) {
  return (
    <div className={cn("flex flex-col items-center justify-center text-center rounded-2xl border border-dashed border-line-2", compact ? "px-4 py-6" : "px-6 py-12", className)}>
      {Icon && (
        <span className="grid h-12 w-12 place-items-center rounded-2xl bg-accent/12 text-accent mb-3">
          <Icon className="h-5 w-5" />
        </span>
      )}
      <p className="text-sm font-semibold text-fg">{title}</p>
      {description && <p className="text-xs text-fg-3 mt-1 max-w-sm leading-relaxed">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

/* ───────── Dropdown ───────── */
export function Dropdown({ trigger, items, align = "right", width = "min-w-[190px]" }: { trigger: ReactNode; items: { label: string; icon?: IconType; danger?: boolean; onClick: () => void }[]; align?: "left" | "right"; width?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open]);
  return (
    <div ref={ref} className="relative inline-flex">
      <span onClick={() => setOpen((o) => !o)} className="inline-flex">{trigger}</span>
      {open && (
        <div className={cn("absolute top-full mt-1.5 z-50 glass-2 rounded-xl p-1 anim-scale-in origin-top shadow-xl", width, align === "right" ? "right-0" : "left-0")}>
          {items.map((it) => (
            <button
              key={it.label}
              onClick={() => {
                setOpen(false);
                it.onClick();
              }}
              className={cn("flex w-full items-center gap-2 rounded-lg px-2.5 h-9 text-xs font-medium transition", it.danger ? "text-bad hover:bg-bad/10" : "text-fg-2 hover:text-fg hover:bg-hover")}
            >
              {it.icon && <it.icon className="h-3.5 w-3.5" />}
              {it.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/* ───────── Misc ───────── */
export function CopyButton({ text, label = "Copy", size = "md", className }: { text: string; label?: string; size?: "sm" | "md"; className?: string }) {
  const [copied, setCopied] = useState(false);
  // One timer at a time, cleared on unmount: a copy-heavy page used to leak a
  // pending 1.5 s setState for every click.
  const resetTimer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
    },
    []
  );
  const copy = () => {
    try {
      navigator.clipboard?.writeText(text).catch(() => {});
    } catch {
      /* ignore */
    }
    setCopied(true);
    if (resetTimer.current !== null) window.clearTimeout(resetTimer.current);
    resetTimer.current = window.setTimeout(() => {
      resetTimer.current = null;
      setCopied(false);
    }, 1500);
  };
  return (
    <Button variant="outline" size={size === "sm" ? "sm" : "md"} icon={copied ? Check : Copy} onClick={copy} className={cn(copied && "text-ok border-ok/40", className)}>
      {copied ? "Copied" : label}
    </Button>
  );
}

export function CodeBlock({ code, lang }: { code: string; lang?: string }) {
  return (
    <div className="rounded-xl border border-line bg-[#0b0f17] overflow-hidden my-2">
      <div className="flex items-center justify-between px-3 py-1.5 border-b border-line text-[10px] uppercase tracking-wider text-fg-3">
        <span>{lang || "code"}</span>
        <CopyButton text={code} size="sm" className="h-6 px-2 border-transparent bg-transparent text-fg-3 hover:text-fg" />
      </div>
      <pre className="p-3 text-[12.5px] leading-relaxed text-[#d7deeb] overflow-x-auto font-mono whitespace-pre m-0">
        <code>{code}</code>
      </pre>
    </div>
  );
}

export function ToneIcon({ tone, className }: { tone: Tone; className?: string }) {
  const I = tone === "ok" ? CheckCircle2 : tone === "warn" ? AlertTriangle : tone === "bad" ? XCircle : tone === "info" ? Info : Circle;
  return <I className={cn("h-4 w-4 shrink-0", toneText[tone], className)} />;
}
