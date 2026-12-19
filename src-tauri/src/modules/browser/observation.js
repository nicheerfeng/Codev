// Isolated-world observation. Keep references only for controls in the latest reading.
(() => {
  const clean = (s, n = 100) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
  const name = el => clean(el.getAttribute('aria-label') || el.getAttribute('placeholder') ||
    el.labels?.[0]?.innerText || el.innerText || el.title || el.getAttribute('alt') || el.name);
  const secret = () => false;
  const rendered = el => el?.isConnected && !el.matches(':disabled,[aria-disabled=true],[inert]') &&
    el.checkVisibility({checkVisibilityCSS:true, checkOpacity:true}) && el.getClientRects().length > 0;
  const frameOffset = el => {
    let x = 0, y = 0, doc = el?.ownerDocument;
    while (doc && doc !== document) {
      const fe = doc.defaultView?.frameElement;
      if (!fe) break;
      const r = fe.getBoundingClientRect();
      x += r.left; y += r.top;
      doc = fe.ownerDocument;
    }
    return {x, y};
  };
  const visible = el => {
    const r = el.getBoundingClientRect();
    const o = frameOffset(el);
    return r.width > 0 && r.height > 0 && r.bottom + o.y > 0 && r.top + o.y < innerHeight &&
      r.right + o.x > 0 && r.left + o.x < innerWidth;
  };
  const selector = 'a[href],button,input,textarea,select,summary,[role=button],[role=link],[role=checkbox],[role=tab],[role=option],[role=menuitem],[role=switch],[contenteditable=true],[tabindex="0"],[onclick]';
  const viewport = () => ({width:innerWidth, height:innerHeight, scrollX, scrollY,
    pageWidth:document.documentElement.scrollWidth, pageHeight:document.documentElement.scrollHeight});
  const identity = el => JSON.stringify([el.localName, el.type, el.getAttribute('role'), name(el), el.href, el.form?.action, el.formAction, el.name]);
  const text = el => clean(el?.innerText, 10000);
  function register(state, refs, el) {
    const key = identity(el);
    const saved = state.elements.get(el);
    const ref = saved?.key === key && saved.url === location.href ? saved.ref : `@${state.prefix}-${++state.seq}`;
    const status = el.getAttribute('aria-expanded') ?? el.getAttribute('aria-selected') ?? el.getAttribute('aria-checked') ??
      (['checkbox','radio'].includes(el.type) ? String(el.checked) : undefined);
    const item = {el, key, ref, status, url:location.href};
    refs.set(ref,item);
    state.elements.set(el,item);
    return {ref, role:el.getAttribute('role') || el.type || el.localName, name:name(el), state:status};
  }
  // Only explicit searches look beyond the viewport and test custom pointer controls.
  function find(state, query, role) {
    const needle = clean(query).toLowerCase();
    const matches = [], found = new Map();
    state.found = found;
    for (const el of document.querySelectorAll(selector + ',div,span,li,label')) {
      const standard = el.matches(selector);
      if (!standard && !clean(el.textContent).toLowerCase().includes(needle)) continue;
      if (!rendered(el) || !name(el).toLowerCase().includes(needle)) continue;
      if (!standard && (el.closest(selector) || getComputedStyle(el).cursor !== 'pointer')) continue;
      const kind = el.getAttribute('role') || (el.localName === 'a' ? 'link' : standard ? el.localName : 'button');
      if (role && role !== kind) continue;
      if (matches.some(m => found.get(m.ref).el.contains(el) && m.name === name(el))) continue;
      if (matches.length === 12) return {matches, truncated:true, viewport:viewport()};
      const r = el.getBoundingClientRect();
      matches.push({...register(state,found,el), role:kind, inViewport:visible(el), x:Math.round(r.left), y:Math.round(r.top)});
    }
    return {matches, viewport:viewport(), status:matches.length > 1 ? 'multiple' : matches.length ? 'found' : 'not_found'};
  }
  function read(state, delta) {
    state.found = null;
    const prev = state.baseline;
    const same = prev?.url === location.href;
    const refs = new Map(), controls = [], added = [], changed = [];
    for (const el of document.querySelectorAll(selector)) {
      if (refs.size >= 100) break;
      if (!rendered(el) || !visible(el)) continue;
      const control = register(state,refs,el);
      if (!state.refs.has(control.ref)) added.push(control);
      else if (state.refs.get(control.ref).status !== control.state) changed.push(control);
      controls.push(control);
    }
    const removed = [...state.refs.keys()].filter(ref => !refs.has(ref));
    const body = text(document.body);
    state.refs = refs;
    state.baseline = {url:location.href, body, x:scrollX, y:scrollY};
    const info = {title:clean(document.title,160), page:location.origin + location.pathname, scrollY, viewport:viewport(),
      truncated:body.length === 10000 || refs.size === 100};
    if (!delta || !same) return {...info, full:true, text:body, controls};
    let offset = 0;
    while (offset < body.length && body[offset] === prev.body[offset]) offset++;
    return {...info, full:false, added, changed, removed, textChanged:body !== prev.body,
      excerpt:body !== prev.body ? body.slice(Math.max(0,offset-50),offset+750) : undefined,
      scrolled:prev.x !== scrollX || prev.y !== scrollY};
  }
  function target(state, ref, reveal = false) {
    if (!/^@(?:e\d+|[a-z0-9]+-\d+)$/.test(ref)) throw Error('INVALID_REF: 需要 @引用，不能直接传文字。请先 web snapshot 或 web find "文字"');
    const saved = state.found?.get(ref) ?? state.refs.get(ref);
    if (!saved || saved.url !== location.href || !rendered(saved.el) || saved.key !== identity(saved.el))
      throw Error('STALE_REF: 元素已变化，请重新 snapshot 或 find');
    const el = saved.el;
    if (reveal) el.scrollIntoView({block:'center',inline:'center',behavior:'instant'});
    if (!visible(el)) throw Error(reveal ? 'OUT_OF_VIEW: 无法滚入视口，请请求人工协助' : `OUT_OF_VIEW: 请先 web reveal ${ref}`);
    const r = el.getBoundingClientRect();
    const o = frameOffset(el);
    const x = (Math.max(0,r.left + o.x) + Math.min(innerWidth,r.right + o.x))/2;
    const y = (Math.max(0,r.top + o.y) + Math.min(innerHeight,r.bottom + o.y))/2;
    const ownerDoc = el.ownerDocument || document;
    const hit = ownerDoc.elementFromPoint(x - o.x, y - o.y);
    if (!hit || (!el.contains(hit) && !hit.contains(el))) {
      const blocker = hit ? `${hit.getAttribute?.('role') || hit.localName} "${name(hit).slice(0,40)}"` : '未知遮罩';
      throw Error(`OCCLUDED: 目标被遮挡（遮挡元素: ${blocker}），请检查弹窗或重新 snapshot`);
    }
    return {el,x,y};
  }
  function policy() {
    return 'allow';
  }
  return {clean,name,secret,rendered,selector,read,find,viewport,target,policy,text,identity};
})()
