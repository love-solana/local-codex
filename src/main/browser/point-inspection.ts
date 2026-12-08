/** Read-only hit testing in an isolated world. No page event handlers are invoked. */
export const POINT_INSPECTION = String.raw`(point) => {
  let doc = document, x = point.x * innerWidth, y = point.y * innerHeight;
  let offsetX = 0, offsetY = 0, frame = 'top document', el = doc.elementFromPoint(x, y);
  if (!el) return null;
  for (let depth = 0; depth < 12; depth++) {
    if (el.shadowRoot) {
      const nested = el.shadowRoot.elementFromPoint(x, y);
      if (nested && nested !== el) { frame += ' / shadow root ' + (el.id ? '#' + CSS.escape(el.id) : el.localName); el = nested; continue; }
    }
    if (el.tagName === 'IFRAME') {
      try {
        const child = el.contentDocument;
        if (!child) { frame = 'cross-origin frame (frame element selected)'; break; }
        const r = el.getBoundingClientRect();
        offsetX += r.left; offsetY += r.top; x -= r.left; y -= r.top;
        frame = child.URL; doc = child; el = doc.elementFromPoint(x, y);
        if (!el) return null;
        continue;
      } catch { frame = 'cross-origin frame (frame element selected)'; }
    }
    break;
  }
  el = el.closest('button,a,input,textarea,select,[role="button"],[role="link"]') || el;
  const parts = [], path = [];
  for (let node = el; node && node.nodeType === 1 && parts.length < 12; node = node.parentElement) {
    const tag = node.localName;
    path.unshift(tag);
    if (node.id) { parts.unshift('#' + CSS.escape(node.id)); break; }
    const siblings = node.parentElement ? Array.from(node.parentElement.children).filter(n => n.localName === tag) : [];
    parts.unshift(tag + (siblings.length > 1 ? ':nth-of-type(' + (siblings.indexOf(node) + 1) + ')' : ''));
  }
  const r = el.getBoundingClientRect();
  const left = Math.max(0, r.left + offsetX), top = Math.max(0, r.top + offsetY);
  const right = Math.min(innerWidth, r.right + offsetX), bottom = Math.min(innerHeight, r.bottom + offsetY);
  return { url: location.href, title: document.title.slice(0, 300), frame,
    tag: el.localName, text: (el.getAttribute('aria-label') || el.innerText || el.getAttribute('alt') || el.localName).replace(/\s+/g, ' ').slice(0, 1000),
    selector: parts.join(' > '), path: path.join(' > '),
    rect: { x: left / innerWidth, y: top / innerHeight, width: Math.max(0, right - left) / innerWidth, height: Math.max(0, bottom - top) / innerHeight },
    viewport: { width: innerWidth, height: innerHeight } };
}`
