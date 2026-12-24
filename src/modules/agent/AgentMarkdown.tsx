import type { ComponentProps } from "react";
import { Streamdown } from "streamdown";
import { MarkdownLink, MarkdownTable } from "@/modules/markdown";
import { ZoomableImage } from "@/modules/reader";

const DEFAULT_CONTROLS = {
  code: { copy: true, download: false },
  table: false,
} as const;

const BASE_COMPONENTS = {
  a: MarkdownLink,
  table: MarkdownTable,
};

const FULL_COMPONENTS = {
  a: MarkdownLink,
  img: ZoomableImage,
  table: MarkdownTable,
};

export interface AgentMarkdownProps {
  children: string;
  isAnimating?: boolean;
  /** Enable ZoomableImage renderer (transcript messages). Defaults to `false` (compact Bot cards). */
  withImages?: boolean;
  controls?: ComponentProps<typeof Streamdown>["controls"];
}

export function AgentMarkdown({
  children,
  isAnimating = false,
  withImages = false,
  controls = DEFAULT_CONTROLS,
}: AgentMarkdownProps) {
  return (
    <Streamdown
      isAnimating={isAnimating}
      controls={controls}
      components={withImages ? FULL_COMPONENTS : BASE_COMPONENTS}
    >
      {children}
    </Streamdown>
  );
}
