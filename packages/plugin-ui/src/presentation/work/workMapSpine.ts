import type { HappierWorkMap, HappierWorkMapNode } from './workMap.js';
import type { HappierWorkMapNodePresentation } from './WorkMapView.js';

/**
 * The editable Canvas's geometry (Workflow canvas lab v2 `canvas-authoring`): every list stands on one
 * vertical spine, cards keep one width and centre on it, side-by-side lanes stand as columns under a
 * bus, and a step's own handler stands beside the step. Values are the lab's (`wcv2-kit.js`).
 */
export const WORK_MAP_SPINE = Object.freeze({
  /** A node card's width (lab `NW`). */
  card: 264,
  cardMinHeight: 52,
  /** Between two items of a list; its connection holds the producer's slot at the middle (lab `GAP`). */
  gap: 40,
  /** Between two lanes (lab `BG`). */
  laneGap: 32,
  /** From the item above to the bus of a Side by side (lab `head`), and of a condition under its card. */
  head: 14,
  conditionHead: 18,
  /** From the bus to a lane's first item; the lane's caption and first slot sit in it (lab `DROP`). */
  drop: 38,
  /** From the lanes' last items to the bar that rejoins them (lab `JOIN`). */
  join: 32,
  /** A frame's side padding around its spine (lab `LPAD`). */
  framePadding: 16,
  /** From a frame's header to its first item: the connection that holds the first slot. */
  frameLead: 30,
  /** After a list's last item: the connection that holds the slot to add at its end. */
  trail: 34,
  /** The same inside a frame, whose own padding follows, and where its slot sits: the line stops there. */
  frameTrail: 24,
  frameTrailSlot: 20,
  /** After the map's last step, down to what ends it (lab `tail + 52`). */
  rootTrail: 52,
  /** From a step's right edge to its own handler, and that handler's padding (lab `EG`, `EPAD`). */
  besideGap: 44,
  besidePadding: 14,
  /** A handler's heading, on the line from the step's middle, and the rest under its last item (lab `.eh`). */
  besideHead: 40,
  besideTrail: 25,
  /** An empty list's one place to add (lab `SLOT_H`). */
  emptyHeight: 46,
  /** Where a connector turns a corner (lab `R`). */
  elbow: 10,
  /** From a line to the words beside it (lab `.wc-lbl`). */
  labelGap: 16,
  /** Around the rule that says what runs after the run. */
  afterRunLead: 27,
  afterRunGap: 26,
  /** A frame that runs after the run, at least the Starts card's width (lab `.wc-end`, `SW`). */
  runFrame: 360,
});

/** How far a node's drawing reaches left and right of the spine it hangs on. */
export type WorkMapSpineExtent = Readonly<{ l: number; r: number }>;

const HALF_CARD: WorkMapSpineExtent = Object.freeze({
  l: WORK_MAP_SPINE.card / 2,
  r: WORK_MAP_SPINE.card / 2,
});
const NO_PRESENTATION: HappierWorkMapNodePresentation = Object.freeze({});

export type WorkMapSpineMeasure = Readonly<{
  /** A node's reach from its own spine. */
  node: (nodeId: string) => WorkMapSpineExtent;
  /** A list's reach: its items share one spine. An empty list keeps a card's width for its place to add. */
  column: (nodeIds: readonly string[]) => WorkMapSpineExtent;
  /** A lane's list (its caption's children), or the one child that stands as a lane by itself. */
  lane: (nodeId: string) => WorkMapSpineExtent;
  /** The lanes of a node whose children sit side by side, and their total width with the gaps. */
  lanes: (
    nodeId: string,
  ) => Readonly<{ extents: readonly WorkMapSpineExtent[]; total: number }>;
  /** A handler drawn beside its owner: its frame's width. */
  besideWidth: (nodeId: string) => number;
  /**
   * The map's roots: the run's steps down the spine, then what runs after the run side by side under
   * them, each at its frame's width; `half` is how far the whole drawing reaches either side of the spine.
   */
  roots: (nodeIds: readonly string[]) => Readonly<{
    steps: readonly Readonly<{ nodeId: string; index: number }>[];
    afterRun: readonly Readonly<{ nodeId: string; width: number }>[];
    afterRunTotal: number;
    half: number;
  }>;
}>;

/**
 * Measures the spine layout of a map from its declared structure and the producer's grammar. Widths are
 * the geometry's own, so the layout never waits for text measurement; heights are left to the content.
 */
export function createWorkMapSpineMeasure<TNode extends HappierWorkMapNode>(
  map: HappierWorkMap<TNode>,
  presentNode: ((node: TNode) => HappierWorkMapNodePresentation) | undefined,
): WorkMapSpineMeasure {
  const S = WORK_MAP_SPINE;
  const extents = new Map<string, WorkMapSpineExtent>();
  const presentationOf = (nodeId: string): HappierWorkMapNodePresentation => {
    const node = map.nodesById.get(nodeId);
    return node === undefined
      ? NO_PRESENTATION
      : (presentNode?.(node) ?? NO_PRESENTATION);
  };
  const childrenOf = (nodeId: string): readonly string[] =>
    map.nodesById.get(nodeId)?.childNodeIds ?? [];

  const column = (nodeIds: readonly string[]): WorkMapSpineExtent => {
    if (nodeIds.length === 0) return HALF_CARD;
    let l = 0;
    let r = 0;
    for (const nodeId of nodeIds) {
      const extent = node(nodeId);
      l = Math.max(l, extent.l);
      r = Math.max(r, extent.r);
    }
    return { l, r };
  };
  const lane = (nodeId: string): WorkMapSpineExtent =>
    presentationOf(nodeId).appearance === 'lane'
      ? column(childrenOf(nodeId))
      : node(nodeId);
  const lanes = (nodeId: string) => {
    const laneExtents = childrenOf(nodeId).map(lane);
    const total =
      laneExtents.reduce((sum, extent) => sum + extent.l + extent.r, 0) +
      S.laneGap * Math.max(0, laneExtents.length - 1);
    return { extents: laneExtents, total };
  };
  const besideWidth = (nodeId: string): number => {
    const extent = column(childrenOf(nodeId));
    return extent.l + extent.r + 2 * S.besidePadding;
  };
  function node(nodeId: string): WorkMapSpineExtent {
    const known = extents.get(nodeId);
    if (known !== undefined) return known;
    const presentation = presentationOf(nodeId);
    const appearance = presentation.appearance ?? 'card';
    const children = childrenOf(nodeId);
    let extent: WorkMapSpineExtent;
    if (presentation.childLayout === 'lanes' && children.length > 0) {
      const half = Math.max(S.card / 2, lanes(nodeId).total / 2);
      extent = { l: half, r: half };
    } else if (appearance === 'frame') {
      const body = column(children);
      const half = Math.max(S.card / 2, body.l, body.r) + S.framePadding;
      extent = { l: half, r: half };
    } else if (appearance === 'lane') {
      extent = column(children);
    } else {
      let l = S.card / 2;
      let r = S.card / 2;
      const below = children.filter(
        (childNodeId) => presentationOf(childNodeId).beside !== true,
      );
      const beside = children.filter(
        (childNodeId) => presentationOf(childNodeId).beside === true,
      );
      if (below.length > 0) {
        const body = column(below);
        l = Math.max(l, body.l);
        r = Math.max(r, body.r);
      }
      if (beside.length > 0) {
        r = Math.max(
          r,
          S.card / 2 + S.besideGap + Math.max(...beside.map(besideWidth)),
        );
      }
      extent = { l, r };
    }
    extents.set(nodeId, extent);
    return extent;
  }
  const roots = (nodeIds: readonly string[]) => {
    const steps: { nodeId: string; index: number }[] = [];
    const afterRun: { nodeId: string; width: number }[] = [];
    nodeIds.forEach((nodeId, index) => {
      if (presentationOf(nodeId).afterRun === undefined) {
        steps.push({ nodeId, index });
      } else {
        const extent = node(nodeId);
        afterRun.push({ nodeId, width: Math.max(S.runFrame, extent.l + extent.r) });
      }
    });
    const afterRunTotal =
      afterRun.reduce((sum, frame) => sum + frame.width, 0) +
      S.laneGap * Math.max(0, afterRun.length - 1);
    const body = column(steps.map(({ nodeId }) => nodeId));
    return { steps, afterRun, afterRunTotal, half: Math.max(body.l, body.r, afterRunTotal / 2) };
  };
  return { node, column, lane, lanes, besideWidth, roots };
}
