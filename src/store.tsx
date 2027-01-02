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
  PanelCustomization,
  Prefs,
  Toast,
  User,
} from "./types";
import * as M from "./data/mock";
import { apiFetch, getToken, setToken } from "./utils/api";
import { DEFAULT_CUSTOMIZATION, applyCustomizationToDOM } from "./lib/themeEngine";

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
  disk: {
    totalBytes: number;
    usedBytes: number;
    freeBytes: number;
    percent: number;
    mount?: string;
    inodes?: { used: number; limit: number; percent: number; warning: boolean };
  };
  cgroup?: { cpuPct: number; ramMB: number; tasksMax: number };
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
  addEmail: (e: Omit<EmailAccount, "id" | "used" | "forwarders" | "status"> & { password?: string }) => void;
  updateEmail: (id: string, patch: Partial<EmailAccount>) => void;
  deleteEmail: (id: string) => void;
  crons: CronJob[];
  cronMeta: { synced: boolean; installed: boolean; running: boolean } | null;
  addCron: (c: Omit<CronJob, "id" | "lastRun" | "status" | "nextRun">) => void;
  updateCron: (id: string, patch: Partial<CronJob>) => void;
  deleteCron: (id: string) => void;
  refreshCrons: () => Promise<void>;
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
  customization: PanelCustomization;
  setCustomization: (c: PanelCustomization) => void;
  refreshBackups: () => Promise<void>;
  refreshDbs: () => Promise<void>;
  refreshCerts: () => Promise<void>;
  refreshAssistants: () => Promise<void>;
}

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
  docker: "/docker",
  software: "/software",
  cron: "/cron",
  logs: "/logs",
  terminal: "/terminal",
  cloudflare: "/cloudflare",
  projects: "/projects",
  analytics: "/analytics",
  security: "/security",
  customize: "/customize",
  settings: "/settings",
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
  docker: "Docker",
  software: "Software & PHP",
  cron: "Cron Jobs",
  logs: "Logs & Monitoring",
  terminal: "Terminal",
  cloudflare: "Cloudflare",
  projects: "Apps & Bots",
  analytics: "Traffic & Edge Analytics",
  security: "Security & Firewall",
  customize: "Panel Customization",
  settings: "Settings",
};

function pageFromPath(pathname: string): Page {
  const clean = pathname.replace(/\/+$/, "") || "/";
  for (const [pageKey, routePath] of Object.entries(PAGE_PATHS) as [Page, string][]) {
    if (routePath === clean) return pageKey;
  }
  return "overview";
}

const Ctx = createContext<PanelValue | null>(null);

const defaultCustomization: PanelCustomization = DEFAULT_CUSTOMIZATION;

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
      const raw = localStorage.getItem("horeki-user-obj");
      if (raw) return { ...M.user, ...JSON.parse(raw) };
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
  useEffect(() => {
    if (!loggedIn) return;
    apiFetch<{ user: Partial<User> }>("/api/auth/me")
      .then((res) => {
        if (res?.user?.username) {
          setUser((prev) => {
            const merged: User = {
              ...prev,
              ...res.user,
              role: res.user.role || prev.role,
              plan: res.user.role === "subuser" ? "Scoped Tenant" : "Self-Hosted Node",
            };
            try { localStorage.setItem("horeki-user-obj", JSON.stringify(merged)); } catch { /* ignore */ }
            return merged;
          });
        }
      })
      .catch(() => {});
  }, [loggedIn]);

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);

  /* real live server telemetry */
  const [metrics, setMetrics] = useState<Metrics>({ cpu: [], mem: [], rx: [], tx: [], cores: [] }); // real samples only — filled by /api/stats, never seeded
  const [liveStats, setLiveStats] = useState<LiveSystemStats | null>(null);
  const [prefs, setPrefsState] = useState<Prefs>(defaultPrefs);
  const [customization, setCustomizationState] = useState<PanelCustomization>(defaultCustomization);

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

  useEffect(() => {
    document.title = loggedIn ? `${customization.panelName} — ${PAGE_LABELS[page]}` : `${customization.panelName} — Sign In`;
  }, [loggedIn, page, customization.panelName]);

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
      const data = await apiFetch<{ token: string; user: Partial<User> & { username: string; email: string } }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      });
      setToken(data.token);
      const nextUser: User = {
        ...M.user,
        ...data.user,
        username: data.user.username,
        name: data.user.name || data.user.username,
        email: data.user.email,
        role: data.user.role || "System Administrator",
        plan: data.user.role === "subuser" ? "Scoped Tenant" : "Self-Hosted Node",
      };
      setUser(nextUser);
      setLoggedIn(true);
      const nextPage = data.user.role === "subuser" ? "overview" : (typeof window !== "undefined" ? pageFromPath(window.location.pathname) : "overview");
      setPage(nextPage);
      setParams({});
      try {
        localStorage.setItem("horeki-user-obj", JSON.stringify(nextUser));
        if (remember) localStorage.setItem("horeki-user", data.user.username);
      } catch {
        /* ignore */
      }
      addActivity(`${data.user.username} authenticated via Horeki API`, "ok");
    },
    [addActivity]
  );

  const logout = useCallback(() => {
    // Fire the server-side session revoke with the CURRENT token first
    // (apiFetch reads it synchronously), then always clear local state —
    // even if the request fails, the user must land back on the login page.
    void apiFetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    setToken(null);
    try {
      localStorage.removeItem("horeki-user");
      localStorage.removeItem("horeki-user-obj");
    } catch {
      /* ignore */
    }
    setLoggedIn(false);
    setAiOpen(false);
    setMobileNavOpen(false);
    setPage("overview");
    setParams({});
    try {
      if (window.location.pathname !== "/") window.history.pushState({}, "", "/");
    } catch {
      /* ignore */
    }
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

  const setCustomization = useCallback((c: PanelCustomization) => {
    const merged = { ...DEFAULT_CUSTOMIZATION, ...c };
    setCustomizationState(merged);
    applyCustomizationToDOM(merged);
  }, [setCustomizationState]);
  useEffect(() => {
    applyCustomizationToDOM(customization);
  }, [customization]);
  const setPrefs = useCallback((patch: Partial<Prefs>) => setPrefsState((p) => ({ ...p, ...patch })), []);

  const inodeAlertRef = useRef<boolean>(false);
  useEffect(() => {
    if (!loggedIn || !prefs.refresh) return;
    let active = true;
    let ticks = 0;
    const poll = async () => {
      try {
        const s = await apiFetch<LiveSystemStats>("/api/stats");
        if (!active) return;
        setLiveStats(s);
        const inodesWarn = Boolean(s.disk?.inodes?.warning || (s.disk?.inodes && s.disk.inodes.percent >= 90));
        if (inodesWarn && !inodeAlertRef.current) {
          inodeAlertRef.current = true;
          const pct = s.disk.inodes!.percent;
          toast("Inode Quota Warning (≥ 90%)", `${s.disk.inodes!.used.toLocaleString()} / ${s.disk.inodes!.limit.toLocaleString()} files used (${pct}%)`, "warn");
          setNotifications((n) => [
            {
              id: `inode-${Date.now()}`,
              title: "High Inode Usage",
              desc: `${pct}% of allocated file inode limit used (${s.disk.inodes!.used} / ${s.disk.inodes!.limit})`,
              time: M.nowIso(),
              tone: "warn" as const,
              read: false,
            },
            ...n,
          ].slice(0, 20));
        } else if (!inodesWarn) {
          inodeAlertRef.current = false;
        }
        setMetrics((m) => ({
          ...m,
          cpu: [...m.cpu.slice(-39), s.cpu.usagePercent ?? null],
          mem: [...m.mem.slice(-39), s.memory.percent ?? null],
          rx: [...m.rx.slice(-39), s.network.rxBps !== null && s.network.rxBps !== undefined ? (s.network.rxBps * 8) / 1e6 : null],
          tx: [...m.tx.slice(-39), s.network.txBps !== null && s.network.txBps !== undefined ? (s.network.txBps * 8) / 1e6 : null],
          cores: s.cpu.perCore && s.cpu.perCore.length ? s.cpu.perCore : m.cores,
        }));
        ticks += 1;
        if (ticks % 4 === 0) {
          apiFetch<{ user: Partial<User> }>("/api/auth/me")
            .then((res) => {
              if (!active || !res?.user?.username) return;
              setUser((prev) => {
                const merged: User = {
                  ...prev,
                  ...res.user,
                  role: res.user.role || prev.role,
                  plan: res.user.role === "subuser" ? "Scoped Tenant" : "Self-Hosted Node",
                };
                try { localStorage.setItem("horeki-user-obj", JSON.stringify(merged)); } catch { /* ignore */ }
                return merged;
              });
            })
            .catch(() => {});
        }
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

    void refreshCrons();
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
  const deleteCert = useCallback((id: string) => { setCerts((cs) => cs.filter((x) => x.id !== id)); apiFetch(`/api/ssl/${id}`, { method: "DELETE" }).catch(() => {}); }, []);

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
  const deleteDb = useCallback((id: string) => { setDbs((ds) => ds.filter((d) => d.id !== id)); apiFetch(`/api/databases/${id}`, { method: "DELETE" }).catch(() => {}); }, []);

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
      apiFetch(`/api/ai/assistants/${id}`, { method: "DELETE" }).catch(() => {});
      addActivity("AI assistant detached", "warn");
      toast("Assistant detached", "Its API key was removed from this panel", "info");
    },
    [addActivity, toast]
  );

  /* real mail actions */
  const addEmail = useCallback(
    (e: Omit<EmailAccount, "id" | "used" | "forwarders" | "status"> & { password?: string }) => {
      apiFetch<{ email: EmailAccount; syncNotes?: string[] }>("/api/mail", {
        method: "POST",
        body: JSON.stringify({ address: e.address, password: e.password, quota: e.quota }),
      })
        .then((res) => {
          setEmails((l) => [res.email, ...l]);
          addActivity(`Mailbox ${e.address} provisioned`, "ok");
          toast(`Mailbox ${e.address} ready`, res.syncNotes?.join(" · ") || "Saved & synced with mail stack", "ok");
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

  /* cron — real /api/crons (synced to /etc/cron.d/horeki-jobs on the server).
     Previously add/update/delete only mutated local state, so jobs created in
     the panel preview never reached the server (and vanished on reload). */
  const [crons, setCrons] = useState<CronJob[]>([]);
  const [cronMeta, setCronMeta] = useState<{ synced: boolean; installed: boolean; running: boolean } | null>(null);
  const refreshCrons = useCallback(async () => {
    try {
      const res = await apiFetch<{ crons: CronJob[]; cronSynced?: boolean; cronInstalled?: boolean; cronRunning?: boolean }>("/api/crons");
      setCrons(res.crons || []);
      setCronMeta({ synced: Boolean(res.cronSynced), installed: Boolean(res.cronInstalled), running: Boolean(res.cronRunning) });
    } catch { /* backend unreachable — keep last known list */ }
  }, []);
  const addCron = useCallback((c: Omit<CronJob, "id" | "lastRun" | "status" | "nextRun">) => {
    const tempId = M.uid();
    setCrons((l) => [{ ...c, id: tempId, lastRun: "never", status: "active", nextRun: "" }, ...l]);
    apiFetch<{ cron: CronJob }>("/api/crons", {
      method: "POST",
      body: JSON.stringify({ expr: c.expr, schedule: c.schedule, command: c.command, notify: c.notify }),
    })
      .then((res) => {
        if (res.cron) setCrons((l) => l.map((x) => (x.id === tempId ? res.cron : x)));
        void refreshCrons();
      })
      .catch((err) => {
        setCrons((l) => l.filter((x) => x.id !== tempId));
        toast("Cron job failed", err.message, "bad");
      });
  }, [refreshCrons, toast]);
  const updateCron = useCallback((id: string, patch: Partial<CronJob>) => {
    setCrons((l) => l.map((c) => (c.id === id ? { ...c, ...patch } : c)));
    apiFetch(`/api/crons/${id}`, { method: "PATCH", body: JSON.stringify(patch) })
      .then(() => void refreshCrons())
      .catch((err) => {
        toast("Cron update failed", err.message, "bad");
        void refreshCrons();
      });
  }, [refreshCrons, toast]);
  const deleteCron = useCallback((id: string) => {
    setCrons((l) => l.filter((c) => c.id !== id));
    apiFetch(`/api/crons/${id}`, { method: "DELETE" })
      .then(() => void refreshCrons())
      .catch((err) => {
        toast("Cron delete failed", err.message, "bad");
        void refreshCrons();
      });
  }, [refreshCrons, toast]);

  /* backups */
  const [backups, setBackups] = useState<Backup[]>([]);
  const addBackup = useCallback((b: Omit<Backup, "id" | "createdAt" | "status">) => {
    const id = M.uid();
    setBackups((l) => [{ ...b, id, createdAt: M.nowIso(), status: "completed" }, ...l]);
    return id;
  }, []);
  const updateBackup = useCallback((id: string, patch: Partial<Backup>) => setBackups((l) => l.map((b) => (b.id === id ? { ...b, ...patch } : b))), []);


  const refreshDbs = useCallback(async () => {
    try {
      const res = await apiFetch<{ databases: Database[] }>("/api/databases");
      setDbs(res.databases || []);
    } catch { /* ignore */ }
  }, []);

  const refreshBackups = useCallback(async () => {
    try {
      const res = await apiFetch<{ backups: Backup[] }>("/api/backups");
      setBackups(res.backups || []);
    } catch { /* ignore */ }
  }, []);

  const refreshCerts = useCallback(async () => {
    try {
      const res = await apiFetch<{ certs: Cert[] }>("/api/ssl");
      setCerts(res.certs || []);
    } catch { /* ignore */ }
  }, []);

  const refreshAssistants = useCallback(async () => {
    try {
      const res = await apiFetch<{ assistants: Assistant[] }>("/api/ai/assistants");
      setAssistants(res.assistants || []);
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    if (!loggedIn) return;
    let active = true;
    const init = async () => {
      if (!active) return;
      await refreshDbs();
      if (!active) return;
      await refreshBackups();
      if (!active) return;
      await refreshCerts();
      if (!active) return;
      await refreshAssistants();
      if (!active) return;
      void refreshCrons();
      apiFetch<{ customization: PanelCustomization }>("/api/customization")
        .then((r) => { if (r.customization && active) setCustomization(r.customization); })
        .catch(() => {});
    };
    init();
    return () => { active = false; };
  }, [loggedIn, refreshDbs, refreshBackups, refreshCerts, refreshAssistants, setCustomization]);

  const value = useMemo<PanelValue>(
    () => ({
      loggedIn, login, logout, user, setUser, theme, setTheme: setThemeState, page, params, navigate,
      sidebarCollapsed, setSidebarCollapsed, mobileNavOpen, setMobileNavOpen, metrics, liveStats,
      domains, addDomain, updateDomain, deleteDomain, certs, addCert, updateCert, deleteCert,
      dbs, addDb, updateDb, deleteDb, assistants, attachAssistant, updateAssistant, detachAssistant,
      emails, addEmail, updateEmail, deleteEmail, crons, cronMeta, addCron, updateCron, deleteCron, refreshCrons,
      backups, addBackup, updateBackup, activity, addActivity, notifications, markAllRead,
      toasts, toast, dismissToast, aiOpen, setAiOpen, prefs, setPrefs, customization, setCustomization, refreshBackups, refreshDbs, refreshCerts, refreshAssistants,
    }),
    [
      loggedIn, login, logout, user, theme, page, params, navigate, sidebarCollapsed, mobileNavOpen, metrics, liveStats,
      domains, addDomain, updateDomain, deleteDomain, certs, addCert, updateCert, deleteCert,
      dbs, addDb, updateDb, deleteDb, assistants, attachAssistant, updateAssistant, detachAssistant,
      emails, addEmail, updateEmail, deleteEmail, crons, cronMeta, addCron, updateCron, deleteCron, refreshCrons,
      backups, addBackup, updateBackup, activity, addActivity, notifications, markAllRead,
      toasts, toast, dismissToast, aiOpen, prefs, setPrefs, customization, setCustomization, refreshBackups, refreshDbs, refreshCerts, refreshAssistants,
    ]
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePanel() {
  const v = useContext(Ctx);
  if (!v) throw new Error("usePanel must be used inside PanelProvider");
  return v;
}