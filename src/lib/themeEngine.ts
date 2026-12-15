import type { PanelCustomization } from "../types";

export const DEFAULT_CUSTOMIZATION: PanelCustomization = {
  panelName: "Horeki",
  tagline: "c-Panel v4.1",
  planName: "Self-Hosted Node",
  storageLabel: "NVMe",
  accentColor: "#8b5cf6",
  secondaryColor: "#7c4dff",
  okColor: "#34d399",
  warnColor: "#fbbf24",
  badColor: "#fb7185",
  infoColor: "#38bdf8",
  bgOverride: "",
  bg2Override: "",
  skinId: "horeki-dark",
  logoText: "H",
  logoUrl: "",
  faviconUrl: "",
  footerText: "Horeki Open-Source Cloud Control Panel · v4.1",
  showFooter: false,
  fontFamily: "Inter",
  monoFont: "JetBrains Mono",
  fontScale: 1,
  borderRadius: 16,
  cardStyle: "glass",
  bgPattern: "grid",
  noiseOpacity: 0.04,
  animSpeed: 1,
  sidebarPosition: "left",
  sidebarWidth: 268,
  headerSticky: true,
  headerCompact: false,
  showHeaderSearch: true,
  showHeaderAi: true,
  showHeaderAddDomain: true,
  contentDensity: "comfortable",
  contentMaxWidth: "1600px",
  disabledModules: [],
  customMenuLinks: [],
  webhooks: [],
  highContrast: false,
  colorBlindMode: "none",
  rtl: false,
  customCss: "",
};

export interface SkinPreset {
  id: string;
  name: string;
  category: "Dark" | "Light" | "Gradient";
  themeMode: "dark" | "light";
  preview: [string, string, string];
  patch: Partial<PanelCustomization>;
}

export const THEME_SKINS: SkinPreset[] = [
  {
    id: "horeki-dark",
    name: "Horeki Violet",
    category: "Dark",
    themeMode: "dark",
    preview: ["#0a0d14", "#8b5cf6", "#38bdf8"],
    patch: { skinId: "horeki-dark", accentColor: "#8b5cf6", secondaryColor: "#7c4dff", bgOverride: "", bg2Override: "", cardStyle: "glass", bgPattern: "grid" },
  },
  {
    id: "oled-black",
    name: "OLED True Black",
    category: "Dark",
    themeMode: "dark",
    preview: ["#000000", "#a855f7", "#22c55e"],
    patch: { skinId: "oled-black", accentColor: "#a855f7", secondaryColor: "#9333ea", bgOverride: "#000000", bg2Override: "#070709", cardStyle: "bordered", bgPattern: "none" },
  },
  {
    id: "cyberpunk",
    name: "Midnight Cyber",
    category: "Gradient",
    themeMode: "dark",
    preview: ["#090517", "#ec4899", "#06b6d4"],
    patch: { skinId: "cyberpunk", accentColor: "#ec4899", secondaryColor: "#db2777", infoColor: "#06b6d4", bgOverride: "#090517", bg2Override: "#120a29", cardStyle: "glass", bgPattern: "mesh" },
  },
  {
    id: "terminal-green",
    name: "Terminal Matrix",
    category: "Dark",
    themeMode: "dark",
    preview: ["#050b07", "#10b981", "#34d399"],
    patch: { skinId: "terminal-green", accentColor: "#10b981", secondaryColor: "#059669", okColor: "#22c55e", bgOverride: "#050b07", bg2Override: "#0a150e", cardStyle: "bordered", bgPattern: "dots", borderRadius: 6 },
  },
  {
    id: "aurora-ocean",
    name: "Aurora Ocean",
    category: "Gradient",
    themeMode: "dark",
    preview: ["#07111e", "#0ea5e9", "#2dd4bf"],
    patch: { skinId: "aurora-ocean", accentColor: "#0ea5e9", secondaryColor: "#0284c7", okColor: "#2dd4bf", bgOverride: "#07111e", bg2Override: "#0d1b2e", cardStyle: "glass", bgPattern: "mesh" },
  },
  {
    id: "sunset-amber",
    name: "Sunset Neon",
    category: "Gradient",
    themeMode: "dark",
    preview: ["#140a08", "#f97316", "#f43f5e"],
    patch: { skinId: "sunset-amber", accentColor: "#f97316", secondaryColor: "#ea580c", bgOverride: "#140a08", bg2Override: "#1f110d", cardStyle: "glass", bgPattern: "grid" },
  },
  {
    id: "paper-light",
    name: "Paper Minimal",
    category: "Light",
    themeMode: "light",
    preview: ["#f8fafc", "#2563eb", "#0f172a"],
    patch: { skinId: "paper-light", accentColor: "#2563eb", secondaryColor: "#1d4ed8", bgOverride: "#f8fafc", bg2Override: "#ffffff", cardStyle: "solid", bgPattern: "none" },
  },
  {
    id: "pastel-glass",
    name: "Pastel Glass",
    category: "Light",
    themeMode: "light",
    preview: ["#eef2ff", "#7c3aed", "#ec4899"],
    patch: { skinId: "pastel-glass", accentColor: "#7c3aed", secondaryColor: "#6d28d9", bgOverride: "#eef2ff", bg2Override: "#ffffff", cardStyle: "glass", bgPattern: "dots" },
  },
];

export const FONT_PRESETS = [
  { id: "Inter", label: "Inter (Default)", google: "" },
  { id: "System UI", label: "System UI Native", google: "" },
  { id: "Plus Jakarta Sans", label: "Plus Jakarta Sans", google: "Plus+Jakarta+Sans:wght@400;500;600;700" },
  { id: "Space Grotesk", label: "Space Grotesk", google: "Space+Grotesk:wght@400;500;600;700" },
  { id: "Poppins", label: "Poppins", google: "Poppins:wght@400;500;600;700" },
  { id: "JetBrains Mono", label: "JetBrains Mono (Dev)", google: "JetBrains+Mono:wght@400;500;600;700" },
];

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace("#", "").trim();
  if (clean.length !== 6) return [139, 92, 246];
  return [
    parseInt(clean.slice(0, 2), 16) || 0,
    parseInt(clean.slice(2, 4), 16) || 0,
    parseInt(clean.slice(4, 6), 16) || 0,
  ];
}

function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

export function darkenHex(hex: string, factor = 0.85): string {
  const [r, g, b] = hexToRgb(hex);
  return rgbToHex(r * factor, g * factor, b * factor);
}

export function wcagContrastRatio(hex1: string, hex2: string): number {
  const lum = (hex: string) => {
    const [r, g, b] = hexToRgb(hex).map((v) => {
      const s = v / 255;
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const l1 = lum(hex1);
  const l2 = lum(hex2);
  const bright = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return Number(((bright + 0.05) / (dark + 0.05)).toFixed(2));
}

export function exportThemeCss(c: PanelCustomization): string {
  return [
    `/* Horeki c-Panel v4.1 Exported Theme — ${c.panelName} */`,
    `:root {`,
    `  --accent: ${c.accentColor};`,
    `  --accent-2: ${c.secondaryColor || darkenHex(c.accentColor)};`,
    `  --ok: ${c.okColor || "#34d399"};`,
    `  --warn: ${c.warnColor || "#fbbf24"};`,
    `  --bad: ${c.badColor || "#fb7185"};`,
    `  --info: ${c.infoColor || "#38bdf8"};`,
    ...(c.bgOverride ? [`  --bg: ${c.bgOverride};`] : []),
    ...(c.bg2Override ? [`  --bg-2: ${c.bg2Override};`] : []),
    `  --radius-base: ${c.borderRadius ?? 16}px;`,
    `  --noise-opacity: ${c.noiseOpacity ?? 0.04};`,
    `}`,
    c.customCss ? `\n/* Custom CSS */\n${c.customCss}` : "",
  ].join("\n");
}

export function applyCustomizationToDOM(raw: PanelCustomization): void {
  if (typeof document === "undefined") return;
  const c = { ...DEFAULT_CUSTOMIZATION, ...raw };
  const root = document.documentElement;

  // Colors
  root.style.setProperty("--accent", c.accentColor);
  root.style.setProperty("--accent-2", c.secondaryColor || darkenHex(c.accentColor));
  if (c.okColor) root.style.setProperty("--ok", c.okColor);
  if (c.warnColor) root.style.setProperty("--warn", c.warnColor);
  if (c.badColor) root.style.setProperty("--bad", c.badColor);
  if (c.infoColor) root.style.setProperty("--info", c.infoColor);

  if (c.bgOverride) root.style.setProperty("--bg", c.bgOverride);
  else root.style.removeProperty("--bg");
  if (c.bg2Override) root.style.setProperty("--bg-2", c.bg2Override);
  else root.style.removeProperty("--bg-2");

  // Typography
  const fontPreset = FONT_PRESETS.find((f) => f.id === c.fontFamily);
  if (fontPreset?.google) {
    let link = document.getElementById("horeki-google-font") as HTMLLinkElement | null;
    if (!link) {
      link = document.createElement("link");
      link.id = "horeki-google-font";
      link.rel = "stylesheet";
      document.head.appendChild(link);
    }
    const href = `https://fonts.googleapis.com/css2?family=${fontPreset.google}&display=swap`;
    if (link.href !== href) link.href = href;
  }
  if (c.fontFamily && c.fontFamily !== "Inter") {
    root.style.setProperty("--font-sans", `"${c.fontFamily}", ui-sans-serif, system-ui, sans-serif`);
  } else {
    root.style.removeProperty("--font-sans");
  }
  root.style.fontSize = `${Math.round((c.fontScale || 1) * 100)}%`;

  // Shape, Surface, Background & Motion
  root.style.setProperty("--radius-base", `${c.borderRadius ?? 16}px`);
  root.style.setProperty("--noise-opacity", String(c.noiseOpacity ?? 0.04));
  root.style.setProperty("--anim-mult", String(c.animSpeed ?? 1));
  root.dataset.cardStyle = c.cardStyle || "glass";
  root.dataset.bgPattern = c.bgPattern || "grid";
  root.dataset.density = c.contentDensity || "comfortable";
  root.dataset.highContrast = c.highContrast ? "true" : "false";
  root.dataset.colorblind = c.colorBlindMode || "none";
  root.dir = c.rtl ? "rtl" : "ltr";

  // Favicon override
  if (c.faviconUrl) {
    let fav = document.querySelector('link[rel="icon"]') as HTMLLinkElement | null;
    if (!fav) {
      fav = document.createElement("link");
      fav.rel = "icon";
      document.head.appendChild(fav);
    }
    fav.href = c.faviconUrl;
  }

  // Live Custom CSS Injection
  let styleEl = document.getElementById("horeki-custom-css") as HTMLStyleElement | null;
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = "horeki-custom-css";
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = c.customCss || "";
}
