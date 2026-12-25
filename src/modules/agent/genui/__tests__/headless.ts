/**
 * Framework-free driver for one message, used to run OpenUI 1.0 interaction fixtures.
 */
import type { Library } from "../core/library";
import { createRendererRuntime } from "../core/runtime/renderer/runtime";
import type { ToolProviderInput } from "../core/runtime/renderer/tools";
import type {
  RendererCallbacks,
  RendererRuntime,
  RendererTree,
  RendererView,
} from "../core/runtime/renderer/types";

export interface HeadlessInputs {
  response: string | null;
  isStreaming: boolean;
  library: Library<unknown, string>;
  initialState?: Record<string, unknown>;
  toolProvider?: ToolProviderInput;
}

export interface HeadlessRenderer {
  readonly runtime: RendererRuntime;
  update(inputs: HeadlessInputs): RendererTree;
  view(): RendererView | null;
  tree(): RendererTree | null;
  settled(): Promise<void>;
  unmount(): void;
}

export function createHeadlessRenderer(
  callbacks: RendererCallbacks | (() => RendererCallbacks),
): HeadlessRenderer {
  const read = typeof callbacks === "function" ? callbacks : () => callbacks;
  let inputs: HeadlessInputs | null = null;
  let runtime: RendererRuntime | null = null;
  let library: Library<unknown, string> | null = null;
  let stop = () => {};
  let out: { view: RendererView; tree: RendererTree } | null = null;
  let mounted = false;
  let ended = false;
  let pending: Promise<void> | null = null;

  function schedule() {
    if (ended || pending) return;
    pending = Promise.resolve().then(() => {
      pending = null;
      if (!ended && inputs) render();
    });
  }

  function start(next: Library<unknown, string>): RendererRuntime {
    stop();
    runtime?.unmount();
    library = next;
    mounted = false;
    const created = createRendererRuntime({
      library: next,
      initialState: () => inputs?.initialState,
      toolProvider: () => inputs?.toolProvider,
      callbacks: read,
    });
    stop = created.subscribe(schedule);
    runtime = created;
    return created;
  }

  function render(): RendererTree {
    const { response, isStreaming, library: next } = inputs!;
    const rt = library === next && runtime ? runtime : start(next);
    out = rt.render(response, isStreaming);
    if (!mounted) {
      mounted = true;
      rt.mount();
    } else {
      rt.commit();
    }
    out = rt.render(response, isStreaming);
    return out.tree;
  }

  return {
    get runtime() {
      return runtime!;
    },
    update(next) {
      if (ended) return out!.tree;
      inputs = next;
      return render();
    },
    view: () => out?.view ?? null,
    tree: () => out?.tree ?? null,
    async settled() {
      while (pending) await pending;
    },
    unmount() {
      if (ended) return;
      ended = true;
      stop();
      runtime?.unmount();
    },
  };
}
