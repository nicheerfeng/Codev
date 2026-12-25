import type { ComponentProps } from "react";
import { Streamdown } from "streamdown";
import { MarkdownLink, MarkdownTable } from "@/modules/markdown";
import { ZoomableImage } from "@/modules/reader";
import {
  GenUiHostProvider,
  OpenUiBlock,
  type GenUiHostHandlers,
} from "./genui";

const DEFAULT_CONTROLS = {
  code: { copy: true, download: false },
  table: false,
} as const;

const STREAMDOWN_PLUGINS: ComponentProps<typeof Streamdown>["plugins"] = {
  renderers: [{ language: ["openui", "openui-lang"], component: OpenUiBlock }],
};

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
  genUiHost?: GenUiHostHandlers;
}

export function AgentMarkdown({
  children,
  isAnimating = false,
  withImages = false,
  controls = DEFAULT_CONTROLS,
  genUiHost,
}: AgentMarkdownProps) {
  return (
    <GenUiHostProvider value={genUiHost}>
      <Streamdown
        isAnimating={isAnimating}
        controls={controls}
        plugins={STREAMDOWN_PLUGINS}
        components={withImages ? FULL_COMPONENTS : BASE_COMPONENTS}
      >
        {children}
      </Streamdown>
    </GenUiHostProvider>
  );
}
