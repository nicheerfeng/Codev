import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import Cancel01Icon from "@hugeicons/core-free-icons/Cancel01Icon";
import { HugeiconsIcon } from "@hugeicons/react";

/**
 * 上游模型候选搜索与快速添加面板：复用于 PiModelsPanel 与 HarnessModelsPanel。
 */
export function ModelDiscoveryPicker({
  query,
  onQueryChange,
  models,
  totalDiscovered,
  loading = false,
  error = "",
  onAdd,
  onClose,
}: {
  query: string;
  onQueryChange: (query: string) => void;
  models: string[];
  totalDiscovered?: number;
  loading?: boolean;
  error?: string;
  onAdd: (modelId: string) => void;
  onClose: () => void;
}) {
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = normalizedQuery
    ? models.filter((id) => id.toLowerCase().includes(normalizedQuery))
    : models;
  const effectiveTotal = totalDiscovered ?? models.length;

  return (
    <div className="space-y-2 rounded-lg border border-border/45 bg-muted/20 p-2.5">
      <div className="flex items-center gap-2">
        <Input
          aria-label="搜索模型 ID"
          value={query}
          placeholder="搜索模型 ID…"
          className="flex-1 px-2.5 font-mono text-[11px]"
          onChange={(event) => onQueryChange(event.target.value)}
        />
        {!loading && !error && (
          <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground/70">
            可选 {filtered.length}
          </span>
        )}
        <Button
          type="button"
          size="icon-xs"
          variant="ghost"
          aria-label="关闭候选模型"
          title="关闭"
          onClick={onClose}
        >
          <HugeiconsIcon icon={Cancel01Icon} size={12} />
        </Button>
      </div>
      {error ? (
        <p role="status" className="text-[11px] text-amber-600 dark:text-amber-300">
          {error}
        </p>
      ) : loading ? (
        <p className="text-[11px] text-muted-foreground/70">
          正在从上游获取模型清单…
        </p>
      ) : filtered.length === 0 ? (
        <p className="text-[11px] text-muted-foreground/70">
          {effectiveTotal === 0
            ? "未获取到可用模型"
            : normalizedQuery
              ? "没有匹配的未添加模型"
              : "返回的模型均已添加"}
        </p>
      ) : (
        <div className="reader-scrollbar flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
          {filtered.map((modelId) => (
            <button
              key={modelId}
              type="button"
              onClick={() => onAdd(modelId)}
              className="inline-flex items-center gap-1 rounded-md border border-border/60 bg-background/60 px-2 py-0.5 font-mono text-[11px] text-foreground/90 transition-colors hover:border-primary/50 hover:bg-accent"
            >
              <span className="text-muted-foreground">+</span>
              <span>{modelId}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
