import { useEffect, useRef, useState } from "react";
import {
  Accessibility, Check, Code2, Download, Eye, History, Layout, Link2, Palette, Plus, Shield, Users,
  RotateCcw, Save, Send, Sliders, Sparkles, Trash2, Type, Upload, Webhook,
} from "lucide-react";
import { usePanel } from "../store";
import { apiFetch } from "../utils/api";
import {
  DEFAULT_CUSTOMIZATION,
  FONT_PRESETS,
  THEME_SKINS,
  darkenHex,
  exportThemeCss,
  wcagContrastRatio,
} from "../lib/themeEngine";
import type { CustomMenuLink, Page, PanelCustomization, SubUserAccount, ThemeSnapshot, WebhookChannel } from "../types";
import { Badge, Button, Card, CardHeader, Field, IconBtn, Input, PageHeader, Select, Toggle } from "../components/ui";
import { cn } from "../utils/cn";

type StudioTab = "skins" | "typography" | "layout" | "branding" | "modules" | "subusers" | "a11y" | "css";

const TOGGLEABLE_MODULES: { id: Page; label: string; group: string }[] = [
  { id: "domains", label: "Websites & Domains", group: "Workspace" },
  { id: "projects", label: "Apps & Telegram Bots", group: "Workspace" },
  { id: "analytics", label: "Traffic & Edge Analytics", group: "Workspace" },
  { id: "databases", label: "Databases", group: "Workspace" },
  { id: "files", label: "File Manager", group: "Workspace" },
  { id: "ai", label: "AI Assistants", group: "Workspace" },
  { id: "email", label: "Email Accounts", group: "Workspace" },
  { id: "ssl", label: "SSL / TLS", group: "Security" },
  { id: "backups", label: "Backups", group: "Security" },
  { id: "security", label: "Security & Firewall", group: "Security" },
  { id: "apps", label: "App & Module Store", group: "Server" },
  { id: "software", label: "Software & PHP", group: "Server" },
  { id: "cron", label: "Cron Jobs", group: "Server" },
  { id: "logs", label: "Logs & Monitoring", group: "Server" },
  { id: "terminal", label: "Terminal", group: "Server" },
  { id: "cloudflare", label: "Cloudflare", group: "Server" },
];

export function CustomizePage() {
  const p = usePanel();
  const [tab, setTab] = useState<StudioTab>("skins");
  const [form, setForm] = useState<PanelCustomization>({ ...DEFAULT_CUSTOMIZATION, ...p.customization });
  const [saving, setSaving] = useState(false);
  const [snapshots, setSnapshots] = useState<ThemeSnapshot[]>([]);
  const [snapName, setSnapName] = useState("");

  // Custom link draft
  const [linkLabel, setLinkLabel] = useState("");
  const [linkUrl, setLinkUrl] = useState("");

  // Webhook draft
  const [whName, setWhName] = useState("");
  const [whType, setWhType] = useState<WebhookChannel["type"]>("discord");
  const [whUrl, setWhUrl] = useState("");
  const [testingWh, setTestingWh] = useState<string | null>(null);

  // Safe Sub-Users (v4.2)
  const [subUsers, setSubUsers] = useState<SubUserAccount[]>([]);
  const [suUsername, setSuUsername] = useState("");
  const [suDisplay, setSuDisplay] = useState("");
  const [suEmail, setSuEmail] = useState("");
  const [suPassword, setSuPassword] = useState("");
  const [suDomains, setSuDomains] = useState("");
  const [suCpu, setSuCpu] = useState("25");
  const [suRam, setSuRam] = useState("512");
  const [suDisk, setSuDisk] = useState("5120");
  const [suInodes, setSuInodes] = useState("50000");
  const [suMaxSites, setSuMaxSites] = useState("3");
  const [suMaxDbs, setSuMaxDbs] = useState("3");
  const [suTerminal, setSuTerminal] = useState<"disabled" | "jailed">("disabled");
  const [suModules, setSuModules] = useState<Page[]>(["overview", "domains", "databases", "files", "ssl", "backups", "cloudflare"]);
  const [creatingSu, setCreatingSu] = useState(false);
  const [editingSuId, setEditingSuId] = useState<string | null>(null);
  const [provisioningId, setProvisioningId] = useState<string | null>(null);

  const importRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setForm({ ...DEFAULT_CUSTOMIZATION, ...p.customization });
  }, [p.customization]);

  useEffect(() => {
    apiFetch<{ snapshots: ThemeSnapshot[] }>("/api/customization/snapshots")
      .then((r) => setSnapshots(r.snapshots || []))
      .catch(() => {});
    apiFetch<{ subUsers: SubUserAccount[] }>("/api/subusers")
      .then((r) => setSubUsers(r.subUsers || []))
      .catch(() => {});
  }, []);

  const update = (patch: Partial<PanelCustomization>) => {
    const next = { ...form, ...patch };
    setForm(next);
    p.setCustomization(next);
  };

  const save = async () => {
    setSaving(true);
    try {
      const res = await apiFetch<{ customization: PanelCustomization }>("/api/customization", {
        method: "PUT",
        body: JSON.stringify(form),
      });
      p.setCustomization(res.customization);
      p.toast("Customization saved (v4.1)", "Theme, layout, branding, and hooks persisted on server", "ok");
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Could not save customization";
      p.toast("Save failed", msg, "bad");
    } finally {
      setSaving(false);
    }
  };

  const reset = () => {
    setForm(DEFAULT_CUSTOMIZATION);
    p.setCustomization(DEFAULT_CUSTOMIZATION);
    p.setTheme("dark");
    p.toast("Defaults restored", "Click Save Changes to persist on server", "info");
  };

  const saveSnapshot = async () => {
    const name = snapName.trim() || `Skin ${snapshots.length + 1}`;
    try {
      const res = await apiFetch<{ snapshots: ThemeSnapshot[] }>("/api/customization/snapshots", {
        method: "POST",
        body: JSON.stringify({ name, config: form }),
      });
      setSnapshots(res.snapshots || []);
      setSnapName("");
      p.toast("Theme snapshot saved", name, "ok");
    } catch (err: unknown) {
      p.toast("Snapshot failed", err instanceof Error ? err.message : "Error", "bad");
    }
  };

  const deleteSnapshot = async (id: string) => {
    try {
      const res = await apiFetch<{ snapshots: ThemeSnapshot[] }>(`/api/customization/snapshots/${id}`, { method: "DELETE" });
      setSnapshots(res.snapshots || []);
    } catch { /* ignore */ }
  };

  const downloadFile = (filename: string, content: string, mime = "application/json") => {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importJson = async (file: File | null) => {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as Partial<PanelCustomization>;
      const merged = { ...DEFAULT_CUSTOMIZATION, ...parsed };
      setForm(merged);
      p.setCustomization(merged);
      p.toast("Theme imported", `${file.name} loaded — click Save Changes to persist`, "ok");
    } catch {
      p.toast("Invalid theme file", "Upload a valid Horeki .json theme export", "bad");
    }
  };

  const testWebhook = async (wh: WebhookChannel) => {
    setTestingWh(wh.id);
    try {
      await apiFetch("/api/customization/test-webhook", {
        method: "POST",
        body: JSON.stringify({ url: wh.url, type: wh.type }),
      });
      p.toast("Webhook delivered", `${wh.name} responded OK`, "ok");
    } catch (err: unknown) {
      p.toast("Webhook test failed", err instanceof Error ? err.message : "Delivery error", "bad");
    } finally {
      setTestingWh(null);
    }
  };

  const startEditSubUser = (u: SubUserAccount) => {
    setEditingSuId(u.id);
    setSuUsername(u.username);
    setSuDisplay(u.displayName);
    setSuEmail(u.email);
    setSuPassword("");
    setSuDomains((u.scopedDomains || []).join(", "));
    setSuCpu(String(u.quotas?.cpuPct ?? 25));
    setSuRam(String(u.quotas?.ramMB ?? 512));
    setSuDisk(String(u.quotas?.diskMB ?? 5120));
    setSuInodes(String(u.quotas?.inodeLimit ?? 50000));
    setSuMaxSites(String(u.quotas?.maxSites ?? 3));
    setSuMaxDbs(String(u.quotas?.maxDbs ?? 3));
    setSuTerminal(u.terminalPolicy || "disabled");
    setSuModules(u.allowedModules || ["overview", "domains", "databases", "files", "ssl", "backups"]);
  };

  const createSubUser = async () => {
    setCreatingSu(true);
    try {
      const isEdit = Boolean(editingSuId);
      const res = await apiFetch<{ subUser: SubUserAccount }>(isEdit ? `/api/subusers/${editingSuId}` : "/api/subusers", {
        method: isEdit ? "PUT" : "POST",
        body: JSON.stringify({
          username: suUsername,
          displayName: suDisplay || suUsername,
          email: suEmail,
          password: suPassword,
          scopedDomains: suDomains.split(",").map((s) => s.trim()).filter(Boolean),
          allowedModules: suModules,
          terminalPolicy: suTerminal,
          quotas: {
            cpuPct: Number(suCpu) || 25,
            ramMB: Number(suRam) || 512,
            diskMB: Number(suDisk) || 5120,
            inodeLimit: Number(suInodes) || 50000,
            maxSites: Number(suMaxSites) || 3,
            maxDbs: Number(suMaxDbs) || 3,
          },
        }),
      });
      setSubUsers((prev) => isEdit ? prev.map((x) => x.id === res.subUser.id ? res.subUser : x) : [res.subUser, ...prev]);
      setEditingSuId(null);
      setSuUsername(""); setSuDisplay(""); setSuEmail(""); setSuPassword(""); setSuDomains("");
      p.toast(isEdit ? "Sub-user updated" : "Sub-user created", `${res.subUser.username} scoped to ${res.subUser.workspaceDir}`, "ok");
    } catch (err: unknown) {
      p.toast("Creation failed", err instanceof Error ? err.message : "Error", "bad");
    } finally {
      setCreatingSu(false);
    }
  };

  const provisionSubUser = async (id: string) => {
    setProvisioningId(id);
    try {
      const res = await apiFetch<{ linuxUser: string; subUser: SubUserAccount }>(`/api/subusers/${id}/provision`, { method: "POST" });
      setSubUsers((prev) => prev.map((u) => (u.id === id ? res.subUser : u)));
      p.toast("Linux sandbox provisioned", `Non-root user ${res.linuxUser} created`, "ok");
    } catch (err: unknown) {
      p.toast("Provisioning failed", err instanceof Error ? err.message : "Error", "bad");
    } finally {
      setProvisioningId(null);
    }
  };

  const deleteSubUser = async (id: string) => {
    try {
      await apiFetch(`/api/subusers/${id}`, { method: "DELETE" });
      setSubUsers((prev) => prev.filter((u) => u.id !== id));
      p.toast("Sub-user removed", "Account deleted from panel state", "info");
    } catch { /* ignore */ }
  };

  const contrastBg = form.bgOverride || (p.theme === "dark" ? "#0a0d14" : "#edeff6");
  const accentRatio = wcagContrastRatio(form.accentColor, contrastBg);
  const accentGrade = accentRatio >= 7 ? "AAA" : accentRatio >= 4.5 ? "AA" : accentRatio >= 3 ? "AA Large" : "Low";

  const tabs: { id: StudioTab; label: string; icon: typeof Palette }[] = [
    { id: "skins", label: "Skins & Colors", icon: Palette },
    { id: "typography", label: "Typography & Shape", icon: Type },
    { id: "layout", label: "Layout & Nav", icon: Layout },
    { id: "branding", label: "White-Label", icon: Sparkles },
    { id: "modules", label: "Modules & Webhooks", icon: Sliders },
    { id: "subusers", label: "Sub-Users & Quotas", icon: Users },
    { id: "a11y", label: "Accessibility & i18n", icon: Accessibility },
    { id: "css", label: "CSS & Export", icon: Code2 },
  ];

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="v4.1 Customization Studio"
        title="Panel Customization Engine"
        subtitle="Deep ROM-level skinning, layout builder, white-label agency branding, module toggles, webhooks, accessibility, and live CSS injection."
        actions={
          <div className="flex items-center gap-2 flex-wrap">
            <Badge tone="accent">v4.1</Badge>
            <Button variant="outline" size="sm" icon={RotateCcw} onClick={reset}>Reset Defaults</Button>
            <Button size="sm" icon={Save} loading={saving} onClick={() => void save()}>Save Changes</Button>
          </div>
        }
      />

      <div className="glass rounded-2xl border border-line p-1.5 flex items-center gap-1 overflow-x-auto">
        {tabs.map((t) => (
          <button
            key={t.id}
            type="button"
            onClick={() => setTab(t.id)}
            className={cn(
              "flex items-center gap-2 px-3.5 h-9 rounded-xl text-xs font-medium transition whitespace-nowrap shrink-0",
              tab === t.id ? "bg-accent text-white shadow-sm" : "text-fg-2 hover:text-fg hover:bg-hover"
            )}
          >
            <t.icon className="h-3.5 w-3.5" />
            {t.label}
          </button>
        ))}
      </div>

      {/* ─── TAB 1: SKINS & COLORS ─── */}
      {tab === "skins" && (
        <div className="grid gap-4 xl:grid-cols-3 anim-fade-in">
          <Card className="xl:col-span-2 p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-fg">Pre-built Skins Marketplace</h2>
                <p className="text-xs text-fg-3 mt-0.5">One-click full visual skins — OLED, Cyberpunk, Terminal Matrix, Aurora, Paper Light.</p>
              </div>
              <Badge tone="neutral">{THEME_SKINS.length} skins</Badge>
            </div>
            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {THEME_SKINS.map((sk) => {
                const active = form.skinId === sk.id;
                return (
                  <button
                    key={sk.id}
                    type="button"
                    onClick={() => {
                      p.setTheme(sk.themeMode);
                      update(sk.patch);
                    }}
                    className={cn(
                      "rounded-xl border p-3 text-left transition",
                      active ? "border-accent bg-accent/10 shadow-[0_0_0_1px_var(--accent)]" : "border-line bg-field hover:border-line-2"
                    )}
                  >
                    <div className="flex items-center gap-1.5 mb-2.5">
                      {sk.preview.map((col, i) => (
                        <span key={i} className="h-5 flex-1 rounded-md border border-white/10" style={{ background: col }} />
                      ))}
                    </div>
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold text-fg truncate">{sk.name}</span>
                      {active && <Check className="h-3.5 w-3.5 text-ok shrink-0" />}
                    </div>
                    <p className="text-[10px] text-fg-3 mt-0.5">{sk.category} · {sk.themeMode}</p>
                  </button>
                );
              })}
            </div>

            <div className="pt-3 border-t border-line">
              <h3 className="text-sm font-semibold text-fg mb-3">Semantic & Brand Palette</h3>
              <div className="grid gap-3 sm:grid-cols-3">
                {[
                  { key: "accentColor" as const, label: "Primary Accent" },
                  { key: "secondaryColor" as const, label: "Secondary Hover" },
                  { key: "okColor" as const, label: "Success (--ok)" },
                  { key: "warnColor" as const, label: "Warning (--warn)" },
                  { key: "badColor" as const, label: "Danger (--bad)" },
                  { key: "infoColor" as const, label: "Info (--info)" },
                ].map((item) => {
                  const val = (form[item.key] as string) || "#8b5cf6";
                  return (
                    <div key={item.key} className="rounded-xl border border-line bg-field p-2.5">
                      <p className="text-[11px] text-fg-3 mb-1.5">{item.label}</p>
                      <div className="flex items-center gap-2">
                        <input
                          type="color"
                          value={val}
                          onChange={(e) => {
                            const hex = e.target.value;
                            if (item.key === "accentColor") {
                              update({ accentColor: hex, secondaryColor: darkenHex(hex, 0.86) });
                            } else {
                              update({ [item.key]: hex });
                            }
                          }}
                          className="h-8 w-9 rounded-lg border border-line bg-transparent cursor-pointer shrink-0"
                        />
                        <Input
                          value={val}
                          onChange={(e) => update({ [item.key]: e.target.value })}
                          className="h-8 font-mono text-xs flex-1"
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </Card>

          <Card className="p-5 space-y-4">
            <h2 className="text-base font-semibold text-fg flex items-center gap-2">
              <Eye className="h-4 w-4 text-accent" /> WCAG Contrast Checker
            </h2>
            <div className="rounded-xl border border-line bg-field p-4 space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs text-fg-3">Accent vs Background</span>
                <Badge tone={accentRatio >= 4.5 ? "ok" : accentRatio >= 3 ? "warn" : "bad"}>
                  {accentRatio}:1 · {accentGrade}
                </Badge>
              </div>
              <div className="rounded-lg p-3 text-center text-xs font-semibold" style={{ background: contrastBg, color: form.accentColor, border: "1px solid var(--line)" }}>
                Sample Accent Text on Surface
              </div>
            </div>

            <Field label="Custom Background Override (Hex)" hint="Leave blank to use default dark/light token.">
              <div className="flex items-center gap-2">
                <Input value={form.bgOverride || ""} onChange={(e) => update({ bgOverride: e.target.value })} placeholder="#0a0d14" className="font-mono text-xs flex-1" />
                {form.bgOverride && <Button size="sm" variant="ghost" onClick={() => update({ bgOverride: "", bg2Override: "" })}>Clear</Button>}
              </div>
            </Field>

            <Button
              variant="outline"
              size="sm"
              className="w-full"
              icon={Sparkles}
              onClick={() => update({ secondaryColor: darkenHex(form.accentColor, 0.82) })}
            >
              Auto-Generate Secondary Shade
            </Button>
          </Card>
        </div>
      )}

      {/* ─── TAB 2: TYPOGRAPHY & SHAPE ─── */}
      {tab === "typography" && (
        <div className="grid gap-4 xl:grid-cols-2 anim-fade-in">
          <Card className="p-5 space-y-4">
            <h2 className="text-base font-semibold text-fg">Typography Engine</h2>
            <Field label="UI Font Family" hint="Loads Google Fonts automatically on selection.">
              <Select
                value={form.fontFamily || "Inter"}
                onChange={(v) => update({ fontFamily: v })}
                options={FONT_PRESETS.map((f) => ({ value: f.id, label: f.label }))}
              />
            </Field>
            <Field label={`Global Font Scale (${Math.round((form.fontScale || 1) * 100)}%)`}>
              <input
                type="range"
                min={0.85}
                max={1.2}
                step={0.05}
                value={form.fontScale || 1}
                onChange={(e) => update({ fontScale: Number(e.target.value) })}
                className="w-full accent-[var(--accent)]"
              />
            </Field>
            <Field label={`Animation Speed (${form.animSpeed ?? 1}x)`}>
              <Select
                value={String(form.animSpeed ?? 1)}
                onChange={(v) => update({ animSpeed: Number(v) })}
                options={[
                  { value: "0", label: "0x · Instant / Reduced Motion" },
                  { value: "0.5", label: "0.5x · Snappy" },
                  { value: "1", label: "1x · Standard" },
                  { value: "1.5", label: "1.5x · Smooth / Relaxed" },
                ]}
              />
            </Field>
          </Card>

          <Card className="p-5 space-y-4">
            <h2 className="text-base font-semibold text-fg">Shape, Surface & Background</h2>
            <Field label={`Border Radius (${form.borderRadius ?? 16}px — 0px Brutalist to 24px Soft)`}>
              <input
                type="range"
                min={0}
                max={24}
                step={2}
                value={form.borderRadius ?? 16}
                onChange={(e) => update({ borderRadius: Number(e.target.value) })}
                className="w-full accent-[var(--accent)]"
              />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Card Surface Style">
                <Select
                  value={form.cardStyle || "glass"}
                  onChange={(v) => update({ cardStyle: v as PanelCustomization["cardStyle"] })}
                  options={[
                    { value: "glass", label: "Glassmorphism (Default)" },
                    { value: "solid", label: "Solid Surface" },
                    { value: "bordered", label: "Crisp Bordered" },
                    { value: "flat", label: "Minimal Flat" },
                  ]}
                />
              </Field>
              <Field label="Background Pattern">
                <Select
                  value={form.bgPattern || "grid"}
                  onChange={(v) => update({ bgPattern: v as PanelCustomization["bgPattern"] })}
                  options={[
                    { value: "grid", label: "Subtle Grid (Default)" },
                    { value: "dots", label: "Matrix Dots" },
                    { value: "mesh", label: "Aurora Mesh Gradient" },
                    { value: "none", label: "Clean / None" },
                  ]}
                />
              </Field>
            </div>
            <Field label={`Film Grain / Noise Overlay (${Math.round((form.noiseOpacity ?? 0.04) * 100)}%)`}>
              <input
                type="range"
                min={0}
                max={0.12}
                step={0.01}
                value={form.noiseOpacity ?? 0.04}
                onChange={(e) => update({ noiseOpacity: Number(e.target.value) })}
                className="w-full accent-[var(--accent)]"
              />
            </Field>
          </Card>
        </div>
      )}

      {/* ─── TAB 3: LAYOUT & NAVIGATION ─── */}
      {tab === "layout" && (
        <div className="grid gap-4 xl:grid-cols-2 anim-fade-in">
          <Card className="p-5 space-y-4">
            <h2 className="text-base font-semibold text-fg">Sidebar & Content Grid</h2>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Sidebar Position">
                <Select
                  value={form.sidebarPosition || "left"}
                  onChange={(v) => update({ sidebarPosition: v as "left" | "right" })}
                  options={[
                    { value: "left", label: "Left Sidebar (Default)" },
                    { value: "right", label: "Right Sidebar" },
                  ]}
                />
              </Field>
              <Field label="Content Density">
                <Select
                  value={form.contentDensity || "comfortable"}
                  onChange={(v) => update({ contentDensity: v as PanelCustomization["contentDensity"] })}
                  options={[
                    { value: "comfortable", label: "Comfortable" },
                    { value: "compact", label: "Compact" },
                    { value: "dense", label: "Dense (Power User)" },
                  ]}
                />
              </Field>
              <Field label="Content Max Width">
                <Select
                  value={form.contentMaxWidth || "1600px"}
                  onChange={(v) => update({ contentMaxWidth: v as PanelCustomization["contentMaxWidth"] })}
                  options={[
                    { value: "1280px", label: "Focused (1280px)" },
                    { value: "1600px", label: "Standard (1600px)" },
                    { value: "100%", label: "Ultrawide Full (100%)" },
                  ]}
                />
              </Field>
              <Field label={`Sidebar Width (${form.sidebarWidth || 268}px)`}>
                <input
                  type="range"
                  min={220}
                  max={320}
                  step={4}
                  value={form.sidebarWidth || 268}
                  onChange={(e) => update({ sidebarWidth: Number(e.target.value) })}
                  className="w-full accent-[var(--accent)] mt-2"
                />
              </Field>
            </div>
            <div className="rounded-xl border border-line bg-field divide-y divide-line">
              <Toggle size="sm" checked={form.headerSticky !== false} onChange={(v) => update({ headerSticky: v })} label="Sticky Topbar Header" className="px-4" />
              <Toggle size="sm" checked={Boolean(form.headerCompact)} onChange={(v) => update({ headerCompact: v })} label="Compact Header Height" className="px-4" />
              <Toggle size="sm" checked={form.showHeaderSearch !== false} onChange={(v) => update({ showHeaderSearch: v })} label="Show Search Palette Button (⌘K)" className="px-4" />
              <Toggle size="sm" checked={form.showHeaderAi !== false} onChange={(v) => update({ showHeaderAi: v })} label="Show Quick AI Button in Header" className="px-4" />
              <Toggle size="sm" checked={form.showHeaderAddDomain !== false} onChange={(v) => update({ showHeaderAddDomain: v })} label="Show + Add Domain Button in Header" className="px-4" />
            </div>
          </Card>

          <Card className="p-5 space-y-4">
            <h2 className="text-base font-semibold text-fg flex items-center gap-2">
              <Link2 className="h-4 w-4 text-accent" /> Custom Sidebar Links
            </h2>
            <p className="text-xs text-fg-3">Pin external tools (Portainer, Grafana, phpMyAdmin, Client Billing) directly into your panel navigation.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <Input value={linkLabel} onChange={(e) => setLinkLabel(e.target.value)} placeholder="Label (e.g. Grafana)" className="text-xs" />
              <Input value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} placeholder="https://metrics.example.com" className="font-mono text-xs" />
            </div>
            <Button
              size="sm"
              icon={Plus}
              disabled={!linkLabel.trim() || !linkUrl.trim()}
              onClick={() => {
                const nextLink: CustomMenuLink = { id: String(Date.now()), label: linkLabel.trim(), url: linkUrl.trim(), newTab: true };
                update({ customMenuLinks: [...(form.customMenuLinks || []), nextLink] });
                setLinkLabel("");
                setLinkUrl("");
              }}
            >
              Add Sidebar Link
            </Button>
            <div className="space-y-2">
              {(form.customMenuLinks || []).map((lk) => (
                <div key={lk.id} className="flex items-center justify-between gap-2 rounded-xl border border-line bg-field px-3 py-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-medium text-fg truncate">{lk.label}</p>
                    <p className="font-mono text-[11px] text-fg-3 truncate">{lk.url}</p>
                  </div>
                  <IconBtn icon={Trash2} label="Remove link" className="h-7 w-7 hover:text-bad" onClick={() => update({ customMenuLinks: (form.customMenuLinks || []).filter((x) => x.id !== lk.id) })} />
                </div>
              ))}
              {(form.customMenuLinks || []).length === 0 && <p className="text-xs text-fg-3 py-3 text-center">No custom links added yet.</p>}
            </div>
          </Card>
        </div>
      )}

      {/* ─── TAB 4: WHITE-LABEL BRANDING ─── */}
      {tab === "branding" && (
        <Card className="p-6 space-y-4 max-w-3xl anim-fade-in">
          <h2 className="text-base font-semibold text-fg">Agency White-Label Branding</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Panel Brand Name">
              <Input value={form.panelName} onChange={(e) => update({ panelName: e.target.value })} placeholder="Horeki" />
            </Field>
            <Field label="Subtitle / Version Tag">
              <Input value={form.tagline} onChange={(e) => update({ tagline: e.target.value })} placeholder="c-Panel v4.1" />
            </Field>
            <Field label="Custom Logo Image URL (SVG/PNG/WebP)" hint="Leave empty to use the built-in vector mark.">
              <Input value={form.logoUrl || ""} onChange={(e) => update({ logoUrl: e.target.value })} placeholder="https://cdn.yourdomain.com/logo.png" className="font-mono text-xs" />
            </Field>
            <Field label="Custom Favicon URL" hint="Updates the browser tab icon immediately.">
              <Input value={form.faviconUrl || ""} onChange={(e) => update({ faviconUrl: e.target.value })} placeholder="https://cdn.yourdomain.com/favicon.svg" className="font-mono text-xs" />
            </Field>
            <Field label="Sidebar Plan / Node Name">
              <Input value={form.planName} onChange={(e) => update({ planName: e.target.value })} placeholder="Self-Hosted Node" />
            </Field>
            <Field label="Storage Badge Label">
              <Input value={form.storageLabel} onChange={(e) => update({ storageLabel: e.target.value })} placeholder="NVMe" />
            </Field>
          </div>
          <Field label="Custom Footer Text">
            <Input value={form.footerText} onChange={(e) => update({ footerText: e.target.value })} />
          </Field>
          <div className="rounded-xl border border-line bg-field px-4">
            <Toggle size="sm" checked={Boolean(form.showFooter)} onChange={(v) => update({ showFooter: v })} label="Show Custom Branded Footer Bar" description="Displays your custom copyright / agency tagline at the bottom of every page." />
          </div>
        </Card>
      )}

      {/* ─── TAB 5: MODULES & WEBHOOKS ─── */}
      {tab === "modules" && (
        <div className="grid gap-4 xl:grid-cols-2 anim-fade-in">
          <Card className="p-5 space-y-3">
            <h2 className="text-base font-semibold text-fg">Built-in Module Toggle System</h2>
            <p className="text-xs text-fg-3">Show or hide sidebar modules for cleaner client deployments. Overview, Customization, and Settings stay enabled.</p>
            <div className="grid gap-2 sm:grid-cols-2">
              {TOGGLEABLE_MODULES.map((m) => {
                const disabled = (form.disabledModules || []).includes(m.id);
                return (
                  <div key={m.id} className="rounded-xl border border-line bg-field px-3 py-1.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-medium text-fg truncate">{m.label}</p>
                      <p className="text-[10px] text-fg-3">{m.group}</p>
                    </div>
                    <Toggle
                      size="sm"
                      checked={!disabled}
                      onChange={(enabled) => {
                        const cur = new Set(form.disabledModules || []);
                        if (enabled) cur.delete(m.id);
                        else cur.add(m.id);
                        update({ disabledModules: Array.from(cur) });
                      }}
                    />
                  </div>
                );
              })}
            </div>
          </Card>

          <Card className="p-5 space-y-4">
            <h2 className="text-base font-semibold text-fg flex items-center gap-2">
              <Webhook className="h-4 w-4 text-accent" /> Alert & Event Webhooks
            </h2>
            <p className="text-xs text-fg-3">Connect Discord, Slack, Telegram, or custom HTTP webhooks and test delivery live.</p>
            <div className="grid gap-2 sm:grid-cols-3">
              <Input value={whName} onChange={(e) => setWhName(e.target.value)} placeholder="Channel Name" className="text-xs" />
              <Select
                h="sm"
                value={whType}
                onChange={(v) => setWhType(v as WebhookChannel["type"])}
                options={[
                  { value: "discord", label: "Discord" },
                  { value: "slack", label: "Slack" },
                  { value: "telegram", label: "Telegram" },
                  { value: "custom", label: "Custom JSON" },
                ]}
              />
              <Button
                size="sm"
                icon={Plus}
                disabled={!whName.trim() || !whUrl.trim()}
                onClick={() => {
                  const ch: WebhookChannel = {
                    id: String(Date.now()),
                    name: whName.trim(),
                    type: whType,
                    url: whUrl.trim(),
                    enabled: true,
                    events: ["login", "backup", "crash"],
                  };
                  update({ webhooks: [...(form.webhooks || []), ch] });
                  setWhName("");
                  setWhUrl("");
                }}
              >
                Add
              </Button>
            </div>
            <Input value={whUrl} onChange={(e) => setWhUrl(e.target.value)} placeholder="https://discord.com/api/webhooks/..." className="font-mono text-xs" />
            <div className="space-y-2">
              {(form.webhooks || []).map((wh) => (
                <div key={wh.id} className="flex items-center justify-between gap-2 rounded-xl border border-line bg-field px-3 py-2 text-xs">
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-medium text-fg truncate">{wh.name}</span>
                      <Badge tone="neutral">{wh.type}</Badge>
                    </div>
                    <p className="font-mono text-[11px] text-fg-3 truncate">{wh.url}</p>
                  </div>
                  <Button size="sm" variant="outline" icon={Send} loading={testingWh === wh.id} onClick={() => void testWebhook(wh)}>Test</Button>
                  <IconBtn icon={Trash2} label="Remove webhook" className="h-7 w-7 hover:text-bad" onClick={() => update({ webhooks: (form.webhooks || []).filter((x) => x.id !== wh.id) })} />
                </div>
              ))}
              {(form.webhooks || []).length === 0 && <p className="text-xs text-fg-3 py-4 text-center">No webhook channels configured yet.</p>}
            </div>
          </Card>
        </div>
      )}

      {/* ─── TAB 5.5: SAFE SUB-USERS & QUOTAS (v4.2) ─── */}
      {tab === "subusers" && (
        <div className="grid gap-4 xl:grid-cols-3 anim-fade-in">
          <Card className="xl:col-span-2 p-5 space-y-4">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h2 className="text-base font-semibold text-fg flex items-center gap-2">
                  <Shield className="h-4 w-4 text-ok" /> Create Scoped Sub-User (Tenant)
                </h2>
                <p className="text-xs text-fg-3 mt-0.5">
                  Isolate clients on one server with custom quotas, scoped domains, private workspace directories, and zero root access.
                </p>
              </div>
              <Badge tone="ok">Non-Root Safe</Badge>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Username (lowercase)">
                <Input
                  value={suUsername}
                  disabled={Boolean(editingSuId)}
                  onChange={(e) => setSuUsername(e.target.value)}
                  placeholder="client_alpha"
                  className="font-mono text-xs"
                />
              </Field>
              <Field label="Display Name / Brand">
                <Input value={suDisplay} onChange={(e) => setSuDisplay(e.target.value)} placeholder="Alpha Studio" />
              </Field>
              <Field label="Email">
                <Input value={suEmail} onChange={(e) => setSuEmail(e.target.value)} placeholder="client@domain.com" />
              </Field>
              <Field label="Password (min 6 chars)">
                <Input type="password" value={suPassword} onChange={(e) => setSuPassword(e.target.value)} placeholder="••••••••" />
              </Field>
            </div>

            <Field label="Scoped Domains (comma separated)" hint="Sub-user can only manage these websites inside /var/www/tenants/<username>.">
              <Input value={suDomains} onChange={(e) => setSuDomains(e.target.value)} placeholder="site1.com, app.site1.com" className="font-mono text-xs" />
            </Field>

            <div className="grid gap-3 grid-cols-2 sm:grid-cols-6">
              <Field label="CPU %"><Input value={suCpu} onChange={(e) => setSuCpu(e.target.value)} className="font-mono text-xs" /></Field>
              <Field label="RAM (MB)"><Input value={suRam} onChange={(e) => setSuRam(e.target.value)} className="font-mono text-xs" /></Field>
              <Field label="Disk (MB)"><Input value={suDisk} onChange={(e) => setSuDisk(e.target.value)} className="font-mono text-xs" /></Field>
              <Field label="Inodes"><Input value={suInodes} onChange={(e) => setSuInodes(e.target.value)} className="font-mono text-xs" /></Field>
              <Field label="Max Sites"><Input value={suMaxSites} onChange={(e) => setSuMaxSites(e.target.value)} className="font-mono text-xs" /></Field>
              <Field label="Max DBs"><Input value={suMaxDbs} onChange={(e) => setSuMaxDbs(e.target.value)} className="font-mono text-xs" /></Field>
            </div>

            <Field label="Terminal Security Policy">
              <Select
                value={suTerminal}
                onChange={(v) => setSuTerminal(v as "disabled" | "jailed")}
                options={[
                  { value: "disabled", label: "Disabled (Safest — /usr/sbin/nologin, zero shell access)" },
                  { value: "jailed", label: "Jailed Workspace (/bin/rbash — non-root, sudo blocked)" },
                ]}
              />
            </Field>

            <div>
              <p className="text-xs font-medium text-fg mb-2">Allowed Panel Modules</p>
              <div className="flex flex-wrap gap-1.5">
                {(["overview", "domains", "databases", "files", "ssl", "backups", "projects", "analytics", "email", "cron", "logs", "cloudflare"] as Page[]).map((mod) => {
                  const on = suModules.includes(mod);
                  return (
                    <button
                      key={mod}
                      type="button"
                      onClick={() => setSuModules(on ? suModules.filter((m) => m !== mod) : [...suModules, mod])}
                      className={cn(
                        "px-2.5 py-1 rounded-lg text-xs font-mono border transition",
                        on ? "border-accent bg-accent/15 text-fg" : "border-line bg-field text-fg-3 hover:text-fg"
                      )}
                    >
                      {mod}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex items-center gap-2">
              <Button size="sm" icon={Plus} loading={creatingSu} disabled={!suUsername.trim() || (!editingSuId && suPassword.length < 6)} onClick={() => void createSubUser()}>
                {editingSuId ? "Save Tenant Changes" : "Create Scoped Sub-User"}
              </Button>
              {editingSuId && (
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setEditingSuId(null);
                    setSuUsername(""); setSuDisplay(""); setSuEmail(""); setSuPassword(""); setSuDomains("");
                  }}
                >
                  Cancel Edit
                </Button>
              )}
            </div>
          </Card>

          <Card className="p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="text-base font-semibold text-fg">Active Tenants</h2>
              <Badge tone="neutral">{subUsers.length}</Badge>
            </div>
            <div className="space-y-2.5 max-h-[520px] overflow-y-auto">
              {subUsers.map((u) => (
                <div key={u.id} className="rounded-xl border border-line bg-field p-3 space-y-2 text-xs">
                  <div className="flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <p className="font-semibold text-fg truncate">{u.displayName} <span className="font-mono text-fg-3">@{u.username}</span></p>
                      <p className="font-mono text-[10px] text-fg-3 truncate">{u.workspaceDir}</p>
                    </div>
                    <Badge tone={u.linuxProvisioned ? "ok" : "warn"}>{u.linuxProvisioned ? "OS Isolated" : "Panel Only"}</Badge>
                  </div>
                  <div className="flex flex-wrap gap-1 text-[10px] font-mono text-fg-2">
                    <span className="px-1.5 py-0.5 rounded bg-hover">CPU {u.quotas.cpuPct}%</span>
                    <span className="px-1.5 py-0.5 rounded bg-hover">RAM {u.quotas.ramMB}MB</span>
                    <span className="px-1.5 py-0.5 rounded bg-hover">Disk {u.quotas.diskMB}MB</span>
                    <span className="px-1.5 py-0.5 rounded bg-hover">Inodes {(u.quotas.inodeLimit ?? 50000).toLocaleString()}</span>
                    <span className="px-1.5 py-0.5 rounded bg-hover">Shell: {u.terminalPolicy}</span>
                  </div>
                  <div className="flex items-center justify-between pt-1">
                    <div className="flex items-center gap-1.5">
                      <Button size="sm" variant="outline" onClick={() => startEditSubUser(u)}>Edit</Button>
                      <Button size="sm" variant="outline" loading={provisioningId === u.id} onClick={() => void provisionSubUser(u.id)}>
                        {u.linuxProvisioned ? "Re-Sync" : "Provision"}
                      </Button>
                    </div>
                    <IconBtn icon={Trash2} label="Delete sub-user" className="h-7 w-7 hover:text-bad" onClick={() => void deleteSubUser(u.id)} />
                  </div>
                </div>
              ))}
              {subUsers.length === 0 && <p className="text-xs text-fg-3 py-8 text-center">No scoped sub-users created yet.</p>}
            </div>
          </Card>
        </div>
      )}

      {/* ─── TAB 6: ACCESSIBILITY & i18n ─── */}
      {tab === "a11y" && (
        <Card className="p-6 space-y-4 max-w-2xl anim-fade-in">
          <h2 className="text-base font-semibold text-fg">Accessibility & Internationalization</h2>
          <div className="rounded-xl border border-line bg-field divide-y divide-line">
            <Toggle size="sm" checked={Boolean(form.highContrast)} onChange={(v) => update({ highContrast: v })} label="High Contrast Mode" description="Increases border & secondary text contrast for WCAG AAA readability." className="px-4" />
            <Toggle size="sm" checked={Boolean(form.rtl)} onChange={(v) => update({ rtl: v })} label="Right-to-Left (RTL) Layout" description="Switches document direction for Arabic, Urdu, or Hebrew workflows." className="px-4" />
          </div>
          <Field label="Color-Blind Vision Filter">
            <Select
              value={form.colorBlindMode || "none"}
              onChange={(v) => update({ colorBlindMode: v as PanelCustomization["colorBlindMode"] })}
              options={[
                { value: "none", label: "None (Standard Colors)" },
                { value: "deuteranopia", label: "Deuteranopia Assist" },
                { value: "protanopia", label: "Protanopia Assist" },
                { value: "tritanopia", label: "Tritanopia Assist" },
              ]}
            />
          </Field>
        </Card>
      )}

      {/* ─── TAB 7: CUSTOM CSS & EXPORT / IMPORT / SNAPSHOTS ─── */}
      {tab === "css" && (
        <div className="grid gap-4 xl:grid-cols-3 anim-fade-in">
          <Card className="xl:col-span-2 p-5 space-y-3">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-base font-semibold text-fg">Custom CSS Escape Hatch</h2>
                <p className="text-xs text-fg-3">Inject raw CSS live into the panel — changes preview instantaneously as you type.</p>
              </div>
              <Badge tone="accent">Live &lt;style&gt;</Badge>
            </div>
            <textarea
              value={form.customCss || ""}
              onChange={(e) => update({ customCss: e.target.value })}
              rows={12}
              spellCheck={false}
              placeholder={"/* Example: custom glow on active sidebar button */\n.bg-accent {\n  box-shadow: 0 0 24px color-mix(in oklab, var(--accent) 45%, transparent);\n}"}
              className="w-full rounded-xl border border-line bg-[#0b0f17] p-4 font-mono text-xs text-[#d7deeb] outline-none focus:border-accent/60"
            />
            <div className="flex items-center gap-2 flex-wrap">
              <Button size="sm" variant="outline" icon={Download} onClick={() => downloadFile(`${form.panelName.toLowerCase()}-theme-v4.1.json`, JSON.stringify(form, null, 2))}>
                Export Theme (.json)
              </Button>
              <Button size="sm" variant="outline" icon={Download} onClick={() => downloadFile(`${form.panelName.toLowerCase()}-theme-v4.1.css`, exportThemeCss(form), "text/css")}>
                Export CSS (.css)
              </Button>
              <input ref={importRef} type="file" accept=".json" className="hidden" onChange={(e) => { void importJson(e.target.files?.[0] || null); e.target.value = ""; }} />
              <Button size="sm" variant="outline" icon={Upload} onClick={() => importRef.current?.click()}>
                Import Theme (.json)
              </Button>
            </div>
          </Card>

          <Card>
            <CardHeader title="Theme Versioning" subtitle="Save & restore named theme snapshots" icon={History} />
            <div className="px-5 pb-5 space-y-3">
              <div className="flex gap-2">
                <Input value={snapName} onChange={(e) => setSnapName(e.target.value)} placeholder="e.g. Agency Dark v1" className="text-xs flex-1" />
                <Button size="sm" icon={Plus} onClick={() => void saveSnapshot()}>Save</Button>
              </div>
              <div className="space-y-2 max-h-[320px] overflow-y-auto">
                {snapshots.map((s) => (
                  <div key={s.id} className="rounded-xl border border-line bg-field p-3 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <p className="font-medium text-fg truncate">{s.name}</p>
                      <p className="text-[10px] text-fg-3">{new Date(s.createdAt).toLocaleDateString("en-GB")}</p>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button size="sm" variant="ghost" onClick={() => { setForm(s.config); p.setCustomization(s.config); p.toast("Snapshot restored", s.name, "ok"); }}>
                        Apply
                      </Button>
                      <IconBtn icon={Trash2} label="Delete snapshot" className="h-7 w-7 hover:text-bad" onClick={() => void deleteSnapshot(s.id)} />
                    </div>
                  </div>
                ))}
                {snapshots.length === 0 && <p className="text-xs text-fg-3 py-6 text-center">No saved snapshots yet.</p>}
              </div>
            </div>
          </Card>
        </div>
      )}
    </div>
  );
}
