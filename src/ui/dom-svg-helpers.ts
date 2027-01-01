const SVG_NS = 'http://www.w3.org/2000/svg';

/** Shorthand for `document.getElementById(id)`. */
export function byId(id: string): HTMLElement | null {
  return document.getElementById(id);
}

/** Creates an HTML element with optional className, textContent, and attributes. */
export function mkEl<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
  attrs?: Record<string, string>
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (text !== undefined) el.textContent = text;
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  }
  return el;
}

/** Applies multiple attributes via `setAttribute`. */
export function setAttrs(el: Element, attrs: Record<string, string>): void {
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
}

/** Creates an SVG element with attributes (CSP-safe, zero innerHTML). */
export function createSvgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string>
): SVGElementTagNameMap[K] {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

/** Creates an `<svg><use href="#icon-..."/></svg>` icon element, resolving symbol viewBox when omitted. */
export function createSvgUse(iconId: string, className = 'btn-svg', viewBox?: string): SVGSVGElement {
  const resolvedViewBox =
    viewBox ??
    (typeof document !== 'undefined' && typeof document.querySelector === 'function'
      ? (document.querySelector(iconId)?.getAttribute('viewBox') ?? '0 0 24 24')
      : '0 0 24 24');
  const svg = createSvgEl('svg', { viewBox: resolvedViewBox, 'aria-hidden': 'true', class: className });
  svg.appendChild(createSvgEl('use', { href: iconId }));
  return svg;
}

/** Applies multiple inline CSS properties via `style.setProperty` (`COPPA-ZERO-NET-01` CSP-safe). */
export function setCssProps(el: HTMLElement, props: Record<string, string>): void {
  for (const [k, v] of Object.entries(props)) el.style.setProperty(k, v);
}

/** Synchronizes both `[hidden]` and inline `display: none` without dirtying unchanged attributes. */
export function setElementHidden(el: HTMLElement | null, hidden: boolean): void {
  if (!el) return;
  if (el.hidden !== hidden) el.hidden = hidden;
  const targetDisplay = hidden ? 'none' : '';
  if (el.style.display !== targetDisplay) {
    if (hidden) el.style.setProperty('display', 'none');
    else el.style.removeProperty('display');
  }
}

export function setTextIfChanged(el: Element | null, text: string): void {
  if (el && el.textContent !== text) {
    el.textContent = text;
  }
}

export function setAttrIfChanged(el: Element | null, name: string, val: string): void {
  if (el && el.getAttribute(name) !== val) {
    el.setAttribute(name, val);
  }
}

export function toggleClassIfChanged(el: Element | null, cls: string, active: boolean): void {
  if (el && el.classList.contains(cls) !== active) {
    el.classList.toggle(cls, active);
  }
}
