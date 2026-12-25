import type { ElementNode } from "../core";
import type { OpenUiComponentRenderer } from "../renderer/OpenUiRenderer";

const PALETTE = [
  "#3b82f6",
  "#10b981",
  "#f59e0b",
  "#8b5cf6",
  "#ef4444",
  "#06b6d4",
  "#ec4899",
  "#84cc16",
];

interface ParsedSeries {
  name: string;
  values: number[];
  color: string;
}

interface ParsedSlice {
  label: string;
  value: number;
  color: string;
}

function parseSeriesList(raw: unknown): ParsedSeries[] {
  if (!Array.isArray(raw)) return [];
  const out: ParsedSeries[] = [];
  raw.forEach((item, idx) => {
    const color = PALETTE[idx % PALETTE.length];
    if (
      item &&
      typeof item === "object" &&
      (item as ElementNode).type === "element" &&
      (item as ElementNode).typeName === "Series"
    ) {
      const p = (item as ElementNode).props;
      out.push({
        name: String(p.name ?? `序列 ${idx + 1}`),
        values: Array.isArray(p.values) ? p.values.map((v) => Number(v) || 0) : [],
        color: typeof p.color === "string" && p.color ? p.color : color,
      });
    }
  });
  return out;
}

function parseSliceList(raw: unknown): ParsedSlice[] {
  if (!Array.isArray(raw)) return [];
  const out: ParsedSlice[] = [];
  raw.forEach((item, idx) => {
    const color = PALETTE[idx % PALETTE.length];
    if (
      item &&
      typeof item === "object" &&
      (item as ElementNode).type === "element" &&
      (item as ElementNode).typeName === "Slice"
    ) {
      const p = (item as ElementNode).props;
      out.push({
        label: String(p.label ?? `项 ${idx + 1}`),
        value: Math.max(0, Number(p.value) || 0),
        color: typeof p.color === "string" && p.color ? p.color : color,
      });
    }
  });
  return out;
}

function formatTick(v: number): string {
  if (Math.abs(v) >= 1_000_000) return `${(v / 1_000_000).toFixed(1)}M`;
  if (Math.abs(v) >= 1_000) return `${(v / 1_000).toFixed(1)}k`;
  return Number.isInteger(v) ? String(v) : v.toFixed(1);
}

function ChartLegend({ items }: { items: Array<{ label: string; color: string }> }) {
  if (items.length <= 1) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
      {items.map((item, idx) => (
        <span key={idx} className="inline-flex items-center gap-1.5">
          <span
            className="inline-block size-2 rounded-full"
            style={{ backgroundColor: item.color }}
          />
          <span>{item.label}</span>
        </span>
      ))}
    </div>
  );
}

export const SeriesComponent: OpenUiComponentRenderer<Record<string, unknown>> = () => null;
export const SliceComponent: OpenUiComponentRenderer<Record<string, unknown>> = () => null;

export const BarChartComponent: OpenUiComponentRenderer<{
  labels?: unknown;
  series?: unknown;
  title?: string;
  stacked?: boolean;
  horizontal?: boolean;
}> = ({ props }) => {
  const labels = Array.isArray(props.labels) ? props.labels.map(String) : [];
  const series = parseSeriesList(props.series);
  if (labels.length === 0 || series.length === 0) return null;

  const maxVal = Math.max(
    1,
    ...labels.map((_, i) =>
      props.stacked
        ? series.reduce((sum, s) => sum + Math.max(0, s.values[i] ?? 0), 0)
        : Math.max(...series.map((s) => Math.max(0, s.values[i] ?? 0))),
    ),
  );

  if (props.horizontal) {
    return (
      <div className="flex w-full flex-col gap-2 rounded-lg border border-border/60 bg-background/40 p-3">
        {props.title && <div className="text-xs font-medium text-foreground">{props.title}</div>}
        <ChartLegend items={series.map((s) => ({ label: s.name, color: s.color }))} />
        <div className="flex flex-col gap-2">
          {labels.map((label, i) => (
            <div key={i} className="flex flex-col gap-1">
              <div className="flex items-center justify-between text-[11px]">
                <span className="truncate text-muted-foreground">{label}</span>
                <span className="font-mono tabular-nums text-foreground">
                  {props.stacked
                    ? formatTick(series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0))
                    : series.map((s) => formatTick(s.values[i] ?? 0)).join(" / ")}
                </span>
              </div>
              {props.stacked ? (
                <div className="flex h-3 w-full overflow-hidden rounded bg-muted/60">
                  {series.map((s, si) => {
                    const pct = (Math.max(0, s.values[i] ?? 0) / maxVal) * 100;
                    return (
                      <div
                        key={si}
                        title={`${s.name}: ${s.values[i] ?? 0}`}
                        style={{ width: `${pct}%`, backgroundColor: s.color }}
                      />
                    );
                  })}
                </div>
              ) : (
                <div className="flex flex-col gap-0.5">
                  {series.map((s, si) => {
                    const pct = (Math.max(0, s.values[i] ?? 0) / maxVal) * 100;
                    return (
                      <div key={si} className="h-2.5 w-full overflow-hidden rounded bg-muted/60">
                        <div
                          title={`${s.name}: ${s.values[i] ?? 0}`}
                          className="h-full rounded transition-all"
                          style={{ width: `${pct}%`, backgroundColor: s.color }}
                        />
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  const width = 520;
  const height = 210;
  const padL = 42;
  const padR = 14;
  const padT = 14;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const slotW = plotW / labels.length;
  const groupW = slotW * 0.72;
  const ticks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div className="flex w-full flex-col gap-2 rounded-lg border border-border/60 bg-background/40 p-3">
      {props.title && <div className="text-xs font-medium text-foreground">{props.title}</div>}
      <ChartLegend items={series.map((s) => ({ label: s.name, color: s.color }))} />
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full"
        role="img"
        aria-label={props.title ?? "柱状图"}
      >
        {ticks.map((t) => {
          const y = padT + plotH * (1 - t);
          return (
            <g key={t}>
              <line
                x1={padL}
                x2={width - padR}
                y1={y}
                y2={y}
                stroke="currentColor"
                strokeOpacity={0.12}
                strokeDasharray={t === 0 ? undefined : "3 3"}
              />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                fontSize={10}
                fill="currentColor"
                opacity={0.55}
              >
                {formatTick(maxVal * t)}
              </text>
            </g>
          );
        })}
        {labels.map((label, i) => {
          const xCenter = padL + slotW * (i + 0.5);
          const xStart = xCenter - groupW / 2;
          let stackY = padT + plotH;
          return (
            <g key={i}>
              {props.stacked
                ? series.map((s, si) => {
                    const v = Math.max(0, s.values[i] ?? 0);
                    const h = (v / maxVal) * plotH;
                    stackY -= h;
                    return (
                      <rect
                        key={si}
                        x={xStart}
                        y={stackY}
                        width={groupW}
                        height={h}
                        rx={si === series.length - 1 ? 3 : 0}
                        fill={s.color}
                      >
                        <title>{`${label} · ${s.name}: ${v}`}</title>
                      </rect>
                    );
                  })
                : series.map((s, si) => {
                    const barW = Math.max(3, (groupW - (series.length - 1) * 2) / series.length);
                    const v = Math.max(0, s.values[i] ?? 0);
                    const h = (v / maxVal) * plotH;
                    return (
                      <rect
                        key={si}
                        x={xStart + si * (barW + 2)}
                        y={padT + plotH - h}
                        width={barW}
                        height={h}
                        rx={3}
                        fill={s.color}
                      >
                        <title>{`${label} · ${s.name}: ${v}`}</title>
                      </rect>
                    );
                  })}
              <text
                x={xCenter}
                y={height - 12}
                textAnchor="middle"
                fontSize={10}
                fill="currentColor"
                opacity={0.7}
              >
                {label.length > 8 ? `${label.slice(0, 7)}…` : label}
              </text>
            </g>
          );
        })}
      </svg>
    </div>
  );
};

export const LineChartComponent: OpenUiComponentRenderer<{
  labels?: unknown;
  series?: unknown;
  title?: string;
  area?: boolean;
  showDots?: boolean;
}> = ({ props }) => {
  const labels = Array.isArray(props.labels) ? props.labels.map(String) : [];
  const series = parseSeriesList(props.series);
  if (labels.length === 0 || series.length === 0) return null;

  const allVals = series.flatMap((s) => s.values);
  const maxVal = Math.max(1, ...allVals);
  const minVal = Math.min(0, ...allVals);
  const span = Math.max(1e-6, maxVal - minVal);

  const width = 520;
  const height = 210;
  const padL = 42;
  const padR = 14;
  const padT = 14;
  const padB = 34;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const xAt = (i: number) =>
    labels.length === 1 ? padL + plotW / 2 : padL + (i / (labels.length - 1)) * plotW;
  const yAt = (v: number) => padT + plotH - ((v - minVal) / span) * plotH;
  const showDots = props.showDots !== false;

  return (
    <div className="flex w-full flex-col gap-2 rounded-lg border border-border/60 bg-background/40 p-3">
      {props.title && <div className="text-xs font-medium text-foreground">{props.title}</div>}
      <ChartLegend items={series.map((s) => ({ label: s.name, color: s.color }))} />
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto w-full"
        role="img"
        aria-label={props.title ?? "折线图"}
      >
        {ticks.map((t) => {
          const val = minVal + span * t;
          const y = yAt(val);
          return (
            <g key={t}>
              <line
                x1={padL}
                x2={width - padR}
                y1={y}
                y2={y}
                stroke="currentColor"
                strokeOpacity={0.12}
                strokeDasharray={t === 0 ? undefined : "3 3"}
              />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                fontSize={10}
                fill="currentColor"
                opacity={0.55}
              >
                {formatTick(val)}
              </text>
            </g>
          );
        })}
        {labels.map((label, i) => (
          <text
            key={i}
            x={xAt(i)}
            y={height - 12}
            textAnchor="middle"
            fontSize={10}
            fill="currentColor"
            opacity={0.7}
          >
            {label.length > 8 ? `${label.slice(0, 7)}…` : label}
          </text>
        ))}
        {series.map((s, si) => {
          const pts = labels.map((_, i) => ({ x: xAt(i), y: yAt(s.values[i] ?? 0), v: s.values[i] ?? 0 }));
          const linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
          const areaPath =
            pts.length > 0
              ? `${linePath} L${pts[pts.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${pts[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`
              : "";
          return (
            <g key={si}>
              {props.area && areaPath && <path d={areaPath} fill={s.color} fillOpacity={0.14} />}
              <path
                d={linePath}
                fill="none"
                stroke={s.color}
                strokeWidth={2}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {showDots &&
                pts.map((p, pi) => (
                  <circle key={pi} cx={p.x} cy={p.y} r={3} fill={s.color}>
                    <title>{`${labels[pi]} · ${s.name}: ${p.v}`}</title>
                  </circle>
                ))}
            </g>
          );
        })}
      </svg>
    </div>
  );
};

export const PieChartComponent: OpenUiComponentRenderer<{
  items?: unknown;
  title?: string;
  donut?: boolean;
}> = ({ props }) => {
  const items = parseSliceList(props.items);
  const total = items.reduce((sum, s) => sum + s.value, 0);
  if (items.length === 0 || total <= 0) return null;

  const size = 160;
  const cx = size / 2;
  const cy = size / 2;
  const r = 64;
  const innerR = props.donut ? 38 : 0;

  let cursor = -Math.PI / 2;
  const arcs = items.map((item) => {
    const ratio = item.value / total;
    const angle = ratio * Math.PI * 2;
    const start = cursor;
    const end = cursor + angle;
    cursor = end;
    const largeArc = angle > Math.PI ? 1 : 0;
    const x1 = cx + r * Math.cos(start);
    const y1 = cy + r * Math.sin(start);
    const x2 = cx + r * Math.cos(end);
    const y2 = cy + r * Math.sin(end);
    const path =
      ratio >= 0.9999
        ? innerR > 0
          ? `M${cx},${cy - r} A${r},${r} 0 1,1 ${cx - 0.01},${cy - r} Z M${cx},${cy - innerR} A${innerR},${innerR} 0 1,0 ${cx - 0.01},${cy - innerR} Z`
          : `M${cx},${cy - r} A${r},${r} 0 1,1 ${cx - 0.01},${cy - r} Z`
        : innerR > 0
          ? `M${cx + innerR * Math.cos(start)},${cy + innerR * Math.sin(start)} L${x1},${y1} A${r},${r} 0 ${largeArc},1 ${x2},${y2} L${cx + innerR * Math.cos(end)},${cy + innerR * Math.sin(end)} A${innerR},${innerR} 0 ${largeArc},0 ${cx + innerR * Math.cos(start)},${cy + innerR * Math.sin(start)} Z`
          : `M${cx},${cy} L${x1},${y1} A${r},${r} 0 ${largeArc},1 ${x2},${y2} Z`;
    return { ...item, ratio, path };
  });

  return (
    <div className="flex w-full flex-col gap-2 rounded-lg border border-border/60 bg-background/40 p-3">
      {props.title && <div className="text-xs font-medium text-foreground">{props.title}</div>}
      <div className="flex flex-wrap items-center gap-4">
        <svg viewBox={`0 0 ${size} ${size}`} className="size-36 shrink-0" role="img" aria-label={props.title ?? "饼图"}>
          {arcs.map((arc, idx) => (
            <path key={idx} d={arc.path} fill={arc.color} fillRule="evenodd">
              <title>{`${arc.label}: ${arc.value} (${(arc.ratio * 100).toFixed(1)}%)`}</title>
            </path>
          ))}
        </svg>
        <div className="flex min-w-0 flex-1 flex-col gap-1.5 text-xs">
          {arcs.map((arc, idx) => (
            <div key={idx} className="flex items-center justify-between gap-3">
              <span className="inline-flex min-w-0 items-center gap-2">
                <span
                  className="inline-block size-2.5 shrink-0 rounded-full"
                  style={{ backgroundColor: arc.color }}
                />
                <span className="truncate text-foreground">{arc.label}</span>
              </span>
              <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
                {formatTick(arc.value)} · {(arc.ratio * 100).toFixed(1)}%
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};
