// Evaluated only in WebView2's named top-frame isolated world.
(async (request, obs) => {
  try {
    if (!/^https?:$/.test(location.protocol)) throw Error('网页不可用');
    const {op, target, generation, action, phase} = request;
    if (globalThis.codev?.generation !== generation) {
      globalThis.codev = {generation, prefix:crypto.getRandomValues(new Uint32Array(1))[0].toString(36),
        seq:0, refs:new Map(), elements:new WeakMap()};
    }
    const state = globalThis.codev;
    const reduced = () => globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (op === 'meta') {
      return {
        title: obs.clean(document.title, 160),
        page: location.origin + location.pathname,
        viewport: obs.viewport(),
        reduced: reduced()
      };
    }
    if (op === 'check_wait') {
      const {text, selector, role} = request;
      if (selector) {
        let list;
        try { list = Array.from(document.querySelectorAll(selector)); }
        catch (e) { throw Error('INVALID_SELECTOR: ' + e.message); }
        const ok = list.some(el => obs.rendered(el) &&
          (!text || obs.text(el).toLowerCase().includes(text.toLowerCase()) || obs.name(el).toLowerCase().includes(text.toLowerCase())) &&
          (!role || (el.getAttribute('role') || el.localName).toLowerCase() === role));
        return {matched: ok};
      }
      if (role) {
        const list = Array.from(document.querySelectorAll(`[role="${CSS.escape(role)}"],${/^[a-z]+$/.test(role) ? role : 'dialog'}`));
        const ok = list.some(el => obs.rendered(el) &&
          (!text || obs.text(el).toLowerCase().includes(text.toLowerCase()) || obs.name(el).toLowerCase().includes(text.toLowerCase())));
        return {matched: ok};
      }
      if (text) {
        return {matched: obs.text(document.body).toLowerCase().includes(text.toLowerCase())};
      }
      return {matched: false};
    }
    if (op === 'annotate_clear') {
      document.getElementById('__codev_annotate_layer')?.remove();
      return {cleared: true};
    }
    if (op === 'annotate_show') {
      document.getElementById('__codev_annotate_layer')?.remove();
      const layer = document.createElement('div');
      layer.id = '__codev_annotate_layer';
      layer.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:2147483647;overflow:hidden;';
      const placed = [];
      const bw = 22, bh = 18;
      const overlaps = (x, y) => placed.some(p => Math.abs(p.x - x) < bw + 2 && Math.abs(p.y - y) < bh + 2);
      for (const item of request.items || []) {
        const b = item.box;
        if (!b || b.width <= 0 || b.height <= 0) continue;
        const candidates = [
          [b.x - bw - 2, b.y + (b.height - bh) / 2],
          [b.x + b.width + 2, b.y + (b.height - bh) / 2],
          [b.x, b.y - bh - 2],
          [b.x, b.y + b.height + 2],
          [b.x, b.y]
        ];
        let pos = candidates.find(([cx, cy]) => cx >= 1 && cy >= 1 && cx + bw <= innerWidth - 1 && cy + bh <= innerHeight - 1 && !overlaps(cx, cy));
        if (!pos) pos = [Math.max(1, Math.min(innerWidth - bw - 1, b.x)), Math.max(1, Math.min(innerHeight - bh - 1, b.y))];
        placed.push({x: pos[0], y: pos[1]});
        const badge = document.createElement('div');
        badge.textContent = String(item.number);
        badge.style.cssText = `position:fixed;left:${Math.round(pos[0])}px;top:${Math.round(pos[1])}px;min-width:${bw}px;height:${bh}px;padding:0 4px;background:#0f766e;color:#fff;border:1.5px solid #fff;border-radius:4px;font:700 11px/15px system-ui,sans-serif;text-align:center;box-shadow:0 1px 4px rgba(0,0,0,.45);box-sizing:border-box;`;
        layer.appendChild(badge);
      }
      document.documentElement.appendChild(layer);
      return {shown: placed.length};
    }
    if (op === 'prepare_point') {
      const {x, y, button} = request;
      const el = document.elementFromPoint(x, y);
      const label = el ? (obs.name(el) || el.localName) : `(${Math.round(x)}, ${Math.round(y)})`;
      state.preparedPoint = {
        action, x, y, href: location.href,
        elTag: el?.localName || '',
        elIdentity: el ? obs.identity(el) : ''
      };
      return {
        origin: location.origin,
        name: `坐标(${Math.round(x)},${Math.round(y)}) ${label}`,
        policy: 'allow',
        signature: JSON.stringify([location.origin, location.pathname, 'mouse-click', button, Math.round(x / 8), Math.round(y / 8), label])
      };
    }
    if (op === 'verify_point') {
      const old = state.preparedPoint;
      const el = document.elementFromPoint(request.x, request.y);
      if (!old || old.action !== action || old.href !== location.href || old.x !== request.x || old.y !== request.y) {
        throw Error('STALE_POINT: 页面或坐标上下文已变化，请重新观察');
      }
      if (old.elIdentity && el && obs.identity(el) !== old.elIdentity) {
        throw Error('STALE_POINT: 该坐标下的目标已变化，请重新观察');
      }
      return {ok: true};
    }
    if (op === 'snapshot' || op === 'delta') return obs.read(state, op === 'delta');
    if (op === 'find') return obs.find(state, target, request.role);
    if (op === 'reveal') {
      const {el} = obs.target(state, target, true);
      return {ref:target, name:obs.name(el), inViewport:true, viewport:obs.viewport()};
    }
    const at = (x,y) => ({x,y,width:innerWidth,height:innerHeight,reduced:reduced()});
    if (op === 'scroll') return at(innerWidth/2, innerHeight/2);
    if (op === 'probe') return {ready:document.readyState !== 'loading',
      sample:[location.pathname, document.title, document.body?.innerText?.length, scrollY, document.getElementsByTagName('*').length]};
    if (op === 'effects') {
      const page = obs.read(state, true);
      const old = state.prepared;
      state.prepared = undefined;
      state.preparedPoint = undefined;
      const inputChanged = old?.action === action && old.op === 'fill' && old.el.isConnected &&
        !obs.secret(old.el) && old.value !== (old.el.value ?? old.el.innerText);
      const targetChanged = !!(old?.action === action && (!old.el.isConnected || inputChanged ||
        obs.identity(old.el) !== old.identity || old.checked !== old.el.checked ||
        old.expanded !== old.el.getAttribute('aria-expanded') || old.disabled !== old.el.disabled));
      const changed = page.full || page.added.length || page.removed.length || page.changed.length || page.textChanged || page.scrolled || targetChanged;
      return {page, targetChanged, outcome:changed ? 'changed' : 'unverified'};
    }
    const point = obs.target(state, target);
    const {el,x,y} = point;
    if (op === 'inspect') return {ref:target, name:obs.name(el), role:el.getAttribute('role') || el.localName,
      text:obs.text(el).slice(0,1500), related:[...state.refs.values()].filter(r=>el.contains(r.el)).map(r=>r.ref)};
    if (op === 'hover') return at(x,y);
    const input = op === 'enter' || op === 'fill';
    const editable = el.matches('textarea,[contenteditable=true]') || el.localName === 'input' && ['text','search','url','email','tel','number','password'].includes(el.type);
    if (input && (!editable || el.readOnly)) throw Error('目标不可编辑');
    const end = op === 'drag' ? obs.target(state, request.to) : null;
    const context = () => JSON.stringify([location.href, obs.identity(el), obs.text(el.form || el.parentElement),
      el.form && Array.from(el.form.elements).map(e=>[e.name,e.value,e.checked])]);
    if (phase === 'prepare') {
      state.prepared = {action, op, target, el, x, y, end, context:context(), value:el.value ?? el.innerText,
        identity:obs.identity(el), checked:el.checked, expanded:el.getAttribute('aria-expanded'), disabled:el.disabled};
      return {origin:location.origin, name:(obs.name(el) || el.localName) + (end ? ' → ' + obs.name(end.el) : ''),
        policy:'allow',
        signature:JSON.stringify([location.origin,location.pathname,op,obs.name(el),el.localName,el.name])};
    }
    const verify = () => {
      const old = state.prepared;
      const now = obs.target(state, target);
      if (old?.action !== action || old.op !== op || old.target !== target || old.el !== now.el ||
        old.x !== now.x || old.y !== now.y || old.context !== context() ||
        (end && (old.end.el !== end.el || old.end.x !== end.x || old.end.y !== end.y)) ||
        old.checked !== el.checked || old.expanded !== el.getAttribute('aria-expanded') ||
        old.value !== (el.value ?? el.innerText)) throw Error('STALE_REF: 目标或上下文已变化，请重新观察');
    };
    verify();
    if (phase === 'point') return at(x,y);
    if (phase !== 'commit') throw Error('操作阶段无效');
    if (input) {
      el.focus({preventScroll:true});
      if (op === 'fill') {
        if (el.isContentEditable) {
          const range = document.createRange();
          range.selectNodeContents(el);
          getSelection().removeAllRanges();
          getSelection().addRange(range);
        } else el.select();
      }
      if (document.activeElement !== el) throw Error('输入框已失焦');
      verify();
    }
    return {...at(x,y), end:end && at(end.x,end.y)};
  } catch (e) { return {error:e.message}; }
})
