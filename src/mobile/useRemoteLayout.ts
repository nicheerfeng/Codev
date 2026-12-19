import { readJson, STORAGE_KEYS, writeJson } from "@/lib/clientStorage";
import { useRef, useState } from "react";
import type {
  Layout,
  LayoutChangedMeta,
  PanelImperativeHandle,
} from "react-resizable-panels";

type Side = "left" | "right";
type Pane = "tree" | "agent";
type Preferences = { side: Side; sizes?: Layout };

export function useRemoteLayout() {
  const [prefs, setPrefs] = useState(() =>
    readJson<Preferences>(STORAGE_KEYS.remoteLayout, { side: "right" }),
  );
  const tree = useRef<PanelImperativeHandle>(null);
  const agent = useRef<PanelImperativeHandle>(null);
  const refs = { tree, agent };
  const [collapsed, setCollapsed] = useState({
    tree: prefs.sizes?.tree === 0,
    agent: prefs.sizes?.agent === 0,
  });
  const persist = (next: Preferences) => {
    writeJson(STORAGE_KEYS.remoteLayout, next);
    setPrefs(next);
  };
  function save(sizes: Layout, { isUserInteraction }: LayoutChangedMeta) {
    if (isUserInteraction) persist({ ...prefs, sizes });
  }
  function toggle(id: Pane, expandOnly = false) {
    const panel = refs[id].current;
    if (!panel) return;
    if (panel.isCollapsed()) panel.expand();
    else if (!expandOnly) panel.collapse();
    else return;
    requestAnimationFrame(() => {
      const a = agent.current?.getSize().asPercentage;
      const t = tree.current?.getSize().asPercentage;
      if (a != null && t != null)
        persist({
          ...prefs,
          sizes: { tree: t, reader: 100 - a - t, agent: a },
        });
    });
  }
  function track(id: Pane, size: number) {
    setCollapsed((current) =>
      current[id] === (size === 0) ? current : { ...current, [id]: size === 0 },
    );
  }
  return {
    ...prefs,
    refs,
    collapsed,
    save,
    toggle,
    track,
    swap: () =>
      persist({ ...prefs, side: prefs.side === "left" ? "right" : "left" }),
  };
}
