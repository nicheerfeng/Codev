import { Button } from "@/components/ui/button";
import type {
  ForgeCheckRun,
  ForgeComment,
  ForgeIssue,
  ForgePrFile,
  ForgePullRequest,
  ForgeTarget,
} from "@/shared/host-rpc";
import { openExternalUrl } from "@/shared/ipc";
import { copyToClipboard } from "@/shared/ui-primitives";
import Alert02Icon from "@hugeicons/core-free-icons/Alert02Icon";
import CheckmarkCircle02Icon from "@hugeicons/core-free-icons/CheckmarkCircle02Icon";
import Copy01Icon from "@hugeicons/core-free-icons/Copy01Icon";
import Refresh01Icon from "@hugeicons/core-free-icons/Refresh01Icon";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ReactNode } from "react";
import { toast } from "sonner";
import { ForgeMarkdown } from "./ForgeMarkdown";
import { ForgeMarkdownEditor } from "./ForgeMarkdownEditor";

export function ForgeItemDetailPane({
  selectedIssue,
  selectedPr,
  forgeTarget,
  authLogin,
  busy,
  editing,
  replyText,
  uploadingImage,
  detailLoading,
  prDetailsLoading,
  comments,
  checks,
  prFiles,
  confirmMergePr,
  editButton,
  editField,
  onClearSelection,
  onRefreshAssets,
  onToggleIssueState,
  onConfirmMergeChange,
  onMergePr,
  onReplyTextChange,
  onUploadingChange,
  onReply,
}: {
  selectedIssue: ForgeIssue | null;
  selectedPr: ForgePullRequest | null;
  forgeTarget: ForgeTarget | null;
  authLogin?: string | null;
  busy: boolean;
  editing: "title" | "body" | number | null;
  replyText: string;
  uploadingImage: boolean;
  detailLoading: boolean;
  prDetailsLoading: boolean;
  comments: ForgeComment[];
  checks: ForgeCheckRun[];
  prFiles: ForgePrFile[];
  confirmMergePr: number | null;
  editButton: (
    target: "title" | "body" | number,
    value: string,
    label: string,
  ) => ReactNode;
  editField: () => ReactNode;
  onClearSelection: () => void;
  onRefreshAssets: () => void;
  onToggleIssueState: () => void;
  onConfirmMergeChange: (prNumber: number | null) => void;
  onMergePr: (prNumber: number) => void;
  onReplyTextChange: (value: string) => void;
  onUploadingChange: (uploading: boolean) => void;
  onReply: () => void;
}) {
  const item = selectedIssue ?? selectedPr;
  if (!item) return null;

  const openExternal = (url: string) => {
    if (url) void openExternalUrl(url).catch(() => undefined);
  };

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col overflow-hidden bg-background/30">
      <div className="flex items-center justify-between gap-2 border-b border-border/60 px-3 py-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1 text-[15px] leading-6 font-semibold">
            {editing === "title" ? (
              editField()
            ) : (
              <>
                <span className="truncate">
                  #{item.number} {item.title}
                </span>
                {editButton("title", item.title, "编辑标题")}
              </>
            )}
          </div>
          <div className="text-[12px] leading-[18px] text-muted-foreground">
            @{item.author} · 状态：{item.state}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <Button
            size="sm"
            variant="ghost"
            className="h-6 gap-1 px-1.5 text-[10px]"
            title="复制链接"
            onClick={() => {
              if (!item.htmlUrl) return;
              void copyToClipboard(item.htmlUrl).then(() =>
                toast.success("已复制链接到剪贴板"),
              );
            }}
          >
            <HugeiconsIcon icon={Copy01Icon} size={11} />
            <span>复制链接</span>
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="h-6 px-1.5 text-[10px]"
            onClick={() => openExternal(item.htmlUrl)}
          >
            网页
          </Button>
          <button
            type="button"
            className="rounded px-1 text-muted-foreground hover:text-foreground md:hidden"
            onClick={onClearSelection}
          >
            返回
          </button>
        </div>
      </div>

      <div className="reader-scrollbar min-h-0 flex-1 space-y-3 overflow-y-auto p-3 text-[11px]">
        <div className="rounded border border-border/50 bg-card/70 p-3 text-foreground/90">
          {editing === "body" ? (
            editField()
          ) : (
            <>
              <div className="flex justify-end">
                {editButton("body", item.body, "编辑正文")}
              </div>
              <ForgeMarkdown
                content={item.body || "暂无正文"}
                onRefreshAssets={onRefreshAssets}
              />
            </>
          )}
        </div>

        {selectedIssue && (
          <div className="flex items-center gap-1.5">
            <Button
              size="sm"
              variant="outline"
              className="h-6 text-[10px]"
              disabled={busy || !forgeTarget}
              onClick={onToggleIssueState}
            >
              {selectedIssue.state === "open"
                ? "关闭 Issue"
                : "重新打开 Issue"}
            </Button>
          </div>
        )}

        {selectedPr && (
          <div className="space-y-2">
            <div className="flex flex-wrap items-center gap-1.5">
              {confirmMergePr === selectedPr.number ? (
                <Button
                  size="sm"
                  className="h-6 bg-emerald-600 text-[10px] hover:bg-emerald-500"
                  disabled={busy || !forgeTarget}
                  onClick={() => {
                    onConfirmMergeChange(null);
                    onMergePr(selectedPr.number);
                  }}
                >
                  再次点击确认 Squash Merge
                </Button>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  className="h-6 text-[10px]"
                  disabled={busy || selectedPr.state !== "open"}
                  onClick={() => onConfirmMergeChange(selectedPr.number)}
                >
                  合并 PR (Squash)
                </Button>
              )}
            </div>

            {prDetailsLoading &&
              checks.length === 0 &&
              prFiles.length === 0 && (
                <div className="flex items-center gap-1.5 rounded border border-border/50 bg-card/40 px-2.5 py-2 text-[10.5px] text-muted-foreground">
                  <HugeiconsIcon
                    icon={Refresh01Icon}
                    size={11}
                    className="animate-spin text-primary"
                  />
                  <span>正在加载 PR 检查与变更文件…</span>
                </div>
              )}

            {checks.length > 0 && (
              <div className="space-y-1 rounded border border-border/50 p-2">
                <div className="text-[10px] font-medium text-muted-foreground">
                  CI Checks（{checks.length}）
                </div>
                {checks.map((c) => (
                  <div
                    key={c.id}
                    className="flex items-center justify-between gap-2 text-[10.5px]"
                  >
                    <span className="flex min-w-0 items-center gap-1">
                      <HugeiconsIcon
                        icon={
                          c.conclusion === "success"
                            ? CheckmarkCircle02Icon
                            : Alert02Icon
                        }
                        size={11}
                        className={
                          c.conclusion === "success"
                            ? "text-emerald-400"
                            : c.conclusion === "failure"
                              ? "text-rose-400"
                              : "text-amber-300"
                        }
                      />
                      <span className="truncate">{c.name}</span>
                    </span>
                    <span className="shrink-0 font-mono text-[9.5px] text-muted-foreground">
                      {c.conclusion ?? c.status}
                    </span>
                  </div>
                ))}
              </div>
            )}

            {prFiles.length > 0 && (
              <div className="space-y-1 rounded border border-border/50 p-2">
                <div className="text-[10px] font-medium text-muted-foreground">
                  变更文件（{prFiles.length}）
                </div>
                {prFiles.slice(0, 20).map((f) => (
                  <div
                    key={f.filename}
                    className="flex items-center justify-between gap-2 text-[10.5px]"
                  >
                    <span className="truncate font-mono">{f.filename}</span>
                    <span className="shrink-0 font-mono text-[10px]">
                      <span className="text-emerald-400">+{f.additions}</span>{" "}
                      <span className="text-rose-400">-{f.deletions}</span>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-[10px] font-medium text-muted-foreground">
            <span>评论动态（{comments.length}）</span>
            {detailLoading && (
              <span className="inline-flex items-center gap-1 text-primary">
                <HugeiconsIcon
                  icon={Refresh01Icon}
                  size={10}
                  className="animate-spin"
                />
                <span>同步中…</span>
              </span>
            )}
          </div>
          {detailLoading && comments.length === 0 ? (
            <div className="space-y-2">
              {[1, 2].map((idx) => (
                <div
                  key={idx}
                  className="animate-pulse space-y-2 rounded border border-border/50 bg-card/50 p-2.5"
                >
                  <div className="flex justify-between">
                    <div className="h-2.5 w-20 rounded bg-muted/70" />
                    <div className="h-2.5 w-16 rounded bg-muted/50" />
                  </div>
                  <div className="h-3 w-4/5 rounded bg-muted/60" />
                  <div className="h-3 w-2/3 rounded bg-muted/50" />
                </div>
              ))}
            </div>
          ) : comments.length === 0 ? (
            <div className="rounded border border-border/40 bg-card/30 px-2.5 py-2 text-[10.5px] text-muted-foreground">
              暂无评论动态
            </div>
          ) : (
            comments.map((c) => (
              <div
                key={c.id}
                className="rounded border border-border/50 bg-card/50 p-2.5"
              >
                <div className="mb-1.5 flex items-center justify-between text-[12px] leading-[18px] text-muted-foreground">
                  <span className="font-medium text-foreground/90">
                    @{c.author}
                  </span>
                  <span className="flex items-center gap-1">
                    {c.createdAt.slice(0, 10)}
                    {authLogin &&
                      authLogin.toLowerCase() === c.author.toLowerCase() &&
                      editButton(c.id, c.body, "编辑这条评论")}
                  </span>
                </div>
                <div className="text-foreground/85">
                  {editing === c.id ? (
                    editField()
                  ) : (
                    <ForgeMarkdown
                      content={c.body}
                      onRefreshAssets={onRefreshAssets}
                    />
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </div>

      <ForgeMarkdownEditor
        compact
        value={replyText}
        onChange={onReplyTextChange}
        forgeTarget={forgeTarget}
        disabled={busy}
        onUploadingChange={onUploadingChange}
        onSubmitShortcut={() => {
          if (!busy && !uploadingImage && replyText.trim()) {
            onReply();
          }
        }}
        actionSlot={
          <Button
            size="sm"
            className="h-7 shrink-0 px-2.5 text-[11px]"
            disabled={busy || uploadingImage || !replyText.trim()}
            onClick={onReply}
          >
            发送
          </Button>
        }
      />
    </div>
  );
}
