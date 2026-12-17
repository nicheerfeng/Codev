// Runs in a named isolated world in the top frame. Nothing is exposed to page scripts.
(request => {
  const { op, target, task } = request;
  if (!/^https?:$/.test(location.protocol)) return { error: "网页不可用" };
  const clean = s => (s || "").replace(/\s+/g, " ").trim().slice(0, 100);
  const describe = el => clean(el.getAttribute("aria-label") || el.getAttribute("placeholder") ||
    el.labels?.[0]?.innerText || el.innerText || el.title || el.getAttribute("alt") || el.name);
  const visible = el => {
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight &&
      r.right > 0 && r.left < innerWidth && el.checkVisibility({checkVisibilityCSS: true, checkOpacity: true});
  };
  const secret = el => el.matches('input[type=password],input[type=file],[autocomplete*="password"],[autocomplete^="cc-"],[autocomplete="one-time-code"]');
  if (op === "snapshot") {
    const id = crypto.getRandomValues(new Uint32Array(1))[0].toString(36);
    const refs = new Map();
    const controls = [];
    const candidates = document.querySelectorAll('a[href],button,input,textarea,select,summary,[role="button"],[role="link"],[role="checkbox"],[contenteditable="true"],[tabindex="0"]');
    for (const el of candidates) {
      if (refs.size === 100) break;
      if (!visible(el) || el.matches(":disabled,[aria-disabled=true]") || secret(el)) continue;
      const ref = "@" + id + "-" + (refs.size + 1);
      const name = describe(el);
      refs.set(ref, { el, name, href: el.href });
      controls.push({ ref, role: el.getAttribute("role") || el.type || el.localName, name });
    }
    globalThis.codevSnapshot = { refs, task, url: location.href };
    const text = document.body?.innerText || "";
    return { title: document.title.slice(0, 160), page: location.origin + location.pathname,
      text: text.slice(0, 10000), controls, truncated: text.length > 10000 || refs.size === 100 };
  }
  if (op === "scroll") {
    scrollBy({ top: request.delta, behavior: "instant" });
    return { scrollY };
  }
  const snap = globalThis.codevSnapshot;
  const saved = snap?.refs.get(target);
  const el = saved?.el;
  if (!el?.isConnected || snap.task !== task || snap.url !== location.href ||
      !visible(el) || saved.name !== describe(el) || saved.href !== el.href || secret(el) ||
      el.matches(":disabled,[aria-disabled=true]")) return { error: "元素已变化，请重新 snapshot" };
  const r = el.getBoundingClientRect();
  const x = (Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2;
  const y = (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2;
  if (!el.contains(document.elementFromPoint(x, y))) return { error: "目标被遮挡，请重新 snapshot" };
  if (request.focus && document.activeElement !== el) return { error: "输入框已失焦" };
  if (op === "check") return { x, y };
  if (op !== "click") {
    if (!(el.matches('textarea,[contenteditable="true"]') || (el.localName === "input" && ["text","search","url","email","tel","number"].includes(el.type))) || el.readOnly)
      return { error: "目标不是可编辑输入框" };
    el.focus({ preventScroll: true });
    if (document.activeElement !== el) return { error: "无法聚焦目标" };
    if (op === "fill") {
      if (el.isContentEditable) {
        const range = document.createRange();
        range.selectNodeContents(el);
        getSelection().removeAllRanges();
        getSelection().addRange(range);
      } else el.select();
    }
  }
  const cursor = document.createElement("div");
  cursor.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;left:" + x +
    "px;top:" + y + "px;width:18px;height:23px;background:#0e7490;clip-path:polygon(0 0,100% 64%,59% 65%,83% 94%,65% 100%,42% 72%,11% 100%)";
  const halo = document.createElement("div");
  halo.style.cssText = "position:fixed;z-index:2147483646;pointer-events:none;border:2px solid #06b6d4;border-radius:50%;width:26px;height:26px;left:" +
    (x - 13) + "px;top:" + (y - 13) + "px";
  document.documentElement.append(cursor, halo);
  cursor.animate([{ transform:"translate(-22px,-12px)" }, { transform:"none" }], 150);
  halo.animate([{ transform:"scale(.5)" }, { transform:"scale(1.8)", opacity:0 }], 500);
  setTimeout(() => { cursor.remove(); halo.remove(); }, 510);
  return { x, y };
})
