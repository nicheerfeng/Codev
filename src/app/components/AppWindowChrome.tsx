import { getCurrentWindow } from "@tauri-apps/api/window";

const RESIZE_EDGES = [
  ["North", "inset-x-2 top-0 h-1.5 cursor-ns-resize"],
  ["South", "inset-x-2 bottom-0 h-1.5 cursor-ns-resize"],
  ["West", "inset-y-2 left-0 w-1.5 cursor-ew-resize"],
  ["East", "inset-y-2 right-0 w-1.5 cursor-ew-resize"],
  ["NorthWest", "top-0 left-0 size-2 cursor-nwse-resize"],
  ["NorthEast", "top-0 right-0 size-2 cursor-nesw-resize"],
  ["SouthWest", "bottom-0 left-0 size-2 cursor-nesw-resize"],
  ["SouthEast", "bottom-0 right-0 size-2 cursor-nwse-resize"],
] as const;

/** 无边框窗口没有系统边框，四周用窄条交给系统拉伸。 */
export function WindowResizeEdges() {
  return (
    <>
      {RESIZE_EDGES.map(([direction, className]) => (
        <div
          key={direction}
          className={`absolute z-50 ${className}`}
          onMouseDown={(event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            void getCurrentWindow()
              .startResizeDragging(direction)
              .catch(() => {});
          }}
        />
      ))}
    </>
  );
}

/** 初次启动时展示的欢迎页遮罩。 */
export function AppWelcomeOverlay({
  onEnterWorkspace,
}: {
  onEnterWorkspace: () => void;
}) {
  return (
    <div
      data-web-overlay="true"
      className="fixed inset-0 z-[100] flex items-center justify-center bg-background"
    >
      <div className="w-[min(640px,90vw)] rounded-2xl border bg-card p-10 text-center shadow-2xl">
        <h1 className="mb-5 text-3xl font-semibold tracking-tight">
          欢迎使用 Codev
        </h1>
        <p className="mb-3 text-[15px] leading-7 text-foreground/85">
          Codev 遵循
          <span className="font-medium text-foreground">人类注意力优先</span>
          的原则设计，致力于搭建和适配面向下一代 agentic
          业务生产的高效桌面工作台。
        </p>
        <p className="mb-8 text-sm leading-6 text-muted-foreground">
          支持文件树、阅读器、终端，以及统一多代理 Agent 工作区。
        </p>
        <button
          type="button"
          className="rounded-lg bg-primary px-6 py-2 text-primary-foreground"
          onClick={onEnterWorkspace}
        >
          进入工作区
        </button>
      </div>
    </div>
  );
}
