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
export type WorkMapGraphCard = GraphPoint & Readonly<{ nodeId: string; width: number; height: number }>;

export type WorkMapGraphLine = Readonly<{
  edge: HappierWorkMapGraphEdge;
  path: string;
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
