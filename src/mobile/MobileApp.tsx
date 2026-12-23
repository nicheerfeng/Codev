import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  readString,
  removeKey,
  STORAGE_KEYS,
  writeString,
} from "@/lib/clientStorage";
import { agentClient } from "@/shared/host-rpc";
import { lazy, Suspense, useCallback, useEffect, useState } from "react";

const loadAuthenticatedShell = () =>
  import("./MobileAuthenticatedShell").then((m) => ({
    default: m.MobileAuthenticatedShell,
  }));
const MobileAuthenticatedShell = lazy(loadAuthenticatedShell);

const TOKEN_KEY = STORAGE_KEYS.agentDeviceToken;
const nonceFromLink = () =>
  new URLSearchParams(window.location.hash.slice(1)).get("nonce") ?? "";
const defaultDeviceName = () =>
  typeof navigator !== "undefined" &&
  /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)
    ? "我的手机"
    : "我的电脑";
const getToken = () => readString(TOKEN_KEY);
const randomSecret = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");

export function MobileApp() {
  const [token, setToken] = useState(getToken);
  const [nonce] = useState(nonceFromLink);
  const [code, setCode] = useState("");
  const [deviceName, setDeviceName] = useState(defaultDeviceName);
  const [serverToken, setServerToken] = useState("");
  const [advanced, setAdvanced] = useState(false);
  const [error, setError] = useState("");
  const [waiting, setWaiting] = useState(false);
  const [tailscaleSsoAvailable, setTailscaleSsoAvailable] = useState(false);
  const [ssoBusy, setSsoBusy] = useState(false);
  const [skipAutoSso, setSkipAutoSso] = useState(
    () => readString(STORAGE_KEYS.agentSkipAutoSso) === "1",
  );
  const [request, setRequest] = useState<{
    requestId: string;
    claimSecret: string;
  } | null>(null);
  const [connecting, setConnecting] = useState(Boolean(token));
  const [hostOffline, setHostOffline] = useState(false);
  const [retryTick, setRetryTick] = useState(0);
  const save = useCallback((nextToken: string) => {
    writeString(TOKEN_KEY, nextToken);
    removeKey(STORAGE_KEYS.agentSkipAutoSso);
    // Never auto-enroll again if this newly issued credential is rejected.
    setSkipAutoSso(true);
    setConnecting(true);
    setToken(nextToken);
    history.replaceState(null, "", location.pathname);
  }, []);
  const forgetToken = useCallback(() => {
    writeString(STORAGE_KEYS.agentSkipAutoSso, "1");
    setSkipAutoSso(true);
    setConnecting(false);
    removeKey(TOKEN_KEY);
    setToken("");
  }, []);
  const logout = useCallback(() => {
    agentClient.disconnect();
    forgetToken();
    setRequest(null);
    setError("");
  }, [forgetToken]);
  useEffect(() => {
    window.addEventListener("codev:agent-logout", logout);
    return () => window.removeEventListener("codev:agent-logout", logout);
  }, [logout]);
  useEffect(() => {
    if (!token) return;
    const abort = new AbortController();
    setConnecting(true);
    setHostOffline(false);
    setError("");
    void loadAuthenticatedShell();
    void fetch("/v1/bootstrap", {
      headers: { Authorization: `Bearer ${token}` },
      credentials: "omit",
      signal: abort.signal,
    })
      .then((response) => {
        if (abort.signal.aborted) return;
        if (response.status === 403) {
          forgetToken();
          setError("设备授权已被吊销，请在桌面重新配对。");
          return;
        }
        if (response.status === 401) {
          setConnecting(false);
          removeKey(TOKEN_KEY);
          setToken("");
          setError("设备凭证已失效，请重新连接。");
          return;
        }
        if (!response.ok) {
          throw new Error(`代理主机暂时不可用（HTTP ${response.status}）`);
        }
      })
      .catch((e: Error) => {
        if (!abort.signal.aborted) {
          setError(String(e.message ?? e));
          setHostOffline(true);
        }
      })
      .finally(() => {
        if (!abort.signal.aborted) setConnecting(false);
      });
    return () => abort.abort();
  }, [token, retryTick, forgetToken]);
  useEffect(() => {
    if (!request) return;
    let stopped = false;
    let inFlight = false;
    const expires = Date.now() + 300000;
    const poll = async () => {
      if (inFlight || stopped) return;
      if (Date.now() > expires) {
        setError("配对已过期，请在桌面重新生成配对码。");
        setRequest(null);
        setWaiting(false);
        return;
      }
      inFlight = true;
      try {
        const response = await fetch("/v1/pair/claim", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(request),
        });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error ?? "配对失败");
        if (!stopped && data.status === "approved") {
          save(data.token);
          setRequest(null);
          setWaiting(false);
        }
      } catch (error) {
        if (!stopped) {
          setError(error instanceof Error ? error.message : String(error));
          setWaiting(false);
          setRequest(null);
        }
      } finally {
        inFlight = false;
      }
    };
    void poll();
    const timer = setInterval(() => void poll(), 2200);
    return () => {
      stopped = true;
      clearInterval(timer);
    };
  }, [request, save]);
  const connectViaTailscaleSso = useCallback(async () => {
    setSsoBusy(true);
    setError("");
    try {
      const response = await fetch("/v1/tailscale/sso", {
        method: "POST",
      });
      const data = await response.json();
      if (!response.ok) {
        throw new Error(data.error ?? "Tailscale 同账号验证失败");
      }
      if (data.status === "approved" && typeof data.token === "string") {
        save(data.token);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSsoBusy(false);
    }
  }, [save]);
  useEffect(() => {
    if (token) return;
    const abort = new AbortController();
    void fetch("/v1/pair/options", { signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) return null;
        return (await response.json()) as {
          tailscaleSsoAvailable?: boolean;
          allowCodeOnly?: boolean;
        };
      })
      .then((options) => {
        if (!options || abort.signal.aborted) return;
        const available = Boolean(options.tailscaleSsoAvailable);
        setTailscaleSsoAvailable(available);
        if (available && !skipAutoSso && !nonce) {
          void connectViaTailscaleSso();
        }
      })
      .catch(() => {});
    return () => abort.abort();
  }, [token, skipAutoSso, nonce, connectViaTailscaleSso]);
  const pair = async () => {
    setError("");
    setWaiting(true);
    const claimSecret = randomSecret();
    try {
      const response = await fetch("/v1/pair/request", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nonce, code, deviceName, claimSecret }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error ?? "配对失败");
      setRequest({ requestId: data.requestId, claimSecret });
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setWaiting(false);
    }
  };
  if (token && !connecting && !hostOffline) {
    return (
      <Suspense
        fallback={
          <main className="agent-pair-page">
            <div className="agent-pair-form">
              <h1>Codev</h1>
              <p>正在加载工作区…</p>
            </div>
          </main>
        }
      >
        <MobileAuthenticatedShell token={token} />
      </Suspense>
    );
  }
  if (token && hostOffline) {
    return (
      <main className="agent-pair-page">
        <div className="agent-pair-form">
          <h1>Codev</h1>
          <p>暂时无法连接到代理主机，已保留本机设备凭证。</p>
          {error && <div role="alert">{error}</div>}
          <div className="flex gap-2">
            <Button type="button" onClick={() => setRetryTick((v) => v + 1)}>
              重新连接
            </Button>
            <Button type="button" variant="outline" onClick={logout}>
              清除凭证并重新配对
            </Button>
          </div>
        </div>
      </main>
    );
  }
  return (
    <main className="agent-pair-page">
      <form
        className="agent-pair-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (advanced && serverToken.trim()) save(serverToken.trim());
          else if (advanced) setError("请输入访问令牌。");
          else void pair();
        }}
      >
        <h1>Codev</h1>
        <p>
          {connecting
            ? "正在连接代理主机…"
            : ssoBusy
              ? "正在验证 Tailscale 同账号身份…"
              : waiting
                ? "请在电脑的“代理与远程连接设置”中批准这台设备。"
                : "连接电脑上的代理主机，继续阅读、发送任务和处理审批。"}
        </p>
        {!connecting && !ssoBusy && (
          <>
            {tailscaleSsoAvailable && !waiting && (
              <Button
                type="button"
                variant="secondary"
                onClick={() => void connectViaTailscaleSso()}
              >
                使用 Tailscale 同账号一键连接
              </Button>
            )}
            {advanced ? (
              <>
                <label htmlFor="server-token">访问令牌</label>
                <Input
                  id="server-token"
                  type="password"
                  autoComplete="off"
                  required
                  value={serverToken}
                  onChange={(e) => setServerToken(e.target.value)}
                  placeholder="粘贴桌面端颁发的设备令牌或独立服务器令牌"
                />
              </>
            ) : (
              <>
                <label htmlFor="device-name">设备名称</label>
                <Input
                  id="device-name"
                  value={deviceName}
                  onChange={(e) => setDeviceName(e.target.value)}
                  required
                  maxLength={80}
                  disabled={waiting}
                />
                <label htmlFor="pair-code">电脑显示的六位配对码</label>
                <Input
                  id="pair-code"
                  inputMode="numeric"
                  pattern="[0-9]{6}"
                  autoComplete="one-time-code"
                  maxLength={6}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                  placeholder="000000"
                  required
                  disabled={waiting}
                />
              </>
            )}
            <Button type="submit" disabled={waiting}>
              {waiting ? "等待桌面批准…" : "连接"}
            </Button>
            {!waiting && (
              <button
                type="button"
                className="text-xs text-muted-foreground"
                onClick={() => setAdvanced(!advanced)}
              >
                {advanced ? "使用 6 位配对码连接" : "使用访问令牌直连"}
              </button>
            )}
          </>
        )}
        {error && <div role="alert">{error}</div>}
        <small>代理在电脑或服务器上运行，关闭手机页面不会停止任务。</small>
      </form>
    </main>
  );
}
