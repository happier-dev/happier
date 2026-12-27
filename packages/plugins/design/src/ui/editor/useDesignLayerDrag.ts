import { useRef, type DragEvent, type HTMLAttributes } from 'react';
import type { DesignWorkV1 } from '../../artifacts/designWorkV1.js';
import { moveDesignLayer, type DesignLayerMove } from './designLayerCommands.js';
import { designLayerPath } from './designWorkProjection.js';

type LayerRow = { frameId: string; id: string | null; name: string; depth: number };
export type LayerDragHandlers = Pick<HTMLAttributes<HTMLDivElement>,
  'onDragStart' | 'onDragEnd' | 'onDragOver' | 'onDragLeave' | 'onDrop'>;

/** Paint the one active drop target in place. Pointer movement never commits the Layers tree. */
export function useDesignLayerDrag(
  visible: readonly LayerRow[],
  work: DesignWorkV1,
  rowHeight: number,
  onMove: ((move: DesignLayerMove) => void) | undefined,
) {
  const source = useRef<Pick<DesignLayerMove, 'frameId' | 'nodeId'> | null>(null);
  const marker = useRef<HTMLDivElement | null>(null);
  function clearMarker() {
    if (!marker.current) return;
    delete marker.current.dataset.dceDrop;
    marker.current.style.removeProperty('--dce-drop-top');
    marker.current = null;
  }
  function end() {
    clearMarker();
    source.current = null;
  }
  return (index: number): LayerDragHandlers | undefined => {
    const { frameId, id, name, depth } = visible[index]!;
    if (!id || !onMove) return;
    const destination = (event: DragEvent<HTMLDivElement>): DesignLayerMove | undefined => {
      if (source.current?.frameId !== frameId || source.current.nodeId === id) return;
      const box = event.currentTarget.getBoundingClientRect();
      const fraction = (event.clientY - box.top) / (box.height || rowHeight);
      return { ...source.current, targetId: id,
        placement: fraction < 1 / 3 ? 'before' : fraction > 2 / 3 ? 'after' : 'inside' };
    };
    return {
      onDragStart(event) {
        source.current = { frameId, nodeId: id };
        event.dataTransfer.effectAllowed = 'move';
        event.dataTransfer.setData('text/plain', name);
      },
      onDragEnd: end,
      onDragLeave(event) {
        if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)) return;
        if (marker.current === event.currentTarget) clearMarker();
      },
      onDragOver(event) {
        const move = destination(event);
        if (!move) return clearMarker();
        const target = event.currentTarget;
        if (marker.current !== target || target.dataset.dceDrop !== move.placement) {
          clearMarker();
          const frame = work.frames[frameId];
          if (!frame || !moveDesignLayer(frame.layerTree, move) || designLayerPath(frame, id).includes(move.nodeId)) return;
          // Both "after" and appending "inside" land below all expanded children, at different indents.
          let edge = index;
          if (move.placement !== 'before') {
            edge++;
            while (edge < visible.length && visible[edge]!.depth > depth) edge++;
          }
          target.style.setProperty('--dce-drop-top', `${(edge - index) * rowHeight}px`);
          target.dataset.dceDrop = move.placement;
          marker.current = target;
        }
        event.preventDefault();
        event.dataTransfer.dropEffect = 'move';
      },
      onDrop(event) {
        const move = destination(event);
        end();
        if (!move) return;
        event.preventDefault();
        onMove(move);
      },
    };
  };
}
