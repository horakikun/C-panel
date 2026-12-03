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

export interface NavParams {
  [k: string]: string | boolean | number | undefined;
}

export type NewDomain = Pick<Domain, "name" | "root" | "php" | "server" | "app" | "forceHttps" | "hsts" | "backup"> & { ssl: boolean };
export type NewCert = Pick<Cert, "domainId" | "domain" | "keyType" | "validDays" | "autoRenew" | "status" | "issuer" | "sans">;
export type NewDb = Pick<Database, "name" | "kind" | "charset" | "users" | "hosts">;

export interface PanelValue {
  loggedIn: boolean;
  login: (username: string, remember: boolean) => void;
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

const defaultPrefs: Prefs = {
  refresh: true,
  interval: 2000,
  sslAlerts: true,
  loginAlerts: true,
  backupAlerts: true,
  billingAlerts: false,
  twoFactor: false,
  ipWhitelist: ["103.87.44.0/24"],
};

export function PanelProvider({ children }: { children: ReactNode }) {
  const [loggedIn, setLoggedIn] = useState<boolean>(() => {
    try {
      return !!localStorage.getItem("horeki-session");
    } catch {
      return false;
    }
  });
  const [user, setUser] = useState<User>(M.user);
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

  /* toasts + activity first (used by everything else) */
  const [toasts, setToasts] = useState<Toast[]>([]);
  const toastSeq = useRef(0);
  const toast = useCallback((title: string, desc?: string, tone: Toast["tone"] = "ok") => {
    const id = `t${++toastSeq.current}`;
    setToasts((t) => [...t.slice(-3), { id, title, desc, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200);
  }, []);
  const dismissToast = useCallback((id: string) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const [activity, setActivity] = useState<Activity[]>(() => M.initialActivity());
  const addActivity = useCallback((text: string, tone: Activity["tone"] = "info") => {
    setActivity((a) => [{ id: M.uid(), time: M.nowIso(), text, tone }, ...a].slice(0, 30));
  }, []);

  const [notifications, setNotifications] = useState<Notification[]>(() => M.initialNotifications());
  const markAllRead = useCallback(() => setNotifications((n) => n.map((x) => ({ ...x, read: true }))), []);

  /* auth */
  const login = useCallback(
    (username: string, remember: boolean) => {
      setUser({ ...M.user, username });
      setLoggedIn(true);
      setPage("overview");
      setParams({});
      try {
        if (remember) localStorage.setItem("horeki-session", username);
      } catch {
        /* ignore */
      }
      addActivity(`${username} signed in from 45.13.209.18`, "ok");
    },
    [addActivity]
  );
  const logout = useCallback(() => {
    try {
      localStorage.removeItem("horeki-session");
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

  /* live metrics */
  const [metrics, setMetrics] = useState<Metrics>(() => M.seedMetrics());
  const [prefs, setPrefsState] = useState<Prefs>(defaultPrefs);
  const setPrefs = useCallback((patch: Partial<Prefs>) => setPrefsState((p) => ({ ...p, ...patch })), []);
  useEffect(() => {
    if (!loggedIn || !prefs.refresh) return;
    const id = setInterval(() => setMetrics((m) => M.tickMetrics(m)), prefs.interval);
    return () => clearInterval(id);
  }, [loggedIn, prefs.refresh, prefs.interval]);

  /* domains */
  const [domains, setDomains] = useState<Domain[]>(() => M.initialDomains());
  const addDomain = useCallback(
    (input: NewDomain) => {
      const id = M.uid();
      const d: Domain = {
        ...input,
        id,
        status: "provisioning",
        ssl: false,
        disk: 0.3,
        bandwidth: 0,
        createdAt: M.nowIso(),
        dns: M.defaultDns(input.name),
      };
      setDomains((ds) => [d, ...ds]);
      addActivity(`${input.name} added · provisioning started`, "info");
      if (input.ssl) {
        const cert: Cert = {
          id: M.uid(),
          domainId: id,
          domain: input.name,
          issuer: "Let's Encrypt R12",
          keyType: "ECDSA P-256",
          issuedDaysAgo: 0,
          validDays: 90,
          autoRenew: true,
          status: "issuing",
          serial: M.randomSerial(),
          sans: [input.name, `www.${input.name}`],
          protocols: ["TLS 1.2", "TLS 1.3"],
          grade: "A+",
        };
        setCerts((cs) => [cert, ...cs]);
      }
      setTimeout(() => {
        setDomains((ds) => ds.map((x) => (x.id === id ? { ...x, status: "active", ssl: input.ssl } : x)));
        setCerts((cs) => cs.map((c) => (c.domainId === id ? { ...c, status: "active" } : c)));
        addActivity(`${input.name} is live${input.ssl ? " · SSL issued" : ""}`, "ok");
        toast(`${input.name} is live`, input.ssl ? "Let's Encrypt certificate installed" : `Point the A record to ${M.SPECS.ipv4}`, "ok");
      }, 5500);
      return id;
    },
    [addActivity, toast]
  );
  const updateDomain = useCallback((id: string, patch: Partial<Domain>) => setDomains((ds) => ds.map((d) => (d.id === id ? { ...d, ...patch } : d))), []);
  const deleteDomain = useCallback((id: string) => {
    setDomains((ds) => ds.filter((d) => d.id !== id));
    setCerts((cs) => cs.filter((c) => c.domainId !== id));
  }, []);

  /* certificates */
  const [certs, setCerts] = useState<Cert[]>(() => M.initialCerts());
  const addCert = useCallback(
    (c: NewCert) => {
      const id = M.uid();
      const cert: Cert = { ...c, id, serial: M.randomSerial(), issuedDaysAgo: 0, protocols: ["TLS 1.2", "TLS 1.3"], grade: "A+" };
      setCerts((cs) => [cert, ...cs]);
      if (c.status === "issuing") {
        setTimeout(() => {
          setCerts((cs) => cs.map((x) => (x.id === id ? { ...x, status: "active" } : x)));
          setDomains((ds) => ds.map((d) => (d.id === c.domainId ? { ...d, ssl: true } : d)));
          addActivity(`SSL certificate issued for ${c.domain}`, "ok");
          toast(`SSL issued for ${c.domain}`, "Certificate installed · HTTPS enabled", "ok");
        }, 4000);
      } else {
        setDomains((ds) => ds.map((d) => (d.id === c.domainId ? { ...d, ssl: true } : d)));
      }
      return id;
    },
    [addActivity, toast]
  );
  const updateCert = useCallback((id: string, patch: Partial<Cert>) => setCerts((cs) => cs.map((c) => (c.id === id ? { ...c, ...patch } : c))), []);
  const deleteCert = useCallback((id: string) => {
    setCerts((cs) => {
      const c = cs.find((x) => x.id === id);
      if (c) setDomains((ds) => ds.map((d) => (d.id === c.domainId ? { ...d, ssl: false } : d)));
      return cs.filter((x) => x.id !== id);
    });
  }, []);

  /* databases */
  const [dbs, setDbs] = useState<Database[]>(() => M.initialDbs());
  const addDb = useCallback(
    (input: NewDb) => {
      const id = M.uid();
      const db: Database = { ...input, id, size: 2.4, status: "running", tables: [], createdAt: M.nowIso() };
      setDbs((ds) => [db, ...ds]);
      addActivity(`Database ${input.name} created (${input.kind})`, "ok");
      toast(`Database ${input.name} created`, input.users.length ? `User ${input.users[0].name} granted access` : "No user assigned yet", "ok");
      return id;
    },
    [addActivity, toast]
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

  /* mail */
  const [emails, setEmails] = useState<EmailAccount[]>(() => M.initialEmails());
  const addEmail = useCallback(
    (e: Omit<EmailAccount, "id" | "used" | "forwarders" | "status">) => {
      setEmails((l) => [{ ...e, id: M.uid(), used: 0, forwarders: [], status: "active" }, ...l]);
      addActivity(`Mailbox ${e.address} created`, "ok");
      toast(`Mailbox ${e.address} created`, "Ready for IMAP/POP3 · mail.horeki.host", "ok");
    },
    [addActivity, toast]
  );
  const updateEmail = useCallback((id: string, patch: Partial<EmailAccount>) => setEmails((l) => l.map((e) => (e.id === id ? { ...e, ...patch } : e))), []);
  const deleteEmail = useCallback((id: string) => setEmails((l) => l.filter((e) => e.id !== id)), []);

  /* cron */
  const [crons, setCrons] = useState<CronJob[]>(() => M.initialCrons());
  const addCron = useCallback(
    (c: Omit<CronJob, "id" | "lastRun" | "status">) => {
      setCrons((l) => [{ ...c, id: M.uid(), lastRun: "never", status: "active" }, ...l]);
      toast("Cron job scheduled", c.expr, "ok");
    },
    [toast]
  );
  const updateCron = useCallback((id: string, patch: Partial<CronJob>) => setCrons((l) => l.map((c) => (c.id === id ? { ...c, ...patch } : c))), []);
  const deleteCron = useCallback((id: string) => setCrons((l) => l.filter((c) => c.id !== id)), []);

  /* backups */
  const [backups, setBackups] = useState<Backup[]>(() => M.initialBackups());
  const addBackup = useCallback(
    (b: Omit<Backup, "id" | "createdAt" | "status">) => {
      const id = M.uid();
      setBackups((l) => [{ ...b, id, createdAt: M.nowIso(), status: "running" }, ...l]);
      setTimeout(() => {
        setBackups((l) => l.map((x) => (x.id === id ? { ...x, status: "completed" } : x)));
        addActivity(`Backup ${b.name} completed (${M.fmtMB(b.size)})`, "ok");
        toast("Backup completed", `${b.name} · ${M.fmtMB(b.size)}`, "ok");
      }, 3800);
      return id;
    },
    [addActivity, toast]
  );
  const updateBackup = useCallback((id: string, patch: Partial<Backup>) => setBackups((l) => l.map((b) => (b.id === id ? { ...b, ...patch } : b))), []);

  const value = useMemo<PanelValue>(
    () => ({
      loggedIn, login, logout, user, setUser, theme, setTheme: setThemeState, page, params, navigate,
      sidebarCollapsed, setSidebarCollapsed, mobileNavOpen, setMobileNavOpen, metrics,
      domains, addDomain, updateDomain, deleteDomain, certs, addCert, updateCert, deleteCert,
      dbs, addDb, updateDb, deleteDb, assistants, attachAssistant, updateAssistant, detachAssistant,
      emails, addEmail, updateEmail, deleteEmail, crons, addCron, updateCron, deleteCron,
      backups, addBackup, updateBackup, activity, addActivity, notifications, markAllRead,
      toasts, toast, dismissToast, aiOpen, setAiOpen, prefs, setPrefs,
    }),
    [
      loggedIn, login, logout, user, theme, page, params, navigate, sidebarCollapsed, mobileNavOpen, metrics,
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
