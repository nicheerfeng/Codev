import type { ComponentProps } from "react";
import { lazy, Suspense, useEffect, useState } from "react";
import type { EditorStack as EditorStackType } from "./EditorStack";

const EditorStackInner = lazy(() =>
  import("./EditorStack").then((m) => ({ default: m.EditorStack })),
);

type Props = ComponentProps<typeof EditorStackType>;

/** 仅在存在活动或已打开编辑器标签时才触发 CodeMirror / PDF / Parquet 代码加载。 */
export function EditorStack(props: Props) {
  const hasLiveEditors = props.tabs.some(
    (t) =>
      !t.cold &&
      (t.kind === "editor" ||
        ((t.kind === "markdown" || t.kind === "html") && t.viewMode === "raw")),
  );
  const [visited, setVisited] = useState(hasLiveEditors);

  useEffect(() => {
    if (hasLiveEditors) setVisited(true);
  }, [hasLiveEditors]);

  if (!visited && !hasLiveEditors) return null;
  return (
    <Suspense fallback={null}>
      <EditorStackInner {...props} />
    </Suspense>
  );
}
