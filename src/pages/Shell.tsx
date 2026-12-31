import { useEffect, useMemo, useState } from "react";
import {
  Activity, Archive, BarChart3, Bell, Bot, Boxes, Check, ChevronRight, Clock, Command, CornerDownLeft, Database, FolderOpen, Globe, Home, LayoutDashboard, LogOut, Mail, Menu,
  ExternalLink, Moon, Palette, PanelLeftClose, PanelLeftOpen, Plus, Search, Settings, ShieldAlert, ShieldCheck, Sparkles, Sun, Terminal, User as UserIcon, X,
  Cloud, Package } from "lucide-react";
import { usePanel } from "../store";
import type { Page } from "../types";
import { relTime } from "../data/mock";
import { cn } from "../utils/cn";
import { Avatar, Button, Dropdown, IconBtn, Kbd, Logo, Progress, ToneIcon, type IconType } from "../components/ui";

export const PAGE_META: Record<Page, { label: string; icon: IconType; hint: string }> = {
  overview: { label: "Overview", icon: LayoutDashboard, hint: "server health kpi dashboard" },
  domains: { label: "Websites & Domains", icon: Globe, hint: "add domain website dns subdomain redirects" },
  projects: { label: "Apps & Bots", icon: Bot, hint: "node python telegram bot ai app hosting pm2 webhook env" },
  analytics: { label: "Traffic & Edge", icon: BarChart3, hint: "google analytics cloudflare traffic bandwidth cache under attack" },
  databases: { label: "Databases", icon: Database, hint: "mysql postgres mariadb sqlite create database sql query" },
  files: { label: "File Manager", icon: FolderOpen, hint: "file manager upload chmod zip extract sftp" },
  ai: { label: "AI Assistants", icon: Sparkles, hint: "nvidia openai anthropic gemini ollama api key chat" },
  email: { label: "Email Accounts", icon: Mail, hint: "mailbox email forwarder autoresponder spam" },
  ssl: { label: "SSL / TLS", icon: ShieldCheck, hint: "certificate letsencrypt https renew" },
  backups: { label: "Backups", icon: Archive, hint: "backup restore snapshot tar archive" },
  security: { label: "Security & Firewall", icon: ShieldAlert, hint: "ip blocker ufw firewall ssh keys crash reports" },
  software: { label: "Software & PHP", icon: Boxes, hint: "php versions services nginx redis install" },
  cron: { label: "Cron Jobs", icon: Clock, hint: "cron scheduler scheduled tasks" },
  logs: { label: "Logs & Monitoring", icon: Activity, hint: "access log error log tail metrics cpu ram" },
  terminal: { label: "Terminal", icon: Terminal, hint: "web terminal bash ssh console tabs command" },
  cloudflare: { label: "Cloudflare", icon: Cloud, hint: "cloudflare dns cdn proxy tunnels" },
  apps: { label: "App & Module Store", icon: Package, hint: "apps modules runtimes databases devops ai install from github" },
  docker: { label: "Docker", icon: Boxes, hint: "docker containers images pull start stop restart logs" },
  customize: { label: "Customization", icon: Palette, hint: "branding theme accent color plan label panel name" },
  settings: { label: "Settings", icon: Settings, hint: "profile security password theme preferences" },
};

const NAV: { section: string; items: Page[] }[] = [
  { section: "Workspace", items: ["overview", "domains", "projects", "analytics", "databases", "files", "ai", "email"] },
  { section: "Security", items: ["ssl", "backups", "security"] },
  { section: "Server", items: ["apps", "docker", "software", "cron", "logs", "terminal", "cloudflare", "customize", "settings"] },
];

function fmtGB(bytes: number) {
  return (bytes / (1024 ** 3)).toFixed(1);
}

export function Shell({ children }: { children: React.ReactNode }) {
  const { customization: cust } = usePanel();
  const isRight = cust.sidebarPosition === "right";
  const maxW = cust.contentMaxWidth === "1280px" ? "max-w-[1280px]" : cust.contentMaxWidth === "100%" ? "max-w-none" : "max-w-[1600px]";
  return (
    <div className="min-h-screen app-bg">
      <div className="noise" />
      <div className={cn("relative z-[1] flex min-h-screen", isRight && "flex-row-reverse")}>
        <DesktopSidebar />
        <div className="flex-1 min-w-0 flex flex-col">
          <Topbar />
          <main className={cn("flex-1 w-full mx-auto px-4 md:px-6 lg:px-8 py-6 pb-16", maxW)}>{children}</main>
          {cust.showFooter && (
            <footer className="px-6 py-3 border-t border-line/60 text-xs text-fg-3 text-center">
              {cust.footerText}
            </footer>
          )}
        </div>
      </div>
      <MobileSidebar />
      <CommandPalette />
    </div>
  );
}

/* ───────── Sidebar ───────── */
function DesktopSidebar() {
  const { sidebarCollapsed: c, customization } = usePanel();
  const widthPx = c ? 86 : Math.max(210, Math.min(340, customization.sidebarWidth || 268));
  return (
    <aside style={{ width: `${widthPx}px` }} className="hidden lg:flex flex-col sticky top-0 h-screen p-3 shrink-0 transition-[width] duration-300">
      <SidebarContent collapsed={c} />
    </aside>
  );
}

function MobileSidebar() {
  const p = usePanel();
  if (!p.mobileNavOpen) return null;
  return (
    <div className="fixed inset-0 z-[70] lg:hidden">
      <div className="absolute inset-0 bg-black/55 backdrop-blur-sm anim-fade-in" onClick={() => p.setMobileNavOpen(false)} />
      <aside className="absolute left-0 top-0 h-full w-[280px] p-3 anim-slide-left">
        <SidebarContent collapsed={false} />
      </aside>
    </div>
  );
}

function SidebarContent({ collapsed }: { collapsed: boolean }) {
  const p = usePanel();
  const expiring = p.certs.filter((c) => c.status === "expired" || (c.status === "active" && c.validDays - c.issuedDaysAgo <= 15)).length;
  const liveDisk = p.liveStats?.disk;
  const diskPct = liveDisk ? liveDisk.percent : 0;
  const diskLabel = liveDisk && liveDisk.totalBytes > 0
    ? `${fmtGB(liveDisk.usedBytes)} GB of ${fmtGB(liveDisk.totalBytes)} GB used`
    : "Syncing live storage…";

  const badge = (id: Page) => {
    if (id === "domains") return p.domains.length;
    if (id === "ai") return p.assistants.length || null;
    if (id === "ssl") return expiring || null;
    return null;
  };

  return (
    <div className="glass rounded-2xl flex flex-col h-full overflow-hidden">
      <div className={cn("flex items-center gap-2.5 h-14 border-b border-line", collapsed ? "justify-center px-0" : "px-4")}>
        {p.customization.logoUrl ? (
          <img src={p.customization.logoUrl} alt={p.customization.panelName} className="h-8 w-8 rounded-lg object-cover shrink-0" />
        ) : (
          <Logo size={32} />
        )}
        {!collapsed && (
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-fg leading-none truncate">{p.customization.panelName}</p>
            <p className="text-[10px] text-fg-3 mt-1 truncate">{p.customization.tagline}</p>
          </div>
        )}
        {!collapsed && (
          <IconBtn icon={PanelLeftClose} label="Collapse sidebar" className="h-8 w-8" onClick={() => p.setSidebarCollapsed(true)} />
        )}
      </div>
      {collapsed && (
        <div className="px-3 pt-3">
          <IconBtn icon={PanelLeftOpen} label="Expand sidebar" className="w-full border border-line bg-field" onClick={() => p.setSidebarCollapsed(false)} />
        </div>
      )}

      <nav className="flex-1 overflow-y-auto px-2 py-3 space-y-4">
        {NAV.map((sec) => {
          const disabledSet = new Set(p.customization.disabledModules || []);
          const isSub = p.user.role === "subuser";
          const subAllowed = isSub && Array.isArray(p.user.allowedModules) ? new Set(p.user.allowedModules) : null;
          const visibleItems = sec.items.filter((id) => {
            if (subAllowed) {
              return id === "overview" || subAllowed.has(id);
            }
            return !disabledSet.has(id) || id === "overview" || id === "customize" || id === "settings";
          });
          if (visibleItems.length === 0) return null;
          return (
          <div key={sec.section}>
            {!collapsed ? (
              <p className="px-3 mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3">{sec.section}</p>
            ) : (
              <div className="mx-2 mb-2 h-px bg-line" />
            )}
            <ul className="space-y-0.5">
              {visibleItems.map((id) => {
                const meta = PAGE_META[id];
                const active = p.page === id;
                const b = badge(id);
                return (
                  <li key={id}>
                    <button
                      onClick={() => p.navigate(id)}
                      title={collapsed ? meta.label : undefined}
                      className={cn(
                        "group relative flex w-full items-center rounded-xl text-sm font-medium transition-all duration-200 h-9",
                        collapsed ? "justify-center px-0" : "gap-3 px-3",
                        active ? "bg-accent text-white shadow-[0_8px_20px_-8px_var(--accent)]" : "text-fg-2 hover:text-fg hover:bg-hover"
                      )}
                    >
                      <meta.icon className="h-4 w-4 shrink-0" />
                      {!collapsed && <span className="flex-1 text-left truncate">{meta.label}</span>}
                      {b !== null && !collapsed && (
                        <span className={cn("rounded-md px-1.5 text-[10px] tabular font-semibold", id === "ssl" ? (active ? "bg-white/20 text-white" : "bg-warn/15 text-warn") : active ? "bg-white/20 text-white" : "bg-hover text-fg-3")}>
                          {b}
                        </span>
                      )}
                      {b !== null && collapsed && id === "ssl" && <span className="absolute top-1.5 right-2 h-2 w-2 rounded-full bg-warn ring-2 ring-[var(--glass-2)]" />}
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
          );
        })}
        {(p.customization.customMenuLinks || []).length > 0 && (
          <div>
            {!collapsed ? (
              <p className="px-3 mb-1.5 text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3">Links</p>
            ) : (
              <div className="mx-2 mb-2 h-px bg-line" />
            )}
            <ul className="space-y-0.5">
              {(p.customization.customMenuLinks || []).map((lk) => (
                <li key={lk.id}>
                  <a
                    href={lk.url}
                    target={lk.newTab ? "_blank" : undefined}
                    rel={lk.newTab ? "noopener noreferrer" : undefined}
                    title={collapsed ? lk.label : undefined}
                    className={cn(
                      "flex w-full items-center rounded-xl text-sm font-medium text-fg-2 hover:text-fg hover:bg-hover transition h-9",
                      collapsed ? "justify-center px-0" : "gap-3 px-3"
                    )}
                  >
                    <ExternalLink className="h-4 w-4 shrink-0" />
                    {!collapsed && <span className="flex-1 text-left truncate">{lk.label}</span>}
                  </a>
                </li>
              ))}
            </ul>
          </div>
        )}
      </nav>

      {!collapsed && (
        <button
          type="button"
          onClick={() => { if (p.user.role !== "subuser") p.navigate("customize"); }}
          className="mx-3 mb-2 rounded-xl border border-line bg-field p-3 text-left hover:border-line-2 transition"
        >
          <div className="flex items-center justify-between text-xs">
            <span className="font-medium text-fg truncate">
              {p.user.role === "subuser" ? "Tenant Quota" : p.customization.planName}
            </span>
            <span className="text-fg-3 shrink-0 ml-2">{p.customization.storageLabel}</span>
          </div>
          <Progress value={diskPct} tone={diskPct > 85 ? "warn" : "accent"} size="sm" className="mt-2" />
          <p className="text-[11px] text-fg-3 mt-1.5 tabular truncate">
            {diskLabel} {liveDisk ? `· ${diskPct.toFixed(0)}%` : ""}
          </p>
        </button>
      )}

      <div className="p-2 border-t border-line space-y-1">
        <Dropdown
          align="left"
          placement="top"
          width="w-[220px]"
          trigger={
            <button className={cn("flex w-full items-center gap-3 rounded-xl p-2 hover:bg-hover transition", collapsed && "justify-center")}>
              <Avatar name={p.user.username} size={32} />
              {!collapsed && (
                <div className="min-w-0 flex-1 text-left">
                  <p className="text-sm font-medium text-fg truncate">{p.user.username}</p>
                  <p className="text-[11px] text-fg-3 truncate">{p.user.role === "subuser" ? "Scoped Tenant" : p.user.role}</p>
                </div>
              )}
            </button>
          }
          items={[
            ...(p.user.role !== "subuser"
              ? [
                  { label: "Profile & security", icon: UserIcon, onClick: () => p.navigate("settings") },
                  { label: "Customize panel", icon: Palette, onClick: () => p.navigate("customize") },
                ]
              : []),
            { label: p.theme === "dark" ? "Light mode" : "Dark mode", icon: p.theme === "dark" ? Sun : Moon, onClick: () => p.setTheme(p.theme === "dark" ? "light" : "dark") },
            { label: "Sign out", icon: LogOut, danger: true, onClick: p.logout },
          ]}
        />
        {/* Always-visible sign-out — the dropdown menu alone was clipped by the
            sidebar's overflow-hidden card, so logout looked "missing". */}
        <button
          type="button"
          onClick={p.logout}
          title="Sign out"
          aria-label="Sign out"
          className={cn(
            "flex w-full items-center rounded-xl text-sm font-medium text-bad hover:bg-bad/10 transition h-9",
            collapsed ? "justify-center px-0" : "gap-3 px-3"
          )}
        >
          <LogOut className="h-4 w-4 shrink-0" />
          {!collapsed && <span>Sign out</span>}
        </button>
      </div>
    </div>
  );
}

/* ───────── Topbar (Clean single-surface sticky header) ───────── */
function Topbar() {
  const p = usePanel();
  const c = p.customization;
  const meta = PAGE_META[p.page] || PAGE_META.overview;
  const openPalette = () => window.dispatchEvent(new CustomEvent("horeki:palette"));
  const ai = p.assistants[0];
  return (
    <header className={cn(c.headerSticky !== false ? "sticky top-0" : "relative", "z-40 px-4 md:px-6 lg:px-8 pt-3 pb-1")}>
      <div className={cn("glass-2 rounded-2xl flex items-center gap-2 px-3 shadow-sm", c.headerCompact ? "h-12" : "h-14")}>
        <IconBtn icon={Menu} label="Menu" className="lg:hidden" onClick={() => p.setMobileNavOpen(true)} />
        <div className="flex items-center gap-1.5 text-sm min-w-0">
          <button onClick={() => p.navigate("overview")} className="p-1 text-fg-3 hover:text-fg transition" aria-label="Home">
            <Home className="h-4 w-4" />
          </button>
          <ChevronRight className="h-3.5 w-3.5 text-fg-3 shrink-0" />
          <span className="font-medium text-fg truncate">{meta.label}</span>
        </div>
        <div className="flex-1" />
        {c.showHeaderSearch !== false && (
          <>
            <button onClick={openPalette} className="hidden md:flex items-center gap-2 h-9 px-3 rounded-xl border border-line bg-field text-xs text-fg-3 hover:border-line-2 hover:text-fg-2 w-64 transition">
              <Search className="h-3.5 w-3.5" />
              <span className="flex-1 text-left">Search panel…</span>
              <Kbd>⌘K</Kbd>
            </button>
            <IconBtn icon={Search} label="Search" className="md:hidden" onClick={openPalette} />
          </>
        )}
        {c.showHeaderAi !== false && (p.user.role !== "subuser" || p.user.allowedModules?.includes("ai")) && (
          <Button
            variant="subtle"
            size="sm"
            icon={Sparkles}
            onClick={() => (ai ? p.setAiOpen(true) : p.navigate("ai", { attach: true }))}
          >
            <span className="hidden sm:inline">{ai ? `Ask ${ai.name}` : "Attach AI"}</span>
            <span className="sm:hidden">AI</span>
          </Button>
        )}
        <IconBtn icon={p.theme === "dark" ? Sun : Moon} label="Toggle theme" onClick={() => p.setTheme(p.theme === "dark" ? "light" : "dark")} />
        <Notifications />
        {c.showHeaderAddDomain !== false && (p.user.role !== "subuser" || p.user.allowedModules?.includes("domains")) && (
          <Button size="sm" icon={Plus} onClick={() => p.navigate("domains", { create: true })} className="hidden sm:inline-flex">
            Add domain
          </Button>
        )}
        <Button
          variant="ghost"
          size="sm"
          icon={LogOut}
          onClick={p.logout}
          aria-label="Sign out"
          title="Sign out"
          className="text-fg-2 hover:text-bad"
        >
          <span className="hidden sm:inline">Logout</span>
        </Button>
      </div>
    </header>
  );
}

function Notifications() {
  const p = usePanel();
  const [open, setOpen] = useState(false);
  const unread = p.notifications.filter((n) => !n.read).length;
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => {
      const t = e.target as HTMLElement;
      if (!t.closest("[data-notif]")) setOpen(false);
    };
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, [open]);
  return (
    <div className="relative" data-notif>
      <button onClick={() => setOpen((o) => !o)} className="relative grid h-9 w-9 place-items-center rounded-xl text-fg-2 hover:text-fg hover:bg-hover transition" aria-label="Notifications">
        <Bell className="h-4 w-4" />
        {unread > 0 && <span className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-bad ring-2 ring-[var(--bg)]" />}
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-2 z-50 w-[320px] glass-2 rounded-2xl anim-scale-in origin-top-right overflow-hidden shadow-xl">
          <div className="flex items-center justify-between px-4 py-3 border-b border-line">
            <p className="text-sm font-semibold text-fg">Notifications</p>
            <button onClick={p.markAllRead} className="text-xs text-accent hover:underline" disabled={!unread}>
              Mark all read
            </button>
          </div>
          <ul className="max-h-[340px] overflow-y-auto">
            {p.notifications.length === 0 && (
              <li className="px-4 py-6 text-center text-xs text-fg-3">All caught up — no alerts.</li>
            )}
            {p.notifications.map((n) => (
              <li key={n.id} className={cn("flex items-start gap-3 px-4 py-3 border-b border-line last:border-0", !n.read && "bg-accent/5")}>
                <ToneIcon tone={n.tone} className="mt-0.5" />
                <div className="min-w-0 flex-1">
                  <p className="text-xs font-medium text-fg">{n.title}</p>
                  <p className="text-[11px] text-fg-3 mt-0.5 leading-snug">{n.desc}</p>
                </div>
                <span className="text-[10px] text-fg-3 shrink-0">{relTime(n.time)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

/* ───────── Command palette ───────── */
interface CmdItem {
  id: string;
  group: string;
  label: string;
  hint?: string;
  icon: IconType;
  run: () => void;
}

export function CommandPalette() {
  const p = usePanel();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [idx, setIdx] = useState(0);

  useEffect(() => {
    const openIt = () => setOpen(true);
    window.addEventListener("horeki:palette", openIt);
    const key = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((o) => !o);
      }
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("horeki:palette", openIt);
      window.removeEventListener("keydown", key);
    };
  }, []);
  useEffect(() => {
    if (!open) return;
    setQ("");
    setIdx(0);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", esc);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", esc);
    };
  }, [open]);

  const items = useMemo<CmdItem[]>(() => {
    const isSub = p.user.role === "subuser";
    const subAllowed = isSub && Array.isArray(p.user.allowedModules) ? new Set(p.user.allowedModules) : null;
    const canSee = (id: Page) => !subAllowed || id === "overview" || subAllowed.has(id);

    const list: CmdItem[] = (Object.keys(PAGE_META) as Page[]).filter(canSee).map((id) => ({
      id: `page-${id}`,
      group: "Pages",
      label: PAGE_META[id].label,
      hint: PAGE_META[id].hint,
      icon: PAGE_META[id].icon,
      run: () => p.navigate(id),
    }));
    const actions: { mod: Page; item: CmdItem }[] = [
      { mod: "domains", item: { id: "add-domain", group: "Actions", label: "Add a new domain", hint: "create website", icon: Plus, run: () => p.navigate("domains", { create: true }) } },
      { mod: "projects", item: { id: "add-bot", group: "Actions", label: "Deploy App or Telegram Bot", hint: "node python bot webhook", icon: Bot, run: () => p.navigate("projects") } },
      { mod: "ssl", item: { id: "issue-ssl", group: "Actions", label: "Issue SSL certificate", hint: "letsencrypt https", icon: ShieldCheck, run: () => p.navigate("ssl", { issue: true }) } },
      { mod: "databases", item: { id: "create-db", group: "Actions", label: "Create database", hint: "mysql postgres sqlite", icon: Database, run: () => p.navigate("databases", { create: true }) } },
      { mod: "ai", item: { id: "attach-ai", group: "Actions", label: "Attach an AI assistant", hint: "nvidia openai anthropic api key", icon: Sparkles, run: () => p.navigate("ai", { attach: true }) } },
      { mod: "ai", item: { id: "chat", group: "Actions", label: "Open AI chat", hint: "ask copilot", icon: Command, run: () => (p.assistants.length ? p.setAiOpen(true) : p.navigate("ai", { attach: true })) } },
      { mod: "backups", item: { id: "backup", group: "Actions", label: "Create a backup", hint: "snapshot tar", icon: Archive, run: () => p.navigate("backups", { create: true }) } },
    ];
    for (const a of actions) {
      if (canSee(a.mod)) list.push(a.item);
    }
    p.domains.forEach((d) => list.push({ id: `dom-${d.id}`, group: "Domains", label: d.name, hint: `${d.app} · ${d.status}`, icon: Globe, run: () => p.navigate("domains", { open: d.id }) }));
    p.dbs.forEach((d) => list.push({ id: `db-${d.id}`, group: "Databases", label: d.name, hint: d.kind, icon: Database, run: () => p.navigate("databases", { open: d.id }) }));
    return list;
  }, [p]);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    const list = s ? items.filter((i) => i.label.toLowerCase().includes(s) || i.hint?.includes(s)) : items;
    return list.slice(0, 16);
  }, [items, q]);
  useEffect(() => setIdx(0), [q]);

  if (!open) return null;
  const run = (it?: CmdItem) => {
    if (!it) return;
    setOpen(false);
    it.run();
  };

  let lastGroup = "";
  return (
    <div className="fixed inset-0 z-[95] flex items-start justify-center px-4 pt-[10vh]">
      <div className="absolute inset-0 bg-black/55 backdrop-blur-sm anim-fade-in" onClick={() => setOpen(false)} />
      <div className="relative w-full max-w-xl glass-2 rounded-2xl anim-scale-in overflow-hidden shadow-2xl">
        <div className="flex items-center gap-3 px-4 h-14 border-b border-line">
          <Search className="h-4 w-4 text-fg-3" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setIdx((i) => Math.min(filtered.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setIdx((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                run(filtered[idx]);
              }
            }}
            placeholder="Jump to a page, domain, bot, database or action…"
            className="flex-1 bg-transparent text-sm text-fg placeholder:text-fg-3 outline-none"
          />
          <button onClick={() => setOpen(false)} className="text-fg-3 hover:text-fg" aria-label="Close">
            <X className="h-4 w-4" />
          </button>
        </div>
        <ul className="max-h-[52vh] overflow-y-auto p-2">
          {filtered.length === 0 && <li className="px-3 py-8 text-center text-sm text-fg-3">Nothing matches “{q}”.</li>}
          {filtered.map((it, i) => {
            const showGroup = it.group !== lastGroup;
            lastGroup = it.group;
            return (
              <li key={it.id}>
                {showGroup && <p className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-fg-3">{it.group}</p>}
                <button
                  onMouseEnter={() => setIdx(i)}
                  onClick={() => run(it)}
                  className={cn("flex w-full items-center gap-3 rounded-xl px-3 h-11 text-left transition", i === idx ? "bg-accent text-white" : "text-fg-2 hover:bg-hover")}
                >
                  <it.icon className="h-4 w-4 shrink-0" />
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm font-medium truncate">{it.label}</span>
                    {it.hint && <span className={cn("block text-[11px] truncate", i === idx ? "text-white/70" : "text-fg-3")}>{it.hint}</span>}
                  </span>
                  {i === idx && <CornerDownLeft className="h-3.5 w-3.5 opacity-70" />}
                </button>
              </li>
            );
          })}
        </ul>
        <div className="flex items-center gap-4 px-4 h-10 border-t border-line text-[11px] text-fg-3">
          <span className="inline-flex items-center gap-1"><Kbd>↑</Kbd><Kbd>↓</Kbd> navigate</span>
          <span className="inline-flex items-center gap-1"><Kbd>↵</Kbd> open</span>
          <span className="inline-flex items-center gap-1"><Kbd>esc</Kbd> close</span>
          <span className="ml-auto inline-flex items-center gap-1">
            <Check className="h-3 w-3 text-ok" /> {p.assistants.length} AI attached
          </span>
        </div>
      </div>
    </div>
  );
}
