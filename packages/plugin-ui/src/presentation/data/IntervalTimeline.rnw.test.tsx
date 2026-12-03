import { describe, expect, it } from 'vitest';

import { SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { IntervalTimeline } from './IntervalTimeline.js';

const query = (root: HTMLElement, id: string) =>
  root.querySelector<HTMLElement>(`[data-testid="${id}"]`);

/** The nearest ancestor that draws its own bottom rule, or null. */
function ruledAncestor(node: HTMLElement | null): HTMLElement | null {
  for (let current = node; current !== null; current = current.parentElement) {
    if (
      current.style.borderBottomWidth !== '' &&
      current.style.borderBottomWidth !== '0px'
    )
      return current;
  }
  return null;
}

describe('a narrow rows timeline (a phone waterfall)', () => {
  // DBW review R4 #4: on a phone a span is two lines, its label and time, then its bar. Rows part by a rule, so a child's
  // bar reads as its own label's and never as one more row on the axis.
  it('parts each two-line row from the next and from the axis', () => {
    const mount = mountThroughReactNativeWeb(
      <IntervalTimeline
        theme={theme}
        label="Request timeline"
        size="full"
        domain={{ start: 0, end: 188 }}
        testID="timeline"
        geometry={{ width: 340, height: 400 }}
        intervals={[
          {
            id: 'root',
            label: 'GET /invoices/:id',
            start: 0,
            end: 188,
            value: '188 ms',
          },
          {
            id: 'child',
            label: 'select id, total_cents from invoices',
            start: 5,
            end: 183,
            depth: 1,
            identifier: true,
            value: '178 ms',
          },
        ]}
      />,
    );
    try {
      const rootRow = ruledAncestor(
        query(mount.container, 'timeline-interval-root'),
      );
      const childRow = ruledAncestor(
        query(mount.container, 'timeline-interval-child'),
      );
      expect(rootRow).not.toBeNull();
      expect(childRow).not.toBeNull();
      expect(childRow).not.toBe(rootRow);
      // The child's label and bar share its own row.
      expect(childRow!.textContent).toContain('select id');
      expect(childRow!.textContent).not.toContain('GET /invoices');
      const axis = query(mount.container, 'timeline-axis');
      expect(axis!.style.marginTop).not.toBe('');
      expect(axis!.style.marginTop).not.toBe('0px');
    } finally {
      mount.unmount();
    }
  });
});

describe('a tile rows timeline', () => {
  // Usage lab fidelity D11: a 6 s span read "7 min · 7 min · 6 s" because its end labelled the same as its start.
  it('says a span\'s end only when it reads differently from its start', () => {
    const minutes = (value: number) => `${Math.floor(value / 60)} min`;
    const mount = mountThroughReactNativeWeb(
      <IntervalTimeline
        theme={theme}
        label="Witnessed phases"
        size="tile"
        domain={{ start: 0, end: 900 }}
        testID="phases"
        formatValue={minutes}
        intervals={[
          { id: 'short', label: 'Turn 1', start: 420, end: 426, annotation: '6 s' },
          { id: 'long', label: 'Turn 2', start: 480, end: 900, annotation: '7 min' },
        ]}
      />,
    );
    try {
      const short = query(mount.container, 'phases-values-row-0')!.textContent!;
      expect(short.split('7 min')).toHaveLength(2);
      expect(short).toContain('6 s');
      const long = query(mount.container, 'phases-values-row-1')!.textContent!;
      expect(long).toContain('8 min');
      expect(long).toContain('15 min');
    } finally {
      mount.unmount();
    }
  });

  // Review 77B V10: "Turn 1 · 0 s · 1 min · 1 min" left the start, the end and the duration unnamed, so a first
  // phase read as one figure repeated. A span's row says where it ran as one range, then its annotation.
  it('says a span\'s start and end as one range', () => {
    const minutes = (value: number) => `${Math.floor(value / 60)} min`;
    const mount = mountThroughReactNativeWeb(
      <IntervalTimeline
        theme={theme}
        label="Witnessed phases"
        size="tile"
        domain={{ start: 0, end: 900 }}
        testID="phases"
        formatValue={minutes}
        intervals={[{ id: 'first', label: 'Turn 1', start: 0, end: 60, annotation: '1 min' }]}
      />,
    );
    try {
      expect(query(mount.container, 'phases-values-row-0')!.textContent!).toContain('0 min – 1 min');
    } finally {
      mount.unmount();
    }
  });
});
