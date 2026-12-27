import { describe, expect, it } from "vitest";
import { resolveFileIconCategory } from "./categories";
import { fileIconUrl, folderIconUrl, preloadFileIcons } from "./iconResolver";

describe("minimal monochrome file-icons", () => {
  it("classifies files into concise semantic categories without tool logos", () => {
    expect(resolveFileIconCategory("index.ts")).toBe("code");
    expect(resolveFileIconCategory("main.rs")).toBe("code");
    expect(resolveFileIconCategory("index.html")).toBe("code");
    expect(resolveFileIconCategory("Makefile")).toBe("code");

    expect(resolveFileIconCategory("AGENTS.md")).toBe("doc");
    expect(resolveFileIconCategory("LICENSE")).toBe("doc");
    expect(resolveFileIconCategory("notes.txt")).toBe("doc");

    expect(resolveFileIconCategory("package.json")).toBe("config");
    expect(resolveFileIconCategory("Cargo.toml")).toBe("config");
    expect(resolveFileIconCategory("biome.json")).toBe("config");
    expect(resolveFileIconCategory("knip.json")).toBe("config");
    expect(resolveFileIconCategory("pnpm-workspace.yaml")).toBe("config");
    expect(resolveFileIconCategory(".gitignore")).toBe("config");
    expect(resolveFileIconCategory(".env.local")).toBe("config");

    expect(resolveFileIconCategory("Cargo.lock")).toBe("lock");
    expect(resolveFileIconCategory("pnpm-lock.yaml")).toBe("lock");
    expect(resolveFileIconCategory("package-lock.json")).toBe("lock");

    expect(resolveFileIconCategory("hero.png")).toBe("image");
    expect(resolveFileIconCategory("clip.mp4")).toBe("media");
    expect(resolveFileIconCategory("metrics.parquet")).toBe("data");
    expect(resolveFileIconCategory("release.zip")).toBe("archive");
    expect(resolveFileIconCategory("mystery")).toBe("file");
  });

  it("renders uniform monochrome SVGs for files and folders", async () => {
    await preloadFileIcons();
    const tsUrl = fileIconUrl("index.ts");
    const mdUrl = fileIconUrl("AGENTS.md");
    const lockUrl = fileIconUrl("Cargo.lock");
    const dirClosed = folderIconUrl("src-tauri", false);
    const dirClosedOther = folderIconUrl("components", false);
    const dirOpen = folderIconUrl("src-tauri", true);
    const dirTinted = folderIconUrl("Codev-main", false, "#6d95e8");

    expect(tsUrl.startsWith("data:image/svg+xml")).toBe(true);
    expect(tsUrl).not.toBe(mdUrl);
    expect(mdUrl).not.toBe(lockUrl);
    // Sub-folders are uniform regardless of directory name (no sub-badges).
    expect(dirClosed).toBe(dirClosedOther);
    expect(dirClosed).not.toBe(dirOpen);
    // Multi-root folder tinting is preserved.
    expect(dirTinted).toContain("%236d95e8");
  });
});
