(async (mode, obs) => {
  const source = `${obs.clean(document.title,120)} · ${location.origin}${location.pathname}`;
  const quote = (label, value) => ({text:`[网页引用 · ${label}] ${source}\n${obs.clean(value,1200)}`.trim()});
  if (mode === 'page') return quote('页面','');
  if (mode === 'selection') {
    const sel = getSelection();
    const parent = sel?.anchorNode?.parentElement;
    if (!parent || !sel.toString().trim() || obs.secret(parent) || parent.closest('input,textarea,[contenteditable]'))
      return {error:'请先在正文中选择文字'};
    return quote('选区',sel.toString());
  }
  globalThis.cancelCodevPick?.();
  return new Promise(resolve => {
    const layer = document.createElement('div');
    layer.style.cssText = 'all:initial;position:fixed;inset:0;z-index:2147483647;cursor:crosshair;pointer-events:auto';
    const outline = document.createElement('div');
    outline.style.cssText = 'position:fixed;outline:2px solid teal;background:#14b8a620;pointer-events:none';
    layer.append(outline);
    document.documentElement.append(layer);
    const controller = new AbortController();
    const listen = (type,fn) => window.addEventListener(type,fn,{capture:true,signal:controller.signal});
    const finish = value => {
      clearTimeout(timer);
      controller.abort();
      layer.remove();
      globalThis.cancelCodevPick = null;
      resolve(value);
    };
    const cancel = globalThis.cancelCodevPick = () => finish({text:''});
    const timer = setTimeout(cancel,20000);
    const hit = event => {
      const el = document.elementsFromPoint(event.clientX,event.clientY).find(e=>!layer.contains(e));
      if (!el || obs.secret(el) || el.closest('input,textarea,[contenteditable],iframe')) return null;
      return el.closest(obs.selector) || el;
    };
    listen('pointermove',e=>{
      const r = hit(e)?.getBoundingClientRect();
      outline.hidden = !r;
      if (r) Object.assign(outline.style,{left:r.x+'px',top:r.y+'px',width:r.width+'px',height:r.height+'px'});
    });
    listen('keydown',e=>{ if (e.key==='Escape') { e.preventDefault(); e.stopImmediatePropagation(); cancel(); } });
    listen('visibilitychange',()=>{ if (document.hidden) cancel(); });
    listen('click',e=>{
      if (!e.isTrusted) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const el = hit(e);
      if (!el) return finish({error:'此区域无法引用'});
      finish(quote(el.localName,obs.text(el) || obs.name(el)));
    });
  });
})
