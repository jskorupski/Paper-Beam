import { createStub2dContext, noop } from './canvas-test-helpers';

let activeFocusEl: RichEl | null = null;

export function getActiveFocusEl(): RichEl | null {
  return activeFocusEl;
}

export class RichEl extends EventTarget {
  tagName: string;
  id = '';
  className = '';
  hidden = false;
  disabled = false;
  checked = false;
  type = '';
  role = '';
  tabIndex = 0;
  scrollTop = 0;
  offsetWidth = 80;
  offsetParent: unknown = {};
  isConnected = true;
  private ownText = '';
  dataset: Record<string, string | undefined> = {};
  attrs = new Map<string, string>();
  children: RichEl[] = [];
  parentElement: RichEl | null = null;
  style = {
    display: '',
    props: new Map<string, string>(),
    setProperty(k: string, v: string) {
      if (k === 'display') this.display = v;
      this.props.set(k, v);
    },
    removeProperty(k: string) {
      if (k === 'display') this.display = '';
      this.props.delete(k);
    },
    getPropertyValue(k: string) {
      return this.props.get(k) ?? '';
    },
  };
  private cls = new Set<string>();
  classList = {
    contains: (c: string) => this.cls.has(c) || this.className.split(/\s+/).includes(c),
    add: (...cs: string[]) => {
      for (const c of cs) this.cls.add(c);
    },
    remove: (...cs: string[]) => {
      for (const c of cs) this.cls.delete(c);
    },
    toggle: (c: string, force?: boolean) => {
      const next = force === undefined ? !this.cls.has(c) : force;
      if (next) this.cls.add(c);
      else this.cls.delete(c);
      return next;
    },
  };

  constructor(tag = 'div') {
    super();
    this.tagName = tag.toUpperCase();
  }
  get textContent(): string {
    if (this.children.length === 0) return this.ownText;
    return this.ownText + this.children.map((c) => c.textContent).join('');
  }
  set textContent(v: string) {
    this.ownText = v;
    for (const ch of this.children) ch.parentElement = null;
    this.children = [];
  }
  get innerHTML() {
    return '';
  }
  set innerHTML(_v: string) {
    this.ownText = '';
    for (const ch of this.children) ch.parentElement = null;
    this.children = [];
  }
  get childElementCount() {
    return this.children.length;
  }
  appendChild<T extends RichEl>(c: T): T {
    if (c.parentElement) {
      const idx = c.parentElement.children.indexOf(c);
      if (idx >= 0) c.parentElement.children.splice(idx, 1);
    }
    c.parentElement = this;
    this.children.push(c);
    return c;
  }
  append(...cs: RichEl[]) {
    for (const c of cs) this.appendChild(c);
  }
  insertBefore<T extends RichEl>(c: T, ref: RichEl | null): T {
    c.parentElement = this;
    const idx = ref ? this.children.indexOf(ref) : -1;
    if (idx >= 0) this.children.splice(idx, 0, c);
    else this.children.push(c);
    return c;
  }
  remove() {
    if (!this.parentElement) return;
    const idx = this.parentElement.children.indexOf(this);
    if (idx >= 0) this.parentElement.children.splice(idx, 1);
    this.parentElement = null;
  }
  contains(node: unknown): boolean {
    return node === this || this.children.some((c) => c.contains(node));
  }
  setAttribute(k: string, v: string) {
    this.attrs.set(k, v);
    if (k === 'class') this.className = v;
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string) {
    this.attrs.delete(k);
  }
  focus() {
    activeFocusEl = this;
  }
  setPointerCapture = noop;
  matches(sel: string): boolean {
    const s = sel.trim();
    if (s.includes(',')) return s.split(',').some((part) => this.matches(part));
    if (s.includes(' ')) {
      const parts = s.split(/\s+/);
      if (!this.matches(parts[parts.length - 1])) return false;
      const parentSel = parts.slice(0, -1).join(' ');
      let anc = this.parentElement;
      while (anc) {
        if (anc.matches(parentSel)) return true;
        anc = anc.parentElement;
      }
      return false;
    }
    const tokens = s.match(/(#[A-Za-z0-9_-]+|\.[A-Za-z0-9_-]+|\[[^\]]+\]|^[a-zA-Z]+)/g) ?? [];
    if (tokens.length === 0) return false;
    return tokens.every((tok) => {
      if (tok.startsWith('#')) return this.id === tok.slice(1);
      if (tok.startsWith('.')) return this.classList.contains(tok.slice(1));
      if (tok.startsWith('[')) {
        const eq = /^\[([a-z0-9-]+)="([^"]*)"\]$/i.exec(tok);
        if (eq) {
          const [, k, v] = eq;
          if (k.startsWith('data-')) {
            const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
            return this.dataset[camel] === v;
          }
          return this.getAttribute(k) === v;
        }
        const bare = /^\[([a-z0-9-]+)\]$/i.exec(tok);
        if (bare) {
          const k = bare[1];
          if (k === 'open') return this instanceof RichDialog && this.open;
          if (k === 'hidden') return this.hidden;
          if (k.startsWith('data-')) {
            const camel = k.slice(5).replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
            return this.dataset[camel] !== undefined;
          }
          return this.attrs.has(k);
        }
        return false;
      }
      return this.tagName === tok.toUpperCase();
    });
  }
  closest(sel: string): RichEl | null {
    let cur: RichEl | null = this;
    while (cur) {
      if (cur.matches(sel)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(sel: string): RichEl[] {
    const out: RichEl[] = [];
    const walk = (n: RichEl) => {
      for (const ch of n.children) {
        if (ch.matches(sel)) out.push(ch);
        walk(ch);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel: string): RichEl | null {
    if (sel === ':scope > .tool-pattern-badge') {
      return this.children.find((c) => c.classList.contains('tool-pattern-badge')) ?? null;
    }
    return this.querySelectorAll(sel)[0] ?? null;
  }
  getBoundingClientRect() {
    return { left: 0, top: 0, width: 100, height: 48, right: 100, bottom: 48 };
  }
}

export class RichButton extends RichEl {
  constructor() {
    super('button');
    this.type = 'button';
  }
}

export class RichDialog extends RichEl {
  open = false;
  constructor() {
    super('dialog');
  }
  showModal() {
    this.open = true;
  }
  close() {
    const wasOpen = this.open;
    this.open = false;
    if (wasOpen) this.dispatchEvent(new Event('close'));
  }
}

export class RichCanvas extends RichEl {
  width = 0;
  height = 0;
  constructor() {
    super('canvas');
  }
  getContext() {
    return createStub2dContext({ canvas: this, clearRect: noop, fillRect: noop, rect: noop });
  }
}

export function createUiDomEnv(width = 1024, height = 768) {
  const prev = {
    doc: globalThis.document,
    win: globalThis.window,
    el: (globalThis as { HTMLElement?: unknown }).HTMLElement,
    btn: (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement,
    dlg: (globalThis as { HTMLDialogElement?: unknown }).HTMLDialogElement,
    cv: (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement,
    raf: globalThis.requestAnimationFrame,
    caf: globalThis.cancelAnimationFrame,
    createObjUrl: URL.createObjectURL,
    revokeObjUrl: URL.revokeObjectURL,
  };
  let vw = width;
  let vh = height;
  let prefersDark = false;
  let urlSeq = 0;
  const createdUrls = new Set<string>();
  const revokedUrls: string[] = [];
  activeFocusEl = null;

  const root = new RichEl('html');
  const body = new RichEl('body');
  root.appendChild(body);
  const mql = new EventTarget();
  Object.defineProperty(mql, 'matches', { configurable: true, get: () => prefersDark });

  let rafSeq = 0;
  let rafTime = 0;
  const rafQueue = new Map<number, FrameRequestCallback>();
  const rafFn = ((cb: FrameRequestCallback): number => {
    const id = ++rafSeq;
    rafQueue.set(id, cb);
    return id;
  }) as typeof requestAnimationFrame;
  const cafFn = ((id: number): void => {
    rafQueue.delete(id);
  }) as typeof cancelAnimationFrame;
  const flushRaf = (steps = 1, stepMs = 16): number => {
    let executed = 0;
    for (let i = 0; i < steps; i++) {
      if (rafQueue.size === 0) break;
      rafTime += stepMs;
      const batch = Array.from(rafQueue.entries());
      rafQueue.clear();
      for (const [, cb] of batch) {
        cb(typeof performance !== 'undefined' ? performance.now() : rafTime);
        executed += 1;
      }
    }
    return executed;
  };

  const winTarget = new EventTarget();
  Object.defineProperties(winTarget, {
    innerWidth: { configurable: true, get: () => vw },
    innerHeight: { configurable: true, get: () => vh },
    setTimeout: { configurable: true, value: (cb: () => void, ms?: number) => globalThis.setTimeout(cb, ms) },
    clearTimeout: { configurable: true, value: (id: number) => globalThis.clearTimeout(id) },
    requestAnimationFrame: { configurable: true, value: rafFn },
    cancelAnimationFrame: { configurable: true, value: cafFn },
    getComputedStyle: { configurable: true, value: () => ({ backgroundColor: 'rgb(255, 253, 248)' }) },
    matchMedia: { configurable: true, value: () => mql },
    localStorage: { configurable: true, value: { getItem: () => null, setItem: noop } },
  });

  const findById = (n: RichEl, id: string): RichEl | null => {
    if (n.id === id) return n;
    for (const c of n.children) {
      const hit = findById(c, id);
      if (hit) return hit;
    }
    return null;
  };

  const docTarget = new EventTarget();
  Object.defineProperties(docTarget, {
    documentElement: { configurable: true, value: root },
    body: { configurable: true, value: body },
    hidden: { configurable: true, value: false },
    activeElement: { configurable: true, get: () => activeFocusEl ?? body },
    getElementById: { configurable: true, value: (id: string) => findById(root, id) },
    querySelector: { configurable: true, value: (sel: string) => root.querySelector(sel) },
    querySelectorAll: { configurable: true, value: (sel: string) => root.querySelectorAll(sel) },
    createElement: {
      configurable: true,
      value: (tag: string) => {
        if (tag === 'button') return new RichButton();
        if (tag === 'dialog') return new RichDialog();
        if (tag === 'canvas') return new RichCanvas();
        return new RichEl(tag);
      },
    },
    createElementNS: { configurable: true, value: (_ns: string, tag: string) => new RichEl(tag) },
  });

  (globalThis as { HTMLElement?: unknown }).HTMLElement = RichEl;
  (globalThis as { HTMLButtonElement?: unknown }).HTMLButtonElement = RichButton;
  (globalThis as { HTMLDialogElement?: unknown }).HTMLDialogElement = RichDialog;
  (globalThis as { HTMLCanvasElement?: unknown }).HTMLCanvasElement = RichCanvas;
  globalThis.window = winTarget as unknown as Window & typeof globalThis;
  globalThis.document = docTarget as unknown as Document;
  globalThis.requestAnimationFrame = rafFn;
  globalThis.cancelAnimationFrame = cafFn;
  URL.createObjectURL = () => {
    const u = `blob:mock-${++urlSeq}`;
    createdUrls.add(u);
    return u;
  };
  URL.revokeObjectURL = (u: string) => {
    revokedUrls.push(u);
    createdUrls.delete(u);
  };

  return {
    root,
    body,
    winTarget,
    mql,
    createdUrls,
    revokedUrls,
    flushRaf,
    getPendingRafCount: () => rafQueue.size,
    setViewport: (w: number, h: number) => {
      vw = w;
      vh = h;
    },
    setPrefersDark: (dark: boolean) => {
      prefersDark = dark;
    },
    addEl: <T extends RichEl>(el: T, id: string, parent: RichEl = body): T => {
      el.id = id;
      parent.appendChild(el);
      return el;
    },
    restore: () => {
      rafQueue.clear();
      activeFocusEl = null;
      globalThis.document = prev.doc;
      globalThis.window = prev.win;
      globalThis.requestAnimationFrame = prev.raf;
      globalThis.cancelAnimationFrame = prev.caf;
      URL.createObjectURL = prev.createObjUrl;
      URL.revokeObjectURL = prev.revokeObjUrl;
      const g = globalThis as Record<string, unknown>;
      for (const [k, v] of [
        ['HTMLElement', prev.el],
        ['HTMLButtonElement', prev.btn],
        ['HTMLDialogElement', prev.dlg],
        ['HTMLCanvasElement', prev.cv],
      ] as const) {
        if (v === undefined) delete g[k];
        else g[k] = v;
      }
    },
  };
}

export async function flushMicrotasks(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}
