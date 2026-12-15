import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type {
  Activity,
  Assistant,
  Backup,
  Cert,
  CronJob,
  Database,
  Domain,
  EmailAccount,
  Metrics,
  Notification,
  Page,
  Prefs,
  StudioConfig,
  Toast,
  User,
} from "./types";
import * as M from "./data/mock";
import { apiFetch, getToken, setToken } from "./utils/api";

export interface NavParams {
  [k: string]: string | boolean | number | undefined;
}

export interface LiveSystemStats {
  hostname: string;
  platform: string;
  uptimeSeconds: number;
  ips: { publicIpv4: string; localIpv4: string };
  cpu: { model: string; cores: number; usagePercent: number | null; loadAvg: number[]; perCore?: (number | null)[] };
  memory: { totalBytes: number; usedBytes: number; freeBytes: number; percent: number | null };
  disk: { totalBytes: number; usedBytes: number; freeBytes: number; percent: number };
  network: { rxBytes: number; txBytes: number; rxBps?: number | null; txBps?: number | null };
}

export type NewDomain = Pick<Domain, "name" | "root" | "php" | "server" | "app" | "forceHttps" | "hsts" | "backup"> & { ssl: boolean };
export type NewCert = Pick<Cert, "domainId" | "domain" | "keyType" | "validDays" | "autoRenew" | "status" | "issuer" | "sans">;
export type NewDb = Pick<Database, "name" | "kind" | "charset" | "users" | "hosts">;

export interface PanelValue {
  loggedIn: boolean;
  login: (username: string, password: string, remember: boolean) => Promise<void>;
  logout: () => void;
  user: User;
  setUser: (u: User) => void;
  theme: "dark" | "light";
  setTheme: (t: "dark" | "light") => void;
  page: Page;
  params: NavParams;
  navigate: (p: Page, params?: NavParams) => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (v: boolean) => void;
  mobileNavOpen: boolean;
  setMobileNavOpen: (v: boolean) => void;
  metrics: Metrics;
  liveStats: LiveSystemStats | null;
  domains: Domain[];
  addDomain: (d: NewDomain) => string;
  updateDomain: (id: string, patch: Partial<Domain>) => void;
  toggleDomain: (id: string) => void;
  deleteDomain: (id: string) => void;
  certs: Cert[];
  addCert: (c: NewCert) => string;
  updateCert: (id: string, patch: Partial<Cert>) => void;
  deleteCert: (id: string) => void;
  dbs: Database[];
  addDb: (d: NewDb) => string;
  updateDb: (id: string, patch: Partial<Database>) => void;
  deleteDb: (id: string) => void;
  assistants: Assistant[];
  attachAssistant: (a: Omit<Assistant, "requests" | "lastUsed">) => void;
  updateAssistant: (id: string, patch: Partial<Assistant>) => void;
  detachAssistant: (id: string) => void;
  emails: EmailAccount[];
  addEmail: (e: Omit<EmailAccount, "id" | "used" | "forwarders" | "status">) => void;
  updateEmail: (id: string, patch: Partial<EmailAccount>) => void;
  deleteEmail: (id: string) => void;
  crons: CronJob[];
  addCron: (c: Omit<CronJob, "id" | "lastRun" | "status">) => void;
  updateCron: (id: string, patch: Partial<CronJob>) => void;
  deleteCron: (id: string) => void;
  backups: Backup[];
  addBackup: (b: Omit<Backup, "id" | "createdAt" | "status">) => string;
  updateBackup: (id: string, patch: Partial<Backup>) => void;
  activity: Activity[];
  addActivity: (text: string, tone?: Activity["tone"]) => void;
  notifications: Notification[];
  markAllRead: () => void;
  toasts: Toast[];
  toast: (title: string, desc?: string, tone?: Toast["tone"]) => void;
  dismissToast: (id: string) => void;
  aiOpen: boolean;
  setAiOpen: (v: boolean) => void;
  prefs: Prefs;
  setPrefs: (patch: Partial<Prefs>) => void;
  studio: StudioConfig;
  saveStudio: (patch: Partial<StudioConfig>) => Promise<void>;
  resetStudio: () => Promise<void>;
}

const DEFAULT_STUDIO: StudioConfig = {
  brandName: "Horeki",
  brandSubtitle: "c-Panel",
  accent: "#8b5cf6",
  accentHover: "#7c4dff",
  density: "comfortable",
  fontScale: 100,
  startPage: "overview",
  hiddenPages: [],
};

const PAGE_PATHS: Record<Page, string> = {
  overview: "/",
  domains: "/domains",
  databases: "/databases",
  files: "/files",
  ai: "/ai",
  email: "/email",
  ssl: "/ssl",
  backups: "/backups",
  apps: "/apps",
  software: "/software",
  cron: "/cron",
  logs: "/logs",
  terminal: "/terminal",
  cloudflare: "/cloudflare",
  deploy: "/deploy",
  settings: "/settings",
  studio: "/studio",
};

const PAGE_LABELS: Record<Page, string> = {
  overview: "Overview",
  domains: "Websites & Domains",
  databases: "Databases",
  files: "File Manager",
  ai: "AI Assistants",
  email: "Email Accounts",
  ssl: "SSL / TLS",
  backups: "Backups",
  apps: "App & Module Store",
  software: "Software & PHP",
  cron: "Cron Jobs",
  logs: "Logs & Monitoring",
  terminal: "Terminal",
  cloudflare: "Cloudflare",
  deploy: "Deploy & updates",
  settings: "Settings",
  studio: "Customization Studio",
};

function pageFromPath(pathname: string): Page {
  const clean = pathname.replace(/\/+$/, "") || "/";
  for (const [pageKey, routePath] of Object.entries(PAGE_PATHS) as [Page, string][]) {
    if (routePath === clean) return pageKey;
  }
  return "overview";
}

const Ctx = createContext<PanelValue | null>(null);

const defaultPrefs: Prefs = {
  refresh: true,
  interval: 2000,
  sslAlerts: true,
  loginAlerts: true,
  backupAlerts: true,
  billingAlerts: false,
  twoFactor: false,
  ipWhitelist: [],
};

export function PanelProvider({ children }: { children: ReactNode }) {
  const [loggedIn, setLoggedIn] = useState<boolean>(() => !!getToken());
  const [user, setUser] = useState<User>(() => {
    try {
      const saved = localStorage.getItem("horeki-user");
      return saved ? { ...M.user, username: saved } : M.user;
    } catch {
      return M.user;
    }
  });
  const [theme, setThemeState] = useState<"dark" | "light">(() => {
    try {
      return (localStorage.getItem("horeki-theme") as "dark" | "light") || "dark";
    } catch {
      return "dark";
    }
  });
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    try {
      localStorage.setItem("horeki-theme", theme);
    } catch {
      /* ignore */
    }
  }, [theme]);

  const [page, setPage] = useState<Page>(() =>
    typeof window !== "undefined" ? pageFromPath(window.location.pathname) : "overview"
  );
  const [params, setParams] = useState<NavParams>({});
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);

  useEffect(() => {
    const onPopState = (e: PopStateEvent) => {
      const nextPage = pageFromPath(window.location.pathname);
      setPage(nextPage);
      setParams((e.state && typeof e.state === "object" && e.state.params) ? e.state.params : {});
      setMobileNavOpen(false);
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const [studio, setStudio] = useState<StudioConfig>(() => {
    try {
      const saved = localStorage.getItem("horeki-studio");
      return saved ? { ...DEFAULT_STUDIO, ...JSON.parse(saved) } : DEFAULT_STUDIO;
    } catch {
      return DEFAULT_STUDIO;
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    if (studio.accent && studio.accent !== DEFAULT_STUDIO.accent) {
      root.style.setProperty("--accent", studio.accent);
      root.style.setProperty("--accent-2", studio.accentHover || studio.accent);
    } else {
      root.style.removeProperty("--accent");
      root.style.removeProperty("--accent-2");
    }
    root.style.fontSize = studio.fontScale && studio.fontScale !== 100 ? `${studio.fontScale}%` : "";
    root.dataset.density = studio.density || "comfortable";
    try {
      localStorage.setItem("horeki-studio", JSON.stringify(studio));
    } catch {
      /* ignore */
    }
  }, [studio]);

  useEffect(() => {
    const brand = studio.brandName || "Horeki";
    document.title = loggedIn ? `${brand} c-Panel — ${PAGE_LABELS[page]}` : `${brand} c-Panel — Sign In`;
  }, [loggedIn, page, studio.brandName]);

  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);
  const toast = useCallback((title: string, desc?: string, tone: Toast["tone"] = "ok") => {
    const id = `t${++toastSeq.current}`;
    setToasts((t) => [...t.slice(-3), { id, title, desc, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200);
  }, []);
  const dismissToast = useCallback((id: string) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const [activity, setActivity] = useState<Activity[]>([]);
  const addActivity = useCallback((text: string, tone: Activity["tone"] = "info") => {
    setActivity((a) => [{ id: M.uid(), time: M.nowIso(), text, tone }, ...a].slice(0, 30));
  }, []);

  const [notifications, setNotifications] = useState<Notification[]>([]);
  const markAllRead = useCallback(() => setNotifications((n) => n.map((x) => ({ ...x, read: true }))), []);

  /* real backend auth */
  const login = useCallback(
    async (username: string, password: string, remember: boolean) => {
      const data = await apiFetch<{ token: string; user: { username: string; email: string } }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      });
      setToken(data.token);
      setUser({ ...M.user, username: data.user.username, email: data.user.email, plan: "Self-Hosted Node" });
      setLoggedIn(true);
      const nextPage = typeof window !== "undefined" ? pageFromPath(window.location.pathname) : "overview";
      setPage(nextPage);
      setParams({});
      try {
        if (remember) localStorage.setItem("horeki-user", data.user.username);
      } catch {
        /* ignore */
      }
      addActivity(`${data.user.username} authenticated via Horeki API`, "ok");
    },
    [addActivity]
  );

  const logout = useCallback(() => {
    apiFetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    setToken(null);
    try {
      localStorage.removeItem("horeki-user");
    } catch {
      /* ignore */
    }
    setLoggedIn(false);
    setAiOpen(false);
  }, []);

  const navigate = useCallback((p: Page, pr: NavParams = {}) => {
    setPage(p);
    setParams(pr);
    setMobileNavOpen(false);
    const targetPath = PAGE_PATHS[p] || "/";
    try {
      if (window.location.pathname !== targetPath) {
        window.history.pushState({ page: p, params: pr }, "", targetPath);
      }
      window.scrollTo({ top: 0 });
    } catch {
      /* ignore */
    }
  }, []);

  /* real live server telemetry */
  const [metrics, setMetrics] = useState<Metrics>({ cpu: [], mem: [], rx: [], tx: [], cores: [] }); // real samples only — filled by /api/stats, never seeded
  const [liveStats, setLiveStats] = useState<LiveSystemStats | null>(null);
  const [prefs, setPrefsState] = useState<Prefs>(defaultPrefs);
  const setPrefs = useCallback((patch: Partial<Prefs>) => setPrefsState((p) => ({ ...p, ...patch })), []);

  useEffect(() => {
    if (!loggedIn || !prefs.refresh) return;
    let active = true;
    const poll = async () => {
      try {
        const s = await apiFetch<LiveSystemStats>("/api/stats");
        if (!active) return;
        setLiveStats(s);
        setMetrics((m) => ({
          ...m,
          cpu: [...m.cpu.slice(-39), s.cpu.usagePercent ?? null],
          mem: [...m.mem.slice(-39), s.memory.percent ?? null],
          // real net rates (Mbps) when the collector has two samples; otherwise preserve null
          rx: [...m.rx.slice(-39), s.network.rxBps !== null && s.network.rxBps !== undefined ? (s.network.rxBps * 8) / 1e6 : null],
          tx: [...m.tx.slice(-39), s.network.txBps !== null && s.network.txBps !== undefined ? (s.network.txBps * 8) / 1e6 : null],
          // real per-core utilization from /proc/stat deltas — preserve null if unavailable
          cores: s.cpu.perCore && s.cpu.perCore.length ? s.cpu.perCore : m.cores,
        }));
      } catch {
        if (!getToken() && active) setLoggedIn(false);
      }
    };
    poll();
    const id = setInterval(poll, prefs.interval);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, [loggedIn, prefs.refresh, prefs.interval]);

  /* real Nginx domains & Mailboxes */
  const [domains, setDomains] = useState<Domain[]>([]);
  const [emails, setEmails] = useState<EmailAccount[]>([]);

  useEffect(() => {
    if (!loggedIn) return;
    const realIp = liveStats?.ips?.publicIpv4 || liveStats?.ips?.localIpv4 || "127.0.0.1";

    apiFetch<{ domains: Array<{ id: string; domain: string; root: string; phpVersion: string; ssl: boolean; status: string; createdAt: string }> }>("/api/domains")
      .then((res) => {
        setDomains(
          res.domains.map((d) => ({
            id: d.id,
            name: d.domain,
            root: d.root,
            php: d.phpVersion || "8.3",
            server: "Nginx",
            app: "Static / PHP",
            status: d.status === "active" ? "active" : "suspended",
            ssl: d.ssl,
            forceHttps: false,
            hsts: false,
            backup: true,
            disk: 12,
            bandwidth: 0,
            createdAt: d.createdAt,
            dns: M.defaultDns(d.domain).map((rec) => (rec.type === "A" ? { ...rec, value: realIp } : rec)),
          }))
        );
      })
      .catch(() => {});

    apiFetch<{ emails: EmailAccount[] }>("/api/mail")
      .then((res) => setEmails(res.emails || []))
      .catch(() => {});

    apiFetch<{ studio: StudioConfig }>("/api/studio")
      .then((res) => {
        if (res?.studio) setStudio({ ...DEFAULT_STUDIO, ...res.studio });
      })
      .catch(() => {});

    apiFetch<{ audit: Array<{ id: string; time: string; actor: string; action: string; target?: string; tone?: Activity["tone"] }> }>("/api/audit")
      .then((res) => {
        if (Array.isArray(res?.audit)) {
          setActivity(
            res.audit.map((a) => ({
              id: a.id,
              time: a.time,
              text: `${a.actor}: ${a.action}${a.target ? ` (${a.target})` : ""}`,
              tone: a.tone || "info",
            }))
          );
        }
      })
      .catch(() => {});
  }, [loggedIn, liveStats?.ips?.publicIpv4, liveStats?.ips?.localIpv4]);

  const addDomain = useCallback(
    (input: NewDomain) => {
      const tempId = M.uid();
      const realIp = liveStats?.ips?.publicIpv4 || liveStats?.ips?.localIpv4 || "127.0.0.1";
      const optimistic: Domain = {
        ...input,
        id: tempId,
        status: "provisioning",
        ssl: false,
        disk: 0.1,
        bandwidth: 0,
        createdAt: M.nowIso(),
        dns: M.defaultDns(input.name).map((rec) => (rec.type === "A" ? { ...rec, value: realIp } : rec)),
      };
      setDomains((ds) => [optimistic, ...ds]);
      addActivity(`Provisioning Nginx vHost for ${input.name}...`, "info");

      apiFetch<{ domain: { id: string; domain: string; root: string; createdAt: string } }>("/api/domains", {
        method: "POST",
        body: JSON.stringify({ domain: input.name, root: input.root, phpVersion: input.php }),
      })
        .then((res) => {
          setDomains((ds) =>
            ds.map((x) => (x.id === tempId ? { ...x, id: res.domain.id, root: res.domain.root, status: "active" } : x))
          );
          addActivity(`${input.name} live on Nginx (${res.domain.root})`, "ok");
          toast(`${input.name} is live`, `Nginx vHost created at ${res.domain.root}`, "ok");
        })
        .catch((err) => {
          setDomains((ds) => ds.filter((x) => x.id !== tempId));
          toast("Domain failed", err.message, "bad");
        });

      return tempId;
    },
    [addActivity, toast, liveStats]
  );
  const updateDomain = useCallback((id: string, patch: Partial<Domain>) => setDomains((ds) => ds.map((d) => (d.id === id ? { ...d, ...patch } : d))), []);
  const toggleDomain = useCallback(
    (id: string) => {
      apiFetch<{ domain: { id: string; domain: string; status: string } }>(`/api/domains/${id}/toggle`, { method: "POST" })
        .then((res) => {
          const nextStatus = res.domain.status === "active" ? "active" : "suspended";
          setDomains((ds) => ds.map((d) => (d.id === id ? { ...d, status: nextStatus } : d)));
          toast(`${res.domain.domain} ${nextStatus}`, "Nginx sites-enabled symlink updated & reloaded", nextStatus === "active" ? "ok" : "warn");
        })
        .catch((err) => toast("Toggle failed", err.message, "bad"));
    },
    [toast]
  );
  const deleteDomain = useCallback(
    (id: string) => {
      apiFetch(`/api/domains/${id}`, { method: "DELETE" })
        .then(() => {
          setDomains((ds) => ds.filter((d) => d.id !== id));
          toast("Domain removed", "Nginx vhost config deleted & reloaded (document root preserved)", "info");
        })
        .catch((err) => toast("Delete error", err.message, "bad"));
    },
    [toast]
  );

  /* certificates */
  const [certs, setCerts] = useState<Cert[]>([]);
  const addCert = useCallback(
    (c: NewCert) => {
      const id = M.uid();
      const cert: Cert = { ...c, id, serial: M.randomSerial(), issuedDaysAgo: 0, protocols: ["TLS 1.2", "TLS 1.3"], grade: "A+" };
      setCerts((cs) => [cert, ...cs]);
      return id;
    },
    []
  );
  const updateCert = useCallback((id: string, patch: Partial<Cert>) => setCerts((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch } : c))), []);
  const deleteCert = useCallback((id: string) => setCerts((cs) => cs.filter((x) => x.id !== id)), []);

  /* databases */
  const [dbs, setDbs] = useState<Database[]>([]);
  const addDb = useCallback(
    (input: NewDb) => {
      const id = M.uid();
      const db: Database = { ...input, id, size: 0, status: "running", tables: [], createdAt: M.nowIso() };
      setDbs((ds) => [db, ...ds]);
      return id;
    },
    []
  );
  const updateDb = useCallback((id: string, patch: Partial<Database>) => setDbs((ds) => ds.map((d) => (d.id === id ? { ...d, ...patch } : d))), []);
  const deleteDb = useCallback((id: string) => setDbs((ds) => ds.filter((d) => d.id !== id)), []);

  /* AI assistants */
  const [assistants, setAssistants] = useState<Assistant[]>([]);
  const attachAssistant = useCallback(
    (a: Omit<Assistant, "requests" | "lastUsed">) => {
      setAssistants((list) => [...list, { ...a, requests: 0, lastUsed: M.nowIso() }]);
      addActivity(`${a.name} attached (${a.model})`, "ok");
      toast(`${a.name} attached`, `${a.model} is now available across the panel`, "ok");
    },
    [addActivity, toast]
  );
  const updateAssistant = useCallback((id: string, patch: Partial<Assistant>) => setAssistants((l) => l.map((a) => (a.id === id ? { ...a, ...patch } : a))), []);
  const detachAssistant = useCallback(
    (id: string) => {
      setAssistants((l) => l.filter((a) => a.id !== id));
      addActivity("AI assistant detached", "warn");
      toast("Assistant detached", "Its API key was removed from this panel", "info");
    },
    [addActivity, toast]
  );

  /* real mail actions */
  const addEmail = useCallback(
    (e: Omit<EmailAccount, "id" | "used" | "forwarders" | "status">) => {
      apiFetch<{ email: EmailAccount }>("/api/mail", {
        method: "POST",
        body: JSON.stringify({ address: e.address, quota: e.quota }),
      })
        .then((res) => {
          setEmails((l) => [res.email, ...l]);
          addActivity(`Mailbox ${e.address} created`, "ok");
          toast(`Mailbox ${e.address} created`, "Saved in server mail directory", "ok");
        })
        .catch((err) => toast("Mailbox failed", err.message, "bad"));
    },
    [addActivity, toast]
  );
  const updateEmail = useCallback((id: string, patch: Partial<EmailAccount>) => setEmails((l) => l.map((e) => (e.id === id ? { ...e, ...patch } : e))), []);
  const deleteEmail = useCallback(
    (id: string) => {
      setEmails((l) => l.filter((e) => e.id !== id));
      apiFetch(`/api/mail/${id}`, { method: "DELETE" }).catch(() => {});
    },
    []
  );

  /* cron */
  const [crons, setCrons] = useState<CronJob[]>([]);
  const addCron = useCallback((c: Omit<CronJob, "id" | "lastRun" | "status">) => {
    setCrons((l) => [{ ...c, id: M.uid(), lastRun: "never", status: "active" }, ...l]);
  }, []);
  const updateCron = useCallback((id: string, patch: Partial<CronJob>) => setCrons((l) => l.map((c) => (c.id === id ? { ...c, ...patch } : c))), []);
  const deleteCron = useCallback((id: string) => setCrons((l) => l.filter((c) => c.id !== id)), []);

  /* backups */
  const [backups, setBackups] = useState<Backup[]>([]);
  const addBackup = useCallback((b: Omit<Backup, "id" | "createdAt" | "status">) => {
    const id = M.uid();
    setBackups((l) => [{ ...b, id, createdAt: M.nowIso(), status: "completed" }, ...l]);
    return id;
  }, []);
  const updateBackup = useCallback((id: string, patch: Partial<Backup>) => setBackups((l) => l.map((b) => (b.id === id ? { ...b, ...patch } : b))), []);

  const saveStudio = useCallback(
    async (patch: Partial<StudioConfig>) => {
      const next = { ...studio, ...patch };
      const res = await apiFetch<{ studio: StudioConfig }>("/api/studio", {
        method: "PUT",
        body: JSON.stringify(next),
      });
      setStudio({ ...DEFAULT_STUDIO, ...res.studio });
    },
    [studio]
  );

  const resetStudio = useCallback(async () => {
    const res = await apiFetch<{ studio: StudioConfig }>("/api/studio/reset", { method: "POST" });
    setStudio({ ...DEFAULT_STUDIO, ...res.studio });
  }, []);

  const value = useMemo<PanelValue>(
    () => ({
      loggedIn, login, logout, user, setUser, theme, setTheme: setThemeState, page, params, navigate,
      sidebarCollapsed, setSidebarCollapsed, mobileNavOpen, setMobileNavOpen, metrics, liveStats,
      domains, addDomain, updateDomain, toggleDomain, deleteDomain, certs, addCert, updateCert, deleteCert,
      dbs, addDb, updateDb, deleteDb, assistants, attachAssistant, updateAssistant, detachAssistant,
      emails, addEmail, updateEmail, deleteEmail, crons, addCron, updateCron, deleteCron,
      backups, addBackup, updateBackup, activity, addActivity, notifications, markAllRead,
      toasts, toast, dismissToast, aiOpen, setAiOpen, prefs, setPrefs, studio, saveStudio, resetStudio,
    }),
    [
      loggedIn, login, logout, user, theme, page, params, navigate, sidebarCollapsed, mobileNavOpen, metrics, liveStats,
      domains, addDomain, updateDomain, toggleDomain, deleteDomain, certs, addCert, updateCert, deleteCert,
      dbs, addDb, updateDb, deleteDb, assistants, attachAssistant, updateAssistant, detachAssistant,
      emails, addEmail, updateEmail, deleteEmail, crons, addCron, updateCron, deleteCron,
      backups, addBackup, updateBackup, activity, addActivity, notifications, markAllRead,
      toasts, toast, dismissToast, aiOpen, prefs, setPrefs, studio, saveStudio, resetStudio,
    ]
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePanel() {
  const v = useContext(Ctx);
  if (!v) throw new Error("usePanel must be used inside PanelProvider");
  return v;
}