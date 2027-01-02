import { expect, it } from 'vitest';
import {
  layoutPiecePicture,
  layoutPiecePictureMini,
  layoutPiecePictureOpen,
  layoutPiecePictureRows,
  type PiecePictureLayout,
  type PiecePictureMark, layoutPiecePictureEach, layoutPiecePictureTimes, readNamedPiecePictureTimes } from './piecePictureLayout.js';

function expectPlaced(layout: PiecePictureLayout, marks: readonly PiecePictureMark[]) {
  expect(layout.boxes.map(box => box.key).sort()).toEqual(marks.map(mark => mark.key).sort());
  for (const box of layout.boxes) {
    expect(box.size).toBeGreaterThan(0);
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.x + box.size).toBeLessThanOrEqual(layout.width + 0.000001);
  }
}

it.each([140, 250])('places every one of %i pieces once in wide, narrow and opened views', size => {
  const marks: PiecePictureMark[] = Array.from({ length: size }, (_, index) => ({
    key: String(index), state: 'can_start', step: Math.floor(index / 2),
  }));
  const groups = Array.from({ length: 5 }, (_, index) => ({
    key: String(index),
    marks: marks.filter((_, position) => position % 5 === index),
  }));
  expectPlaced(layoutPiecePicture(groups, 920), marks);
  const opened = layoutPiecePicture(groups, 920, '2');
  expectPlaced(opened, marks);
  // This width has room for the original mark size and its 1.5px outline.
  expect(Math.min(...opened.boxes.map(box => box.size))).toBeGreaterThanOrEqual(2);
  expectPlaced(layoutPiecePictureRows(groups, 360), marks);
  expectPlaced(layoutPiecePictureOpen(groups[2]!, 360), groups[2]!.marks);
});

it('orders steps from left to right, keeps the empty phase between its neighbours, and gives finished work the ground', () => {
  const groups = [
    { key: 'first', marks: [
      { key: 'later', state: 'waiting', step: 3 },
      { key: 'waiting', state: 'waiting', step: 1 },
      { key: 'done', state: 'done', step: 1 },
    ] },
    { key: 'empty', marks: [] },
    { key: 'last', marks: [{ key: 'other', state: 'can_start', step: 0 }] },
  ] satisfies Array<{ key: string; marks: PiecePictureMark[] }>;
  const layout = layoutPiecePicture(groups, 450);
  const [first, empty, last] = layout.spans;
  expect(first!.x + first!.width).toBeLessThan(empty!.x);
  expect(empty!.width).toBeGreaterThan(0);
  expect(empty!.x + empty!.width).toBeLessThan(last!.x);
  const [done, waiting, later] = ['done', 'waiting', 'later'].map(key => layout.boxes.find(box => box.key === key)!);
  expect(done!.x).toBe(waiting!.x);
  expect(done!.x).toBeLessThan(later!.x);
  expect(done!.y + done!.size).toBeCloseTo(layout.height);
  expect(waiting!.y).toBeLessThan(done!.y);

  const opened = layoutPiecePicture(groups, 450, 'first');
  expect(opened.boxes.find(box => box.key === 'done')!.size).toBeGreaterThan(done!.size);
  expectPlaced(opened, groups.flatMap(group => group.marks));
});

it('gives a short phase the room of its name out of the large ones, with marks of one size', () => {
  const steps = [4, 8, 7, 7, 9, 0];
  const groups = steps.map((count, group) => ({ key: String(group),
    marks: Array.from({ length: count }, (_, step) => ({ key: `${group}-${step}`, state: 'waiting' as const, step })) }));
  const layout = layoutPiecePicture(groups, 611);
  for (const span of layout.spans) expect(span.width).toBeGreaterThanOrEqual(72);
  expect(new Set(layout.boxes.map(box => box.size.toFixed(3))).size).toBe(1);
  expectPlaced(layout, groups.flatMap(group => group.marks));
  const last = layout.spans[layout.spans.length - 1]!;
  expect(last.x + last.width).toBeLessThanOrEqual(611.001);
});

it('keeps a long phase name clear of the next one where the page is narrow', () => {
  const sizes = { Understand: 14, Build: 48, Move: 27, Try: 30, Switch: 21, 'Clean up': 0 };
  const groups = Object.entries(sizes).map(([title, size]) => ({ key: title, title, marks: Array.from({ length: size }, (_, index) => ({
    key: `${title}-${index}`, state: 'waiting', step: Math.floor(index / 6),
  })) satisfies PiecePictureMark[] }));
  const layout = layoutPiecePicture(groups, 600);
  const [understand, build] = layout.spans;
  // The word itself is 82 px wide.
  expect(build!.x - understand!.x).toBeGreaterThanOrEqual(82 + 16);
  const last = layout.spans.at(-1)!;
  expect(last.x + last.width).toBeLessThanOrEqual(600.000001);
  expectPlaced(layout, groups.flatMap(group => group.marks));
});

it('gives a small job’s free width to the phase names that need it', () => {
  const sizes = { 'Look at what we have': 4, 'Build the shop': 14, 'Move the orders': 4, 'Open it': 4 };
  const groups = Object.entries(sizes).map(([title, size]) => ({ key: title, title, marks: Array.from({ length: size }, (_, index) => ({
    key: `${title}-${index}`, state: 'waiting', step: 0,
  })) satisfies PiecePictureMark[] }));
  const { spans } = layoutPiecePicture(groups, 1072);
  // The first name is 143 px wide.
  expect(spans[0]!.width).toBeGreaterThanOrEqual(143);
  // A page without room to spare still ends where it ends.
  const last = layoutPiecePicture(groups, 460).spans.at(-1)!;
  expect(last.x + last.width).toBeLessThanOrEqual(460.001);
});

it('stands independent pieces of each part four high while the width allows it, and higher where it runs out', () => {
  const groups = Array.from({ length: 7 }, (_, group) => ({ key: String(group),
    marks: Array.from({ length: 10 }, (_, index) => ({ key: `${group}-${index}`, state: 'waiting' as const, step: 0 })) }));
  const linesOf = (width: number) => new Set(layoutPiecePicture(groups, width).boxes.map(box => box.y.toFixed(2))).size;
  expect(linesOf(1000)).toBe(4);
  expect(linesOf(500)).toBeGreaterThan(4);
});

it('reads a large step in one order on a phone: finished first, what waits last', () => {
  const states = ['done', 'working', 'waiting'] as const;
  const marks: PiecePictureMark[] = Array.from({ length: 60 }, (_, index) => ({ key: String(index), state: states[index % 3]!, step: 0 }));
  const inOrder = [...states.flatMap(state => Array.from({ length: 20 }, () => state))];
  const group = { key: 'items', marks };
  const read = (boxes: PiecePictureLayout['boxes'], upwards = false) => [...boxes]
    .sort((a, b) => a.x - b.x || (upwards ? b.y - a.y : a.y - b.y)).map(box => box.mark.state);
  expect(read(layoutPiecePictureOpen(group, 360).boxes, true)).toEqual(inOrder);
  expect(read(layoutPiecePictureRows([group], 360).boxes)).toEqual(inOrder);
});

it('lays the items of one step along the width and stacks only what does not fit there', () => {
  const items = (count: number) => [{ key: 'items', marks: Array.from({ length: count }, (_, index) => ({ key: String(index), state: 'done' as const, step: 0 })) }];
  const lines = (count: number) => new Set(layoutPiecePicture(items(count), 810).boxes.map(box => box.y)).size;
  expect(lines(12)).toBe(1);
  expect(lines(240)).toBe(8);
  expect(Math.min(...layoutPiecePicture(items(240), 810).boxes.map(box => box.size))).toBe(24);
});

it('keeps the miniature dimensions and mark size stable when the same pieces change state', () => {
  const marks: PiecePictureMark[] = [
    { key: 'a', state: 'waiting', step: 0 },
    { key: 'b', state: 'can_start', step: 0 },
    { key: 'c', state: 'working', step: 1 },
  ];
  const before = layoutPiecePictureMini(marks);
  const after = layoutPiecePictureMini(marks.map(mark => ({ ...mark, state: 'done' })));
  expect(after.width).toBe(before.width);
  expect(after.height).toBe(before.height);
  expect(after.boxes.map(box => box.size)).toEqual(before.boxes.map(box => box.size));
});

it('gives a short phase the room of its name out of the large ones, with marks of one size', () => {
  const steps = [4, 8, 7, 7, 9, 0];
  const groups = steps.map((count, group) => ({ key: String(group),
    marks: Array.from({ length: count }, (_, step) => ({ key: `${group}-${step}`, state: 'waiting' as const, step })) }));
  const layout = layoutPiecePicture(groups, 611);
  for (const span of layout.spans) expect(span.width).toBeGreaterThanOrEqual(72);
  expect(new Set(layout.boxes.map(box => box.size.toFixed(3))).size).toBe(1);
  expectPlaced(layout, groups.flatMap(group => group.marks));
  const last = layout.spans[layout.spans.length - 1]!;
  expect(last.x + last.width).toBeLessThanOrEqual(611.001);
});

it('stands in the height of its row, however many pieces its longest column has', () => {
  const column = (count: number) => Array.from({ length: count }, (_, at) => ({ key: String(at), state: 'waiting' as const, step: 0 }));
  for (const count of [1, 9]) {
    const { height, boxes } = layoutPiecePictureMini(column(count), 26);
    expect(height).toBe(26);
    expect(Math.min(...boxes.map(box => box.y))).toBeGreaterThanOrEqual(0);
    expect(Math.max(...boxes.map(box => box.y + box.size))).toBeCloseTo(26);
  }
});

it('keeps marks that stand for themselves in the order given, and makes them smaller only where they fill more than two lines', () => {
  const marks = (count: number) => Array.from({ length: count }, (_, index) => ({ key: String(index), state: index % 2 ? 'done' as const : 'needs_you' as const, step: 0 }));
  const few = layoutPiecePictureEach({ key: 'folder', marks: marks(12) }, 640, false);
  expect(few.boxes.map(({ key }) => key)).toEqual(marks(12).map(({ key }) => key));
  const many = layoutPiecePictureEach({ key: 'folder', marks: marks(60) }, 640, false);
  expect(many.boxes[0]!.size).toBeLessThan(few.boxes[0]!.size);
  for (const { boxes } of [few, many]) expect(Math.max(...boxes.map(({ x, size }) => x + size))).toBeLessThanOrEqual(640);
});

it.each([[[1, 3, 2, 4, 2], 724, false], [Array.from({ length: 24 }, (_, hour) => hour * 3), 340, true], [[900, 1, 400], 340, true]] as const)('shows all that came in by the hour within its room: %j', (counts, width, narrow) => {
  const groups = counts.map((count, hour) => ({ key: String(hour), marks: Array.from({ length: count }, (_, index): PiecePictureMark => ({ key: `${hour}:${index}`, state: index % 2 ? 'done' : 'working', step: 0 })) }));
  const layout = layoutPiecePictureTimes(groups, width, 'hours', narrow);
  expectPlaced(layout, groups.flatMap(({ marks }) => marks));
  expect(layout.width).toBeLessThanOrEqual(width + 0.000001);
  const ground = (hour: number) => Math.max(...layout.boxes.filter(({ key }) => key.startsWith(`${hour}:`)).map(({ y, size }) => y + size));
  for (const [hour, count] of counts.entries()) if (count > 0) expect(ground(hour)).toBeCloseTo(layout.height);
  const named = readNamedPiecePictureTimes(layout.spans);
  for (const [index, span] of named.entries()) if (index > 0) {
    const before = named[index - 1]!;
    expect(span.x + span.width / 2 - before.x - before.width / 2).toBeGreaterThanOrEqual(36);
  }
});

it('keeps every mark at its place while its state moves on', () => {
  const picture = (state: PiecePictureMark['state']) => layoutPiecePictureTimes([{ key: '11', marks: [{ key: 'a', state, step: 0 }, { key: 'b', state: 'working', step: 0 }] }], 400, 'hours', false).boxes.map(({ key, x, y }) => ({ key, x, y }));
  expect(picture('done')).toEqual(picture('needs_you'));
});
