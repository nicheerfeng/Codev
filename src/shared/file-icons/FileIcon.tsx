import { memo, type CSSProperties } from "react";
import { cn } from "@/lib/utils";
import {
  FILE_CATEGORY_TONE_CLASS,
  FILE_GEOMETRY,
  FOLDER_GEOMETRY,
  resolveFileIconCategory,
  type FileIconCategory,
  type MinimalIconGeometry,
} from "./categories";

function MinimalSvg({
  geometry,
  className,
  style,
}: {
  geometry: MinimalIconGeometry;
  className?: string;
  style?: CSSProperties;
}) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={className}
      style={style}
    >
      {geometry.paths.map((d) => (
        <path key={d} d={d} />
      ))}
      {geometry.circles?.map((circle) => (
        <circle
          key={`${circle.cx}:${circle.cy}:${circle.r}`}
          cx={circle.cx}
          cy={circle.cy}
          r={circle.r}
          fill={circle.fill ? "currentColor" : "none"}
          stroke={circle.fill ? "none" : "currentColor"}
        />
      ))}
    </svg>
  );
}

/** Semantic minimal file icon with low-saturation Morandi category tinting. */
export const FileIcon = memo(function FileIcon({
  name = "",
  category,
  className,
  color,
}: {
  name?: string;
  category?: FileIconCategory;
  className?: string;
  color?: string;
}) {
  const resolved = category ?? resolveFileIconCategory(name);
  return (
    <MinimalSvg
      geometry={FILE_GEOMETRY[resolved]}
      className={cn(
        "size-4 shrink-0",
        !color && FILE_CATEGORY_TONE_CLASS[resolved],
        className,
      )}
      style={color ? { color } : undefined}
    />
  );
});

/** Minimal folder icon (closed / open); accepts `color` for synced multi-root tinting. */
export const FolderIcon = memo(function FolderIcon({
  expanded = false,
  className,
  color,
}: {
  expanded?: boolean;
  className?: string;
  color?: string;
}) {
  return (
    <MinimalSvg
      geometry={expanded ? FOLDER_GEOMETRY.open : FOLDER_GEOMETRY.closed}
      className={cn(
        "size-4 shrink-0",
        !color && "text-muted-foreground",
        className,
      )}
      style={color ? { color } : undefined}
    />
  );
});
