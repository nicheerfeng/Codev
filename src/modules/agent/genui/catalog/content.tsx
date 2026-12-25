import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge as UiBadge } from "@/components/ui/badge";
import { Progress as UiProgress } from "@/components/ui/progress";
import { cn } from "@/lib/utils";
import type { OpenUiComponentRenderer } from "../renderer/OpenUiRenderer";

export const HeadingComponent: OpenUiComponentRenderer<{
  text?: string;
  level?: number;
}> = ({ props }) => {
  const lvl = Math.max(1, Math.min(4, Math.round(Number(props.level) || 2)));
  const text = props.text == null ? "" : String(props.text);
  const cls =
    lvl === 1
      ? "text-sm font-semibold tracking-tight text-foreground"
      : lvl === 2
        ? "text-[13px] font-semibold tracking-tight text-foreground"
        : lvl === 3
          ? "text-xs font-medium text-foreground"
          : "text-[11px] font-medium text-muted-foreground";
  if (lvl === 1) return <h1 className={cls}>{text}</h1>;
  if (lvl === 2) return <h2 className={cls}>{text}</h2>;
  if (lvl === 3) return <h3 className={cls}>{text}</h3>;
  return <h4 className={cls}>{text}</h4>;
};

const TEXT_TONE_CLS: Record<string, string> = {
  default: "text-foreground",
  muted: "text-muted-foreground",
  success: "text-emerald-600 dark:text-emerald-400",
  warning: "text-amber-600 dark:text-amber-400",
  danger: "text-destructive",
};

const TEXT_SIZE_CLS: Record<string, string> = {
  xs: "text-[10px]",
  sm: "text-[11px]",
  base: "text-xs",
};

export const TextComponent: OpenUiComponentRenderer<{
  content?: string;
  tone?: string;
  size?: string;
}> = ({ props }) => (
  <p
    className={cn(
      "leading-relaxed whitespace-pre-wrap break-words",
      TEXT_TONE_CLS[props.tone ?? "default"] ?? TEXT_TONE_CLS.default,
      TEXT_SIZE_CLS[props.size ?? "sm"] ?? TEXT_SIZE_CLS.sm,
    )}
  >
    {props.content == null ? "" : String(props.content)}
  </p>
);

export const MetricComponent: OpenUiComponentRenderer<{
  label?: string;
  value?: string | number;
  delta?: string;
  trend?: string;
}> = ({ props }) => {
  const trendCls =
    props.trend === "up"
      ? "text-emerald-600 dark:text-emerald-400"
      : props.trend === "down"
        ? "text-red-600 dark:text-red-400"
        : "text-muted-foreground";
  const prefix = props.trend === "up" ? "↑ " : props.trend === "down" ? "↓ " : "";
  return (
    <div className="flex min-w-0 flex-col gap-0.5 rounded-md border border-border/60 bg-background/50 px-2.5 py-1.5">
      <span className="truncate text-[10px] text-muted-foreground">
        {props.label == null ? "" : String(props.label)}
      </span>
      <div className="flex flex-wrap items-baseline gap-1.5">
        <span className="text-base font-semibold tabular-nums tracking-tight text-foreground">
          {props.value == null ? "—" : String(props.value)}
        </span>
        {props.delta && (
          <span className={cn("text-[10px] font-medium tabular-nums", trendCls)}>
            {prefix}
            {String(props.delta)}
          </span>
        )}
      </div>
    </div>
  );
};

export const BadgeComponent: OpenUiComponentRenderer<{
  label?: string;
  variant?: string;
}> = ({ props }) => {
  const v = props.variant;
  const variant =
    v === "secondary" || v === "outline" || v === "destructive" ? v : "default";
  return (
    <UiBadge variant={variant} className="h-4 px-1.5 text-[10px]">
      {props.label == null ? "" : String(props.label)}
    </UiBadge>
  );
};

const CALLOUT_TONE_CLS: Record<string, string> = {
  info: "border-sky-500/30 bg-sky-500/5 text-foreground",
  success: "border-emerald-500/30 bg-emerald-500/5 text-foreground",
  warning: "border-amber-500/30 bg-amber-500/5 text-foreground",
  danger: "border-destructive/35 bg-destructive/5 text-destructive",
};

export const CalloutComponent: OpenUiComponentRenderer<{
  title?: string;
  content?: string;
  tone?: string;
}> = ({ props }) => (
  <Alert
    variant={props.tone === "danger" ? "destructive" : "default"}
    className={cn(
      "rounded-md px-2.5 py-1.5 text-[11px]",
      CALLOUT_TONE_CLS[props.tone ?? "info"] ?? CALLOUT_TONE_CLS.info,
    )}
  >
    <AlertTitle className="text-[11px] font-medium">
      {props.title == null ? "" : String(props.title)}
    </AlertTitle>
    {props.content && (
      <AlertDescription className="text-[10px] leading-relaxed whitespace-pre-wrap">
        {String(props.content)}
      </AlertDescription>
    )}
  </Alert>
);

export const ProgressComponent: OpenUiComponentRenderer<{
  value?: number;
  max?: number;
  label?: string;
}> = ({ props }) => {
  const max = Math.max(1, Number(props.max) || 100);
  const rawVal = Number(props.value) || 0;
  const pct = Math.max(0, Math.min(100, (rawVal / max) * 100));
  return (
    <div className="flex w-full flex-col gap-0.5">
      <div className="flex items-center justify-between text-[10px]">
        <span className="text-muted-foreground">{props.label ?? ""}</span>
        <span className="font-mono tabular-nums text-foreground">{Math.round(pct)}%</span>
      </div>
      <UiProgress value={pct} className="h-1.5" />
    </div>
  );
};

export const TableComponent: OpenUiComponentRenderer<{
  columns?: unknown;
  rows?: unknown;
  caption?: string;
}> = ({ props }) => {
  const columns = Array.isArray(props.columns) ? props.columns.map(String) : [];
  const rows = Array.isArray(props.rows) ? props.rows : [];
  if (columns.length === 0 && rows.length === 0) return null;

  return (
    <div className="w-full overflow-x-auto rounded-md border border-border/60 bg-background/40">
      <table className="w-full border-collapse text-left text-[11px]">
        {props.caption && (
          <caption className="border-b border-border/50 px-2.5 py-1 text-left text-[10px] text-muted-foreground">
            {String(props.caption)}
          </caption>
        )}
        {columns.length > 0 && (
          <thead>
            <tr className="border-b border-border/60 bg-muted/40">
              {columns.map((col, idx) => (
                <th key={idx} className="px-2.5 py-1.5 font-medium whitespace-nowrap text-foreground">
                  {col}
                </th>
              ))}
            </tr>
          </thead>
        )}
        <tbody>
          {rows.map((row, rIdx) => {
            const cells = Array.isArray(row)
              ? row
              : row && typeof row === "object"
                ? columns.map((c) => (row as Record<string, unknown>)[c])
                : [row];
            return (
              <tr
                key={rIdx}
                className="border-b border-border/40 last:border-b-0 hover:bg-muted/25"
              >
                {cells.map((cell, cIdx) => (
                  <td key={cIdx} className="px-2.5 py-1 text-foreground/90 tabular-nums">
                    {cell == null ? "—" : String(cell)}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
