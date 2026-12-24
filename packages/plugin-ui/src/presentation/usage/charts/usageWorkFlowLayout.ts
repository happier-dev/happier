/** One Agent, Project or outcome of the flow, in the order its column lists it. */
export type UsageWorkFlowEntry = Readonly<{ id: string; label: string; color: string }>;
/** One Agent's usage in one Project with one outcome. `value` is null when no amount is known; `partial` when some is missing. */
export type UsageWorkFlowCell = Readonly<{ agent: string; project: string; outcome: string; value: number | null; partial?: boolean }>;
export type UsageWorkFlowModel = Readonly<{
  agents: readonly UsageWorkFlowEntry[];
  projects: readonly UsageWorkFlowEntry[];
  outcomes: readonly UsageWorkFlowEntry[];
  cells: readonly UsageWorkFlowCell[];
}>;

type Amount = { value: number | null; partial: boolean };
export type UsageWorkFlowNode = Readonly<{ entry: UsageWorkFlowEntry; column: 0 | 1 | 2; x: number; y: number; height: number } & Amount>;
/** A band keeps one thickness along its way: what leaves a node is what arrives at the next. */
export type UsageWorkFlowBand = Readonly<{ from: UsageWorkFlowEntry; to: UsageWorkFlowEntry; side: 'project' | 'outcome';
  x0: number; x1: number; y0: number; y1: number; height: number } & Amount>;

function add(target: Map<string, Amount>, key: string, cell: UsageWorkFlowCell): void {
  const known = target.get(key) ?? { value: null, partial: false };
  target.set(key, { value: cell.value === null ? known.value : (known.value ?? 0) + cell.value,
    partial: known.partial || cell.partial === true || cell.value === null });
}

/**
 * Agent → Project → outcome as bands: every cell is counted once in each column and once on each side, so the three
 * columns and both sides hold the same total. An amount that is not known has no width and is left to the exact values.
 */
export function layoutUsageWorkFlow(model: UsageWorkFlowModel, frame: Readonly<{
  /** Left edge of each column's nodes. */
  columns: readonly [number, number, number];
  nodeWidth: number;
  /** The height all bands share, before the gaps between a column's nodes. */
  bandsHeight: number;
  /** The gap under each node: at least one label line, so every name fits beside its own node. */
  gap: number;
}>): Readonly<{ height: number; total: number; nodes: readonly UsageWorkFlowNode[]; bands: readonly UsageWorkFlowBand[] }> {
  const lists = [model.agents, model.projects, model.outcomes] as const;
  const sums = [new Map<string, Amount>(), new Map<string, Amount>(), new Map<string, Amount>()] as const;
  const links = [new Map<string, Amount>(), new Map<string, Amount>()] as const;
  const linkKey = (from: string, to: string) => JSON.stringify([from, to]);
  let total = 0;
  for (const cell of model.cells) {
    total += cell.value ?? 0;
    add(sums[0], cell.agent, cell);
    add(sums[1], cell.project, cell);
    add(sums[2], cell.outcome, cell);
    add(links[0], linkKey(cell.agent, cell.project), cell);
    add(links[1], linkKey(cell.project, cell.outcome), cell);
  }
  const drawn = lists.map((list, column) => list.filter(entry => (sums[column]!.get(entry.id)?.value ?? 0) > 0));
  const scale = total > 0 ? frame.bandsHeight / total : 0;
  const columnHeight = (count: number) => frame.bandsHeight + Math.max(0, count - 1) * frame.gap;
  const height = Math.max(...drawn.map(list => columnHeight(list.length)));
  const placed = drawn.map((list, column) => {
    let y = (height - columnHeight(list.length)) / 2;
    return list.map((entry): UsageWorkFlowNode => {
      const amount = sums[column]!.get(entry.id)!;
      const node = { entry, column: column as 0 | 1 | 2, x: frame.columns[column]!, y, height: amount.value! * scale, ...amount };
      y += node.height + frame.gap;
      return node;
    });
  });
  const bands = ([0, 1] as const).flatMap((side) => {
    const arrived = new Map<string, number>();
    return placed[side]!.flatMap((from) => {
      let left = 0;
      return placed[side + 1]!.flatMap((to): UsageWorkFlowBand[] => {
        const amount = links[side].get(linkKey(from.entry.id, to.entry.id));
        if (!amount?.value || amount.value <= 0) return [];
        const thickness = amount.value * scale;
        const right = arrived.get(to.entry.id) ?? 0;
        const band = { from: from.entry, to: to.entry, side: side === 0 ? 'project' as const : 'outcome' as const,
          x0: from.x + frame.nodeWidth, x1: to.x, y0: from.y + left, y1: to.y + right, height: thickness, ...amount };
        left += thickness;
        arrived.set(to.entry.id, right + thickness);
        return [band];
      });
    });
  });
  return { height, total, nodes: placed.flat(), bands };
}

/** The band's top edge at `x`: level at both nodes, the same curve its path draws. */
export function usageWorkFlowBandTop(band: Pick<UsageWorkFlowBand, 'x0' | 'x1' | 'y0' | 'y1'>, x: number): number {
  const progress = Math.min(1, Math.max(0, (x - band.x0) / (band.x1 - band.x0)));
  return band.y0 + (band.y1 - band.y0) * progress * progress * (3 - 2 * progress);
}
