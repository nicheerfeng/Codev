import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../..");

describe("HTML 入口 CSP 样式防回归检查", () => {
  // Tauri 2 会为入口 HTML 中的内联 <style> 自动生成 sha256 hash 并追加到 style-src；
  // 根据 W3C CSP 规范，style-src 一旦包含 hash/nonce 就会失效 'unsafe-inline'，
  // 导致 CodeMirror 6 (style-mod) 运行时动态插入的 <style> 全部被 WebView2 拦截。
  it("所有 HTML 入口均不包含内联 <style> 标签", () => {
    for (const file of ["index.html", "settings.html", "mobile.html"]) {
      const html = fs.readFileSync(path.join(REPO_ROOT, file), "utf8");
      expect(html, `${file} 不应包含内联 <style> 标签`).not.toMatch(
        /<style[\s>]/i,
      );
    }
  });

  it("index.html 通过外链 /boot-splash.css 加载首屏占位样式", () => {
    const html = fs.readFileSync(path.join(REPO_ROOT, "index.html"), "utf8");
    expect(html).toContain('href="/boot-splash.css"');
    expect(
      fs.existsSync(path.join(REPO_ROOT, "public/boot-splash.css")),
    ).toBe(true);
  });
});
