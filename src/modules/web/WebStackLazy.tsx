import type { ComponentProps } from "react";
import { lazy, Suspense, useEffect, useState } from "react";
import type { WebStack as WebStackType } from "./WebStack";

const WebStackInner = lazy(() =>
  import("./WebStack").then((m) => ({ default: m.WebStack })),
);

type Props = ComponentProps<typeof WebStackType>;

/** 仅在存在或曾经打开网页标签时按需加载 WebStack，避免启动首屏预扫描其图标和 Web 视口代码。 */
export function WebStack(props: Props) {
  const hasLiveWeb = props.tabs.some(
    (tab) => tab.kind === "web" && !tab.cold,
  );
  const [visited, setVisited] = useState(hasLiveWeb);

  useEffect(() => {
    if (hasLiveWeb) setVisited(true);
  }, [hasLiveWeb]);

  if (!visited && !hasLiveWeb) return null;
  return (
    <Suspense fallback={null}>
      <WebStackInner {...props} />
    </Suspense>
  );
}
