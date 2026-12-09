import { useMemo, useRef } from 'react';

type PlacementCell = Readonly<{ key: string; declaredHeight: number; acceptsMeasurement?: boolean }>;

/** Persistent 64-cell block prefix sums: O(1) reads and copy-on-write O(B + N/B) measurement updates. */
const PLACEMENT_BLOCK_SHIFT = 6;
const PLACEMENT_BLOCK_SIZE = 1 << PLACEMENT_BLOCK_SHIFT;
const PLACEMENT_BLOCK_MASK = PLACEMENT_BLOCK_SIZE - 1;

type PlacementBlock = Readonly<{
  heights: Float64Array;
  localOffsets: Float64Array;
  total: number;
}>;

/** Where the cells sit, by cell index beside the stable cells: a measured height re-places them without copying every cell. */
export type CellPlacement = Readonly<{
  length: number;
  blocks: readonly PlacementBlock[];
  blockOffsets: Float64Array;
  total: number;
}>;

export function placementHeightAt(placement: CellPlacement, index: number): number {
  return placement.blocks[index >> PLACEMENT_BLOCK_SHIFT]!.heights[index & PLACEMENT_BLOCK_MASK]!;
}

export function placementOffsetAt(placement: CellPlacement, index: number): number {
  const blockIndex = index >> PLACEMENT_BLOCK_SHIFT;
  return placement.blockOffsets[blockIndex]! + placement.blocks[blockIndex]!.localOffsets[index & PLACEMENT_BLOCK_MASK]!;
}

function buildCellPlacement(
  cells: readonly PlacementCell[],
  measuredHeights: ReadonlyMap<string, number>,
): CellPlacement {
  const length = cells.length;
  const blockCount = (length + PLACEMENT_BLOCK_SIZE - 1) >> PLACEMENT_BLOCK_SHIFT;
  const blocks: PlacementBlock[] = new Array(blockCount);
  const blockOffsets = new Float64Array(blockCount);
  let total = 0;
  for (let blockIndex = 0; blockIndex < blockCount; blockIndex += 1) {
    const start = blockIndex << PLACEMENT_BLOCK_SHIFT;
    const size = Math.min(PLACEMENT_BLOCK_SIZE, length - start);
    const heights = new Float64Array(size);
    const localOffsets = new Float64Array(size);
    let blockTotal = 0;
    for (let offsetInBlock = 0; offsetInBlock < size; offsetInBlock += 1) {
      const cell = cells[start + offsetInBlock]!;
      const height = cell.acceptsMeasurement === false || measuredHeights.size === 0
        ? cell.declaredHeight
        : measuredHeights.get(cell.key) ?? cell.declaredHeight;
      localOffsets[offsetInBlock] = blockTotal;
      heights[offsetInBlock] = height;
      blockTotal += height;
    }
    blockOffsets[blockIndex] = total;
    blocks[blockIndex] = { heights, localOffsets, total: blockTotal };
    total += blockTotal;
  }
  return { length, blocks, blockOffsets, total };
}

function updateCellPlacement(
  previous: CellPlacement,
  updates: ReadonlyMap<number, number>,
): CellPlacement {
  const dirtyBlocks = new Map<number, Array<readonly [number, number]>>();
  for (const [cellIndex, height] of updates) {
    if (cellIndex < 0 || cellIndex >= previous.length) continue;
    const blockIndex = cellIndex >> PLACEMENT_BLOCK_SHIFT;
    let list = dirtyBlocks.get(blockIndex);
    if (list === undefined) {
      list = [];
      dirtyBlocks.set(blockIndex, list);
    }
    list.push([cellIndex & PLACEMENT_BLOCK_MASK, height] as const);
  }
  if (dirtyBlocks.size === 0) return previous;
  const blocks = previous.blocks.slice();
  for (const [blockIndex, blockUpdates] of dirtyBlocks) {
    const prevBlock = previous.blocks[blockIndex]!;
    const heights = new Float64Array(prevBlock.heights);
    for (const [offsetInBlock, height] of blockUpdates) {
      heights[offsetInBlock] = height;
    }
    const localOffsets = new Float64Array(heights.length);
    let blockTotal = 0;
    for (let i = 0; i < heights.length; i += 1) {
      localOffsets[i] = blockTotal;
      blockTotal += heights[i]!;
    }
    blocks[blockIndex] = { heights, localOffsets, total: blockTotal };
  }
  const blockOffsets = new Float64Array(blocks.length);
  let total = 0;
  for (let blockIndex = 0; blockIndex < blocks.length; blockIndex += 1) {
    blockOffsets[blockIndex] = total;
    total += blocks[blockIndex]!.total;
  }
  return { length: previous.length, blocks, blockOffsets, total };
}

/** Keep placement while topology holds, applying only the accepted physical height changes. */
export function useCellPlacement(
  cells: readonly PlacementCell[],
  measuredHeights: ReadonlyMap<string, number>,
  pendingMeasurements: Map<number, number>,
  measurementRevision: number,
): CellPlacement {
  const cachedPlacement = useRef<Readonly<{
    cells: readonly PlacementCell[];
    measuredHeights: ReadonlyMap<string, number>;
    placement: CellPlacement;
  }> | null>(null);
  // Persistent block prefix sums: a measured height updates only its 64-cell block and block offsets
  // instead of probing every cell key in `measuredHeights` and reallocating full-inventory arrays.
  return useMemo<CellPlacement>(() => {
    const previous = cachedPlacement.current;
    let next: CellPlacement;
    if (previous !== null && previous.cells === cells && previous.measuredHeights === measuredHeights) {
      if (pendingMeasurements.size > 0) {
        next = updateCellPlacement(previous.placement, pendingMeasurements);
        pendingMeasurements.clear();
      } else {
        next = previous.placement;
      }
    } else {
      pendingMeasurements.clear();
      next = buildCellPlacement(cells, measuredHeights);
    }
    cachedPlacement.current = { cells, measuredHeights, placement: next };
    return next;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the revision invalidates incremental measurements
  }, [cells, measuredHeights, pendingMeasurements, measurementRevision]);
}
