import { useState, type ReactNode } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import ArrowDown01Icon from "@hugeicons/core-free-icons/ArrowDown01Icon";
import ArrowRight01Icon from "@hugeicons/core-free-icons/ArrowRight01Icon";
import {
  Card as UiCard,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Collapsible as UiCollapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import { Separator } from "@/components/ui/separator";
import { Tabs as UiTabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { ElementNode } from "../core";
import type { OpenUiComponentRenderer } from "../renderer/OpenUiRenderer";

const GAP_CLS: Record<string, string> = {
  none: "gap-0",
  xs: "gap-1",
  sm: "gap-1.5",
  md: "gap-2",
  lg: "gap-3",
};

const ALIGN_CLS: Record<string, string> = {
  start: "items-start",
  center: "items-center",
  end: "items-end",
  stretch: "items-stretch",
};

export const ColComponent: OpenUiComponentRenderer<{
  children?: unknown;
  gap?: string;
}> = ({ props, renderNode }) => (
  <div className={cn("flex w-full flex-col", GAP_CLS[props.gap ?? "sm"] ?? "gap-1.5")}>
    {renderNode(props.children)}
  </div>
);

export const RowComponent: OpenUiComponentRenderer<{
  children?: unknown;
  gap?: string;
  align?: string;
  wrap?: boolean;
}> = ({ props, renderNode }) => (
  <div
    className={cn(
      "flex w-full flex-row",
      GAP_CLS[props.gap ?? "sm"] ?? "gap-1.5",
      ALIGN_CLS[props.align ?? "center"] ?? "items-center",
      props.wrap ? "flex-wrap" : "flex-wrap sm:flex-nowrap",
    )}
  >
    {renderNode(props.children)}
  </div>
);

export const GridComponent: OpenUiComponentRenderer<{
  children?: unknown;
  cols?: number;
  gap?: string;
}> = ({ props, renderNode }) => {
  const cols = Math.max(1, Math.min(6, Math.round(Number(props.cols) || 2)));
  return (
    <div
      className={cn("grid w-full", GAP_CLS[props.gap ?? "sm"] ?? "gap-1.5")}
      style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))` }}
    >
      {renderNode(props.children)}
    </div>
  );
};

export const CardComponent: OpenUiComponentRenderer<{
  children?: unknown;
  title?: string;
  subtitle?: string;
}> = ({ props, renderNode }) => (
  <UiCard
    size="sm"
    className="w-full gap-1.5 rounded-lg border border-border/60 bg-card/65 py-2 shadow-none ring-0"
  >
    {(props.title || props.subtitle) && (
      <CardHeader className="gap-0.5 px-2.5 pb-0.5">
        {props.title && <CardTitle className="text-xs font-semibold">{props.title}</CardTitle>}
        {props.subtitle && (
          <CardDescription className="text-[11px]">{props.subtitle}</CardDescription>
        )}
      </CardHeader>
    )}
    <CardContent className="flex flex-col gap-1.5 px-2.5">{renderNode(props.children)}</CardContent>
  </UiCard>
);

export const TabItemComponent: OpenUiComponentRenderer<{
  value?: string;
  label?: string;
  children?: unknown;
}> = ({ props, renderNode }) => <>{renderNode(props.children)}</>;

export const TabsComponent: OpenUiComponentRenderer<{
  items?: unknown;
  defaultTab?: string;
}> = ({ props, renderNode }) => {
  const rawItems = Array.isArray(props.items) ? props.items : [];
  const tabs = rawItems
    .filter(
      (item): item is ElementNode =>
        typeof item === "object" &&
        item !== null &&
        (item as ElementNode).type === "element" &&
        (item as ElementNode).typeName === "TabItem",
    )
    .map((node, idx) => ({
      value: String(node.props.value ?? `tab-${idx}`),
      label: String(node.props.label ?? `标签 ${idx + 1}`),
      children: node.props.children as ReactNode,
    }));

  if (tabs.length === 0) return null;
  const fallback = tabs[0].value;
  const defaultValue =
    props.defaultTab && tabs.some((t) => t.value === props.defaultTab)
      ? props.defaultTab
      : fallback;

  return (
    <UiTabs defaultValue={defaultValue} className="w-full gap-1.5">
      <TabsList className="h-7 max-w-full overflow-x-auto">
        {tabs.map((tab) => (
          <TabsTrigger key={tab.value} value={tab.value} className="px-2 text-[11px]">
            {tab.label}
          </TabsTrigger>
        ))}
      </TabsList>
      {tabs.map((tab) => (
        <TabsContent key={tab.value} value={tab.value} className="flex flex-col gap-1.5 pt-0.5">
          {renderNode(tab.children)}
        </TabsContent>
      ))}
    </UiTabs>
  );
};

export const CollapsibleComponent: OpenUiComponentRenderer<{
  title?: string;
  children?: unknown;
  defaultOpen?: boolean;
}> = ({ props, renderNode }) => {
  const [open, setOpen] = useState(Boolean(props.defaultOpen));
  return (
    <UiCollapsible
      open={open}
      onOpenChange={setOpen}
      className="w-full overflow-hidden rounded-md border border-border/60 bg-background/40"
    >
      <CollapsibleTrigger className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[11px] font-medium text-foreground transition-colors hover:bg-muted/40">
        <HugeiconsIcon
          icon={open ? ArrowDown01Icon : ArrowRight01Icon}
          size={13}
          className="shrink-0 text-muted-foreground"
        />
        <span className="truncate">{props.title ?? "展开详情"}</span>
      </CollapsibleTrigger>
      <CollapsibleContent className="border-t border-border/50 px-2.5 py-2">
        <div className="flex flex-col gap-1.5">{renderNode(props.children)}</div>
      </CollapsibleContent>
    </UiCollapsible>
  );
};

export const DividerComponent: OpenUiComponentRenderer<{ label?: string }> = ({ props }) => {
  if (!props.label) return <Separator className="my-1" />;
  return (
    <div className="my-1 flex w-full items-center gap-2">
      <Separator className="flex-1" />
      <span className="shrink-0 text-[11px] text-muted-foreground">{props.label}</span>
      <Separator className="flex-1" />
    </div>
  );
};
