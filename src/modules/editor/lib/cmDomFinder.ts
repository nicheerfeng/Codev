import type { EditorView } from "@codemirror/view";

type Finder = (dom: HTMLElement) => EditorView | null;

let registeredFinder: Finder | null = null;

/** 由编辑器运行时注册 DOM 反查函数，避免菜单模块首屏静态引入 @codemirror/view。 */
export function registerCmViewFinder(finder: Finder): void {
  registeredFinder = finder;
}

/** 从 `.cm-editor` 节点获取对应的 EditorView 实例（仅在 CodeMirror 已加载时可用）。 */
export function findCmViewFromDom(dom: HTMLElement): EditorView | null {
  return registeredFinder ? registeredFinder(dom) : null;
}
