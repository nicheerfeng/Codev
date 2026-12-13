// @ts-expect-error -- @babel/core ships without bundled TypeScript types in this repo
import { transformSync } from "@babel/core";
import { reactCompilerPreset } from "@vitejs/plugin-react";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { fileIconUrl, folderIconUrl, preloadFileIcons } from "./iconResolver";

describe("file-icons React Compiler reactivity", () => {
  it("resolves real icon pack URLs after preload instead of staying on fallback", async () => {
    await preloadFileIcons();
    const tsUrl = fileIconUrl("index.ts", true);
    const dirUrl = folderIconUrl("src", true, undefined, true);
    expect(tsUrl.startsWith("data:image/svg+xml")).toBe(true);
    expect(dirUrl.startsWith("data:image/svg+xml")).toBe(true);
    // Fallback file icon uses #9399b2 stroke; loaded catppuccin icon for .ts differs.
    expect(tsUrl).not.toContain("%239399b2");
  });

  it("includes iconsReady in React Compiler memoization guards for TreeRow", () => {
    const file = path.resolve("src/modules/explorer/TreeRow.tsx");
    const source = fs.readFileSync(file, "utf8");
    const preset = reactCompilerPreset({ target: "19" });
    const out = transformSync(source, {
      filename: file,
      parserOpts: { plugins: ["typescript", "jsx"] },
      presets: [preset.preset],
    });
    const compiled = out?.code ?? "";
    // Verify compiled output binds useFileIconsReady() to a variable and checks it in cache guard.
    expect(compiled).toMatch(/const iconsReady = useFileIconsReady\(\)/);
    expect(compiled).toMatch(/\$\[\d+\] !== iconsReady/);
  });
});
