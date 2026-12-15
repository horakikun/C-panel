import { useEffect, useState } from "react";
import { Download, Layout, Palette, RotateCcw, Save, Sliders, Upload } from "lucide-react";
import { usePanel } from "../store";
import type { Page, StudioConfig } from "../types";
import { Badge, Button, Card, CardHeader, Field, Input, PageHeader, Select, Tabs, Toggle } from "../components/ui";
import { PAGE_META } from "./Shell";

const ACCENT_PRESETS = [
  { name: "Default Violet", accent: "#8b5cf6", hover: "#7c4dff" },
  { name: "Ocean Blue", accent: "#0ea5e9", hover: "#0284c7" },
  { name: "Emerald", accent: "#10b981", hover: "#059669" },
  { name: "Rose", accent: "#f43f5e", hover: "#e11d48" },
  { name: "Amber", accent: "#f59e0b", hover: "#d97706" },
  { name: "Indigo", accent: "#6366f1", hover: "#4f46e5" },
];

const TOGGLEABLE_PAGES: Page[] = [
  "domains", "databases", "files", "ai", "email", "ssl", "backups",
  "apps", "software", "cron", "logs", "terminal", "cloudflare", "deploy",
];

export function StudioPage() {
  const p = usePanel();
  const [tab, setTab] = useState<"branding" | "layout" | "bundle">("branding");
  const [draft, setDraft] = useState<StudioConfig>(p.studio);
  const [saving, setSaving] = useState(false);
  const [bundleText, setBundleText] = useState("");

  useEffect(() => {
    setDraft(p.studio);
  }, [p.studio]);

  const save = async () => {
    setSaving(true);
    try {
      await p.saveStudio(draft);
      p.toast("Customization saved", "Branding, tokens, and navigation persisted to server state", "ok");
    } catch (err: any) {
      p.toast("Save failed", err?.message || "Could not save customization", "bad");
    } finally {
      setSaving(false);
    }
  };

  const restoreDefaults = async () => {
    setSaving(true);
    try {
      await p.resetStudio();
      p.toast("Defaults restored", "Restored default Horeki glass theme & layout", "info");
    } catch (err: any) {
      p.toast("Reset failed", err?.message || "Could not restore defaults", "bad");
    } finally {
      setSaving(false);
    }
  };

  const exportBundle = () => {
    const json = JSON.stringify(draft, null, 2);
    const blob = new Blob([json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `horeki-studio-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const importBundle = async () => {
    try {
      const parsed = JSON.parse(bundleText);
      setSaving(true);
      await p.saveStudio(parsed);
      setBundleText("");
      p.toast("Bundle imported", "Applied configuration bundle", "ok");
    } catch (err: any) {
      p.toast("Invalid JSON bundle", err?.message || "Check JSON syntax", "bad");
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Developer & Agency"
        title="Customization Studio"
        subtitle="White-label branding, design tokens, sidebar module visibility, and exportable configuration bundles without altering core panel stability."
        actions={
          <div className="flex items-center gap-2">
            <Button variant="outline" icon={RotateCcw} disabled={saving} onClick={restoreDefaults}>
              Restore defaults
            </Button>
            <Button icon={Save} loading={saving} onClick={save}>
              Save & publish
            </Button>
          </div>
        }
      />

      <Tabs
        tabs={[
          { id: "branding", label: "Branding & Tokens" },
          { id: "layout", label: "Layout & Modules" },
          { id: "bundle", label: "Export / Import" },
        ]}
        value={tab}
        onChange={setTab}
      />

      {tab === "branding" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="p-5 space-y-4">
            <CardHeader title="White-Label Identity" subtitle="Displayed in sidebar & browser tab titles" icon={Sliders} className="px-0 pt-0" />
            <Field label="Brand / Panel Name">
              <Input value={draft.brandName} onChange={(e) => setDraft({ ...draft, brandName: e.target.value })} placeholder="Horeki" />
            </Field>
            <Field label="Subtitle / Tagline">
              <Input value={draft.brandSubtitle} onChange={(e) => setDraft({ ...draft, brandSubtitle: e.target.value })} placeholder="c-Panel" />
            </Field>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="UI Density">
                <Select
                  ariaLabel="UI density"
                  value={draft.density}
                  onChange={(v) => setDraft({ ...draft, density: v as "comfortable" | "compact" })}
                  options={[
                    { value: "comfortable", label: "Comfortable (Default)" },
                    { value: "compact", label: "Compact" },
                  ]}
                />
              </Field>
              <Field label="Font Scale (%)">
                <Select
                  ariaLabel="Font scale"
                  value={String(draft.fontScale)}
                  onChange={(v) => setDraft({ ...draft, fontScale: Number(v) })}
                  options={[
                    { value: "90", label: "90% (Dense)" },
                    { value: "95", label: "95%" },
                    { value: "100", label: "100% (Default)" },
                    { value: "105", label: "105%" },
                    { value: "110", label: "110% (Large)" },
                  ]}
                />
              </Field>
            </div>
          </Card>

          <Card className="p-5 space-y-4">
            <CardHeader title="Accent & Theme Tokens" subtitle="Preserves the glass theme while adapting accent tokens" icon={Palette} className="px-0 pt-0" />
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
              {ACCENT_PRESETS.map((pr) => {
                const active = draft.accent.toLowerCase() === pr.accent.toLowerCase();
                return (
                  <button
                    key={pr.name}
                    type="button"
                    onClick={() => setDraft({ ...draft, accent: pr.accent, accentHover: pr.hover })}
                    className={`flex items-center gap-2.5 rounded-xl border p-2.5 text-left transition ${
                      active ? "border-accent bg-accent/10" : "border-line bg-field hover:border-line-2"
                    }`}
                  >
                    <span className="h-5 w-5 rounded-full shrink-0" style={{ background: pr.accent }} />
                    <span className="text-xs font-medium text-fg truncate">{pr.name}</span>
                  </button>
                );
              })}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Custom Accent Hex">
                <Input value={draft.accent} onChange={(e) => setDraft({ ...draft, accent: e.target.value })} className="font-mono text-xs" placeholder="#8b5cf6" />
              </Field>
              <Field label="Hover Accent Hex">
                <Input value={draft.accentHover} onChange={(e) => setDraft({ ...draft, accentHover: e.target.value })} className="font-mono text-xs" placeholder="#7c4dff" />
              </Field>
            </div>
            <div className="rounded-xl border border-line bg-field p-3 flex items-center justify-between">
              <div>
                <p className="text-xs font-medium text-fg">Color Mode</p>
                <p className="text-[11px] text-fg-3">Switch between Dark Glass and Light Glass</p>
              </div>
              <Button size="sm" variant="outline" onClick={() => p.setTheme(p.theme === "dark" ? "light" : "dark")}>
                {p.theme === "dark" ? "Dark Glass" : "Light Glass"}
              </Button>
            </div>
          </Card>
        </div>
      )}

      {tab === "layout" && (
        <Card className="p-5 space-y-4">
          <CardHeader title="Navigation & Module Visibility" subtitle="Hide unused modules from the sidebar without disabling security routes" icon={Layout} className="px-0 pt-0" />
          <div className="max-w-sm">
            <Field label="Preferred Start Page">
              <Select
                ariaLabel="Preferred start page"
                value={draft.startPage}
                onChange={(v) => setDraft({ ...draft, startPage: v as Page })}
                options={(["overview", ...TOGGLEABLE_PAGES] as Page[]).map((k) => ({ value: k, label: PAGE_META[k].label }))}
              />
            </Field>
          </div>
          <div className="rounded-xl border border-line bg-field divide-y divide-line">
            {TOGGLEABLE_PAGES.map((pg) => {
              const visible = !draft.hiddenPages.includes(pg);
              return (
                <Toggle
                  key={pg}
                  size="sm"
                  className="px-4"
                  checked={visible}
                  onChange={(on) =>
                    setDraft({
                      ...draft,
                      hiddenPages: on ? draft.hiddenPages.filter((x) => x !== pg) : [...draft.hiddenPages, pg],
                    })
                  }
                  label={PAGE_META[pg].label}
                  description={PAGE_META[pg].hint}
                />
              );
            })}
          </div>
        </Card>
      )}

      {tab === "bundle" && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card className="p-5 space-y-3">
            <CardHeader title="Export Configuration" subtitle="Download your studio branding & layout JSON" icon={Download} className="px-0 pt-0" />
            <pre className="rounded-xl border border-line bg-field p-3 text-xs font-mono overflow-auto max-h-64">{JSON.stringify(draft, null, 2)}</pre>
            <Button variant="outline" icon={Download} onClick={exportBundle}>
              Export JSON bundle
            </Button>
          </Card>

          <Card className="p-5 space-y-3">
            <CardHeader title="Import Configuration" subtitle="Paste a saved Studio JSON bundle to apply" icon={Upload} className="px-0 pt-0" actions={<Badge tone="neutral">Validated</Badge>} />
            <textarea
              aria-label="Studio configuration JSON"
              rows={9}
              value={bundleText}
              onChange={(e) => setBundleText(e.target.value)}
              placeholder='{"brandName":"Acme Cloud","accent":"#0ea5e9",...}'
              className="w-full rounded-xl border border-line bg-field p-3 text-xs font-mono outline-none focus:border-accent/60"
            />
            <Button icon={Upload} disabled={!bundleText.trim() || saving} onClick={importBundle}>
              Import & apply
            </Button>
          </Card>
        </div>
      )}
    </div>
  );
}
