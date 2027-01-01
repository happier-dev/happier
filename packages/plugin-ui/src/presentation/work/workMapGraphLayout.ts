export type HappierWorkMapGraphEdge = Readonly<{ from: string; to: string }>;

type GraphNode = Readonly<{
  nodeId: string;
  parentNodeId: string | null;
  column?: number;
  loose?: boolean;
  group?: boolean;
  foot?: boolean;
}>;

type GraphMetrics = Readonly<{
  cardWidth: number;
  cardHeight: number;
  columnGap: number;
  rowGap: number;
  groupGap: number;
  groupWidth: number;
  groupHeight: number;
  /** What a closed group's foot adds beneath it. */
  groupFootHeight?: number;
  groupHeaderHeight: number;
  /** Between an open group's header and what it holds. */
  groupBodyGap?: number;
  /** Between the cards with lines and the loose ones under them, with room for a note over those. */
  looseGap?: number;
  looseColumnGap?: number;
  /** What the person sees at once: groups are centred in it, not in a canvas that scrolls away sideways. */
  visibleWidth?: number;
}>;

type GraphPoint = Readonly<{ x: number; y: number }>;
export type WorkMapGraphCard = GraphPoint & Readonly<{ nodeId: string; width: number; height: number; labelLines?: number; insideHeight?: number }>;

export type WorkMapGraphLine = Readonly<{
  edge: HappierWorkMapGraphEdge;
  path: string;
  /** Its head, where the drawing gives lines one. */
  arrow?: string;
  middle: GraphPoint;
  from: string;
  to: string;
}>;

/** Where the lines to one later card go through a column between the cards, so none runs behind a card it has nothing to do with. */
type LinePass = Readonly<{ to: string; x: number; y: number; width: number }>;

/** Where the note over some loose cards stands, and how many they are. */
type LooseNote = GraphPoint & Readonly<{ count: number }>;

type WorkMapGraphLayout = Readonly<{
  cards: readonly WorkMapGraphCard[];
  looseNotes: readonly LooseNote[];
  lines: readonly WorkMapGraphLine[];
  visibleIdByNodeId: ReadonlyMap<string, string>;
  spinePath: string;
  /** The middle of each stretch of the spine. */
  spineDots: readonly GraphPoint[];
  width: number;
  height: number;
}>;

/** Use the Work Map's placed hierarchy to decide which cards and edge endpoints a fold leaves visible. */
export function projectWorkMapGraph(nodes: readonly GraphNode[], openGroupIds: ReadonlySet<string>) {
  const nodesById = new Map(nodes.map((node) => [node.nodeId, node]));
  const sectionById = new Map<string, string | null>();
  const visibleIdByNodeId = new Map<string, string>();

  function project(node: GraphNode): string {
    const existing = visibleIdByNodeId.get(node.nodeId);
    if (existing !== undefined) return existing;

    const parent = node.parentNodeId === null ? undefined : nodesById.get(node.parentNodeId);
    let visibleId = node.nodeId;
    let section: string | null = null;
    if (parent) {
      const visibleParent = project(parent);
      section = parent.group ? parent.nodeId : sectionById.get(parent.nodeId) ?? null;
      if (visibleParent !== parent.nodeId || (parent.group && !openGroupIds.has(parent.nodeId))) {
        visibleId = visibleParent;
      }
    }
    visibleIdByNodeId.set(node.nodeId, visibleId);
    sectionById.set(node.nodeId, section);
    return visibleId;
  }

  const visibleNodeIds = new Set<string>();
  for (const node of nodes) {
    if (project(node) === node.nodeId) visibleNodeIds.add(node.nodeId);
  }
  return { visibleNodeIds, visibleIdByNodeId, sectionById };
}

function layoutColumns(
  members: readonly GraphNode[],
  predecessors: ReadonlyMap<string, readonly string[]>,
  metrics: GraphMetrics,
) {
  const nodes = members.filter(({ loose }) => !loose);
  const loose = members.filter((node) => node.loose);
  const columns = new Map<number, GraphNode[]>();
  const columnById = new Map<string, number>();
  for (const node of nodes) {
    const column = node.column ?? 0;
    columnById.set(node.nodeId, column);
    const cards = columns.get(column) ?? [];
    cards.push(node);
    columns.set(column, cards);
  }

  // Lines to the same card share one way through each column they skip.
  const skipping = new Map<number, Map<string, Set<string>>>();
  for (const [column, members] of columns) {
    for (const { nodeId } of members) {
      for (const predecessor of predecessors.get(nodeId) ?? []) {
        const from = columnById.get(predecessor);
        if (from === undefined) continue;
        for (let between = from + 1; between < column; between++) {
          if (!columns.has(between)) continue;
          const passing = skipping.get(between) ?? new Map<string, Set<string>>();
          passing.set(nodeId, (passing.get(nodeId) ?? new Set()).add(predecessor));
          skipping.set(between, passing);
        }
      }
    }
  }

  const cards: WorkMapGraphCard[] = [];
  const passes: LinePass[] = [];
  const precedingRows = new Map<string, number>();
  let width = 0;
  let height = 0;
  for (const [column, members] of [...columns].sort(([a], [b]) => a - b)) {
    const rank = (before: Iterable<string>, index: number) => {
      let total = 0;
      let count = 0;
      for (const predecessor of before) {
        const row = precedingRows.get(predecessor);
        if (row === undefined) continue;
        total += row;
        count++;
      }
      return count ? total / count : index;
    };
    const ranked = [
      ...members.map(({ nodeId }, index) => ({ nodeId, passing: false, rank: rank(predecessors.get(nodeId) ?? [], index) })),
      ...[...skipping.get(column) ?? []].map(([nodeId, before], index) =>
        ({ nodeId, passing: true, rank: rank(before, members.length + index) })),
    ];
    // ES stable sort preserves declaration order when the barycentres tie.
    ranked.sort((a, b) => a.rank - b.rank);

    const x = column * (metrics.cardWidth + metrics.columnGap);
    let y = 0;
    ranked.forEach(({ nodeId, passing }, row) => {
      if (passing) {
        // Only the gap between two cards grows; a line needs no card's height.
        passes.push({ to: nodeId, x, y, width: metrics.cardWidth });
        height = Math.max(height, y);
        y += metrics.rowGap;
        return;
      }
      cards.push({ nodeId, x, y, width: metrics.cardWidth, height: metrics.cardHeight });
      precedingRows.set(nodeId, row);
      height = Math.max(height, y + metrics.cardHeight);
      y += metrics.cardHeight + metrics.rowGap;
    });
    width = x + metrics.cardWidth;
  }

  const gap = metrics.looseColumnGap ?? metrics.columnGap;
  const perRow = Math.max(1, Math.floor((Math.max(width, metrics.visibleWidth ?? 0) + gap) / (metrics.cardWidth + gap)));
  const looseNote = loose.length > 0 && height > 0 ? { x: 0, y: height, count: loose.length } : null;
  const top = looseNote === null ? 0 : height + (metrics.looseGap ?? metrics.rowGap);
  loose.forEach(({ nodeId }, index) => {
    const x = (index % perRow) * (metrics.cardWidth + gap);
    const y = top + Math.floor(index / perRow) * (metrics.cardHeight + metrics.rowGap);
    cards.push({ nodeId, x, y, width: metrics.cardWidth, height: metrics.cardHeight });
    width = Math.max(width, x + metrics.cardWidth);
    height = y + metrics.cardHeight;
  });
  return { cards, looseNote, passes, width, height };
}

export function workMapGraphCurve(start: GraphPoint, end: GraphPoint, horizontal = true): string {
  const middleX = (start.x + end.x) / 2;
  const middleY = (start.y + end.y) / 2;
  const controls = horizontal
    ? `${middleX} ${start.y} ${middleX} ${end.y}`
    : `${start.x} ${middleY} ${end.x} ${middleY}`;
  return `M${start.x} ${start.y}C${controls} ${end.x} ${end.y}`;
}

function lineBetween(from: WorkMapGraphCard, to: WorkMapGraphCard, horizontal: boolean, passes: readonly LinePass[]) {
  const forward = horizontal ? from.x < to.x : from.y <= to.y;
  const start = horizontal
    ? { x: from.x + (forward ? from.width : 0), y: from.y + from.height / 2 }
    : { x: from.x + from.width / 2, y: from.y + (forward ? from.height : 0) };
  const end = horizontal
    ? { x: to.x + (forward ? 0 : to.width), y: to.y + to.height / 2 }
    : { x: to.x + to.width / 2, y: to.y + (forward ? 0 : to.height) };
  if (horizontal && forward) {
    const between = passes.filter((pass) => pass.x > from.x && pass.x < to.x);
    if (between.length > 0) {
      let path = '';
      let last: GraphPoint = start;
      for (const pass of between) {
        path += `${workMapGraphCurve(last, pass)}H${pass.x + pass.width}`;
        last = { x: pass.x + pass.width, y: pass.y };
      }
      // Its own stretch, before it meets the other lines to the same card.
      const first = between[0]!;
      return { path: path + workMapGraphCurve(last, end), middle: { x: (start.x + first.x) / 2, y: (start.y + first.y) / 2 } };
    }
  }
  const middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  return { path: workMapGraphCurve(start, end, horizontal), middle };
}

type Section = Readonly<{
  cards: readonly WorkMapGraphCard[];
  looseNote: LooseNote | null;
  passes: readonly LinePass[];
  groups: readonly Readonly<{ nodeId: string; top: number; bottom: number; headerHeight: number; body: Section | null }>[];
  width: number;
  height: number;
}>;

export function layoutWorkMapGraph(
  nodes: readonly GraphNode[],
  edges: readonly HappierWorkMapGraphEdge[],
  openGroupIds: ReadonlySet<string>,
  metrics: GraphMetrics,
): WorkMapGraphLayout {
  const { visibleNodeIds, visibleIdByNodeId, sectionById } = projectWorkMapGraph(nodes, openGroupIds);
  const bySection = new Map<string | null, GraphNode[]>();
  const groups = new Set<string>();
  for (const node of nodes) {
    if (!visibleNodeIds.has(node.nodeId)) continue;
    const section = sectionById.get(node.nodeId) ?? null;
    const members = bySection.get(section) ?? [];
    members.push(node);
    bySection.set(section, members);
    if (node.group) groups.add(node.nodeId);
  }

  const predecessors = new Map<string, string[]>();
  for (const { from, to } of edges) {
    const members = predecessors.get(to) ?? [];
    members.push(from);
    predecessors.set(to, members);
  }

  const bodyGap = metrics.groupBodyGap ?? 0;
  function measureSection(groupId: string | null): Section {
    const nodes = bySection.get(groupId) ?? [];
    const columns = layoutColumns(nodes.filter((node) => !node.group), predecessors, metrics);
    let { width, height } = columns;
    const groups = nodes.filter((node) => node.group).map(({ nodeId, foot }) => {
      const body = openGroupIds.has(nodeId) ? measureSection(nodeId) : null;
      const top = height ? height + metrics.groupGap : 0;
      const headerHeight = body ? metrics.groupHeaderHeight : metrics.groupHeight + (foot ? metrics.groupFootHeight ?? 0 : 0);
      height = top + headerHeight + (body ? bodyGap + body.height : 0);
      width = Math.max(width, metrics.groupWidth, body?.width ?? 0);
      return { nodeId, top, bottom: height, headerHeight, body };
    });
    return { cards: columns.cards, looseNote: columns.looseNote, passes: columns.passes, groups, width, height };
  }

  const root = measureSection(null);
  const cards: WorkMapGraphCard[] = [];
  const looseNotes: LooseNote[] = [];
  const cardsById = new Map<string, WorkMapGraphCard>();
  const passesByTarget = new Map<string, LinePass[]>();
  const spine: string[] = [];
  const spineDots: GraphPoint[] = [];
  const align = (width: number, inner: number) =>
    Math.max(0, (Math.min(width, metrics.visibleWidth ?? width) - inner) / 2);

  function placeCard(card: WorkMapGraphCard) {
    cards.push(card);
    cardsById.set(card.nodeId, card);
  }

  function placeSection(section: Section, x: number, y: number) {
    for (const card of section.cards) placeCard({ ...card, x: x + card.x, y: y + card.y });
    if (section.looseNote) looseNotes.push({ ...section.looseNote, x: x + section.looseNote.x, y: y + section.looseNote.y });
    for (const pass of section.passes) {
      const placed = passesByTarget.get(pass.to) ?? [];
      placed.push({ ...pass, x: x + pass.x, y: y + pass.y });
      passesByTarget.set(pass.to, placed);
    }

    const groupX = x + align(section.width, metrics.groupWidth);
    const spineX = groupX + metrics.groupWidth / 2;
    let previousBottom: number | undefined;
    for (const { nodeId, top, bottom, headerHeight, body } of section.groups) {
      const headerY = y + top;
      if (previousBottom !== undefined) {
        spine.push(`M${spineX} ${previousBottom}V${headerY}`);
        spineDots.push({ x: spineX, y: (previousBottom + headerY) / 2 });
      }
      placeCard({ nodeId, x: groupX, y: headerY, width: metrics.groupWidth, height: headerHeight });
      if (body) placeSection(body, x + align(section.width, body.width), headerY + headerHeight + bodyGap);
      previousBottom = y + bottom;
    }
  }
  placeSection(root, 0, 0);

  const lines: WorkMapGraphLine[] = [];
  for (const edge of edges) {
    const from = visibleIdByNodeId.get(edge.from);
    const to = visibleIdByNodeId.get(edge.to);
    if (from === undefined || to === undefined || from === to) continue;
    const source = cardsById.get(from);
    const target = cardsById.get(to);
    if (!source || !target) continue;
    const horizontal = source.x !== target.x && !groups.has(from) && !groups.has(to) && sectionById.get(from) === sectionById.get(to);
    lines.push({ edge, from, to, ...lineBetween(source, target, horizontal, passesByTarget.get(to) ?? []) });
  }

  return { cards, looseNotes, lines, visibleIdByNodeId, spinePath: spine.join(''), spineDots, width: root.width, height: root.height };
}

/** Below this a card across can't show its words, so the cards stand under each other. */
const FIT_CARD_MIN = 128;
const FIT_GAP_ACROSS = 24;
const FIT_GAP_IN_COLUMN = 12;
const FIT_GAP_DOWN = 20;
/** A one-line name over one quiet line; each further line of the name adds its own height. */
const FIT_CARD_HEIGHT = 52;
const FIT_LABEL_LINE = 18;
/** The mark, the gaps and the edges beside a name, and what one letter of it takes. */
const FIT_CARD_FURNITURE = 52;
const FIT_LETTER = 7;
const FIT_WIDE_LETTER = 13;
/** What a card that opens says at its end, beside the name. */
const FIT_END = 34;
/** The share of the width an open card's column takes, beside two others and beside more. */
const FIT_OPEN_SHARE = 0.44;
const FIT_OPEN_SHARE_MANY = 0.36;
const FIT_ARROW = 6;
/** Beside the cards, going down: the first line's room, and what each further line adds. */
const FIT_SIDE = 28;
const FIT_LANE = 6;

type FitNode = Pick<GraphNode, 'nodeId' | 'column'> & Readonly<{ label: string; insideHeight?: number }>;

/**
 * A few cards without phases, drawn whole inside `width`: across while every column can be read, otherwise from top to
 * bottom with the lines beside the cards. Nothing scrolls sideways, and each line ends in an arrow.
 */
export function layoutFittedWorkMapGraph(nodes: readonly FitNode[], edges: readonly HappierWorkMapGraphEdge[], width: number): WorkMapGraphLayout {
  const ids = new Set(nodes.map(({ nodeId }) => nodeId));
  const joined = edges.filter(({ from, to }) => ids.has(from) && ids.has(to));
  const columns = Math.max(0, ...nodes.map(({ column = 0 }) => column)) + 1;
  const cardWidth = (width - FIT_GAP_ACROSS * (columns - 1)) / columns;
  const drawn = cardWidth >= FIT_CARD_MIN ? fitAcross(nodes, joined, columns, width) : fitDown(nodes, joined, width);
  return {
    ...drawn, width, looseNotes: [], spinePath: '', spineDots: [],
    visibleIdByNodeId: new Map(nodes.map(({ nodeId }) => [nodeId, nodeId])),
  };
}

const arrowRight = ({ x, y }: GraphPoint) => `M${x - FIT_ARROW} ${y - 4}L${x} ${y}L${x - FIT_ARROW} ${y + 4}Z`;
const arrowLeft = ({ x, y }: GraphPoint) => `M${x + FIT_ARROW} ${y - 4}L${x} ${y}L${x + FIT_ARROW} ${y + 4}Z`;
const arrowDown = ({ x, y }: GraphPoint) => `M${x - 4} ${y - FIT_ARROW}L${x} ${y}L${x + 4} ${y - FIT_ARROW}Z`;

function fittedLine(edge: HappierWorkMapGraphEdge, path: string, arrow: string, start: GraphPoint, end: GraphPoint): WorkMapGraphLine {
  return { edge, from: edge.from, to: edge.to, path, arrow, middle: { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 } };
}

/** The lines a name takes beside its mark, whole words on each, and the height of a card that holds them. */
function fitLabel({ label, insideHeight }: FitNode, cardWidth: number, most: number) {
  const room = cardWidth - FIT_CARD_FURNITURE - (insideHeight === undefined ? 0 : FIT_END);
  let labelLines = 1;
  let used = 0;
  for (const word of label.split(' ')) {
    const width = [...word].reduce((sum, letter) => sum + (letter > '\u2e80' ? FIT_WIDE_LETTER : FIT_LETTER), 0);
    if (used > 0 && used + FIT_LETTER + width > room) { labelLines++; used = 0; }
    used += (used > 0 ? FIT_LETTER : 0) + width;
    // A word wider than the card breaks inside itself.
    while (used > room) { labelLines++; used -= room; }
  }
  labelLines = Math.min(labelLines, most);
  return { labelLines, height: FIT_CARD_HEIGHT + (labelLines - 1) * FIT_LABEL_LINE };
}

function fitAcross(nodes: readonly FitNode[], edges: readonly HappierWorkMapGraphEdge[], columns: number, width: number) {
  const room = width - FIT_GAP_ACROSS * (columns - 1);
  const openNode = nodes.find(({ insideHeight }) => insideHeight);
  const openColumn = openNode && (openNode.column ?? 0);
  // An open card's column is wider, as far as the others can still show their words.
  const openWidth = openColumn === undefined ? 0 : Math.max(room / columns,
    Math.min(width * (columns > 3 ? FIT_OPEN_SHARE_MANY : FIT_OPEN_SHARE), room - (columns - 1) * FIT_CARD_MIN));
  const widthOf = (index: number) => openColumn === undefined ? room / columns : index === openColumn ? openWidth : (room - openWidth) / (columns - 1);
  let left = 0;
  // The cards of one column are equally tall: as tall as its longest name needs.
  const byColumn = Array.from({ length: columns }, (_, index) => {
    const members = nodes.filter(({ column = 0 }) => column === index);
    const cardWidth = widthOf(index);
    const x = left;
    left += cardWidth + FIT_GAP_ACROSS;
    const labelLines = Math.max(1, ...members.map((node) => fitLabel(node, cardWidth, 3).labelLines));
    const cardHeight = FIT_CARD_HEIGHT + (labelLines - 1) * FIT_LABEL_LINE;
    return { members, labelLines, cardWidth, x, cardHeight, pitch: cardHeight + FIT_GAP_IN_COLUMN };
  });
  const closedHeight = Math.max(0, ...byColumn.map(({ members, pitch }) => members.length * pitch - FIT_GAP_IN_COLUMN));
  const cards = new Map<string, WorkMapGraphCard>();
  // A line ends beside the name, also where the card holds more under it.
  const middleOf = (nodeId: string) => cards.get(nodeId)!.y + (cards.get(nodeId)!.height - (cards.get(nodeId)!.insideHeight ?? 0)) / 2;
  byColumn.forEach(({ members, labelLines, cardWidth, x, cardHeight, pitch }) => {
    const even = (closedHeight - (members.length * pitch - FIT_GAP_IN_COLUMN) + cardHeight) / 2;
    // A card stands level with what it waits for, as far as its neighbours leave room.
    const wanted = members.map(({ nodeId }, row) => {
      const before = edges.filter(({ from, to }) => to === nodeId && cards.has(from)).map(({ from }) => middleOf(from));
      const y = before.length === 0 ? even + row * pitch : before.reduce((sum, value) => sum + value, 0) / before.length;
      return { nodeId, y: Math.min(Math.max(y, cardHeight / 2), closedHeight - cardHeight / 2) };
    }).sort((a, b) => a.y - b.y);
    // Several cards after the same one spread evenly around it.
    const spread = wanted.length > 1 && wanted.every(({ y }) => y === wanted[0]!.y);
    let floor = cardHeight / 2;
    const placed = wanted.map(({ nodeId, y }, row) => {
      const at = Math.max(spread ? even + row * pitch : y, floor);
      floor = at + pitch;
      return { nodeId, y: at };
    });
    let ceiling = closedHeight - cardHeight / 2;
    for (const { nodeId, y } of placed.reverse()) {
      const at = Math.min(y, ceiling);
      cards.set(nodeId, { nodeId, x, y: at - cardHeight / 2, width: cardWidth, height: cardHeight, labelLines });
      ceiling = at - pitch;
    }
  });
  // What a card holds moves only the cards under it.
  for (const { members } of byColumn) {
    let below = 0;
    for (const { nodeId, insideHeight = 0 } of [...members].sort((a, b) => cards.get(a.nodeId)!.y - cards.get(b.nodeId)!.y)) {
      const card = cards.get(nodeId)!;
      cards.set(nodeId, { ...card, y: card.y + below, height: card.height + insideHeight, insideHeight });
      below += insideHeight;
    }
  }
  const height = Math.max(0, ...[...cards.values()].map((card) => card.y + card.height));
  const columnOf = new Map(nodes.map(({ nodeId, column = 0 }) => [nodeId, column]));
  const lines = edges.map((edge) => {
    const start = { x: cards.get(edge.from)!.x + cards.get(edge.from)!.width, y: middleOf(edge.from) };
    const end = { x: cards.get(edge.to)!.x, y: middleOf(edge.to) };
    // A line that skips a column goes between its cards, never behind one.
    const passed = byColumn.slice(columnOf.get(edge.from)! + 1, columnOf.get(edge.to)!)
      .flatMap(({ members }) => members.map(({ nodeId }) => cards.get(nodeId)!)).sort((a, b) => a.y - b.y);
    let y = start.y;
    for (const card of passed) if (y > card.y && y < card.y + card.height) y = card.y + card.height + FIT_GAP_IN_COLUMN / 2;
    const way = [{ x: start.x + FIT_GAP_ACROSS, y }, { x: end.x - FIT_GAP_ACROSS, y }] as const;
    const path = passed.length === 0 ? workMapGraphCurve(start, end)
      : `${workMapGraphCurve(start, way[0])}H${way[1].x}${workMapGraphCurve(way[1], end)}`;
    return fittedLine(edge, path, arrowRight(end), start, end);
  });
  return { cards: nodes.map(({ nodeId }) => cards.get(nodeId)!), lines, height };
}

function fitDown(nodes: readonly FitNode[], edges: readonly HappierWorkMapGraphEdge[], width: number) {
  const columnOf = new Map(nodes.map(({ nodeId, column = 0 }) => [nodeId, column]));
  const targets = new Map<string, string[]>();
  for (const { from, to } of edges) targets.set(from, [...targets.get(from) ?? [], to]);
  // The one a next card waits for alone stands last of its column, right above it.
  const handsOver = (id: string) => {
    const next = targets.get(id);
    return next?.length === 1 && columnOf.get(next[0]!) === columnOf.get(id)! + 1;
  };
  const order = [...nodes].sort((a, b) => columnOf.get(a.nodeId)! - columnOf.get(b.nodeId)!
    || Number(handsOver(a.nodeId)) - Number(handsOver(b.nodeId)));
  const row = new Map(order.map(({ nodeId }, index) => [nodeId, index]));
  const straight = ({ from, to }: HappierWorkMapGraphEdge) => row.get(to) === row.get(from)! + 1 && targets.get(from)!.length === 1;
  // Lines out of one card, or into one card, share one way beside the cards; the ways take turns left and right.
  const wayOf = ({ from, to }: HappierWorkMapGraphEdge) => targets.get(from)!.length > 1 ? `from:${from}` : `to:${to}`;
  const ways = [...new Set(edges.filter((edge) => !straight(edge)).map(wayOf))];
  const side = FIT_SIDE + FIT_LANE * Math.max(0, Math.ceil(ways.length / 2) - 1);
  const boxes = order.map((node) => {
    const { insideHeight = 0 } = node;
    const { labelLines, height } = fitLabel(node, width - 2 * side, 2);
    return { labelLines, height: height + insideHeight, insideHeight };
  });
  const tops = boxes.map((_, index) => boxes.slice(0, index).reduce((sum, box) => sum + box.height + FIT_GAP_DOWN, 0));
  const lines = edges.map((edge) => {
    const [from, to] = [row.get(edge.from)!, row.get(edge.to)!];
    const middle = (index: number) => tops[index]! + (boxes[index]!.height - boxes[index]!.insideHeight) / 2;
    if (straight(edge)) {
      const [start, end] = [{ x: width / 2, y: tops[from]! + boxes[from]!.height }, { x: width / 2, y: tops[to]! }];
      return fittedLine(edge, `M${start.x} ${start.y}V${end.y}`, arrowDown(end), start, end);
    }
    const way = ways.indexOf(wayOf(edge));
    const right = way % 2 === 1;
    const far = 4 + FIT_LANE * Math.floor(way / 2);
    const [near, beside] = right ? [width - side, width - far] : [side, far];
    const [start, end] = [{ x: near, y: middle(from) }, { x: near, y: middle(to) }];
    return fittedLine(edge, `M${near} ${start.y}H${beside}V${end.y}H${near}`, (right ? arrowLeft : arrowRight)(end), start, end);
  });
  return {
    lines, height: order.length === 0 ? 0 : tops.at(-1)! + boxes.at(-1)!.height,
    cards: order.map(({ nodeId }, index) => ({ nodeId, x: side, y: tops[index]!, width: width - 2 * side, ...boxes[index]! })),
  };
}
