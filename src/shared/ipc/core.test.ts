import { afterEach, describe, expect, it } from "vitest";
import { isTauri, isTrustedTauriWebview } from "./core";

const g = globalThis as unknown as Record<string, unknown>;
const origIsTauri = g.isTauri;
const origWindow = g.window;
const origDocument = g.document;

function setGlobals(opts: {
  rawTauri?: boolean;
  label?: string;
  codevShell?: string;
}) {
  if (opts.rawTauri === undefined) {
    delete g.isTauri;
  } else {
    g.isTauri = opts.rawTauri;
  }
  g.window =
    opts.label !== undefined
      ? {
          __TAURI_INTERNALS__: {
            metadata: { currentWebview: { label: opts.label } },
          },
        }
      : {};
  g.document = {
    documentElement: {
      dataset:
        opts.codevShell !== undefined ? { codevShell: opts.codevShell } : {},
    },
  };
}

afterEach(() => {
  if (origIsTauri === undefined) delete g.isTauri;
  else g.isTauri = origIsTauri;
  if (origWindow === undefined) delete g.window;
  else g.window = origWindow;
  if (origDocument === undefined) delete g.document;
  else g.document = origDocument;
});

describe("isTauri / isTrustedTauriWebview", () => {
  it("returns false when globalThis.isTauri is unset or false", () => {
    setGlobals({ rawTauri: undefined });
    expect(isTauri()).toBe(false);

    setGlobals({ rawTauri: false, label: "main" });
    expect(isTauri()).toBe(false);
  });

  it("returns true for desktop main/settings labels and missing metadata", () => {
    setGlobals({ rawTauri: true, label: "main" });
    expect(isTrustedTauriWebview()).toBe(true);
    expect(isTauri()).toBe(true);

    setGlobals({ rawTauri: true, label: "settings" });
    expect(isTrustedTauriWebview()).toBe(true);
    expect(isTauri()).toBe(true);

    setGlobals({ rawTauri: true, label: "bot-float" });
    expect(isTrustedTauriWebview()).toBe(true);
    expect(isTauri()).toBe(true);

    setGlobals({ rawTauri: true });
    expect(isTrustedTauriWebview()).toBe(true);
    expect(isTauri()).toBe(true);
  });

  it("returns false when data-codev-shell is remote even for main label", () => {
    setGlobals({ rawTauri: true, label: "main", codevShell: "remote" });
    expect(isTrustedTauriWebview()).toBe(false);
    expect(isTauri()).toBe(false);
  });

  it("returns false for untrusted child webview labels such as web-tab-1", () => {
    setGlobals({ rawTauri: true, label: "web-tab-1" });
    expect(isTrustedTauriWebview()).toBe(false);
    expect(isTauri()).toBe(false);
  });
});
