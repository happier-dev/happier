import { act } from 'react';
import { describe, expect, it } from 'vitest';

import { createSurfaceContextFixture, SURFACE_CONTEXT_THEME_FIXTURE as theme } from '../../../../plugin-sdk/src/ui/surfaceContext.fixture.js';
import { HappierUiEnvironmentProvider, projectHappierUiEnvironment } from '../../environment/index.public.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { HappierPageSheet } from '../layout/PageSection.js';
import { resolveHappierUiPalette } from '../../environment/index.public.js';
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

describe('a timeline laid among a page section\'s rows', () => {
  // An exception's request at 390: a flat section reaches into the page's margin, so the timeline lost both its ends there.
  it.each(['sheet', 'flat', 'none'] as const)('stands its rows and exact values on the section\'s text edge once (%s)', (surface) => {
    const mount = mountThroughReactNativeWeb(
      <HappierPageSheet testID="sheet" surface={surface} rowInsetPx={13} colors={resolveHappierUiPalette(theme)}>
        <IntervalTimeline theme={theme} label="Request timeline" size="full" domain={{ start: 0, end: 3 }} testID="timeline"
          geometry={{ width: 340, height: 400 }} intervals={[{ id: 'root', label: 'GET /repeat', start: 0, end: 3, value: '3 ms' }]} />
      </HappierPageSheet>,
    );
    try {
      act(() => query(mount.container, 'timeline-values-toggle')!.click());
      const sheet = query(mount.container, 'sheet')!;
      const insetTo = (from: HTMLElement | null) => {
        let total = 0;
        for (let node = from; node !== null && node !== sheet; node = node.parentElement) total += Number.parseFloat(getComputedStyle(node).paddingLeft) || 0;
        return total;
      };
      const expected = surface === 'none' ? 0 : 13;
      expect(insetTo(query(mount.container, 'timeline-plot'))).toBe(expected);
      const value = [...query(mount.container, 'timeline-values')!.querySelectorAll<HTMLElement>('*')]
        .find((node) => node.childElementCount === 0 && node.textContent === 'GET /repeat')!;
      expect(insetTo(value)).toBe(expected);
    } finally {
      mount.unmount();
    }
  });
});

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

describe('a wide rows timeline\'s label column', () => {
  // C93-18: two "Turn 1" rows started their bars 250 px into the card, under charts that start at its edge.
  it('widens its value column with the text size, so a longer time stays whole', () => {
    const valueWidth = (textScale: number) => {
      const mount = mountThroughReactNativeWeb(<HappierUiEnvironmentProvider environment={projectHappierUiEnvironment(createSurfaceContextFixture({ textScale }))}>
        <IntervalTimeline theme={theme} label="Phases" size="full" testID="timeline" domain={{ start: 0, end: 100 }}
          intervals={[{ id: 'row', label: 'Turn 1', start: 0, end: 20, value: '12 min 30 s' }]} />
      </HappierUiEnvironmentProvider>);
      try {
        const value = [...mount.container.querySelectorAll<HTMLElement>('*')].find(element => element.childElementCount === 0 && element.textContent === '12 min 30 s')!;
        return parseFloat(getComputedStyle(value).width);
      } finally { mount.unmount(); }
    };
    expect(valueWidth(1.5)).toBe(valueWidth(1) * 1.5);
  });

  it('is as wide as its longest label, up to the waterfall column a long label fills', () => {
    const axisInset = (labels: readonly string[]) => {
      const mount = mountThroughReactNativeWeb(<IntervalTimeline theme={theme} label="Phases" size="full" testID="timeline"
        domain={{ start: 0, end: 100 }} intervals={labels.map((label, index) => ({ id: `row-${index}`, label, start: index * 10, end: index * 10 + 20 }))} />);
      try { return parseFloat(query(mount.container, 'timeline-axis')!.style.marginLeft); } finally { mount.unmount(); }
    };
    const short = axisInset(['Turn 1', 'Turn 2']);
    const long = axisInset(['Turn 1', 'select id, total from invoices where account_id = $1 and created_at > now() - interval']);
    expect(short).toBeGreaterThan(0);
    expect(short).toBeLessThan(long / 2);
    // The cap is the waterfall's column: the longest label never takes the plot's room.
    expect(long).toBe(axisInset(['a label long enough to pass the cap of the label column on its own, whatever follows it here']));
  });
});

describe('a lanes timeline naming each lane beside its marks', () => {
  // Plan 07 Today b: one bar per Session, its name beside the bar; the plot keeps the card's whole width.
  it('draws no label column and names a lane after its last mark, or before its first near the plot end', () => {
    const mount = mountThroughReactNativeWeb(<IntervalTimeline theme={theme} label="Today" size="full" testID="timeline" layout="lanes"
      laneLabelPlacement="beside" domain={{ start: 0, end: 100 }} geometry={{ width: 800, height: 400 }} intervals={[
        { id: 'late', label: 'Late run', lane: 'Write the notes', start: 70, end: 98 },
        { id: 'early', label: 'Early run', lane: 'Morning summary', start: 5, end: 20 },
      ]} />);
    try {
      expect(parseFloat(query(mount.container, 'timeline-axis')!.style.marginLeft)).toBe(0);
      const late = query(mount.container, 'timeline-lane-label-0')!;
      const early = query(mount.container, 'timeline-lane-label-1')!;
      expect(late.textContent).toBe('Write the notes');
      expect(late.style.right).toBe('30%');
      expect(early.textContent).toBe('Morning summary');
      expect(early.style.left).toBe('20%');
    } finally { mount.unmount(); }
  });

  // Plans, December 23: one plan's name printed on top of its reset's own word ("Comparable audit allowance").
  it.each([
    { where: 'after', at: 30 },
    { where: 'before', at: 95 },
  ] as const)('keeps the lane name clear of the word beside its last mark ($where)', ({ where, at }) => {
    const markLabel = 'Comparable audit allowance';
    const mount = mountThroughReactNativeWeb(<IntervalTimeline theme={theme} label="Resets" size="full" testID="timeline" layout="lanes"
      laneLabelPlacement="beside" domain={{ start: 0, end: 100 }} geometry={{ width: 800, height: 400 }} intervals={[
        { id: 'reset', kind: 'point', label: 'Reset', lane: 'Plans QA compatible', start: at, end: at, markLabel },
      ]} />);
    try {
      const word = query(mount.container, 'timeline-mark-label-reset')!;
      const name = query(mount.container, 'timeline-lane-label-0')!;
      // Both are anchored on the side they are drawn from; a caption character is at least 5 px wide.
      const anchor = (node: HTMLElement) => where === 'after'
        ? parseFloat(node.style.left) * 8 + parseFloat(node.style.marginLeft)
        : parseFloat(node.style.right) * 8 + parseFloat(node.style.marginRight);
      expect(anchor(name)).toBeGreaterThanOrEqual(anchor(word) + markLabel.length * 5);
    } finally { mount.unmount(); }
  });
});

describe('a lane of many moments', () => {
  // Home Resets at Full: a lane per service, its plans counted, and what falls past the week said at the lane's end.
  it('says how many share the lane and what lies past the domain, and keeps a lane that holds only later moments', () => {
    const shared = { kind: 'point' as const, laneGlyph: <i data-testid="mark" />, end: null };
    const mount = mountThroughReactNativeWeb(
      <IntervalTimeline theme={theme} label="Resets" layout="lanes" size="full" domain={{ start: 0, end: 7 }} testID="week"
        geometry={{ width: 900, height: 200 }} renderMarker={() => <b />}
        intervals={[
          { ...shared, id: 'a', label: 'A', lane: 'Claude', laneTitle: 'Claude', laneMeta: '2', laneAfter: 'Fri 9 →', start: 2 },
          { ...shared, id: 'b', label: 'B', lane: 'Claude', laneTitle: 'Claude', laneMeta: '2', laneAfter: 'Fri 9 →', start: 9 },
          { ...shared, id: 'c', label: 'C', lane: 'Cursor', laneTitle: 'Cursor', laneMeta: '1', laneAfter: 'Sat 8 →', start: 8 },
        ]} />,
    );
    try {
      expect(query(mount.container, 'week-lane-0')!.textContent).toBe('Claude2Fri 9 →');
      expect(query(mount.container, 'week-lane-1')!.textContent).toBe('Cursor1Sat 8 →');
      expect(mount.container.querySelectorAll('[data-testid="mark"]')).toHaveLength(2);
      expect(query(mount.container, 'week-interval-a')).not.toBeNull();
      expect(query(mount.container, 'week-interval-b')).toBeNull();
    } finally { mount.unmount(); }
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
