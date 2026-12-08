import { afterEach, describe, expect, it } from 'vitest';
import { onTheme } from './runtime';

/**
 * Every engine consumer (home.js, stepmorph.js, icon-morph.js, store.js, support-shim.js, changelog.js) passes the
 * onTheme argument straight into `{ theme }` options keyed by 'dark' | 'light'. A boolean there makes marks.js read
 * INK[false] and throw, which aborted home.js's repaint and left every dot icon in dark-theme ink after a toggle.
 *
 * The DOM is the boundary here: a minimal <html> stand-in plus a MutationObserver that delivers on demand.
 */
type Root = {
  dataset: Record<string, string>;
  classList: { contains: (c: string) => boolean; set: Set<string> };
};
const g = globalThis as unknown as {
  document?: { documentElement: Root };
  MutationObserver?: unknown;
};

function installDom(theme: 'dark' | 'light') {
  const set = new Set<string>([theme]);
  const root: Root = {
    dataset: { theme },
    classList: { set, contains: (c) => set.has(c) },
  };
  const observers: Array<() => void> = [];
  g.document = { documentElement: root };
  g.MutationObserver = class {
    constructor(private cb: () => void) {}
    observe() {
      observers.push(this.cb);
    }
    disconnect() {}
  };
  return {
    flip(next: 'dark' | 'light') {
      set.clear();
      set.add(next);
      root.dataset.theme = next;
      observers.forEach((cb) => cb());
    },
  };
}

afterEach(() => {
  delete g.document;
  delete g.MutationObserver;
});

describe('onTheme', () => {
  it('hands consumers the theme name on every change', () => {
    const dom = installDom('dark');
    const seen: unknown[] = [];
    onTheme((t) => seen.push(t));
    dom.flip('light');
    dom.flip('dark');
    expect(seen).toEqual(['light', 'dark']);
  });
});
