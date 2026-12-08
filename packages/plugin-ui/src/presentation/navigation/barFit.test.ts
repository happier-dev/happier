import { describe, expect, it } from 'vitest';
import { resolveHappierBarEdgeMaskOptions } from './barFit.js';
import { resolveHorizontalScrollEdgeMaskRamps } from '../layout/scrollEdgeMask.js';

describe('bar edges keep a clear half-item peek or hide the cut item', () => {
  // Sessions phone geometry: seven 44px verbs, a 2px gap and a 203px viewport.
  const verbs = Array.from({ length: 7 }, (_, index) => ({ x: index * 46, width: 44 }));
  const options = (viewportWidth: number, scrollLeft: number, items = verbs) =>
    resolveHappierBarEdgeMaskOptions({ items, viewportWidth, scrollLeft, fadeSize: 18 });

  it('masks the trailing fragment at rest and the leading fragment at the scroll end', () => {
    expect(options(203, 0).endClip).toEqual({ solidUntilPx: 182, clearFromPx: 184 });
    expect(options(203, 117).startClip).toEqual({ clearUntilPx: 19, solidFromPx: 21 });
    expect(options(203, 40)).toMatchObject({
      startClip: { clearUntilPx: 4, solidFromPx: 6 },
      endClip: { solidUntilPx: 188, clearFromPx: 190 },
    });
  });

  it('keeps an exact half-item peek and contains its fade within that peek', () => {
    expect(options(206, 0).endClip).toEqual({ solidUntilPx: 195, clearFromPx: 206 });
    expect(options(206, 114).startClip).toEqual({ clearUntilPx: 0, solidFromPx: 11 });
    const tabs = Array.from({ length: 5 }, (_, index) => ({ x: index * 50, width: 50 }));
    expect(options(175, 0, tabs).endClip).toEqual({ solidUntilPx: 162.5, clearFromPx: 175 });
    expect(options(175, 41, tabs).startClip).toEqual({ clearUntilPx: 9, solidFromPx: 9 });
  });

  it('leaves whole items clear and lets the existing fade owner decide which edges are active', () => {
    const fit = options(320, 0);
    expect(fit.startClip).toBeUndefined();
    expect(fit.endClip).toBeUndefined();
    expect(resolveHorizontalScrollEdgeMaskRamps({ top: false, bottom: false, left: false, right: false }, options(203, 40))).toBeNull();
  });
});
