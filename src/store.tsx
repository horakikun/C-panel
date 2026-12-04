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
  cpu: { model: string; cores: number; usagePercent: number; loadAvg: number[] };
  memory: { totalBytes: number; usedBytes: number; freeBytes: number; percent: number };
  disk: { totalBytes: number; usedBytes: number; freeBytes: number; percent: number };
  network: { rxBytes: number; txBytes: number };
}

export type NewDomain = Pick<Domain, "name" | "root" | "php" | "server" | "app" | "forceHttps" | "hsts" | "backup"> & { ssl: boolean };
export type NewCert = Pick<Cert, "domainId" | "domain" | "keyType" | "validDays" | "autoRenew" | "status" | "issuer" | "sans">;
export type NewDb = Pick<Database, "name" | "kind" | "charset" | "users" | "hosts">;

export interface PanelValue {
  loggedIn: boolean;
  /** true right after the first sign-in on a fresh install (seed password). */
  mustChangePassword: boolean;
  login: (username: string, password: string, remember: boolean) => Promise<void>;
  changePassword: (currentPassword: string, newPassword: string) => Promise<void>;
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
}

const Ctx = createContext<PanelValue | null>(null);

/** Shallow compare of the two stats payloads the poll publishes. */
function sameStats(a: LiveSystemStats | null, b: LiveSystemStats | null) {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.cpu.usagePercent === b.cpu.usagePercent &&
    a.memory.percent === b.memory.percent &&
    a.memory.usedBytes === b.memory.usedBytes &&
    a.disk.usedBytes === b.disk.usedBytes &&
    a.network.rxBytes === b.network.rxBytes &&
    a.network.txBytes === b.network.txBytes &&
    a.uptimeSeconds === b.uptimeSeconds &&
    a.hostname === b.hostname
  );
}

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
  const [mustChangePassword, setMustChangePassword] = useState(false);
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

  const [page, setPage] = useState<Page>("overview");
  const [params, setParams] = useState<NavParams>({});
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);

  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);
  const toastTimers = useRef(new Set<number>());
  useEffect(
    () => () => {
      for (const id of toastTimers.current) window.clearTimeout(id);
      toastTimers.current.clear();
    },
    []
  );
  const toast = useCallback((title: string, desc?: string, tone: Toast["tone"] = "ok") => {
    const id = `t${++toastSeq.current}`;
    // Keep at most 4 on screen: a burst of failures (one per failed request) used
    // to stack a toast per call, each with its own 4.2 s timer.
    setToasts((t) => [...t.slice(-3), { id, title, desc, tone }]);
    const timer = window.setTimeout(() => {
      toastTimers.current.delete(timer);
      setToasts((t) => t.filter((x) => x.id !== id));
    }, 4200);
    toastTimers.current.add(timer);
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
      const data = await apiFetch<{ token: string; user: { username: string; email: string }; mustChangePassword?: boolean }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ username, password }),
      });
      setToken(data.token);
      setUser({ ...M.user, username: data.user.username, email: data.user.email, plan: "Self-Hosted Node" });
      setMustChangePassword(data.mustChangePassword === true);
      setLoggedIn(true);
      setPage("overview");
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

  const changePassword = useCallback(async (currentPassword: string, newPassword: string) => {
    await apiFetch("/api/auth/change-password", {
      method: "POST",
      body: JSON.stringify({ currentPassword, newPassword }),
    });
    setMustChangePassword(false);
  }, []);

  const logout = useCallback(() => {
    apiFetch("/api/auth/logout", { method: "POST" }).catch(() => {});
    setToken(null);
    setMustChangePassword(false);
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
    try {
      window.scrollTo({ top: 0 });
    } catch {
      /* ignore */
    }
  }, []);

  /* real live server telemetry */
  const [metrics, setMetrics] = useState<Metrics>(() => M.seedMetrics());
  const [liveStats, setLiveStats] = useState<LiveSystemStats | null>(null);
  const [prefs, setPrefsState] = useState<Prefs>(defaultPrefs);
  const setPrefs = useCallback((patch: Partial<Prefs>) => setPrefsState((p) => ({ ...p, ...patch })), []);

  useEffect(() => {
    if (!loggedIn || !prefs.refresh) return;
    let active = true;
    let busy = false;
    const poll = async () => {
      // A slow or unreachable API must not stack requests: with a 1 s interval
      // and a 30 s DNS/TLS stall the old code queued 30 fetches and re-rendered
      // every subscriber on each one. Skip a tick while one is still open.
      if (busy) return;
      if (typeof document !== "undefined" && document.hidden) return;
      busy = true;
      try {
        const s = await apiFetch<LiveSystemStats>("/api/stats", { timeoutMs: 10_000 });
        if (!active) return;
        // Every subscriber (the whole dashboard) re-renders when these change.
        // Only publish when something actually differs, so a poll that returns
        // the same snapshot — or the same idle CPU — costs zero renders.
        setLiveStats((prev) => (sameStats(prev, s) ? prev : s));
        setMetrics((m) => {
          const cpu = [...m.cpu.slice(1), s.cpu.usagePercent];
          const mem = [...m.mem.slice(1), s.memory.percent];
          if (m.cpu[m.cpu.length - 1] === s.cpu.usagePercent && m.mem[m.mem.length - 1] === s.memory.percent) return m;
          return {
            ...m,
            cpu,
            mem,
            cores: Array.from({ length: Math.min(s.cpu.cores, 16) }, (_, idx) =>
              Math.min(100, Math.max(1, Math.round(s.cpu.usagePercent + ((idx % 3) - 1) * 4)))
            ),
          };
        });
      } catch {
        if (!getToken() && active) setLoggedIn(false);
      } finally {
        busy = false;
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

  // Depend on the two IP *strings*, not on liveStats. The stats poll hands back a
  // fresh object every 2 s, and the old deps (`liveStats?.ips?.publicIpv4`) looked
  // stable but the effect still re-ran whenever that object identity was part of
  // the render — worst case two full dataset reads per poll, forever.
  const publicIp = liveStats?.ips?.publicIpv4 ?? "";
  const localIp = liveStats?.ips?.localIpv4 ?? "";

  useEffect(() => {
    if (!loggedIn) return;
    const realIp = publicIp || localIp || "127.0.0.1";

    apiFetch<{ domains: Array<{ id: string; domain: string; root: string; phpVersion: string; ssl: boolean; status: string; createdAt: string }> }>("/api/domains", { timeoutMs: 15_000 })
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

    apiFetch<{ emails: EmailAccount[] }>("/api/mail", { timeoutMs: 15_000 })
      .then((res) => setEmails(res.emails || []))
      .catch(() => {});
  }, [loggedIn, publicIp, localIp]);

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
      setDomains((ds) => ds.filter((d) => d.id !== id));
      apiFetch(`/api/domains/${id}`, { method: "DELETE" })
        .then(() => toast("Domain removed", "Nginx config deleted & reloaded", "info"))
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

  const value = useMemo<PanelValue>(
    () => ({
      loggedIn, mustChangePassword, login, changePassword, logout, user, setUser, theme, setTheme: setThemeState, page, params, navigate,
      sidebarCollapsed, setSidebarCollapsed, mobileNavOpen, setMobileNavOpen, metrics, liveStats,
      domains, addDomain, updateDomain, deleteDomain, certs, addCert, updateCert, deleteCert,
      dbs, addDb, updateDb, deleteDb, assistants, attachAssistant, updateAssistant, detachAssistant,
      emails, addEmail, updateEmail, deleteEmail, crons, addCron, updateCron, deleteCron,
      backups, addBackup, updateBackup, activity, addActivity, notifications, markAllRead,
      toasts, toast, dismissToast, aiOpen, setAiOpen, prefs, setPrefs,
    }),
    [
      loggedIn, mustChangePassword, login, changePassword, logout, user, theme, page, params, navigate, sidebarCollapsed, mobileNavOpen, metrics, liveStats,
      domains, addDomain, updateDomain, deleteDomain, certs, addCert, updateCert, deleteCert,
      dbs, addDb, updateDb, deleteDb, assistants, attachAssistant, updateAssistant, detachAssistant,
      emails, addEmail, updateEmail, deleteEmail, crons, addCron, updateCron, deleteCron,
      backups, addBackup, updateBackup, activity, addActivity, notifications, markAllRead,
      toasts, toast, dismissToast, aiOpen, prefs, setPrefs,
    ]
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function usePanel() {
  const v = useContext(Ctx);
  if (!v) throw new Error("usePanel must be used inside PanelProvider");
  return v;
}