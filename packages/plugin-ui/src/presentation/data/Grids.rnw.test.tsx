import { act, createElement, type ComponentProps, type ComponentType } from 'react';
import { describe, expect, it } from 'vitest';

import { Heatmap } from '@happier-dev/plugin-ui/components';
import * as Presentation from '@happier-dev/plugin-ui/presentation';
import { Heatmap as HeatmapWithDatumProjection, resolveFirstFullyVisibleColumn, resolveGridEndAnchor, resolveVisibleAxisLabels, type HappierGridCell } from './Heatmap.js';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { createSurfaceContext } from '../../surfaceFixture.testSupport.js';

const cells = [
  { id: 'red-zero', row: 'red', column: 'one', label: 'Red sample, first trial', value: 0 },
  { id: 'red-unknown', row: 'red', column: 'two', label: 'Red sample, second trial', value: null },
  { id: 'blue-result', row: 'blue', column: 'one', label: 'Blue sample, first trial', value: 37, valueLabel: '37 milligrams' },
];
const props = {
  theme: createSurfaceContext().theme,
  label: 'Lab results',
  rows: [{ id: 'red', label: 'Red' }, { id: 'blue', label: 'Blue' }],
  columns: [{ id: 'one', label: 'First' }, { id: 'two', label: 'Second' }],
  cells,
  unknownLabel: 'Unknown',
  testID: 'samples',
};

describe('neutral public grids', () => {
  it('contains an author calendar in its own horizontal viewport with custom focusable cells', () => {
    const columns = Array.from({ length: 53 }, (_, index) => ({ id: String(index), label: '' }));
    const mount = mountThroughReactNativeWeb(createElement('div', { style: { width: 320 } },
      createElement(Heatmap, { ...props, rows: [{ id: 'red', label: '' }], columns,
        cells: columns.map(({ id }) => ({ id, row: 'red', column: id, label: id, value: Number(id) })),
        renderCell: (_cell, _visual, _select, renderControl) => renderControl() })));
    try {
      const first = mount.container.querySelector<HTMLElement>('[data-testid="samples-cell-0"]')!;
      const last = mount.container.querySelector<HTMLElement>('[data-testid="samples-cell-52"]')!;
      const scrollAncestor = (cell: HTMLElement) => {
        for (let node = cell.parentElement; node; node = node.parentElement) {
          if (window.getComputedStyle(node).overflowX === 'auto' || window.getComputedStyle(node).overflowX === 'scroll') return node;
        }
        return null;
      };
      expect(scrollAncestor(first)).not.toBeNull();
      expect(scrollAncestor(last)).toBe(scrollAncestor(first));
      act(() => first.focus());
      act(() => first.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })));
      expect(document.activeElement).toBe(last);
      act(() => last.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })));
      expect(document.activeElement).toBe(first);
    } finally { mount.unmount(); }
  });
  for (const name of ['Heatmap', 'DotGrid'] as const) {
    it(`${name} uses one plot target while retaining every exact value and the selected cell across size changes`, async () => {
      const candidate: unknown = Reflect.get(Presentation, name);
      expect(typeof candidate).toBe('function');
      if (typeof candidate !== 'function') throw new Error(`Missing public ${name} renderer`);
      const Grid = candidate as ComponentType<ComponentProps<typeof Presentation.Heatmap>>;
      const mount = mountThroughReactNativeWeb(createElement(Grid, props));
      try {
        const query = (id: string) => mount.container.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
        const plot = query('samples.plot');
        const target = () => plot.querySelector<HTMLElement>('[role="button"]')!;
        expect(plot.querySelectorAll('[role="button"]')).toHaveLength(1);
        expect(target().getAttribute('aria-label')).toContain('0');
        act(() => target().focus());
        const press = (key: string) => act(() => target().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
        press('ArrowRight');
        expect(target().getAttribute('aria-label')).toContain('Unknown');
        await mount.render(createElement(Grid, { ...props, unknownLabel: undefined }));
        expect(target().getAttribute('aria-label')).toContain('—');
        await mount.render(createElement(Grid, props));
        const [x, y] = name === 'Heatmap' ? [1, 15] : [0.5, 1.5];
        act(() => target().dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: x, clientY: y, detail: 1 })));
        expect(query('samples-readout').textContent).toContain('37 milligrams');
        const selected = query('samples-cell-blue-result');
        await mount.render(createElement(Grid, { ...props, size: 'tile', cells: [...cells].reverse() }));
        expect(query('samples-readout').textContent).toContain('37 milligrams');
        expect(query('samples-cell-blue-result')).toBe(selected);
        expect(mount.container.querySelectorAll('[data-testid="samples.plot"]')).toHaveLength(1);
        press('ArrowUp');
        expect(query('samples-readout').textContent).toContain('0');
        await mount.render(createElement(Grid, { ...props, cells: cells.map(cell => cell.id === 'red-zero' ? { ...cell, value: 0.00000000123, valueLabel: 'Trace' } : cell.id === 'red-unknown' ? { ...cell, value: Number.NaN } : cell) }));
        expect(query('samples-readout').textContent).toContain('Trace');
        expect(target().getAttribute('aria-label')).toContain('0.00000000123');
        press('ArrowRight');
        expect(target().getAttribute('aria-label')).toContain('Unknown');
        await mount.render(createElement(Grid, { ...props, order: 'rows' }));
        expect(mount.container.querySelectorAll('[data-testid="samples.plot"] [role="button"]')).toHaveLength(1);
      } finally { mount.unmount(); }
    });
  }

  it('moves one dense heatmap target in two dimensions without recomputing its stable datum projection', () => {
    let projections = 0;
    const datumOfCell = (cell: HappierGridCell) => {
      projections += 1;
      return { label: cell.label, value: cell.valueLabel ?? (cell.value === null ? 'Unknown' : String(cell.value)) };
    };
    const mount = mountThroughReactNativeWeb(createElement(HeatmapWithDatumProjection, { ...props, datumOfCell }));
    try {
      const target = mount.container.querySelector<HTMLElement>('[data-testid="samples.plot"] [role="button"]')!;
      const press = (key: string) => act(() => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })));
      act(() => target.focus());
      const beforeArrow = projections;
      press('ArrowRight');
      expect(target.getAttribute('aria-label')).toContain('Unknown');
      press('ArrowLeft');
      press('ArrowDown');
      expect(target.getAttribute('aria-label')).toContain('37 milligrams');
      expect(document.activeElement).toBe(target);
      expect(projections).toBe(beforeArrow + 3);
    } finally { mount.unmount(); }
  });

  it('DotGrid sets each hour label in its own column so a tick names the column it sits over', () => {
    const columns = Array.from({ length: 24 }, (_, hour) => ({ id: `h${hour}`, label: hour % 6 === 0 ? `${hour}h` : '' }));
    const mount = mountThroughReactNativeWeb(createElement(Presentation.DotGrid, { ...props, rows: [{ id: 'mon', label: 'Mon' }], columns,
      cells: columns.map((column, hour) => ({ id: column.id, row: 'mon', column: column.id, label: column.id, value: hour })) }));
    try {
      const axis = (hour: number) => mount.container.querySelector<HTMLElement>(`[data-testid="samples-axis-h${hour}"]`)!;
      expect(axis(6).textContent).toBe('6h');
      expect(axis(18).textContent).toBe('18h');
      expect(axis(8).textContent).toBe('');
      expect(axis(6).parentElement!.children).toHaveLength(24);
    } finally { mount.unmount(); }
  });

  it('a strip names its columns on one line each, centred on the column and free to overflow its slot', () => {
    const columns = Array.from({ length: 30 }, (_, day) => ({ id: `d${day}`, label: day % 7 === 0 ? String(day + 10) : '' }));
    const mount = mountThroughReactNativeWeb(createElement(Presentation.Heatmap, { ...props, layout: 'strip', rows: [{ id: 'days', label: '' }], columns,
      cells: columns.map((column, day) => ({ id: column.id, row: 'days', column: column.id, label: column.id, value: day })) }));
    try {
      const axis = (day: number) => mount.container.querySelector<HTMLElement>(`[data-testid="samples-axis-d${day}"]`)!;
      expect(axis(7).textContent).toBe('17');
      expect(axis(8).textContent).toBe('');
      expect(axis(7).parentElement!.children).toHaveLength(30);
      // A two-digit label in a 13 px column must not wrap one digit per line: the label is a nowrap run.
      const label = [...axis(7).querySelectorAll<HTMLElement>('div')].find((element) => element.children.length === 0 && element.textContent === '17')!;
      const style = getComputedStyle(label);
      expect(style.whiteSpace).toBe('nowrap');
      expect(style.textOverflow).toBe('ellipsis');
      expect(style.textAlign).toBe('center');
    } finally { mount.unmount(); }
  });
});

describe('check history bars', () => {
  const bars = (count: number) => Array.from({ length: count }, (_, index) => ({ id: `b${index}`, label: '' }));
  const barCells = (columns: readonly { id: string }[]) => columns.map((column, index) => ({ id: column.id, row: 'checks', column: column.id,
    label: column.id, value: index % 5 === 0 ? null : 1 }));

  it('inline bars keep their own width, so every row of 30 checks lines up whatever its column is', () => {
    const columns = bars(30);
    const mount = mountThroughReactNativeWeb(createElement('div', { style: { width: 600 } }, createElement(Presentation.Heatmap, { ...props,
      layout: 'bars', size: 'inline', decorative: true, rows: [{ id: 'checks', label: '' }], columns, cells: barCells(columns) })));
    try {
      const row = mount.container.querySelector<HTMLElement>('[data-testid="samples-bars"]')!;
      expect(row.children).toHaveLength(30);
      const style = getComputedStyle(row);
      expect(style.flexGrow).not.toBe('1');
      expect(getComputedStyle(row.children[1] as HTMLElement).width).toBe('3px');
      expect(style.columnGap || style.gap).toContain('2px');
    } finally { mount.unmount(); }
  });

  it('page bars share the width they are given and stay one row without an axis', () => {
    const columns = bars(60);
    const mount = mountThroughReactNativeWeb(createElement(Presentation.Heatmap, { ...props, layout: 'bars', size: 'full',
      rows: [{ id: 'checks', label: '' }], columns, cells: barCells(columns) }));
    try {
      const row = mount.container.querySelector<HTMLElement>('[data-testid="samples-bars"]')!;
      expect(row.children).toHaveLength(60);
      expect(getComputedStyle(row.children[1] as HTMLElement).flexGrow).toBe('1');
      expect(mount.container.querySelector('[data-testid="samples-axis-b0"]')).toBeNull();
      expect(mount.container.querySelectorAll('[data-testid="samples.plot"] [role="button"]')).toHaveLength(1);
    } finally { mount.unmount(); }
  });
});

describe('the month axis of a contribution grid', () => {
  const axis = (labels: readonly string[]) => labels.map((label, index) => ({ id: String(index), label }));
  const grid = (labels: readonly string[]) => ({ ...props, rows: [{ id: 'r', label: '' }], columns: axis(labels), cells: [], testID: 'calendar' });
  const months = (labels: readonly string[], size?: 'inline' | 'full') => {
    const mounted = mountThroughReactNativeWeb(createElement(Presentation.Heatmap, { ...grid(labels), ...(size ? { size } : {}) }));
    const text = mounted.container.textContent ?? '';
    mounted.unmount();
    return text;
  };
  it('fits a complete newest column and culls left-partial labels using the actual viewport', () => {
    const stride = 14;
    const contentWidth = 53 * stride;
    expect(resolveGridEndAnchor(contentWidth, 706, stride)).toEqual({ offset: 42, trailingPadding: 6 });
    expect(resolveGridEndAnchor(contentWidth, 700, stride)).toEqual({ offset: 42, trailingPadding: 0 });
    expect(resolveGridEndAnchor(contentWidth, 850, stride)).toEqual({ offset: 0, trailingPadding: 0 });
    expect(resolveFirstFullyVisibleColumn(43, stride)).toBe(4);
  });
  it('leaves out a month whose run of columns cannot hold its label, keeping the months beside it', () => {
    // Sep 28 – Nov 4: September and November own one column each, October four.
    expect(months(['Sep', 'Oct', '', '', '', 'Nov'])).toBe('Oct');
  });
  it('keeps a short run that still holds its label', () => {
    expect(months(['Sep', '', 'Oct', '', ''])).toBe('SepOct');
  });
  it('measures the run in the grid’s own cells: the same two columns are too narrow for a long label', () => {
    expect(months(['janv.', '', 'févr.', '', '', ''])).toBe('févr.');
    expect(months(['Sep', '', 'Oct', '', ''], 'inline')).toBe('Oct');
  });
});

describe('resolveVisibleAxisLabels', () => {
  const labels = (count: number, every: number) => Array.from({ length: count }, (_, index) => (index % every === 0 ? String(index + 10) : ''));
  it('keeps every label that fits beside its neighbour', () => {
    expect([...resolveVisibleAxisLabels({ labels: labels(30, 7), stride: 13, characterWidth: 6.6 })]).toEqual([0, 7, 14, 21, 28]);
  });
  it('thins to every n-th labelled column once slots are narrower than the labels', () => {
    // Labels every column, 8 px apart, ~14 px wide each: only every third label can be read.
    expect([...resolveVisibleAxisLabels({ labels: labels(12, 1), stride: 8, characterWidth: 6.6 })]).toEqual([0, 3, 6, 9]);
    // Ten night hours on a phone: "11 PM" needs two columns and "1 AM" one; a mixed axis reads every second hour.
    const night = ['10 PM', '11 PM', '12 AM', '1 AM', '2 AM', '3 AM', '4 AM', '5 AM', '6 AM', '7 AM'];
    expect([...resolveVisibleAxisLabels({ labels: night, stride: 33, characterWidth: 6.05 })]).toEqual([0, 2, 4, 6, 8]);
  });
  it('keeps everything while the width is unknown', () => {
    expect(resolveVisibleAxisLabels({ labels: labels(12, 1), stride: 0, characterWidth: 6.6 }).size).toBe(12);
  });
});
