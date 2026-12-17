import type { CSSProperties, ReactNode } from "react";

/** The caller owns paging, match highlighting and selection. */
export function TextPreviewRow({
  index,
  active,
  truncated,
  className = "",
  style,
  children,
}: {
  index: number;
  active?: boolean;
  truncated?: boolean;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <div
      data-line-index={index}
      data-search-current={active ? "true" : undefined}
      className={`w-max whitespace-pre px-3 select-text ${active ? "border-l-2 border-primary bg-primary/10" : ""} ${className}`}
      style={style}
    >
      {children}
      {truncated && <span className="text-muted-foreground">…</span>}
    </div>
  );
}
