export type HappierWorkMapGraphEdge = Readonly<{ from: string; to: string }>;

type GraphNode = Readonly<{
  nodeId: string;
  parentNodeId: string | null;
  column?: number;
  group?: boolean;
}>;

type GraphMetrics = Readonly<{
  cardWidth: number;
  cardHeight: number;
  columnGap: number;
  rowGap: number;
  groupGap: number;
  groupWidth: number;
  groupHeight: number;
  groupHeaderHeight: number;
  /** Between an open group's header and what it holds. */
  groupBodyGap?: number;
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

type WorkMapGraphLayout = Readonly<{
  cards: readonly WorkMapGraphCard[];
  lines: readonly WorkMapGraphLine[];
  visibleIdByNodeId: ReadonlyMap<string, string>;
  spinePath: string;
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
  nodes: readonly GraphNode[],
  predecessors: ReadonlyMap<string, readonly string[]>,
  metrics: GraphMetrics,
) {
  const columns = new Map<number, GraphNode[]>();
  for (const node of nodes) {
    const column = node.column ?? 0;
    const cards = columns.get(column) ?? [];
    cards.push(node);
    columns.set(column, cards);
  }

  const cards: WorkMapGraphCard[] = [];
  const precedingRows = new Map<string, number>();
  let width = 0;
  let height = 0;
  for (const [column, members] of [...columns].sort(([a], [b]) => a - b)) {
    const ranked = members.map(({ nodeId }, index) => {
      let total = 0;
      let count = 0;
      for (const predecessor of predecessors.get(nodeId) ?? []) {
        const row = precedingRows.get(predecessor);
        if (row === undefined) continue;
        total += row;
        count++;
      }
      return { nodeId, rank: count ? total / count : index };
    });
    // ES stable sort preserves declaration order when the barycentres tie.
    ranked.sort((a, b) => a.rank - b.rank);

    const x = column * (metrics.cardWidth + metrics.columnGap);
    ranked.forEach(({ nodeId }, row) => {
      const y = row * (metrics.cardHeight + metrics.rowGap);
      cards.push({ nodeId, x, y, width: metrics.cardWidth, height: metrics.cardHeight });
      precedingRows.set(nodeId, row);
      height = Math.max(height, y + metrics.cardHeight);
    });
    width = x + metrics.cardWidth;
  }
  return { cards, width, height };
}

export function workMapGraphCurve(start: GraphPoint, end: GraphPoint, horizontal = true): string {
  const middleX = (start.x + end.x) / 2;
  const middleY = (start.y + end.y) / 2;
  const controls = horizontal
    ? `${middleX} ${start.y} ${middleX} ${end.y}`
    : `${start.x} ${middleY} ${end.x} ${middleY}`;
  return `M${start.x} ${start.y}C${controls} ${end.x} ${end.y}`;
}

function lineBetween(from: WorkMapGraphCard, to: WorkMapGraphCard, horizontal: boolean) {
  const forward = horizontal ? from.x < to.x : from.y <= to.y;
  const start = horizontal
    ? { x: from.x + (forward ? from.width : 0), y: from.y + from.height / 2 }
    : { x: from.x + from.width / 2, y: from.y + (forward ? from.height : 0) };
  const end = horizontal
    ? { x: to.x + (forward ? 0 : to.width), y: to.y + to.height / 2 }
    : { x: to.x + to.width / 2, y: to.y + (forward ? 0 : to.height) };
  const middle = { x: (start.x + end.x) / 2, y: (start.y + end.y) / 2 };
  return { path: workMapGraphCurve(start, end, horizontal), middle };
}

type Section = Readonly<{
  cards: readonly WorkMapGraphCard[];
  groups: readonly Readonly<{ nodeId: string; top: number; bottom: number; body: Section | null }>[];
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
    const groups = nodes.filter((node) => node.group).map(({ nodeId }) => {
      const body = openGroupIds.has(nodeId) ? measureSection(nodeId) : null;
      const top = height ? height + metrics.groupGap : 0;
      height = top + (body ? metrics.groupHeaderHeight + bodyGap + body.height : metrics.groupHeight);
      width = Math.max(width, metrics.groupWidth, body?.width ?? 0);
      return { nodeId, top, bottom: height, body };
    });
    return { cards: columns.cards, groups, width, height };
  }

  const root = measureSection(null);
  const cards: WorkMapGraphCard[] = [];
  const cardsById = new Map<string, WorkMapGraphCard>();
  const spine: string[] = [];
  const align = (width: number, inner: number) =>
    Math.max(0, (Math.min(width, metrics.visibleWidth ?? width) - inner) / 2);

  function placeCard(card: WorkMapGraphCard) {
    cards.push(card);
    cardsById.set(card.nodeId, card);
  }

  function placeSection(section: Section, x: number, y: number) {
    for (const card of section.cards) placeCard({ ...card, x: x + card.x, y: y + card.y });

    const groupX = x + align(section.width, metrics.groupWidth);
    const spineX = groupX + metrics.groupWidth / 2;
    let previousBottom: number | undefined;
    for (const { nodeId, top, bottom, body } of section.groups) {
      const headerHeight = body ? metrics.groupHeaderHeight : metrics.groupHeight;
      const headerY = y + top;
      if (previousBottom !== undefined) spine.push(`M${spineX} ${previousBottom}V${headerY}`);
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
    lines.push({ edge, from, to, ...lineBetween(source, target, horizontal) });
  }

  return { cards, lines, visibleIdByNodeId, spinePath: spine.join(''), width: root.width, height: root.height };
}
