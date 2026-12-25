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

interface ParsedPoint {
  x: number;
  y: number;
  label?: string;
}

interface ParsedScatterSeries {
  name: string;
  points: ParsedPoint[];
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

function parseScatterPoint(raw: unknown): ParsedPoint | null {
  if (Array.isArray(raw) && raw.length >= 2) {
    const x = Number(raw[0]);
    const y = Number(raw[1]);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y, label: raw[2] != null ? String(raw[2]) : undefined };
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const x = Number(obj.x);
    const y = Number(obj.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return { x, y, label: obj.label != null ? String(obj.label) : undefined };
  }
  return null;
}

function parseScatterSeriesList(raw: unknown): ParsedScatterSeries[] {
  if (!Array.isArray(raw)) return [];
  const out: ParsedScatterSeries[] = [];
  raw.forEach((item, idx) => {
    const color = PALETTE[idx % PALETTE.length];
    if (
      item &&
      typeof item === "object" &&
      (item as ElementNode).type === "element" &&
      (item as ElementNode).typeName === "ScatterSeries"
    ) {
      const p = (item as ElementNode).props;
      const points = Array.isArray(p.points)
        ? p.points.map(parseScatterPoint).filter((pt): pt is ParsedPoint => pt !== null)
        : [];
      out.push({
        name: String(p.name ?? `序列 ${idx + 1}`),
        points,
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
    <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] text-muted-foreground">
      {items.map((item, idx) => (
        <span key={idx} className="inline-flex items-center gap-1">
          <span
            className="inline-block size-1.5 rounded-full"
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
export const ScatterSeriesComponent: OpenUiComponentRenderer<Record<string, unknown>> = () => null;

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
      <div className="flex w-full flex-col gap-1.5 rounded-md border border-border/60 bg-background/40 p-2.5">
        {props.title && <div className="text-[11px] font-medium text-foreground">{props.title}</div>}
        <ChartLegend items={series.map((s) => ({ label: s.name, color: s.color }))} />
        <div className="flex flex-col gap-1.5">
          {labels.map((label, i) => (
            <div key={i} className="flex flex-col gap-0.5">
              <div className="flex items-center justify-between text-[10px]">
                <span className="truncate text-muted-foreground">{label}</span>
                <span className="font-mono tabular-nums text-foreground">
                  {props.stacked
                    ? formatTick(series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0))
                    : series.map((s) => formatTick(s.values[i] ?? 0)).join(" / ")}
                </span>
              </div>
              {props.stacked ? (
                <div className="flex h-2.5 w-full overflow-hidden rounded bg-muted/60">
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
                      <div key={si} className="h-2 w-full overflow-hidden rounded bg-muted/60">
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

  const width = 500;
  const height = 185;
  const padL = 38;
  const padR = 12;
  const padT = 12;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const slotW = plotW / labels.length;
  const groupW = slotW * 0.72;
  const ticks = [0, 0.25, 0.5, 0.75, 1];

  return (
    <div className="flex w-full flex-col gap-1.5 rounded-md border border-border/60 bg-background/40 p-2.5">
      {props.title && <div className="text-[11px] font-medium text-foreground">{props.title}</div>}
      <ChartLegend items={series.map((s) => ({ label: s.name, color: s.color }))} />
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto max-h-[195px] w-full"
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
                x={padL - 5}
                y={y + 3}
                textAnchor="end"
                fontSize={9.5}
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
                        rx={si === series.length - 1 ? 2.5 : 0}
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
                        rx={2.5}
                        fill={s.color}
                      >
                        <title>{`${label} · ${s.name}: ${v}`}</title>
                      </rect>
                    );
                  })}
              <text
                x={xCenter}
                y={height - 10}
                textAnchor="middle"
                fontSize={9.5}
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

  const width = 500;
  const height = 185;
  const padL = 38;
  const padR = 12;
  const padT = 12;
  const padB = 28;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const xAt = (i: number) =>
    labels.length === 1 ? padL + plotW / 2 : padL + (i / (labels.length - 1)) * plotW;
  const yAt = (v: number) => padT + plotH - ((v - minVal) / span) * plotH;
  const showDots = props.showDots !== false;

  return (
    <div className="flex w-full flex-col gap-1.5 rounded-md border border-border/60 bg-background/40 p-2.5">
      {props.title && <div className="text-[11px] font-medium text-foreground">{props.title}</div>}
      <ChartLegend items={series.map((s) => ({ label: s.name, color: s.color }))} />
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto max-h-[195px] w-full"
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
                x={padL - 5}
                y={y + 3}
                textAnchor="end"
                fontSize={9.5}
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
            y={height - 10}
            textAnchor="middle"
            fontSize={9.5}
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
                strokeWidth={1.8}
                strokeLinejoin="round"
                strokeLinecap="round"
              />
              {showDots &&
                pts.map((p, pi) => (
                  <circle key={pi} cx={p.x} cy={p.y} r={2.5} fill={s.color}>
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

  const size = 140;
  const cx = size / 2;
  const cy = size / 2;
  const r = 56;
  const innerR = props.donut ? 33 : 0;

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
    <div className="flex w-full flex-col gap-1.5 rounded-md border border-border/60 bg-background/40 p-2.5">
      {props.title && <div className="text-[11px] font-medium text-foreground">{props.title}</div>}
      <div className="flex flex-wrap items-center gap-3.5">
        <svg viewBox={`0 0 ${size} ${size}`} className="size-28 shrink-0" role="img" aria-label={props.title ?? "饼图"}>
          {arcs.map((arc, idx) => (
            <path key={idx} d={arc.path} fill={arc.color} fillRule="evenodd">
              <title>{`${arc.label}: ${arc.value} (${(arc.ratio * 100).toFixed(1)}%)`}</title>
            </path>
          ))}
        </svg>
        <div className="flex min-w-0 flex-1 flex-col gap-1 text-[11px]">
          {arcs.map((arc, idx) => (
            <div key={idx} className="flex items-center justify-between gap-2.5">
              <span className="inline-flex min-w-0 items-center gap-1.5">
                <span
                  className="inline-block size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: arc.color }}
                />
                <span className="truncate text-foreground">{arc.label}</span>
              </span>
              <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">
                {formatTick(arc.value)} · {(arc.ratio * 100).toFixed(1)}%
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export const ScatterChartComponent: OpenUiComponentRenderer<{
  series?: unknown;
  xLabel?: string;
  yLabel?: string;
  title?: string;
}> = ({ props }) => {
  const series = parseScatterSeriesList(props.series).filter((s) => s.points.length > 0);
  const allPts = series.flatMap((s) => s.points);
  if (allPts.length === 0) return null;

  let xMin = Math.min(...allPts.map((p) => p.x));
  let xMax = Math.max(...allPts.map((p) => p.x));
  let yMin = Math.min(...allPts.map((p) => p.y));
  let yMax = Math.max(...allPts.map((p) => p.y));

  const xPad = xMax === xMin ? 1 : (xMax - xMin) * 0.06;
  const yPad = yMax === yMin ? 1 : (yMax - yMin) * 0.08;
  xMin -= xPad;
  xMax += xPad;
  yMin -= yPad;
  yMax += yPad;

  const width = 500;
  const height = 195;
  const padL = props.yLabel ? 46 : 38;
  const padR = 12;
  const padT = 10;
  const padB = props.xLabel ? 36 : 24;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const ticks = [0, 0.25, 0.5, 0.75, 1];
  const xAt = (v: number) => padL + ((v - xMin) / (xMax - xMin)) * plotW;
  const yAt = (v: number) => padT + plotH - ((v - yMin) / (yMax - yMin)) * plotH;

  return (
    <div className="flex w-full flex-col gap-1.5 rounded-md border border-border/60 bg-background/40 p-2.5">
      {props.title && <div className="text-[11px] font-medium text-foreground">{props.title}</div>}
      <ChartLegend items={series.map((s) => ({ label: s.name, color: s.color }))} />
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-auto max-h-[195px] w-full"
        role="img"
        aria-label={props.title ?? "散点图"}
      >
        {ticks.map((t) => {
          const xVal = xMin + (xMax - xMin) * t;
          const yVal = yMin + (yMax - yMin) * t;
          const x = xAt(xVal);
          const y = yAt(yVal);
          return (
            <g key={t}>
              <line
                x1={x}
                x2={x}
                y1={padT}
                y2={padT + plotH}
                stroke="currentColor"
                strokeOpacity={0.1}
                strokeDasharray={t === 0 ? undefined : "3 3"}
              />
              <line
                x1={padL}
                x2={width - padR}
                y1={y}
                y2={y}
                stroke="currentColor"
                strokeOpacity={0.1}
                strokeDasharray={t === 0 ? undefined : "3 3"}
              />
              <text
                x={x}
                y={padT + plotH + 13}
                textAnchor="middle"
                fontSize={9}
                fill="currentColor"
                opacity={0.55}
              >
                {formatTick(xVal)}
              </text>
              <text
                x={padL - 5}
                y={y + 3}
                textAnchor="end"
                fontSize={9}
                fill="currentColor"
                opacity={0.55}
              >
                {formatTick(yVal)}
              </text>
            </g>
          );
        })}
        <line
          x1={padL}
          x2={padL}
          y1={padT}
          y2={padT + plotH}
          stroke="currentColor"
          strokeOpacity={0.35}
        />
        <line
          x1={padL}
          x2={width - padR}
          y1={padT + plotH}
          y2={padT + plotH}
          stroke="currentColor"
          strokeOpacity={0.35}
        />
        {props.xLabel && (
          <text
            x={padL + plotW / 2}
            y={height - 6}
            textAnchor="middle"
            fontSize={9.5}
            fill="currentColor"
            opacity={0.75}
          >
            {props.xLabel}
          </text>
        )}
        {props.yLabel && (
          <text
            x={12}
            y={padT + plotH / 2}
            textAnchor="middle"
            fontSize={9.5}
            fill="currentColor"
            opacity={0.75}
            transform={`rotate(-90 12 ${padT + plotH / 2})`}
          >
            {props.yLabel}
          </text>
        )}
        {series.map((s, si) => (
          <g key={si}>
            {s.points.map((pt, pi) => (
              <circle
                key={pi}
                cx={xAt(pt.x)}
                cy={yAt(pt.y)}
                r={3.2}
                fill={s.color}
                fillOpacity={0.85}
                stroke="var(--background, #fff)"
                strokeWidth={0.7}
              >
                <title>
                  {`${s.name}${pt.label ? ` · ${pt.label}` : ""}: (${pt.x}, ${pt.y})`}
                </title>
              </circle>
            ))}
          </g>
        ))}
      </svg>
    </div>
  );
};
