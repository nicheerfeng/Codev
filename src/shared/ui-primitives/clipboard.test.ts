import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ipcMock = vi.hoisted(() => ({ isTauri: vi.fn(() => false) }));
vi.mock("@/shared/ipc", () => ipcMock);

const originalNavigator = globalThis.navigator;
const originalDocument = globalThis.document;

function installMockDocument(execCopyResult: boolean) {
  const created: {
    value: string;
    style: Record<string, string>;
    attrs: Record<string, string>;
    setAttribute: (k: string, v: string) => void;
    focus: ReturnType<typeof vi.fn>;
    select: ReturnType<typeof vi.fn>;
    setSelectionRange: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
  }[] = [];
  const prevFocus = vi.fn();
  const body = {
    appendChild: vi.fn(),
  };
  const execCommand = vi.fn(() => execCopyResult);
  Object.defineProperty(globalThis, "document", {
    configurable: true,
    value: {
      body,
      activeElement: { focus: prevFocus },
      execCommand,
      createElement: vi.fn(() => {
        const el = {
          value: "",
          style: {} as Record<string, string>,
          attrs: {} as Record<string, string>,
          setAttribute(k: string, v: string) {
            el.attrs[k] = v;
          },
          focus: vi.fn(),
          select: vi.fn(),
          setSelectionRange: vi.fn(),
          remove: vi.fn(),
        };
        created.push(el);
        return el;
      }),
    },
  });
  return { created, body, execCommand, prevFocus };
}

function setNavigator(clipboard?: { writeText: (text: string) => Promise<void> }) {
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: clipboard ? { clipboard } : {},
  });
}

describe("writeClipboardText / copyToClipboard", () => {
  beforeEach(() => {
    ipcMock.isTauri.mockReturnValue(false);
  });

  afterEach(() => {
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: originalNavigator,
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: originalDocument,
    });
    vi.restoreAllMocks();
  });

  it("uses navigator.clipboard.writeText when available and succeeds", async () => {
    const writeText = vi.fn(async () => {});
    setNavigator({ writeText });
    const dom = installMockDocument(true);
    const { writeClipboardText } = await import("./clipboard");

    await writeClipboardText("hello");
    expect(writeText).toHaveBeenCalledWith("hello");
    expect(dom.execCommand).not.toHaveBeenCalled();
  });

  it("falls back to execCommand when navigator.clipboard is undefined (plain HTTP)", async () => {
    setNavigator(undefined);
    const dom = installMockDocument(true);
    const { writeClipboardText } = await import("./clipboard");

    await writeClipboardText("remote-copy");
    expect(dom.body.appendChild).toHaveBeenCalledTimes(1);
    expect(dom.created[0].value).toBe("remote-copy");
    expect(dom.created[0].setSelectionRange).toHaveBeenCalledWith(0, 11);
    expect(dom.execCommand).toHaveBeenCalledWith("copy");
    expect(dom.created[0].remove).toHaveBeenCalledTimes(1);
    expect(dom.prevFocus).toHaveBeenCalledWith({ preventScroll: true });
  });

  it("falls back to execCommand when navigator.clipboard.writeText rejects", async () => {
    const writeText = vi.fn(async () => {
      throw new Error("NotAllowedError");
    });
    setNavigator({ writeText });
    const dom = installMockDocument(true);
    const { writeClipboardText } = await import("./clipboard");

    await writeClipboardText("fallback-text");
    expect(writeText).toHaveBeenCalledWith("fallback-text");
    expect(dom.execCommand).toHaveBeenCalledWith("copy");
  });

  it("rejects when neither navigator.clipboard nor execCommand succeeds", async () => {
    setNavigator(undefined);
    installMockDocument(false);
    const { writeClipboardText } = await import("./clipboard");

    await expect(writeClipboardText("fail")).rejects.toThrow(
      "当前浏览器不支持剪贴板写入",
    );
  });

  it("copyToClipboard swallows errors cleanly", async () => {
    setNavigator(undefined);
    installMockDocument(false);
    const { copyToClipboard } = await import("./clipboard");

    await expect(copyToClipboard("fail")).resolves.toBeUndefined();
  });
});
