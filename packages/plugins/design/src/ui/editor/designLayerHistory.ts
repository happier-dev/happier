import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import { designLayerEditUsesMode, type DesignLayerEditV1, type DesignWorkV1 } from '../../artifacts/designWorkV1.js';

export type DesignLayerHistoryStep = Readonly<{ frameId: string; inverse: DesignLayerEditV1[]; allowLocked?: boolean }>;
export type DesignLayerHistoryEntry = DesignLayerHistoryStep & Readonly<{
  /** Ordered frame steps belonging to one atomic user gesture (e.g., library Update all). */
  group?: readonly DesignLayerHistoryStep[];
  cutoutNodeId?: string;
}>;
export type DesignHistoryDirection = 'undo' | 'redo';

export function designHistorySteps(entry: DesignLayerHistoryEntry): readonly DesignLayerHistoryStep[] {
  return entry.group && entry.group.length > 0 ? entry.group : [entry];
}

export function createDesignLayerHistory<Entry = DesignLayerHistoryEntry>() {
  const stacks: Record<DesignHistoryDirection, Entry[]> = { undo: [], redo: [] };
  return {
    peek: (direction: DesignHistoryDirection) => stacks[direction].at(-1),
    record(entry: Entry, replay?: Readonly<{ direction: DesignHistoryDirection; entry: Entry }>) {
      if (replay) {
        stacks[replay.direction] = stacks[replay.direction].filter(found => found !== replay.entry);
        stacks[replay.direction === 'undo' ? 'redo' : 'undo'].push(entry);
      } else {
        stacks.undo.push(entry);
        stacks.redo = [];
      }
    },
    invalidate(predicate: (entry: Entry, direction: DesignHistoryDirection) => boolean) {
      stacks.undo = stacks.undo.filter(entry => !predicate(entry, 'undo'));
      stacks.redo = stacks.redo.filter(entry => !predicate(entry, 'redo'));
    },
  };
}

export function designHistoryOverlaps(entry: DesignLayerHistoryEntry, previous: DesignWorkV1 | undefined,
  opened: DesignWorkV1, acceptedFrameId?: string): boolean {
  for (const step of designHistorySteps(entry)) {
    if (step.inverse.some(designLayerEditUsesMode) && !pluginJsonValuesEqual(previous?.themeModes, opened.themeModes)) return true;
    if (step.frameId !== acceptedFrameId
      && (!previous || previous.frames[step.frameId]?.frameRevision !== opened.frames[step.frameId]?.frameRevision)) return true;
  }
  return false;
}
