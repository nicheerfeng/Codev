# Codev Bot 可编程动态皮肤开发指南（codev-bot-skin）

用于由 Agent 通过纯前端代码（HTML / CSS / SVG / Canvas2D / WebGL）直接创作**零生图、高灵动感、热加载**的 Bot 桌面悬浮形象。

## 1. 存放位置与目录结构

所有自定义皮肤保存在 Codev 应用数据目录的 `bot-appearances/` 下（可在「Agent 设置 → 无限进化 → Bot 管家 → Bot 外观」点击刷新或直接查看目录）：

```text
<appData>/bot-appearances/<skin-id>/
  ├── pack.json    # 可选元数据（displayName / description）
  └── skin.html    # 必需：单个自包含 HTML 皮肤文件（<= 256 KB）
```

`pack.json` 示例：
```json
{
  "id": "aurora-jelly",
  "displayName": "极光水母",
  "description": "Canvas 流体发光水母，随鼠标与运行状态脉动"
}
```

## 2. 安全沙箱约束（宿主强制执行）

Codev 在 `<iframe sandbox="allow-scripts">` 中以严格 CSP 渲染 `skin.html`：
- **允许**：内联 `<style>`、内联 `<script>`、SVG、Canvas2D、WebGL、`data:` URI 图片、`requestAnimationFrame`、CSS 动画。
- **禁止**：外部网络请求（CDN/外链图片/字体一律被 CSP 拦截）、`localStorage` / Cookie / Tauri IPC。
- **透明背景**：画布默认透明，无需画矩形底色；外层宿主负责拖拽、双击打开与右键菜单（`pointer-events: none`）。

## 3. 接收宿主实时状态（`postMessage`）

宿主会在状态变化时通过 `window.addEventListener("message", ...)` 推送实时状态：
```js
window.addEventListener("message", (event) => {
  const s = event.data;
  if (!s || s.type !== "codev:bot-skin-state") return;
  // s.mood: "idle" | "working" | "alert"
  // s.hovered: boolean
  // s.pressed: boolean
  // s.needsYouCount: number
  // s.pointer: { x: number, y: number }  // [-1, 1]
  // s.theme: "dark" | "light"
});
```

## 4. 最小高颜值示范（极光流体光球）

```html
<!doctype html>
<html>
<body>
<canvas id="c" style="width:100vw;height:100vh;display:block;"></canvas>
<script>
const c = document.getElementById("c"), ctx = c.getContext("2d");
let st = { mood: "idle", hovered: false, pressed: false, pointer: { x: 0, y: 0 }, theme: "dark" };
window.addEventListener("message", (e) => { if (e.data?.type === "codev:bot-skin-state") st = { ...st, ...e.data }; });
function draw(t) {
  const dpr = devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr; }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
  const cx = w / 2 + st.pointer.x * 2, cy = h / 2 + st.pointer.y * 2;
  const r = Math.min(w, h) * (st.pressed ? 0.34 : 0.38) * (1 + Math.sin(t / (st.mood === "working" ? 260 : 900)) * 0.05);
  const g = ctx.createRadialGradient(cx - r * 0.3, cy - r * 0.3, r * 0.1, cx, cy, r);
  if (st.mood === "working") { g.addColorStop(0, "#ecfdf5"); g.addColorStop(0.55, "#34d399"); g.addColorStop(1, "rgba(16,185,129,0.1)"); }
  else if (st.mood === "alert") { g.addColorStop(0, "#fffbeb"); g.addColorStop(0.55, "#fbbf24"); g.addColorStop(1, "rgba(245,158,11,0.1)"); }
  else { g.addColorStop(0, "#f0f9ff"); g.addColorStop(0.55, "#38bdf8"); g.addColorStop(1, "rgba(99,102,241,0.12)"); }
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.fill();
  requestAnimationFrame(draw);
}
requestAnimationFrame(draw);
</script>
</body>
</html>
```
