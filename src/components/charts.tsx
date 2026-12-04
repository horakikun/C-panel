import { memo, useEffect, useId, useMemo, useRef, useState, type MouseEvent } from "react";
import { cn } from "../utils/cn";

export function useSize<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const r = entries[0].contentRect;
      // Only re-render on a real change: ResizeObserver fires on every layout
      // pass, and an unconditional setState here re-rendered the whole chart
      // (SVG rebuild) on each poll tick even when the box never moved.
      // Round before comparing: sub-pixel churn from a scrollbar or font
      // metrics must not start an observer → render → observer loop.
      const next = { w: Math.round(r.width), h: Math.round(r.height) };
      setSize((prev) => (prev.w === next.w && prev.h === next.h ? prev : next));
    });
    ro.observe(el);
    const initial = { w: Math.round(el.clientWidth), h: Math.round(el.clientHeight) };
    setSize((prev) => (prev.w === initial.w && prev.h === initial.h ? prev : initial));
    return () => ro.disconnect();
  }, []);
  return [ref, size] as const;
}

function smoothPath(pts: { x: number; y: number }[]) {
  if (!pts.length) return "";
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 1; i < pts.length; i++) {
    const p0 = pts[i - 1];
    const p1 = pts[i];
    const cx = (p0.x + p1.x) / 2;
    d += ` C${cx},${p0.y} ${cx},${p1.y} ${p1.x},${p1.y}`;
  }
  return d;
}

export interface Series {
  name: string;
  color: string;
  data: number[];
  dashed?: boolean;
}

function LineChartImpl({ series, labels, height = 260, yMax, unit = "%", className }: { series: Series[]; labels: string[]; height?: number; yMax?: number; unit?: string; className?: string }) {
  const [ref, { w }] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const gid = useId().replace(/:/g, "");
  const pad = { l: 44, r: 16, t: 14, b: 28 };
  const W = Math.max(w, 10);
  const H = height;
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const n = labels.length;
  const rawMax = Math.max(1, ...series.flatMap((s) => s.data));
  const max = yMax ?? Math.max(10, Math.ceil((rawMax * 1.2) / 10) * 10);
  const X = (i: number) => pad.l + (n > 1 ? (i * iw) / (n - 1) : iw / 2);
  const Y = (v: number) => pad.t + ih - (Math.min(v, max) / max) * ih;
  const ticks = 4;
  const tickVals = Array.from({ length: ticks + 1 }, (_, i) => (max / ticks) * i);
  const labelEvery = Math.max(1, Math.ceil(n / 6));
  const fmtTick = (v: number) => (unit === "%" ? `${Math.round(v)}%` : `${Math.round(v)}`);

  // Paths are rebuilt only when the geometry or data actually changes. The
  // parent (Overview / Logs) re-renders on every 2 s poll even when the chart's
  // own inputs are identical, and `smoothPath` over 40 points × 2 series on
  // every one of those renders is pure waste — it also kept allocating a fresh
  // `d` string (and a fresh <defs> tree) each time.
  // Keyed on the data itself, not the array identity: callers build a fresh
  // `series` array on every render, so depending on it would defeat the memo.
  const seriesKey = series.map((s) => `${s.name}:${s.data.slice(0, n).join(",")}`).join("|");
  const paths = useMemo(
    () =>
      series.map((s) => {
        const pts = s.data.slice(0, n).map((v, i) => ({ x: X(i), y: Y(v) }));
        if (!pts.length) return null;
        const d = smoothPath(pts);
        return { name: s.name, d, area: `${d} L${pts[pts.length - 1].x},${Y(0)} L${pts[0].x},${Y(0)} Z` };
      }),
    // X/Y are pure functions of these values, so the key is exhaustive.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [seriesKey, n, iw, ih, max]
  );

  const onMove = (e: MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const i = n > 1 ? Math.round(((x - pad.l) / iw) * (n - 1)) : 0;
    setHover(Math.max(0, Math.min(n - 1, i)));
  };

  return (
    <div ref={ref} className={cn("relative w-full", className)}>
      {w > 0 && (
        <svg width={W} height={H} onMouseMove={onMove} onMouseLeave={() => setHover(null)} className="block overflow-visible select-none">
          <defs>
            {series.map((s, i) => (
              <linearGradient key={i} id={`${gid}-${i}`} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={s.color} stopOpacity={0.3} />
                <stop offset="100%" stopColor={s.color} stopOpacity={0.02} />
              </linearGradient>
            ))}
          </defs>
          {tickVals.map((v) => (
            <g key={v}>
              <line x1={pad.l} x2={W - pad.r} y1={Y(v)} y2={Y(v)} stroke="var(--line)" strokeDasharray="3 5" />
              <text x={pad.l - 8} y={Y(v) + 3.5} textAnchor="end" fontSize="10" fill="var(--text-3)" className="tabular">
                {fmtTick(v)}
              </text>
            </g>
          ))}
          {labels.map((l, i) =>
            i % labelEvery === 0 || i === n - 1 ? (
              <text key={i} x={X(i)} y={H - 8} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"} fontSize="10" fill="var(--text-3)" className="tabular">
                {l}
              </text>
            ) : null
          )}
          {series.map((s, si) => {
            const p = paths[si];
            if (!p) return null;
            return (
              <g key={s.name}>
                {!s.dashed && <path d={p.area} fill={`url(#${gid}-${si})`} />}
                <path d={p.d} fill="none" stroke={s.color} strokeWidth={2} strokeDasharray={s.dashed ? "5 5" : undefined} strokeLinejoin="round" strokeLinecap="round" />
              </g>
            );
          })}
          {hover !== null && (
            <g>
              <line x1={X(hover)} x2={X(hover)} y1={pad.t} y2={pad.t + ih} stroke="var(--line-2)" strokeDasharray="3 3" />
              {series.map((s) => (
                <circle key={s.name} cx={X(hover)} cy={Y(s.data[hover] ?? 0)} r={4} fill="var(--bg)" stroke={s.color} strokeWidth={2} />
              ))}
            </g>
          )}
        </svg>
      )}
      {hover !== null && w > 0 && (
        <div
          className="absolute pointer-events-none glass-2 rounded-xl px-3 py-2 text-xs min-w-[160px] anim-fade-in"
          style={{ left: X(hover) + 12 + 170 > W ? X(hover) - 182 : X(hover) + 12, top: pad.t + 6 }}
        >
          <p className="text-fg-3 mb-1.5 font-medium">{labels[hover]}</p>
          {series.map((s) => (
            <div key={s.name} className="flex items-center justify-between gap-4 py-0.5">
              <span className="flex items-center gap-1.5 text-fg-2">
                <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />
                {s.name}
              </span>
              <span className="font-semibold text-fg tabular">
                {(s.data[hover] ?? 0).toFixed(1)}
                {unit}
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="flex items-center gap-4 px-1 pt-1 text-[11px] text-fg-3">
        {series.map((s) => (
          <span key={s.name} className="inline-flex items-center gap-1.5">
            <span className="inline-block h-0.5 w-4 rounded-full" style={{ background: s.color, ...(s.dashed ? { backgroundImage: `linear-gradient(90deg, ${s.color} 60%, transparent 60%)`, backgroundSize: "6px 2px" } : {}) }} />
            {s.name}
          </span>
        ))}
      </div>
    </div>
  );
}

function BarChartImpl({ groups, series, height = 220, unit = "", className }: { groups: { label: string; values: number[] }[]; series: { name: string; color: string }[]; height?: number; unit?: string; className?: string }) {
  const [ref, { w }] = useSize<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const pad = { l: 40, r: 8, t: 10, b: 26 };
  const W = Math.max(w, 10);
  const H = height;
  const iw = W - pad.l - pad.r;
  const ih = H - pad.t - pad.b;
  const n = groups.length;
  const max = Math.max(10, Math.ceil((Math.max(1, ...groups.map((g) => g.values.reduce((a, b) => a + b, 0))) * 1.2) / 10) * 10);
  const slot = n ? iw / n : iw;
  const bw = Math.min(30, slot * 0.55);
  const Y = (v: number) => pad.t + ih - (v / max) * ih;
  const ticks = 4;
  return (
    <div ref={ref} className={cn("relative w-full", className)}>
      {w > 0 && (
        <svg width={W} height={H} className="block overflow-visible select-none" onMouseLeave={() => setHover(null)}>
          {Array.from({ length: ticks + 1 }, (_, i) => (max / ticks) * i).map((v) => (
            <g key={v}>
              <line x1={pad.l} x2={W - pad.r} y1={Y(v)} y2={Y(v)} stroke="var(--line)" strokeDasharray="3 5" />
              <text x={pad.l - 8} y={Y(v) + 3.5} textAnchor="end" fontSize="10" fill="var(--text-3)" className="tabular">
                {Math.round(v)}
                {unit}
              </text>
            </g>
          ))}
          {groups.map((g, gi) => {
            const x = pad.l + slot * gi + (slot - bw) / 2;
            let acc = 0;
            return (
              <g key={gi} onMouseEnter={() => setHover(gi)}>
                <rect x={pad.l + slot * gi} y={pad.t} width={slot} height={ih} fill={hover === gi ? "var(--hover)" : "transparent"} rx={6} />
                {g.values.map((v, vi) => {
                  const y0 = Y(acc);
                  acc += v;
                  const y1 = Y(acc);
                  return <rect key={vi} x={x} y={y1} width={bw} height={Math.max(0, y0 - y1)} fill={series[vi]?.color ?? "var(--accent)"} rx={3} opacity={hover === null || hover === gi ? 1 : 0.45} className="transition-opacity" />;
                })}
                <text x={pad.l + slot * gi + slot / 2} y={H - 8} textAnchor="middle" fontSize="10" fill="var(--text-3)" className="tabular">
                  {g.label}
                </text>
              </g>
            );
          })}
        </svg>
      )}
      {hover !== null && w > 0 && (
        <div className="absolute pointer-events-none glass-2 rounded-xl px-3 py-2 text-xs min-w-[150px] anim-fade-in" style={{ left: Math.min(W - 170, pad.l + slot * hover + slot / 2 - 75), top: 0 }}>
          <p className="text-fg-3 mb-1.5 font-medium">{groups[hover]?.label}</p>
          {series.map((s, vi) => (
            <div key={s.name} className="flex items-center justify-between gap-4 py-0.5">
              <span className="flex items-center gap-1.5 text-fg-2">
                <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />
                {s.name}
              </span>
              <span className="font-semibold text-fg tabular">
                {(groups[hover]?.values[vi] ?? 0).toFixed(0)}
                {unit}
              </span>
            </div>
          ))}
        </div>
      )}
      <div className="flex items-center gap-4 px-1 pt-1 text-[11px] text-fg-3">
        {series.map((s) => (
          <span key={s.name} className="inline-flex items-center gap-1.5">
            <span className="h-2 w-2 rounded-full" style={{ background: s.color }} />
            {s.name}
          </span>
        ))}
      </div>
    </div>
  );
}

function SparklineImpl({ data, color = "var(--accent)", height = 36, className }: { data: number[]; color?: string; height?: number; className?: string }) {
  const [ref, { w }] = useSize<HTMLDivElement>();
  const gid = useId().replace(/:/g, "");
  const n = data.length;
  const max = Math.max(...data, 1);
  const min = Math.min(...data, 0);
  const span = Math.max(1, max - min);
  const X = (i: number) => (n > 1 ? (i / (n - 1)) * w : 0);
  const Y = (v: number) => 3 + (height - 6) - ((v - min) / span) * (height - 6);
  const pts = data.map((v, i) => ({ x: X(i), y: Y(v) }));
  const d = smoothPath(pts);
  return (
    <div ref={ref} className={cn("w-full", className)} style={{ height }}>
      {w > 0 && (
        <svg width={w} height={height} className="block overflow-visible">
          <defs>
            <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={color} stopOpacity={0.35} />
              <stop offset="100%" stopColor={color} stopOpacity={0} />
            </linearGradient>
          </defs>
          <path d={`${d} L${w},${height} L0,${height} Z`} fill={`url(#${gid})`} />
          <path d={d} fill="none" stroke={color} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" />
          {pts.length > 0 && <circle cx={pts[pts.length - 1].x - 2} cy={pts[pts.length - 1].y} r={2.8} fill={color} />}
        </svg>
      )}
    </div>
  );
}

function CoresBarsImpl({ values, className }: { values: number[]; className?: string }) {
  return (
    <div className={cn("flex items-end gap-1 h-8", className)}>
      {values.map((v, i) => (
        <div key={i} className="w-1.5 rounded-sm transition-all duration-500" style={{ height: `${Math.max(8, v)}%`, background: v > 85 ? "var(--bad)" : v > 60 ? "var(--warn)" : "var(--accent)" }} />
      ))}
    </div>
  );
}

function DonutImpl({ segments, size = 120, thickness = 14, center }: { segments: { label: string; value: number; color: string }[]; size?: number; thickness?: number; center?: { value: string; label: string } }) {
  const total = Math.max(1, segments.reduce((a, s) => a + s.value, 0));
  const r = (size - thickness) / 2;
  const c = 2 * Math.PI * r;
  let offset = 0;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--field)" strokeWidth={thickness} />
        {segments.map((s) => {
          const len = (s.value / total) * c;
          const el = <circle key={s.label} cx={size / 2} cy={size / 2} r={r} fill="none" stroke={s.color} strokeWidth={thickness} strokeDasharray={`${len} ${c - len}`} strokeDashoffset={-offset} strokeLinecap="butt" className="transition-all duration-700" />;
          offset += len;
          return el;
        })}
      </svg>
      {center && (
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="text-lg font-semibold tabular text-fg leading-none">{center.value}</span>
          <span className="text-[10px] text-fg-3 mt-1">{center.label}</span>
        </div>
      )}
    </div>
  );
}

/* Memoised exports.
 *
 * Every caller passes freshly-built `series` / `groups` arrays, so `memo` with
 * default (shallow) comparison would never bail out. These comparators look at
 * what actually affects the drawing: the numeric data, the labels and the
 * geometry. A parent that re-renders on a 2 s poll with identical telemetry now
 * costs nothing instead of rebuilding the SVG.
 */
const sameNumbers = (a: number[] = [], b: number[] = []) =>
  a.length === b.length && a.every((value, index) => value === b[index]);

const sameSeries = (a: Series[] = [], b: Series[] = []) =>
  a.length === b.length &&
  a.every((s, i) => s.name === b[i].name && s.color === b[i].color && s.dashed === b[i].dashed && sameNumbers(s.data, b[i].data));

export const LineChart = memo(LineChartImpl, (prev, next) => {
  if (prev.height !== next.height || prev.yMax !== next.yMax || prev.unit !== next.unit || prev.className !== next.className) return false;
  if (prev.labels.length !== next.labels.length) return false;
  if (!prev.labels.every((label, i) => label === next.labels[i])) return false;
  return sameSeries(prev.series, next.series);
});

export const BarChart = memo(BarChartImpl, (prev, next) => {
  if (prev.height !== next.height || prev.unit !== next.unit || prev.className !== next.className) return false;
  if (prev.groups.length !== next.groups.length) return false;
  if (prev.series.length !== next.series.length) return false;
  if (!prev.series.every((s, i) => s.name === next.series[i].name && s.color === next.series[i].color)) return false;
  return prev.groups.every((g, i) => g.label === next.groups[i].label && sameNumbers(g.values, next.groups[i].values));
});

export const Sparkline = memo(SparklineImpl, (prev, next) =>
  prev.color === next.color && prev.height === next.height && prev.className === next.className && sameNumbers(prev.data, next.data));

export const CoresBars = memo(CoresBarsImpl, (prev, next) => prev.className === next.className && sameNumbers(prev.values, next.values));

export const Donut = memo(DonutImpl, (prev, next) => {
  if (prev.size !== next.size || prev.thickness !== next.thickness) return false;
  if (prev.center?.value !== next.center?.value || prev.center?.label !== next.center?.label) return false;
  if (prev.segments.length !== next.segments.length) return false;
  return prev.segments.every((s, i) => s.label === next.segments[i].label && s.value === next.segments[i].value && s.color === next.segments[i].color);
});
