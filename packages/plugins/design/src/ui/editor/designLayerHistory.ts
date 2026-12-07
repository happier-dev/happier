import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { designLayerEditUsesMode, type DesignLayerEditV1, type DesignWorkV1 } from '../../artifacts/designWorkV1.js';

export type DesignLayerHistoryEntry = Readonly<{ frameId: string; inverse: DesignLayerEditV1[]; allowLocked?: boolean }>;
export type DesignHistoryDirection = 'undo' | 'redo';

export function createDesignLayerHistory() {
  const stacks: Record<DesignHistoryDirection, DesignLayerHistoryEntry[]> = { undo: [], redo: [] };
  return {
    peek: (direction: DesignHistoryDirection) => stacks[direction].at(-1),
    record(entry: DesignLayerHistoryEntry, replay?: Readonly<{ direction: DesignHistoryDirection; entry: DesignLayerHistoryEntry }>) {
      if (replay) {
        stacks[replay.direction] = stacks[replay.direction].filter(found => found !== replay.entry);
        stacks[replay.direction === 'undo' ? 'redo' : 'undo'].push(entry);
      } else {
        stacks.undo.push(entry);
        stacks.redo = [];
      }
    },
    invalidate(predicate: (entry: DesignLayerHistoryEntry) => boolean) {
      stacks.undo = stacks.undo.filter(entry => !predicate(entry));
      stacks.redo = stacks.redo.filter(entry => !predicate(entry));
    },
  };
}

export function designHistoryOverlaps(entry: DesignLayerHistoryEntry, previous: DesignWorkV1 | undefined,
  opened: DesignWorkV1, acceptedFrameId?: string): boolean {
  if (entry.inverse.some(designLayerEditUsesMode) && !pluginJsonValuesEqual(previous?.themeModes, opened.themeModes)) return true;
  return entry.frameId !== acceptedFrameId
    && (!previous || previous.frames[entry.frameId]?.frameRevision !== opened.frames[entry.frameId]?.frameRevision);
}
