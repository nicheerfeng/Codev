import type { ComponentProps } from "react";
import { lazy, Suspense, useEffect, useState } from "react";
import type { MarkdownStack as MarkdownStackType } from "./MarkdownStack";

const MarkdownStackInner = lazy(() =>
  import("./MarkdownStack").then((m) => ({ default: m.MarkdownStack })),
);

type Props = ComponentProps<typeof MarkdownStackType>;

/** 仅在存在渲染态 Markdown 标签时按需加载 Streamdown 渲染栈。 */
export function MarkdownStack(props: Props) {
  const hasRenderedMarkdown = props.tabs.some(
    (tab) =>
      tab.kind === "markdown" && tab.viewMode === "rendered" && !tab.cold,
  );
  const [visited, setVisited] = useState(hasRenderedMarkdown);

  useEffect(() => {
    if (hasRenderedMarkdown) setVisited(true);
  }, [hasRenderedMarkdown]);

  if (!visited && !hasRenderedMarkdown) return null;
  return (
    <Suspense fallback={null}>
      <MarkdownStackInner {...props} />
    </Suspense>
  );
}
