import { useCallback, useEffect, useMemo, useState } from "react";
import { HugeiconsIcon } from "@hugeicons/react";
import CodeIcon from "@hugeicons/core-free-icons/CodeIcon";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import EyeIcon from "@hugeicons/core-free-icons/EyeIcon";
import Tick02Icon from "@hugeicons/core-free-icons/Tick02Icon";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { writeClipboardText } from "@/shared/ui-primitives";
import { codevUiLibrary } from "../catalog";
import {
  createParser,
  type ActionEvent,
  type OpenUIError,
  type RendererTree,
} from "../core";
import { useGenUiHost } from "./HostContext";
import { OpenUiRenderer } from "./OpenUiRenderer";

export interface OpenUiBlockProps {
  code: string;
  isIncomplete: boolean;
  language: string;
  meta?: string;
}

function isSafeExternalUrl(url: string): boolean {
  return /^https?:\/\//i.test(url.trim());
}

export function OpenUiBlock({ code, isIncomplete }: OpenUiBlockProps) {
  const host = useGenUiHost();
  const [viewMode, setViewMode] = useState<"preview" | "source">("preview");
  const [copied, setCopied] = useState(false);
  const [hasRoot, setHasRoot] = useState(true);
  const [errors, setErrors] = useState<OpenUIError[]>([]);

  const completedCheck = useMemo<{ hasRoot: boolean; errors: OpenUIError[] } | null>(() => {
    if (isIncomplete) return null;
    try {
      const res = createParser(codevUiLibrary.toJSONSchema(), codevUiLibrary.root).parse(code);
      return {
        hasRoot: Boolean(res.root || res.rootExpression),
        errors: res.meta.errors.map(
          (e): OpenUIError => ({
            source: "parser",
            code: e.code,
            statementId: e.statementId,
            message: e.message,
          }),
        ),
      };
    } catch (e) {
      return {
        hasRoot: false,
        errors: [
          {
            source: "parser",
            code: "parse-exception",
            message: e instanceof Error ? e.message : String(e),
          },
        ],
      };
    }
  }, [code, isIncomplete]);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const handleTreeChange = useCallback((tree: RendererTree) => {
    const next = Boolean(tree.root);
    setHasRoot((prev) => (prev === next ? prev : next));
  }, []);

  const handleErrors = useCallback((next: OpenUIError[]) => {
    setErrors((prev) => {
      if (prev.length === 0 && next.length === 0) return prev;
      if (JSON.stringify(prev) === JSON.stringify(next)) return prev;
      return next;
    });
  }, []);

  const handleAction = useCallback(
    (event: ActionEvent) => {
      if (event.type === "continue_conversation") {
        const msg = event.humanFriendlyMessage || "";
        let ctx: unknown = event.formState;
        const rawParams = event.params as { context?: unknown } | undefined;
        if (rawParams && "context" in rawParams && rawParams.context !== undefined) {
          ctx =
            event.formState && Object.keys(event.formState).length > 0
              ? { context: rawParams.context, formState: event.formState }
              : rawParams.context;
        }
        if (host?.onToAssistant) {
          host.onToAssistant(msg, ctx);
        } else {
          toast.info("当前视图不支持回传消息给助手");
        }
        return;
      }

      if (event.type === "open_url") {
        const url = String(event.params?.url ?? "");
        if (!isSafeExternalUrl(url)) {
          toast.error("已拦截不安全的链接协议");
          return;
        }
        window.open(url, "_blank", "noopener,noreferrer");
        return;
      }

      if (event.type === "OpenFile") {
        const path = String(event.params?.path ?? "").trim();
        if (!path) return;
        if (host?.onOpenFile) {
          host.onOpenFile(path);
        } else {
          toast.info(`文件路径：${path}`);
        }
        return;
      }

      if (event.type === "Copy") {
        const text = String(event.params?.text ?? "");
        void writeClipboardText(text)
          .then(() => toast.success("已复制到剪贴板"))
          .catch(() => toast.error("复制失败"));
      }
    },
    [host],
  );

  const effectiveHasRoot = completedCheck ? completedCheck.hasRoot && hasRoot : hasRoot;
  const effectiveErrors = errors.length > 0 ? errors : (completedCheck?.errors ?? []);
  const failedWithoutRoot = !isIncomplete && !effectiveHasRoot;
  const showingSource = viewMode === "source" || failedWithoutRoot;

  return (
    <div
      data-genui-block="openui"
      className="my-1.5 max-w-3xl overflow-hidden rounded-lg border border-border/70 bg-card/60"
    >
      <div className="flex items-center gap-2 border-b border-border/50 bg-muted/30 px-2.5 py-1">
        <span
          className={`inline-flex items-center rounded-full px-1.5 py-0.5 text-[10px] font-medium ${
            isIncomplete
              ? "bg-amber-500/15 text-amber-600 dark:text-amber-400"
              : failedWithoutRoot
                ? "bg-destructive/15 text-destructive"
                : "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
          }`}
        >
          {isIncomplete ? "绘制中…" : failedWithoutRoot ? "源码回退" : "交互视图"}
        </span>
        <div className="ml-auto flex items-center gap-1">
          {!failedWithoutRoot && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="h-5 gap-1 px-1.5 text-[10px]"
              onClick={() => setViewMode((m) => (m === "preview" ? "source" : "preview"))}
            >
              <HugeiconsIcon icon={showingSource ? EyeIcon : CodeIcon} size={11} />
              <span>{showingSource ? "预览" : "源码"}</span>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            className="h-5 w-5"
            title={copied ? "已复制" : "复制源码"}
            aria-label={copied ? "已复制" : "复制源码"}
            onClick={() => {
              void writeClipboardText(code)
                .then(() => setCopied(true))
                .catch(() => toast.error("复制失败"));
            }}
          >
            <HugeiconsIcon
              icon={copied ? Tick02Icon : Copy01Icon}
              size={11}
              className={copied ? "text-emerald-500" : undefined}
            />
          </Button>
        </div>
      </div>

      {/* Keep renderer mounted while viewing source only when needed for error detection. */}
      {showingSource ? (
        <div className="space-y-1.5 p-2.5">
          {failedWithoutRoot && effectiveErrors.length > 0 && (
            <details className="rounded-md border border-border/60 bg-background/50 px-2.5 py-1.5 text-[10px] text-muted-foreground">
              <summary className="cursor-pointer select-none">
                无法渲染交互视图（{effectiveErrors.length} 条提示），已自动展示源码
              </summary>
              <ul className="mt-1 list-disc space-y-0.5 pl-4 font-mono text-[10px]">
                {effectiveErrors.map((err, i) => (
                  <li key={i}>
                    {err.statementId ? `[${err.statementId}] ` : ""}
                    {err.message}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <pre className="reader-scrollbar max-h-80 overflow-auto rounded-md border border-border/50 bg-background/60 p-2.5 font-mono text-[11px] leading-relaxed text-foreground/90">
            <code>{code}</code>
          </pre>
        </div>
      ) : (
        <div className="p-2.5">
          <OpenUiRenderer
            response={code}
            library={codevUiLibrary}
            isStreaming={isIncomplete}
            onAction={handleAction}
            onError={handleErrors}
            onTreeChange={handleTreeChange}
          />
          {isIncomplete && !hasRoot && (
            <div className="py-2 text-center text-[11px] text-muted-foreground">
              正在解析布局结构…
            </div>
          )}
        </div>
      )}
    </div>
  );
}
