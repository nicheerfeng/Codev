import type { ComponentProps } from "react";
import { lazy, Suspense, useEffect, useState } from "react";
import type { HtmlStack as HtmlStackType } from "./HtmlStack";

const HtmlStackInner = lazy(() =>
  import("./HtmlStack").then((m) => ({ default: m.HtmlStack })),
);

type Props = ComponentProps<typeof HtmlStackType>;

/** 仅在存在或曾经打开渲染态 HTML 标签时按需加载 HtmlStack，减少冷启动依赖图体积。 */
export function HtmlStack(props: Props) {
  const hasRenderedHtml = props.tabs.some(
    (tab) => tab.kind === "html" && tab.viewMode === "rendered" && !tab.cold,
  );
  const [visited, setVisited] = useState(hasRenderedHtml);

  useEffect(() => {
    if (hasRenderedHtml) setVisited(true);
  }, [hasRenderedHtml]);

  if (!visited && !hasRenderedHtml) return null;
  return (
    <Suspense fallback={null}>
      <HtmlStackInner {...props} />
    </Suspense>
  );
}
