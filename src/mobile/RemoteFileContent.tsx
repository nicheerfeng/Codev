import { Button } from "@/components/ui/button";
import { MarkdownDocument, MarkdownTable } from "@/modules/markdown";
import { ImageViewport } from "@/modules/reader";
import { useTheme } from "@/modules/theme";
import { resolveLanguage } from "@/shared/language";
import { TextPreviewRow, formatPreviewBytes } from "@/shared/text-search";
import { getWebRemoteTransport } from "@/shared/transport";
import type { TextLinePreviewWindow } from "@/shared/host-rpc";
import type { Extension } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import CodeMirror from "@uiw/react-codemirror";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Components } from "streamdown";
import type { Tab } from "./remoteTabs";
import type { useRemoteTabs } from "./useRemoteTabs";

type Files = ReturnType<typeof useRemoteTabs>;
type Props = { tab: Tab; files: Files };

function RemoteEditor({ tab, files }: Props) {
  const { resolvedMode } = useTheme();
  const [language, setLanguage] = useState<Extension[]>([]);
  const [view, setView] = useState<EditorView>();
  const save = useRef(() => files.save(tab));
  save.current = () => files.save(tab);
  useEffect(() => {
    let live = true;
    void resolveLanguage(tab.path).then((result) => {
      if (live) setLanguage(result ? [result.ext] : []);
    });
    return () => {
      live = false;
    };
  }, [tab.path]);
  const extensions = useMemo(
    () => [
      ...language,
      keymap.of([
        {
          key: "Mod-s",
          run: () => {
            void save.current();
            return true;
          },
        },
      ]),
    ],
    [language],
  );
  useEffect(() => {
    if (!view || !tab.target) return;
    const line = view.state.doc.line(
      Math.min(view.state.doc.lines, tab.target.lineNumber),
    );
    view.dispatch({
      selection: { anchor: line.from },
      effects: EditorView.scrollIntoView(line.from, { y: "center" }),
    });
  }, [view, tab.target]);

  return (
    <CodeMirror
      value={tab.draft}
      height="100%"
      className="h-full"
      extensions={extensions}
      theme={resolvedMode}
      onCreateEditor={setView}
      onChange={(value) => files.patch(tab.id, { draft: value })}
    />
  );
}

function RemoteMarkdown({ tab, files }: Props) {
  const components: Components = {
    table: MarkdownTable,
    a: ({ href, children }) => {
      if (href && /^https?:\/\//i.test(href)) {
        return (
          <a href={href} target="_blank" rel="noopener noreferrer">
            {children}
          </a>
        );
      }
      const path = relativeFile(tab.path, href);
      return path ? (
        <button
          type="button"
          className="text-primary underline"
          onClick={() => files.open(path)}
        >
          {children}
        </button>
      ) : (
        children
      );
    },
    img: ({ src, alt }) => {
      const path = relativeFile(
        tab.path,
        typeof src === "string" ? src : undefined,
      );
      return path ? (
        <img
          src={getWebRemoteTransport().resolveBlobUrl(path)}
          alt={alt ?? ""}
          loading="lazy"
          className="max-w-full"
        />
      ) : (
        <span>{alt}</span>
      );
    },
  };
  return (
    <div className="reader-scrollbar h-full overflow-auto px-5 py-5 sm:px-8">
      <MarkdownDocument content={tab.draft} components={components} skipHtml />
    </div>
  );
}

function relativeFile(base: string, href?: string) {
  if (!href || /^[#/?\\]|^[a-z][\w+.-]*:/i.test(href)) return;
  try {
    const path = decodeURIComponent(href.split(/[?#]/)[0]);
    if (
      !path ||
      path.includes("\\") ||
      path.startsWith("/") ||
      path.includes(":")
    )
      return;
    const parts = base.replace(/\\/g, "/").split("/");
    parts.pop();
    for (const part of path.split("/")) {
      if (part === "..") {
        if (parts.length <= 1) return;
        parts.pop();
      } else if (part && part !== ".") parts.push(part);
    }
    return parts.join("/");
  } catch {
    return;
  }
}

const start = { line: 0, offset: 0 };
function LargeText({ tab, files }: Props) {
  const transport = getWebRemoteTransport();
  const [pages, setPages] = useState(() =>
    tab.target
      ? [{ line: tab.target.lineNumber - 1, offset: tab.target.byteOffset }]
      : [start],
  );
  const page = pages[pages.length - 1];
  const [data, setData] = useState<TextLinePreviewWindow>();
  const [error, setError] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    setData(undefined);
    setError("");
    void transport
      .previewText(tab.path, page.line, page.offset, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((reason) => {
        if (!controller.signal.aborted)
          setError(reason instanceof Error ? reason.message : String(reason));
      });
    return () => controller.abort();
  }, [page, tab.path, transport]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-1 border-b border-border/60 px-2 py-1 text-[11px] text-muted-foreground">
        <span className="mr-auto">
          只读 · {formatPreviewBytes(tab.size ?? 0)}
        </span>
        {page.offset > 0 && (
          <Button size="xs" variant="ghost" onClick={() => setPages([start])}>
            开头
          </Button>
        )}
        <Button
          size="xs"
          variant="ghost"
          disabled={pages.length < 2}
          onClick={() => setPages(pages.slice(0, -1))}
        >
          上一页
        </Button>
        <Button
          size="xs"
          variant="ghost"
          disabled={!data?.hasMore}
          onClick={() =>
            data &&
            setPages([
              ...pages,
              {
                line: data.startLine + data.lines.length,
                offset: data.nextOffset,
              },
            ])
          }
        >
          下一页
        </Button>
        {tab.size && tab.size <= 10 * 1024 * 1024 && !error ? (
          <Button
            size="xs"
            variant="outline"
            onClick={() => void files.load(tab, true)}
          >
            加载全文编辑
          </Button>
        ) : null}
      </div>
      {error ? (
        <Download tab={tab} message={error} />
      ) : !data ? (
        <p className="p-5 text-xs text-muted-foreground">正在读取…</p>
      ) : (
        <div
          key={page.offset}
          className="reader-scrollbar min-h-0 flex-1 overflow-auto py-2 font-mono text-xs leading-5"
        >
          {data.lines.map((row, i) => (
            <TextPreviewRow
              key={row.offset}
              index={i}
              truncated={row.truncated}
              active={row.offset === tab.target?.byteOffset}
              className="min-w-full"
            >
              <span className="mr-3 inline-block min-w-8 select-none text-right text-muted-foreground">
                {page.line + i + 1}
              </span>
              {row.preview}
            </TextPreviewRow>
          ))}
        </div>
      )}
    </div>
  );
}

function Download({ tab, message }: { tab: Tab; message: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-xs text-muted-foreground">
      <p>{message}</p>
      <a
        href={getWebRemoteTransport().resolveBlobUrl(tab.path)}
        download
        className="rounded border border-border px-3 py-1.5 text-foreground hover:bg-accent"
      >
        下载文件
      </a>
    </div>
  );
}

export function RemoteFileContent({ tab, files }: Props) {
  const transport = getWebRemoteTransport();
  switch (tab.kind) {
    case "image":
      return (
        <ImageViewport
          src={transport.resolveBlobUrl(tab.path)}
          alt={tab.path}
          className="h-full w-full"
        />
      );
    case "pdf":
      return (
        <iframe
          title={tab.path}
          src={transport.resolveBlobUrl(tab.path)}
          className="h-full w-full border-0"
        />
      );
    case "loading":
      return (
        <p className="p-6 text-center text-xs text-muted-foreground">
          正在读取文件…
        </p>
      );
    case "error":
      return (
        <div className="p-6 text-center text-xs text-muted-foreground">
          <p>{tab.error}</p>
          <Button
            variant="outline"
            size="xs"
            onClick={() => void files.load(tab)}
          >
            重试
          </Button>
        </div>
      );
    case "binary":
      return (
        <Download
          tab={tab}
          message={`二进制文件 · ${formatPreviewBytes(tab.size ?? 0)}`}
        />
      );
    case "large":
      return (
        <LargeText
          key={tab.target?.byteOffset ?? "start"}
          tab={tab}
          files={files}
        />
      );
    case "text":
      return tab.preview ? (
        <RemoteMarkdown tab={tab} files={files} />
      ) : (
        <RemoteEditor tab={tab} files={files} />
      );
  }
}
