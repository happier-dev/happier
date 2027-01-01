import { describe, expect, it } from 'vitest';

import { layoutFittedWorkMapGraph, layoutWorkMapGraph } from './workMapGraphLayout.js';

const metrics = {
  cardWidth: 176,
  cardHeight: 44,
  columnGap: 44,
  rowGap: 6,
  groupGap: 36,
  groupWidth: 340,
  groupHeight: 68,
  groupHeaderHeight: 50,
};

const phases = [
  { nodeId: 'decide', parentNodeId: null, group: true },
  { nodeId: 'compare', parentNodeId: 'decide', column: 0 },
  { nodeId: 'choose', parentNodeId: 'decide', column: 1 },
  { nodeId: 'build', parentNodeId: null, group: true },
  { nodeId: 'implement', parentNodeId: 'build', column: 0 },
];

const insideDecide = { from: 'compare', to: 'choose' };
const betweenPhases = { from: 'choose', to: 'implement' };

describe('layoutWorkMapGraph', () => {
  it('gives a closed phase room for its foot line and an open one none', () => {
    const nodes = phases.map(node => node.nodeId === 'decide' ? { ...node, foot: true } : node);
    const card = (open: string[]) => layoutWorkMapGraph(nodes, [], new Set(open), { ...metrics, groupFootHeight: 36 })
      .cards.find(item => item.nodeId === 'decide')?.height;
    expect(card([])).toBe(104);
    expect(card(['decide'])).toBe(50);
  });

  it('centres phases in what is visible while an open phase scrolls sideways from the left edge', () => {
    const wide = [
      { nodeId: 'phase', parentNodeId: null, group: true },
      ...[0, 1, 2, 3].map(column => ({ nodeId: `task-${column}`, parentNodeId: 'phase', column })),
    ];
    const graph = layoutWorkMapGraph(wide, [], new Set(['phase']), { ...metrics, visibleWidth: 500 });
    expect(graph.width).toBeGreaterThan(500);
    expect(graph.cards.find(card => card.nodeId === 'phase')?.x).toBe(80);
    expect(graph.cards.find(card => card.nodeId === 'task-0')?.x).toBe(0);
  });

  it('lays the cards without lines in rows under the others, beside each other as far as is visible', () => {
    const nodes = [
      { nodeId: 'blocker', parentNodeId: null, column: 0 },
      { nodeId: 'waiting', parentNodeId: null, column: 1 },
      ...['a', 'b', 'c', 'd'].map(nodeId => ({ nodeId, parentNodeId: null, loose: true })),
    ];
    const graph = layoutWorkMapGraph(nodes, [{ from: 'blocker', to: 'waiting' }], new Set(), { ...metrics, looseGap: 46, looseColumnGap: 12, visibleWidth: 560 });
    const at = (id: string) => { const { x, y } = graph.cards.find(card => card.nodeId === id)!; return [x, y]; };
    expect(['a', 'b', 'c', 'd'].map(at)).toEqual([[0, 90], [188, 90], [376, 90], [0, 140]]);
    expect(graph.looseNotes).toEqual([{ x: 0, y: 44, count: 4 }]);
    // Alone they are the whole picture, with nothing over them.
    expect(layoutWorkMapGraph(nodes.slice(2), [], new Set(), metrics)).toMatchObject({ looseNotes: [], cards: [{ y: 0 }, {}, {}, {}] });
  });

  it('stacks each column from the top and follows the preceding column while keeping equal orders stable', () => {
    const graph = layoutWorkMapGraph([
      { nodeId: 'first', parentNodeId: null, column: 0 },
      { nodeId: 'second', parentNodeId: null, column: 0 },
      { nodeId: 'late', parentNodeId: null, column: 1 },
      { nodeId: 'early-a', parentNodeId: null, column: 1 },
      { nodeId: 'early-b', parentNodeId: null, column: 1 },
      { nodeId: 'end-late', parentNodeId: null, column: 2 },
      { nodeId: 'end-early', parentNodeId: null, column: 2 },
    ], [
      { from: 'second', to: 'late' },
      { from: 'first', to: 'early-a' },
      { from: 'first', to: 'early-b' },
      { from: 'late', to: 'end-late' },
      { from: 'early-b', to: 'end-early' },
    ], new Set(), metrics);

    expect(graph.cards.map(({ nodeId, x, y }) => [nodeId, x, y])).toEqual([
      ['first', 0, 0], ['second', 0, 50],
      ['early-a', 220, 0], ['early-b', 220, 50], ['late', 220, 100],
      ['end-early', 440, 0], ['end-late', 440, 50],
    ]);
    expect(graph).toMatchObject({ width: 616, height: 144 });
    expect(graph.lines.find(({ from, to }) => from === 'first' && to === 'early-a')).toMatchObject({
      middle: { x: 198, y: 22 },
    });
  });

  it('leads a line past the cards of a column it skips, so it never seems to belong to one of them', () => {
    const graph = layoutWorkMapGraph([
      { nodeId: 'checkout', parentNodeId: null, column: 0 },
      { nodeId: 'email', parentNodeId: null, column: 0 },
      { nodeId: 'page', parentNodeId: null, column: 0 },
      { nodeId: 'buyers', parentNodeId: null, column: 1 },
      { nodeId: 'shop', parentNodeId: null, column: 2 },
    ], [
      { from: 'email', to: 'buyers' }, { from: 'checkout', to: 'shop' },
      { from: 'page', to: 'shop' }, { from: 'buyers', to: 'shop' },
    ], new Set(), metrics);
    const buyers = graph.cards.find(({ nodeId }) => nodeId === 'buyers')!;
    const heightsOverBuyers = (from: string) => [...graph.lines.find(line => line.from === from && line.to === 'shop')!.path
      .matchAll(/(-?[\d.]+) (-?[\d.]+)H([\d.]+)/g)]
      .filter(([, x, , end]) => Number(x) <= buyers.x && Number(end) >= buyers.x + buyers.width).map(([, , y]) => Number(y));

    for (const from of ['checkout', 'page']) {
      const [y] = heightsOverBuyers(from);
      expect(y).toBeDefined();
      expect(y! < buyers.y || y! > buyers.y + buyers.height).toBe(true);
    }
    // Each line keeps a place of its own to be taken away at.
    const middles = graph.lines.map(({ middle }) => `${middle.x} ${middle.y}`);
    expect(new Set(middles).size).toBe(middles.length);
  });

  it('places closed phases on a vertical spine and projects only the cross-phase dependency to their headers', () => {
    const anotherCrossing = { from: 'compare', to: 'implement' };
    const graph = layoutWorkMapGraph(phases, [insideDecide, betweenPhases, anotherCrossing], new Set(), metrics);

    expect(graph.cards).toEqual([
      { nodeId: 'decide', x: 0, y: 0, width: 340, height: 68 },
      { nodeId: 'build', x: 0, y: 104, width: 340, height: 68 },
    ]);
    expect(graph.spinePath).not.toBe('');
    expect(graph.spineDots).toEqual([{ x: 170, y: 86 }]);
    expect(graph.lines).toMatchObject([
      { edge: betweenPhases, from: 'decide', to: 'build' },
      { edge: anotherCrossing, from: 'decide', to: 'build' },
    ]);
  });

  it('places open phases in the same sequence and restores each dependency endpoint as its phase opens', () => {
    const oneOpen = layoutWorkMapGraph(phases, [insideDecide, betweenPhases], new Set(['decide']), metrics);
    expect(oneOpen.cards).toEqual([
      { nodeId: 'decide', x: 28, y: 0, width: 340, height: 50 },
      { nodeId: 'compare', x: 0, y: 50, width: 176, height: 44 },
      { nodeId: 'choose', x: 220, y: 50, width: 176, height: 44 },
      { nodeId: 'build', x: 28, y: 130, width: 340, height: 68 },
    ]);
    expect(oneOpen.lines).toMatchObject([
      { edge: insideDecide, from: 'compare', to: 'choose' },
      { edge: betweenPhases, from: 'choose', to: 'build' },
    ]);

    const bothOpen = layoutWorkMapGraph(phases, [insideDecide, betweenPhases], new Set(['decide', 'build']), metrics);
    expect(bothOpen.cards.map(({ nodeId }) => nodeId)).toEqual(['decide', 'compare', 'choose', 'build', 'implement']);
    expect(bothOpen.lines).toMatchObject([
      { edge: insideDecide, from: 'compare', to: 'choose' },
      { edge: betweenPhases, from: 'choose', to: 'implement' },
    ]);
  });

  it('keeps ordinary descendants visible and projects a nested phase to its nearest visible group', () => {
    const nodes = [
      { nodeId: 'root-task', parentNodeId: null, column: 0 },
      { nodeId: 'sub-task', parentNodeId: 'root-task', column: 1 },
      { nodeId: 'outer', parentNodeId: null, group: true },
      { nodeId: 'inner', parentNodeId: 'outer', group: true },
      { nodeId: 'nested-task', parentNodeId: 'inner', column: 0 },
    ];
    const edge = { from: 'sub-task', to: 'nested-task' };
    const graph = layoutWorkMapGraph(nodes, [edge], new Set(['outer']), metrics);

    expect(graph.cards.map(({ nodeId }) => nodeId)).toEqual(['root-task', 'sub-task', 'outer', 'inner']);
    expect(graph.lines).toMatchObject([{ edge, from: 'sub-task', to: 'inner' }]);
    expect(graph.visibleIdByNodeId.get('nested-task')).toBe('inner');
  });
});

describe('layoutFittedWorkMapGraph', () => {
  const nodes = [['offer', 0], ['page', 1], ['pictures', 1], ['article', 1], ['email', 2], ['check', 3]]
    .map(([nodeId, column]) => ({ nodeId: String(nodeId), label: String(nodeId), column: Number(column) }));
  const edges = [['offer', 'page'], ['offer', 'pictures'], ['offer', 'article'], ['pictures', 'email'], ['page', 'check'], ['email', 'check'], ['article', 'check']]
    .map(([from, to]) => ({ from: from!, to: to! }));
  const cardOf = (graph: ReturnType<typeof layoutFittedWorkMapGraph>, id: string) => graph.cards.find(card => card.nodeId === id)!;

  it('shows every column across inside the given width, and a card level with the one it waits for', () => {
    const graph = layoutFittedWorkMapGraph(nodes, edges, 674);
    expect(Math.max(...graph.cards.map(({ x, width }) => x + width))).toBeLessThanOrEqual(674);
    expect(cardOf(graph, 'offer').x).toBeLessThan(cardOf(graph, 'page').x);
    expect(cardOf(graph, 'email').y).toBe(cardOf(graph, 'pictures').y);
    expect(graph.lines.every(({ arrow }) => arrow)).toBe(true);
  });

  it('stands the cards under each other where the columns would be too narrow, and joins what follows directly', () => {
    const graph = layoutFittedWorkMapGraph(nodes, edges, 326);
    expect(new Set(graph.cards.map(({ y }) => y)).size).toBe(nodes.length);
    expect(graph.cards.every(({ x, width }) => x >= 0 && x + width <= 326)).toBe(true);
    const [pictures, email] = [cardOf(graph, 'pictures'), cardOf(graph, 'email')];
    expect(graph.lines.find(({ from }) => from === 'pictures')!.path).toBe(`M163 ${pictures.y + pictures.height}V${email.y}`);
  });

  it('gives a long name the lines it needs, three across and two going down', () => {
    const long = [{ nodeId: 'a', label: 'Offer', column: 0 }, { nodeId: 'b', label: 'Email', column: 1 }, { nodeId: 'c', label: 'Page', column: 2 },
      { nodeId: 'd', label: 'Check that everything says the same', column: 3 }];
    const across = layoutFittedWorkMapGraph(long, [], 674);
    expect(cardOf(across, 'd').labelLines).toBe(3);
    expect(cardOf(across, 'd').height).toBeGreaterThan(cardOf(across, 'a').height);
    const down = layoutFittedWorkMapGraph(long, [], 326);
    expect(cardOf(down, 'd').labelLines).toBe(2);
    expect(down.height).toBe(cardOf(down, 'd').y + cardOf(down, 'd').height);
  });

  it.each([674, 326])('opens what a card holds under its name, moves only the cards below it and keeps the lines at the names (%s wide)', width => {
    const closed = layoutFittedWorkMapGraph(nodes.map(node => node.nodeId === 'pictures' ? { ...node, insideHeight: 0 } : node), edges, width);
    const open = layoutFittedWorkMapGraph(nodes.map(node => node.nodeId === 'pictures' ? { ...node, insideHeight: 116 } : node), edges, width);
    const moved = (id: string) => cardOf(open, id).y - cardOf(closed, id).y;
    expect(cardOf(open, 'pictures').height).toBe(cardOf(closed, 'pictures').height + 116);
    expect(['offer', 'page', 'pictures'].map(moved)).toEqual([0, 0, 0]);
    expect(moved(width === 674 ? 'article' : 'check')).toBe(116);
    expect(open.height).toBe(Math.max(...open.cards.map(({ y, height }) => y + height)));
    expect(Math.max(...open.cards.map(card => card.x + card.width))).toBeLessThanOrEqual(width);
    if (width === 674) {
      expect(cardOf(open, 'pictures').width).toBeGreaterThan(cardOf(open, 'offer').width);
      expect(cardOf(open, 'offer').width).toBeGreaterThanOrEqual(128);
    }
    const end = (graph: typeof open) => Number(/(\S+)(?:H\S+)?$/.exec(graph.lines.find(({ to }) => to === 'pictures')!.path.replace(/H\S+$/, '').split('V').at(-1)!)![1]);
    expect(end(open)).toBe(end(closed));
  });

  it('leads a line that skips a column past the card between, not behind it', () => {
    const graph = layoutFittedWorkMapGraph(['a', 'b', 'c'].map((nodeId, column) => ({ nodeId, label: nodeId, column })),
      [{ from: 'a', to: 'b' }, { from: 'a', to: 'c' }, { from: 'b', to: 'c' }], 674);
    const { y, height } = cardOf(graph, 'b');
    const path = graph.lines.find(({ from, to }) => from === 'a' && to === 'c')!.path;
    const across = Number(/ (\S+)H/.exec(path)![1]);
    expect(across < y || across > y + height).toBe(true);
  });
});
