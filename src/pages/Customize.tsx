import { useState } from "react";
import { Check, Palette, RotateCcw, Save } from "lucide-react";
import { usePanel } from "../store";
import { apiFetch } from "../utils/api";
import type { PanelCustomization } from "../types";
import { Button, Card, CardHeader, Field, Input, PageHeader } from "../components/ui";

const ACCENT_PRESETS = [
  { name: "Horeki Violet", hex: "#8b5cf6" },
  { name: "Electric Blue", hex: "#3b82f6" },
  { name: "Emerald Green", hex: "#10b981" },
  { name: "Cyan Pulse", hex: "#06b6d4" },
  { name: "Amber Gold", hex: "#f59e0b" },
  { name: "Rose Red", hex: "#f43f5e" },
];

export function CustomizePage() {
  const p = usePanel();
  const [form, setForm] = useState<PanelCustomization>(p.customization);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      const res = await apiFetch<{ customization: PanelCustomization }>("/api/customization", {
        method: "PUT",
        body: JSON.stringify(form),
      });
      p.setCustomization(res.customization);
      p.toast("Panel customization saved", "Branding and accent colors updated live", "ok");
    } catch (err: any) {
      p.toast("Save failed", err.message, "bad");
    } finally {
      setSaving(false);
    }
  };

  const reset = () => {
    const def: PanelCustomization = {
      panelName: "Horeki",
      tagline: "c-Panel v4.0",
      planName: "Self-Hosted Node",
      storageLabel: "NVMe",
      accentColor: "#8b5cf6",
      logoText: "H",
      footerText: "Horeki Open-Source Cloud Control Panel",
    };
    setForm(def);
    p.setCustomization(def);
  };

  return (
    <div className="space-y-5">
      <PageHeader
        eyebrow="Server"
        title="Panel Customization"
        subtitle="White-label your hosting control panel — customize brand name, plan label, storage badge, and accent color across the entire UI."
        actions={
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" icon={RotateCcw} onClick={reset}>Reset Defaults</Button>
            <Button size="sm" icon={Save} loading={saving} onClick={() => void save()}>Save Changes</Button>
          </div>
        }
      />

      <div className="grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2 p-6 space-y-4">
          <h2 className="text-base font-semibold text-fg">Branding & Plan Labels</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Panel Brand Name">
              <Input value={form.panelName} onChange={(e) => setForm({ ...form, panelName: e.target.value })} placeholder="Horeki" />
            </Field>
            <Field label="Subtitle / Version Tag">
              <Input value={form.tagline} onChange={(e) => setForm({ ...form, tagline: e.target.value })} placeholder="c-Panel v4.0" />
            </Field>
            <Field label="Sidebar Plan / Node Name" hint="Shown above the live server disk usage bar.">
              <Input value={form.planName} onChange={(e) => setForm({ ...form, planName: e.target.value })} placeholder="Self-Hosted Node" />
            </Field>
            <Field label="Storage Badge Label">
              <Input value={form.storageLabel} onChange={(e) => setForm({ ...form, storageLabel: e.target.value })} placeholder="NVMe" />
            </Field>
          </div>
          <Field label="Custom Footer Text">
            <Input value={form.footerText} onChange={(e) => setForm({ ...form, footerText: e.target.value })} />
          </Field>
        </Card>

        <Card>
          <CardHeader title="Accent Color" subtitle="Instant live theme preview" icon={Palette} />
          <div className="px-5 pb-5 space-y-4">
            <div className="grid grid-cols-2 gap-2">
              {ACCENT_PRESETS.map((pr) => (
                <button
                  key={pr.hex}
                  type="button"
                  onClick={() => {
                    const next = { ...form, accentColor: pr.hex };
                    setForm(next);
                    p.setCustomization(next);
                  }}
                  className="flex items-center gap-2.5 rounded-xl border border-line bg-field px-3 py-2 text-xs text-fg hover:border-line-2 transition"
                >
                  <span className="h-4 w-4 rounded-full shrink-0" style={{ background: pr.hex }} />
                  <span className="truncate flex-1 text-left">{pr.name}</span>
                  {form.accentColor.toLowerCase() === pr.hex && <Check className="h-3.5 w-3.5 text-ok" />}
                </button>
              ))}
            </div>
            <Field label="Custom Hex Color">
              <div className="flex items-center gap-2">
                <input
                  type="color"
                  value={form.accentColor}
                  onChange={(e) => {
                    const next = { ...form, accentColor: e.target.value };
                    setForm(next);
                    p.setCustomization(next);
                  }}
                  className="h-10 w-12 rounded-lg border border-line bg-field cursor-pointer"
                />
                <Input value={form.accentColor} onChange={(e) => setForm({ ...form, accentColor: e.target.value })} className="font-mono text-xs flex-1" />
              </div>
            </Field>
          </div>
        </Card>
      </div>
    </div>
  );
}
