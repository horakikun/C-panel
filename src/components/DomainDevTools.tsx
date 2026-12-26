import { useCallback, useEffect, useState } from "react";
import { CopyCheck, Cpu, Database, Download, GitBranch, Package, Play, RefreshCw, Rocket, Save, ShieldCheck, Trash2 } from "lucide-react";
import { apiFetch, errorMessage } from "../utils/api";
import { usePanel } from "../store";
import type { Domain } from "../types";
import { Badge, Button, Card, CopyButton, Field, Input, Select, Toggle } from "./ui";

interface RuntimeOption {
  version: string;
  socket?: string;
  socketReady?: boolean;
  bin?: string;
  source?: string;
}

interface GitConfig {
  repoUrl: string;
  branch: string;
  buildCommand: string;
  restartCommand: string;
  webhookSecret: string;
  webhookPath?: string;
  lastDeployAt: string | null;
  lastStatus: string;
  logs: Array<{ time: string; status: string; trigger?: string; output: string }>;
}

interface CacheInfo {
  redisInstalled: boolean;
  redisRunning: boolean;
  memcachedRunning: boolean;
  isWordPress: boolean;
  wpCacheDefined: boolean;
  enabled: boolean;
  provider: "redis" | "memcached";
  prefix: string;
}

interface WordPressStatus {
  version: string;
  autoUpdate: boolean;
  xmlRpcBlocked: boolean;
  plugins: string[];
  themes: string[];
}

export function DomainDevTools({ domain, onChanged }: { domain: Domain; onChanged?: () => void }) {
  const p = usePanel();
  const isSubuser = p.user.role === "subuser";
  const origin = typeof window !== "undefined" ? window.location.origin : "";

  // 1. Runtime Switcher
  const [runtimes, setRuntimes] = useState<{ php: RuntimeOption[]; node: RuntimeOption[]; python: RuntimeOption[] }>({ php: [], node: [], python: [] });
  const [rtType, setRtType] = useState<"php" | "node" | "python" | "static">(domain.php === "None" ? "static" : "php");
  const [rtVersion, setRtVersion] = useState(domain.php === "None" ? "" : domain.php || "8.3");
  const [proxyPort, setProxyPort] = useState("3000");
  const [savingRt, setSavingRt] = useState(false);

  // 2. Git Auto-Deploy
  const [git, setGit] = useState<GitConfig>({
    repoUrl: "",
    branch: "main",
    buildCommand: "npm run build",
    restartCommand: "",
    webhookSecret: "",
    lastDeployAt: null,
    lastStatus: "idle",
    logs: [],
  });
  const [savingGit, setSavingGit] = useState(false);
  const [deployingGit, setDeployingGit] = useState(false);

  // 3. Staging
  const [stagingBusy, setStagingBusy] = useState(false);

  // 4. Redis / Memcached Cache
  const [cache, setCache] = useState<CacheInfo | null>(null);
  const [cacheBusy, setCacheBusy] = useState(false);

  // 5. 1-Click App Installer (WordPress, Ghost, Nextcloud)
  const [installedApp, setInstalledApp] = useState<{ id: string; installedAt?: string; dbName?: string; autoUpdate?: boolean } | null>(null);
  const [wpStatus, setWpStatus] = useState<WordPressStatus | null>(null);
  const [appPick, setAppPick] = useState<"wordpress" | "ghost" | "nextcloud">("wordpress");
  const [installingApp, setInstallingApp] = useState(false);

  const loadAll = useCallback(async () => {
    try {
      const [rtRes, gitRes, cacheRes, appRes] = await Promise.all([
        apiFetch<{ php: RuntimeOption[]; node: RuntimeOption[]; python: RuntimeOption[] }>("/api/runtimes"),
        apiFetch<{ git: GitConfig }>(`/api/domains/${encodeURIComponent(domain.id)}/git`),
        apiFetch<CacheInfo>(`/api/domains/${encodeURIComponent(domain.id)}/cache`),
        apiFetch<{ installedApp: { id: string; installedAt?: string; dbName?: string; autoUpdate?: boolean } | null; wordpress: WordPressStatus | null }>(`/api/domains/${encodeURIComponent(domain.id)}/app`),
      ]);
      setRuntimes({ php: rtRes.php || [], node: rtRes.node || [], python: rtRes.python || [] });
      if (gitRes?.git) setGit(gitRes.git);
      if (cacheRes) setCache(cacheRes);
      if (appRes) {
        setInstalledApp(appRes.installedApp || null);
        setWpStatus(appRes.wordpress || null);
      }
    } catch {
      /* ignore */
    }
  }, [domain.id]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const applyRuntime = async () => {
    setSavingRt(true);
    try {
      await apiFetch(`/api/domains/${encodeURIComponent(domain.id)}/runtime`, {
        method: "PUT",
        body: JSON.stringify({
          runtimeType: rtType,
          version: rtVersion,
          proxyPort: rtType === "node" || rtType === "python" ? Number(proxyPort) : undefined,
        }),
      });
      p.updateDomain(domain.id, { php: rtType === "php" ? rtVersion : "None" });
      p.toast("Runtime switched", `${domain.name} updated & Nginx reloaded`, "ok");
    } catch (err) {
      p.toast("Runtime switch failed", errorMessage(err), "bad");
    } finally {
      setSavingRt(false);
    }
  };

  const saveGitConfig = async (regen = false) => {
    setSavingGit(true);
    try {
      const res = await apiFetch<{ git: GitConfig }>(`/api/domains/${encodeURIComponent(domain.id)}/git`, {
        method: "PUT",
        body: JSON.stringify({
          repoUrl: git.repoUrl,
          branch: git.branch,
          buildCommand: git.buildCommand,
          restartCommand: git.restartCommand,
          regenerateSecret: regen,
        }),
      });
      setGit(res.git);
      p.toast("Git auto-deploy saved", "Webhook endpoint & HMAC secret ready", "ok");
    } catch (err) {
      p.toast("Save failed", errorMessage(err), "bad");
    } finally {
      setSavingGit(false);
    }
  };

  const triggerDeploy = async () => {
    setDeployingGit(true);
    try {
      const res = await apiFetch<{ git: GitConfig }>(`/api/domains/${encodeURIComponent(domain.id)}/git/deploy`, {
        method: "POST",
      });
      setGit(res.git);
      p.toast("Deploy succeeded", `${domain.name} updated with zero-downtime reload`, "ok");
    } catch (err) {
      p.toast("Deploy failed", errorMessage(err), "bad");
      await loadAll();
    } finally {
      setDeployingGit(false);
    }
  };

  const createStaging = async () => {
    setStagingBusy(true);
    try {
      const res = await apiFetch<{ stagingDomain: { domain: string } }>(`/api/domains/${encodeURIComponent(domain.id)}/staging`, {
        method: "POST",
      });
      p.toast("Staging site created", `${res.stagingDomain.domain} cloned with Nginx vhost`, "ok");
      onChanged?.();
    } catch (err) {
      p.toast("Staging failed", errorMessage(err), "bad");
    } finally {
      setStagingBusy(false);
    }
  };

  const pushToLive = async () => {
    if (!window.confirm(`Push ${domain.name} to live? An automatic pre-push backup snapshot will be created first.`)) return;
    setStagingBusy(true);
    try {
      const res = await apiFetch<{ backupName: string; pushedTo: string }>(`/api/domains/${encodeURIComponent(domain.id)}/staging/push`, {
        method: "POST",
      });
      p.toast("Pushed Staging to Live", `${res.pushedTo} updated (backup: ${res.backupName})`, "ok");
      onChanged?.();
    } catch (err) {
      p.toast("Push failed", errorMessage(err), "bad");
    } finally {
      setStagingBusy(false);
    }
  };

  const toggleCache = async (enabled: boolean) => {
    setCacheBusy(true);
    try {
      await apiFetch(`/api/domains/${encodeURIComponent(domain.id)}/cache`, {
        method: "PUT",
        body: JSON.stringify({ enabled, provider: cache?.provider || "redis" }),
      });
      setCache((c) => (c ? { ...c, enabled } : c));
      p.toast(`Object cache ${enabled ? "enabled" : "disabled"}`, cache?.isWordPress ? "wp-config.php updated" : domain.name, "ok");
    } catch (err) {
      p.toast("Cache update failed", errorMessage(err), "bad");
    } finally {
      setCacheBusy(false);
    }
  };

  const flushCache = async () => {
    setCacheBusy(true);
    try {
      const res = await apiFetch<{ flushedKeys: number; prefix: string }>(`/api/domains/${encodeURIComponent(domain.id)}/cache/flush`, {
        method: "POST",
      });
      p.toast("Cache flushed", `Cleared ${res.flushedKeys} keys (${res.prefix}*)`, "ok");
    } catch (err) {
      p.toast("Flush failed", errorMessage(err), "bad");
    } finally {
      setCacheBusy(false);
    }
  };

  const installRedis = async () => {
    setCacheBusy(true);
    try {
      await apiFetch("/api/cache/install-redis", { method: "POST" });
      p.toast("Redis installed & running", "redis-server active on 127.0.0.1:6379", "ok");
      await loadAll();
    } catch (err) {
      p.toast("Redis setup failed", errorMessage(err), "bad");
    } finally {
      setCacheBusy(false);
    }
  };

  const installOneClickApp = async () => {
    setInstallingApp(true);
    try {
      const res = await apiFetch<{ database: { name: string; backend: string } }>(
        `/api/domains/${encodeURIComponent(domain.id)}/install-app`,
        { method: "POST", body: JSON.stringify({ app: appPick }) }
      );
      p.toast(`${appPick.toUpperCase()} installed`, `DB ${res.database?.name} (${res.database?.backend}) configured & hardened`, "ok");
      await loadAll();
    } catch (err) {
      p.toast("App install failed", errorMessage(err), "bad");
    } finally {
      setInstallingApp(false);
    }
  };

  const toggleWpAutoUpdate = async (autoUpdate: boolean) => {
    try {
      await apiFetch(`/api/domains/${encodeURIComponent(domain.id)}/app/wordpress`, {
        method: "PUT",
        body: JSON.stringify({ autoUpdate }),
      });
      setWpStatus((w) => (w ? { ...w, autoUpdate } : w));
      p.toast(`WordPress Auto-Update ${autoUpdate ? "enabled" : "disabled"}`, "wp-config.php updated", "ok");
    } catch (err) {
      p.toast("Update failed", errorMessage(err), "bad");
    }
  };

  const isStaging = domain.name.startsWith("staging.");
  const webhookUrl = `${origin}/api/webhooks/git/${domain.id}`;

  return (
    <div className="space-y-5 anim-fade-in">
      {/* 0. 1-Click App Installer (WordPress, Ghost, Nextcloud) */}
      <Card className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-sm font-semibold text-fg flex items-center gap-2">
              <Package className="h-4 w-4 text-accent" /> 1-Click App Installer
            </p>
            <p className="text-xs text-fg-3 mt-0.5">
              Auto-provisions database + user, hardens permissions &amp; blocks WordPress XML-RPC.
            </p>
          </div>
          {installedApp && <Badge tone="ok" dot>{installedApp.id}</Badge>}
        </div>

        <div className="flex flex-wrap items-end gap-2">
          <Field label="Application" className="flex-1 min-w-[200px]">
            <Select
              ariaLabel="1-Click Application"
              h="sm"
              value={appPick}
              onChange={(v) => setAppPick(v as "wordpress" | "ghost" | "nextcloud")}
              options={[
                { value: "wordpress", label: "WordPress (PHP + MariaDB + Hardened)" },
                { value: "ghost", label: "Ghost CMS (Node.js + Nginx Proxy)" },
                { value: "nextcloud", label: "Nextcloud (Private Cloud Drive)" },
              ]}
            />
          </Field>
          <Button size="sm" icon={Download} loading={installingApp} onClick={() => void installOneClickApp()}>
            {installedApp?.id === appPick ? `Reinstall ${appPick}` : `Install ${appPick}`}
          </Button>
        </div>

        {wpStatus && (
          <div className="rounded-xl border border-line bg-field p-3 space-y-2 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <ShieldCheck className="h-3.5 w-3.5 text-ok" />
                <span className="font-medium text-fg">WordPress {wpStatus.version}</span>
                {wpStatus.xmlRpcBlocked && <Badge tone="ok">XML-RPC Blocked</Badge>}
              </div>
              <Toggle size="sm" checked={wpStatus.autoUpdate} onChange={(v) => void toggleWpAutoUpdate(v)} label="Auto-Update Core" />
            </div>
            <div className="flex flex-wrap gap-3 text-[11px] text-fg-3">
              <span>Plugins ({wpStatus.plugins.length}): <span className="font-mono text-fg-2">{wpStatus.plugins.join(", ") || "none"}</span></span>
              <span>Themes ({wpStatus.themes.length}): <span className="font-mono text-fg-2">{wpStatus.themes.join(", ") || "none"}</span></span>
            </div>
          </div>
        )}
      </Card>

      {/* 1. Per-Site Isolated Runtime Switcher */}
      <Card className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold text-fg flex items-center gap-2">
            <Cpu className="h-4 w-4 text-accent" /> Isolated Runtime Switcher
          </p>
          <Badge tone="neutral">Nginx vHost</Badge>
        </div>
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label="Runtime Type">
            <Select
              ariaLabel="Site runtime type"
              h="sm"
              value={rtType}
              onChange={(v) => {
                const next = v as "php" | "node" | "python" | "static";
                setRtType(next);
                if (next === "php" && runtimes.php[0]) setRtVersion(runtimes.php[0].version);
                if (next === "node" && runtimes.node[0]) setRtVersion(runtimes.node[0].version);
                if (next === "python" && runtimes.python[0]) setRtVersion(runtimes.python[0].version);
              }}
              options={[
                { value: "php", label: "PHP-FPM" },
                { value: "node", label: "Node.js (Proxy)" },
                { value: "python", label: "Python (Proxy)" },
                { value: "static", label: "Static HTML" },
              ]}
            />
          </Field>
          {rtType !== "static" && (
            <Field label="Detected Version">
              <Select
                ariaLabel="Runtime version"
                h="sm"
                value={rtVersion}
                onChange={setRtVersion}
                options={
                  rtType === "php"
                    ? (runtimes.php.length ? runtimes.php : [{ version: "8.3" }]).map((x) => ({
                        value: x.version,
                        label: `PHP ${x.version}${x.socketReady === false ? " (sock missing)" : ""}`,
                      }))
                    : rtType === "node"
                      ? (runtimes.node.length ? runtimes.node : [{ version: "22" }]).map((x) => ({
                          value: x.version,
                          label: `Node ${x.version}`,
                        }))
                      : (runtimes.python.length ? runtimes.python : [{ version: "3" }]).map((x) => ({
                          value: x.version,
                          label: `Python ${x.version}`,
                        }))
                }
              />
            </Field>
          )}
          {(rtType === "node" || rtType === "python") && (
            <Field label="App Port">
              <Input value={proxyPort} onChange={(e) => setProxyPort(e.target.value)} className="h-8 font-mono text-xs" placeholder="3000" />
            </Field>
          )}
        </div>
        <Button size="sm" icon={Save} loading={savingRt} onClick={() => void applyRuntime()}>
          Apply Runtime &amp; Reload Nginx
        </Button>
      </Card>

      {/* 2. 1-Click Staging & Cloning */}
      <Card className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-sm font-semibold text-fg flex items-center gap-2">
              <CopyCheck className="h-4 w-4 text-info" /> 1-Click Staging &amp; Cloning
            </p>
            <p className="text-xs text-fg-3 mt-0.5">
              {isStaging
                ? "Push validated staging files to live (auto-takes a pre-push .tar.gz backup snapshot first)."
                : `Clone files, Nginx vhost & database into staging.${domain.name}.`}
            </p>
          </div>
          {isStaging ? (
            <Button size="sm" icon={Rocket} loading={stagingBusy} onClick={() => void pushToLive()}>
              Push Staging to Live
            </Button>
          ) : (
            <Button size="sm" variant="outline" icon={CopyCheck} loading={stagingBusy} onClick={() => void createStaging()}>
              Create Staging
            </Button>
          )}
        </div>
      </Card>

      {/* 3. Redis / Memcached Object Caching */}
      <Card className="p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="text-sm font-semibold text-fg flex items-center gap-2">
              <Database className="h-4 w-4 text-ok" /> Object Cache (Redis / Memcached)
            </p>
            <p className="text-xs text-fg-3 mt-0.5">
              {cache?.isWordPress
                ? `WordPress detected (${cache.wpCacheDefined ? "wp-config.php Redis active" : "ready to inject WP_REDIS_HOST"})`
                : `Per-site key prefix: ${cache?.prefix || `${domain.name}:`}`}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge tone={cache?.redisRunning ? "ok" : "warn"} dot>
              {cache?.redisRunning ? "Redis Running" : "Redis Stopped"}
            </Badge>
            {!isSubuser && !cache?.redisRunning && (
              <Button size="sm" variant="outline" loading={cacheBusy} onClick={() => void installRedis()}>
                Install Redis
              </Button>
            )}
          </div>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <Toggle
            size="sm"
            checked={Boolean(cache?.enabled)}
            disabled={cacheBusy}
            onChange={(v) => void toggleCache(v)}
            label="Enable Object Cache"
          />
          <Button size="sm" variant="outline" icon={Trash2} loading={cacheBusy} disabled={!cache?.redisRunning} onClick={() => void flushCache()}>
            Flush Cache
          </Button>
        </div>
      </Card>

      {/* 4. Git Auto-Deploy (Webhooks) */}
      <Card className="p-4 space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-semibold text-fg flex items-center gap-2">
            <GitBranch className="h-4 w-4 text-accent" /> Git Auto-Deploy &amp; Webhook
          </p>
          <Badge tone={git.lastStatus === "ok" ? "ok" : git.lastStatus === "failed" ? "bad" : "neutral"}>
            {git.lastStatus || "idle"}
          </Badge>
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Repository URL">
            <Input value={git.repoUrl} onChange={(e) => setGit({ ...git, repoUrl: e.target.value })} placeholder="https://github.com/user/site.git" className="h-8 font-mono text-xs" />
          </Field>
          <Field label="Branch">
            <Input value={git.branch} onChange={(e) => setGit({ ...git, branch: e.target.value })} placeholder="main" className="h-8 font-mono text-xs" />
          </Field>
          <Field label="Build Command (optional)">
            <Input value={git.buildCommand} onChange={(e) => setGit({ ...git, buildCommand: e.target.value })} placeholder="npm run build / composer install" className="h-8 font-mono text-xs" />
          </Field>
          <Field label="Restart Command (optional)">
            <Input value={git.restartCommand} onChange={(e) => setGit({ ...git, restartCommand: e.target.value })} placeholder="pm2 reload app (blank = nginx reload)" className="h-8 font-mono text-xs" />
          </Field>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" icon={Save} loading={savingGit} onClick={() => void saveGitConfig(false)}>
            Save Webhook Config
          </Button>
          <Button size="sm" variant="outline" icon={Play} loading={deployingGit} disabled={!git.repoUrl} onClick={() => void triggerDeploy()}>
            Deploy Now
          </Button>
          {git.webhookSecret && (
            <Button size="sm" variant="ghost" icon={RefreshCw} onClick={() => void saveGitConfig(true)}>
              Rotate Secret
            </Button>
          )}
        </div>

        {git.webhookSecret && (
          <div className="rounded-xl border border-line bg-field p-3 space-y-2 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-fg-3 shrink-0">Webhook URL</span>
              <code className="font-mono text-fg truncate">{webhookUrl}</code>
              <CopyButton text={webhookUrl} size="sm" />
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-fg-3 shrink-0">HMAC Secret</span>
              <code className="font-mono text-fg truncate">{git.webhookSecret}</code>
              <CopyButton text={git.webhookSecret} size="sm" />
            </div>
          </div>
        )}

        {git.logs && git.logs.length > 0 && (
          <div className="space-y-1.5">
            <p className="text-xs font-medium text-fg-2">Recent Deploy Logs</p>
            <pre className="rounded-xl border border-line bg-[#0b0f17] p-3 text-[11px] font-mono text-[#d7deeb] max-h-40 overflow-auto whitespace-pre-wrap">
              {git.logs[0].output}
            </pre>
          </div>
        )}
      </Card>
    </div>
  );
}
