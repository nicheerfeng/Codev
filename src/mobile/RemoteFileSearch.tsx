import { useEffect, useState } from "react";
import { getWebRemoteTransport } from "@/shared/transport";
import type { GrepMatch, SearchHit } from "@/shared/host-rpc";
import { fileKey, fileName, type Location } from "./remoteTabs";

type Hit = SearchHit | GrepMatch;
type Result = { hits: Hit[]; error?: string; key: string };

export function RemoteFileSearch({
  roots,
  root,
  onRoot,
  open,
  onDirectory,
  children,
}: {
  roots: string[];
  root: string | null;
  onRoot: (root: string) => void;
  open: (path: string, target?: Location) => void;
  onDirectory: (path: string) => void;
  children: React.ReactNode;
}) {
  const [query, setQuery] = useState("");
  const [content, setContent] = useState(false);
  const [result, setResult] = useState<Result>();
  const needle = query.trim();
  const key = JSON.stringify([root, content, needle]);
  const current = result?.key === key ? result : null;

  useEffect(() => {
    if (!root || !needle) return;
    const transport = getWebRemoteTransport();
    const id = Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
    let live = true;
    let pending = false;
    const timer = setTimeout(async () => {
      pending = true;
      try {
        const hits = content
          ? await transport.grep(root, needle, id)
          : await transport.searchFiles(root, needle, id);
        if (live) setResult({ hits, key });
      } catch (error) {
        if (live)
          setResult({
            key,
            hits: [],
            error: error instanceof Error ? error.message : String(error),
          });
      } finally {
        pending = false;
      }
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
      if (pending) void transport.cancelSearch(id).catch(() => {});
    };
  }, [needle, root, content, key]);

  return (
    <>
      {root && (
        <div className="shrink-0 space-y-2 border-b border-border/60 px-2.5 py-2">
          <div className="flex items-center rounded-md border border-border bg-background px-2 focus-within:ring-1 focus-within:ring-primary">
            <input
              type="search"
              value={query}
              aria-label="搜索工作区"
              placeholder={content ? "搜索文件内容" : "搜索文件名或路径"}
              className="h-8 min-w-0 flex-1 bg-transparent text-[13px] outline-none"
              onKeyDown={(e) => {
                if (e.key === "Escape") setQuery("");
              }}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button
              type="button"
              className="ml-1 shrink-0 rounded bg-accent px-1.5 py-1 text-[11px] text-accent-foreground"
              onClick={() => setContent(!content)}
              aria-pressed={content}
              title="切换文件名或内容搜索"
            >
              {content ? "内容" : "文件名"}
            </button>
          </div>
          {needle && (
            <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
              {roots.length > 1 ? (
                <select
                  value={root}
                  onChange={(e) => onRoot(e.target.value)}
                  aria-label="搜索范围"
                  className="min-w-0 flex-1 truncate bg-card"
                >
                  {roots.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              ) : (
                <span title={root} className="min-w-0 flex-1 truncate">
                  {fileName(root) || root}
                </span>
              )}
              <span aria-live="polite">
                {!current
                  ? "搜索中…"
                  : current.error
                    ? "搜索失败"
                    : current.hits.length > 100
                      ? "前 100 项"
                      : `${current.hits.length} 项`}
              </span>
            </div>
          )}
        </div>
      )}
      <div
        className={needle && root ? "hidden" : "flex min-h-0 flex-1 flex-col"}
      >
        {children}
      </div>
      {needle && root && (
        <div
          key={key}
          className="reader-scrollbar min-h-0 flex-1 overflow-y-auto p-1.5 text-xs"
        >
          {current?.error ? (
            <p className="p-3 text-destructive">{current.error}</p>
          ) : (
            current?.hits.length === 0 && (
              <p className="p-3 text-center text-muted-foreground">
                没有匹配项
              </p>
            )
          )}
          {current?.hits.slice(0, 100).map((hit) => {
            const match = "lineNumber" in hit ? hit : null;
            const folder = "isDir" in hit && hit.isDir;
            const rel =
              "relPath" in hit
                ? hit.relPath
                : hit.path
                    .replace(/\\/g, "/")
                    .slice(fileKey(root).replace(/\/$/, "").length + 1);
            return (
              <button
                type="button"
                key={`${hit.path}:${match?.lineNumber}`}
                className="block w-full rounded-md px-2 py-2 text-left hover:bg-accent focus-visible:bg-accent"
                title={hit.path}
                onClick={() => {
                  if (folder) {
                    setQuery("");
                    onDirectory(hit.path);
                  } else
                    open(
                      hit.path,
                      match
                        ? {
                            lineNumber: match.lineNumber,
                            byteOffset: match.byteOffset,
                          }
                        : undefined,
                    );
                }}
              >
                <div className="flex items-center gap-1">
                  <span className="min-w-0 flex-1 truncate font-medium">
                    {fileName(hit.path)}
                    {folder && "/"}
                  </span>
                  {match && (
                    <span className="font-mono text-primary">
                      L{match.lineNumber}
                    </span>
                  )}
                </div>
                {match && (
                  <div className="line-clamp-2 break-all font-mono leading-5">
                    {match.line.trim()}
                  </div>
                )}
                <div className="truncate text-[11px] text-muted-foreground">
                  {rel}
                </div>
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}
