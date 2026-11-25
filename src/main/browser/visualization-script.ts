const OVERLAY_HTML = String.raw`<style>
        :host, * { pointer-events:none!important; box-sizing:border-box; }
        .cursor { position:absolute;left:0;top:0;width:25px;height:29px;opacity:0;filter:drop-shadow(0 0 7px #818cf8);will-change:transform; }
        .target { position:absolute;border:2px solid #818cf8;border-radius:7px;box-shadow:0 0 0 3px #818cf829;opacity:0; }
        .ripple { position:absolute;width:34px;height:34px;border:2px solid #818cf8;background:#818cf826;border-radius:50%;opacity:0; }
        .badge { position:absolute;right:14px;bottom:14px;display:flex;align-items:center;gap:7px;padding:7px 11px;border:1px solid #818cf859;border-radius:20px;background:#18181bf0;color:#e4e4e7;font:12px/18px system-ui,sans-serif;box-shadow:0 3px 15px #0003; }
        .dot { width:6px;height:6px;border-radius:50%;background:#a5b4fc; }
        .badge[data-failed="true"] .dot { background:#f87171; }
      </style><div class="target"></div><div class="ripple"></div>
      <svg class="cursor" viewBox="0 0 25 29" fill="none"><path d="M3 2L21 15L12 17L8 25L3 2Z" fill="#6366f1" stroke="white" stroke-width="2" stroke-linejoin="round"/></svg>
      <div class="badge"><span class="dot"></span><span class="label"></span></div>`

export type VisualUpdate =
  | { kind: 'status'; label: string }
  | { kind: 'target'; x: number; y: number; width?: number; height?: number }
  | { kind: 'click'; x: number; y: number }
  | { kind: 'scroll' }
  | { kind: 'finish'; label: string; failed: boolean }
  | { kind: 'clear' }

/** Runs in the automation's isolated world; no field values or tool arguments enter the overlay. */
export function visualScript(update: VisualUpdate): string {
  return String.raw`(() => {
    const event = ${JSON.stringify(update)}
    let visual = window.__ebbVisual
    if (event.kind === 'clear') {
      if (visual) { visual.host.remove(); clearTimeout(visual.rippleTimer) }
      delete window.__ebbVisual
      return
    }
    if (!document.documentElement) return
    if (!visual || !visual.host.isConnected) {
      const host = document.createElement('ebb-agent-visual')
      host.setAttribute('aria-hidden', 'true')
      host.style.cssText = 'all:initial!important;position:fixed!important;inset:0!important;width:100vw!important;height:100vh!important;pointer-events:none!important;z-index:2147483647!important;contain:strict!important;'
      const root = host.attachShadow({ mode: 'closed' })
      root.innerHTML = ${JSON.stringify(OVERLAY_HTML)}
      document.documentElement.append(host)
      visual = window.__ebbVisual = { host, root, cursor: root.querySelector('.cursor'), target: root.querySelector('.target'), ripple: root.querySelector('.ripple'), badge: root.querySelector('.badge'), label: root.querySelector('.label'), x: null, y: null, arriveAt: 0 }
    }
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
    if (event.kind === 'status' || event.kind === 'finish') {
      visual.label.textContent = event.kind === 'status' ? 'Agent · ' + event.label : event.label
      visual.badge.dataset.failed = String(Boolean(event.failed))
      visual.target.style.opacity = '0'
    }
    if (event.kind === 'target') {
      const duration = reduced || visual.x === null ? 0 : 160
      visual.cursor.style.transition = 'transform ' + duration + 'ms cubic-bezier(.2,.7,.3,1)'
      visual.cursor.style.transform = 'translate(' + (event.x - 3) + 'px,' + (event.y - 2) + 'px)'
      visual.cursor.style.opacity = '1'
      visual.x = event.x; visual.y = event.y; visual.arriveAt = performance.now() + duration
      if (event.width && event.height) {
        Object.assign(visual.target.style, { left: (event.x - event.width/2 - 3) + 'px', top: (event.y - event.height/2 - 3) + 'px', width: (event.width + 6) + 'px', height: (event.height + 6) + 'px', opacity: '1' })
      } else visual.target.style.opacity = '0'
    }
    if (event.kind === 'click') {
      clearTimeout(visual.rippleTimer)
      visual.rippleTimer = setTimeout(() => {
        if (!visual.host.isConnected) return
        visual.ripple.style.left = (event.x - 17) + 'px'; visual.ripple.style.top = (event.y - 17) + 'px'
        visual.ripple.getAnimations().forEach(a => a.cancel())
        visual.ripple.animate([{ opacity: .9, transform: 'scale(.35)' }, { opacity: 0, transform: 'scale(1.8)' }], { duration: reduced ? 100 : 480 })
      }, Math.max(0, visual.arriveAt - performance.now()))
    }
    if (event.kind === 'scroll') visual.target.style.opacity = '0'
  })()`
}
