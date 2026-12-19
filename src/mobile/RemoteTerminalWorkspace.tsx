import { confirmDialog } from "@/lib/confirmDialog";
import { agentClient, onHostEvent } from "@/shared/host-rpc";
import { Button } from "@/components/ui/button";
import {
  getWebRemoteTransport,
  type HostPtySessionInfo,
  type PtyStreamHandle,
} from "@/shared/transport";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

/**
 * Remote interactive terminal powered by Plane B binary WebSocket (`/v1/pty/{id}/ws?cursor=<u64>`).
 * Supports multi-client mirroring, 256 KiB server ring-buffer reconnect replay,
 * and non-thrashing resize control ("适配当前屏宽" explicit takeover).
 */
export function RemoteTerminalWorkspace({
  activeRoot,
}: {
  activeRoot: string | null;
}) {
  const transport = useMemo(() => getWebRemoteTransport(), []);
  const [sessions, setSessions] = useState<HostPtySessionInfo[]>([]);
  const [activeId, setActiveId] = useState<number | null>(null);
  const [connState, setConnState] = useState<string>("idle");
  const [lagNotice, setLagNotice] = useState<string>("");
  const containerRef = useRef<HTMLDivElement>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const streamRef = useRef<PtyStreamHandle | null>(null);

  const [control, setControl] = useState("");
  const revision = useRef(0);
  const streaming = useRef<number | null>(null);
  const applyList = useCallback((list: HostPtySessionInfo[]) => {
    setSessions(list);
    setActiveId((prev) => {
      if (prev !== null && (streaming.current === prev || list.some((s) => s.id === prev))) return prev;
      return list[0]?.id ?? null;
    });
  }, []);
  const refreshSessions = useCallback(async () => {
    const request = ++revision.current;
    try {
      const list = await transport.listPtys();
      if (request === revision.current) applyList(list);
    } catch (err) {
      if (request === revision.current) toast.error(err instanceof Error ? err.message : String(err));
    }
  }, [transport, applyList]);

  useEffect(() => {
    const changed = onHostEvent("pty.changed", ({ sessions }) => {
      revision.current++;
      applyList(sessions);
    });
    const ready = agentClient.onReady(refreshSessions);
    void refreshSessions();
    return () => {
      revision.current++;
      changed();
      ready();
    };
  }, [applyList, refreshSessions]);

  const openNewTerminal = async () => {
    try {
      const cols = termRef.current?.cols ?? 100;
      const rows = termRef.current?.rows ?? 30;
      const info = await transport.openPty({
        cols,
        rows,
        cwd: activeRoot ?? undefined,
      });
      await refreshSessions();
      setActiveId(info.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const closeTerminal = async (id: number) => {
    const desktop = sessions.some((s) => s.id === id && s.origin === "desktop");
    if (
      desktop &&
      !(await confirmDialog("结束这个桌面终端及其正在运行的任务？", {
        title: "结束终端",
        kind: "warning",
        okLabel: "结束",
        cancelLabel: "取消",
      }))
    )
      return;
    try {
      await transport.closePty(id);
      if (activeId === id) setActiveId(null);
      await refreshSessions();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const fitAndTakeResize = () => {
    const fit = fitRef.current;
    const term = termRef.current;
    const stream = streamRef.current;
    if (!fit || !term || !stream) return;
    fit.fit();
    stream.resize(term.cols, term.rows, true);
  };

  useEffect(() => {
    const hostEl = containerRef.current;
    if (!hostEl || activeId === null) return;

    setLagNotice("");
    const term = new Terminal({
      fontSize: 13,
      fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace",
      cursorBlink: true,
      convertEol: false,
      theme: {
        background: "#0d1117",
        foreground: "#e6edf3",
      },
    });
    const fit = new FitAddon();
    term.loadAddon(fit);
    term.open(hostEl);
    fit.fit();
    termRef.current = term;
    fitRef.current = fit;

    let owns = false;
    let claiming = false;
    setControl("");
    const stream = transport.attachPtyStream(activeId, {
      onData(chunk, _endSeq, consumed) {
        term.write(chunk, consumed);
      },
      onControl(active, cols, rows) {
        owns = active;
        claiming = false;
        setControl(`${active ? "本机控制" : "查看中"} · ${cols}×${rows}`);
      },
      onExit(code) {
        term.writeln(`\r\n\x1b[2m[进程已退出，退出码 ${code}]\x1b[0m`);
        streaming.current = null;
        void refreshSessions();
      },
      onLagged(_seq, message) {
        term.write("\x1bc");
        setLagNotice(message ?? "输出超出 256 KiB 缓冲，已从可用内容恢复");
      },
      onStateChange(st) {
        setConnState(st);
        streaming.current = st === "open" ? activeId : null;
        if (st !== "open") {
          claiming = false;
          owns = false;
          setControl("");
          if (st === "reconnecting") void refreshSessions();
        }
      },
    });
    streamRef.current = stream;
    const claim = () => {
      if (owns || claiming) return;
      claiming = true;
      stream.resize(term.cols, term.rows, true);
    };
    // Touch scrolling and text selection must never change the shared PTY size.
    const gestures = ["keydown", "paste", "compositionstart"];
    for (const name of gestures) hostEl.addEventListener(name, claim, true);

    const dataDisp = term.onData((data) => {
      stream.write(data);
    });
    const resizeDisp = term.onResize(({ cols, rows }) => {
      stream.resize(cols, rows, false);
    });
    const ro = new ResizeObserver(() => {
      try {
        fit.fit();
      } catch {
        // ignore resize errors when container hidden
      }
    });
    ro.observe(hostEl);

    return () => {
      for (const name of gestures) hostEl.removeEventListener(name, claim, true);
      streaming.current = null;
      ro.disconnect();
      dataDisp.dispose();
      resizeDisp.dispose();
      stream.close();
      streamRef.current = null;
      term.dispose();
      termRef.current = null;
      fitRef.current = null;
    };
  }, [activeId, transport, refreshSessions]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[#0d1117]">
      <header className="flex h-9 shrink-0 items-center gap-1.5 border-b border-border/60 bg-card px-2 text-xs">
        <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {sessions.map((s) => (
            <div
              key={s.id}
              className={`flex shrink-0 items-center gap-1 rounded px-2 py-1 ${activeId === s.id ? "bg-accent text-foreground" : "text-muted-foreground hover:bg-accent/50"}`}
            >
              <button
                type="button"
                onClick={() => setActiveId(s.id)}
                className="font-mono text-[11px]"
              >
                {s.origin === "desktop" ? "桌面" : "远端"} #{s.id} {s.shell.split(/[\\/]/).pop()?.replace(/\.exe$/i, "")}
              </button>
              <button
                type="button"
                aria-label={`关闭终端 #${s.id}`}
                onClick={() => void closeTerminal(s.id)}
                className="ml-1 text-[10px] opacity-60 hover:opacity-100"
              >
                ×
              </button>
            </div>
          ))}
        </div>
        <Button type="button" size="xs" variant="outline" onClick={() => void openNewTerminal()}>
          + 新终端
        </Button>
        {activeId !== null && (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            title="以当前设备屏幕宽度重新排版此终端"
            onClick={fitAndTakeResize}
          >
            适配屏宽
          </Button>
        )}
        <span className="shrink-0 text-[10px] text-muted-foreground">
          {connState === "open"
            ? control || "已连接"
            : connState === "reconnecting"
              ? "重连中…"
              : ""}
        </span>
      </header>

      {lagNotice && (
        <div className="border-b border-amber-500/40 bg-amber-500/10 px-3 py-1 text-[11px] text-amber-300">
          {lagNotice}
        </div>
      )}

      {activeId === null ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-3 text-xs text-muted-foreground">
          <p>暂无活跃远程终端</p>
          <Button type="button" size="sm" onClick={() => void openNewTerminal()}>
            打开新终端
          </Button>
        </div>
      ) : (
        <div ref={containerRef} className="min-h-0 flex-1 overflow-hidden p-1.5" />
      )}
    </div>
  );
}
