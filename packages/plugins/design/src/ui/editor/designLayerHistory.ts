import { pluginJsonValuesEqual } from '@happier-dev/plugin-sdk/protocol';
import type { ArtifactRevisionV1, readArtifactRevisionDisplayAuthorV1 } from '@happier-dev/plugin-sdk/resources';
import { projectDesignFrameHandoff } from '../../artifacts/designExport.js';
import { sameDesignLayer, type DesignLayerTreeV1 } from '../../artifacts/designMarkup.js';
import {
  deriveObservedDesignLayerUndo, designLayerEditRemovesToken, designLayerEditRequiresWorkRevision, designLayerEditUsesMode,
  designLayerEditUsesParameters, designLayerLockFor, type DesignLayerEditV1, type DesignWorkV1,
} from '../../artifacts/designWorkV1.js';

export type DesignLayerHistoryStep = Readonly<{ frameId: string; inverse: DesignLayerEditV1[]; allowLocked?: boolean }>;
export type DesignLayerHistoryEntry = DesignLayerHistoryStep & Readonly<{
  /** Ordered frame steps belonging to one atomic user gesture (e.g., library Update all). */
  group?: readonly DesignLayerHistoryStep[];
  cutoutNodeId?: string;
  agentFrameRevision?: number;
  derivedAgentInverse?: true;
}>;
export type DesignHistoryDirection = 'undo' | 'redo';

export function designHistorySteps(entry: DesignLayerHistoryEntry): readonly DesignLayerHistoryStep[] {
  return entry.group && entry.group.length > 0 ? entry.group : [entry];
}

export function createDesignLayerHistory<Entry = DesignLayerHistoryEntry>() {
  type Stacks = Record<DesignHistoryDirection, Entry[]>;
  type Overlap = (entry: Entry, direction: DesignHistoryDirection) => boolean;
  let stacks: Stacks = { undo: [], redo: [] };
  let awaitingReplay: Readonly<{ mutationId: string; stacks: Stacks }> | undefined;
  const retain = (overlaps: Overlap): Stacks => ({
    undo: stacks.undo.filter(entry => !overlaps(entry, 'undo')),
    redo: stacks.redo.filter(entry => !overlaps(entry, 'redo')),
  });
  return {
    peek: (direction: DesignHistoryDirection) => stacks[direction].at(-1),
    find: (matches: (entry: Entry) => boolean) => stacks.undo.find(matches) ?? stacks.redo.find(matches),
    replace(previous: Entry, replacement: Entry) {
      // Keep the original position, including in an observed replay awaiting its receipt.
      for (const history of [stacks, awaitingReplay?.stacks]) {
        if (!history) continue;
        for (const stack of [history.undo, history.redo]) {
          const index = stack.indexOf(previous);
          if (index !== -1) stack[index] = replacement;
        }
      }
    },
    record(entry: Entry, replay?: Readonly<{ direction: DesignHistoryDirection; entry: Entry }>) {
      awaitingReplay = undefined;
      if (replay) {
        stacks[replay.direction] = stacks[replay.direction].filter(found => found !== replay.entry);
        stacks[replay.direction === 'undo' ? 'redo' : 'undo'].push(entry);
      } else {
        stacks.undo.push(entry);
        stacks.redo = [];
      }
    },
    invalidate(overlaps: Overlap, possibleReplay?: Readonly<{ mutationId: string; overlaps: Overlap }>) {
      // A revision push alone cannot identify a replay. Keep the matching steps out of the visible history until its receipt.
      awaitingReplay = possibleReplay && { mutationId: possibleReplay.mutationId, stacks: retain(possibleReplay.overlaps) };
      stacks = retain(overlaps);
    },
    confirmObservedReplay(mutationId: string) {
      if (awaitingReplay?.mutationId !== mutationId) return;
      stacks = awaitingReplay.stacks;
      awaitingReplay = undefined;
    },
  };
}

type ObservedDesignRevision = Readonly<{
  revision: ArtifactRevisionV1;
  work: DesignWorkV1;
  savedBy?: ReturnType<typeof readArtifactRevisionDisplayAuthorV1>;
}>;

export async function reconcileObservedDesignSaves(input: Readonly<{
  previous: DesignWorkV1;
  previousBodyVersion: number;
  opened: ObservedDesignRevision;
  selfAccountId?: string | null;
  readHistoricalWork?: (revision: ArtifactRevisionV1) => Promise<ObservedDesignRevision | undefined | null>;
  isCurrent: () => boolean;
  recordRestore: (priorBodyVersion: number, work: DesignWorkV1) => void;
  recordAgentEdit: (step: NonNullable<ReturnType<typeof deriveObservedDesignLayerUndo>>, revision: ArtifactRevisionV1, sessionId?: string) => void;
  invalidateOverlaps: (previous: DesignWorkV1, saved: ObservedDesignRevision, previousBodyVersion: number) => void;
}>): Promise<void> {
  const { bodyVersion, headerVersion } = input.opened.revision;
  const versions = [input.opened];
  // A push can cover several saves. Recover only the contiguous retained versions leading up to this one.
  if (input.readHistoricalWork) {
    for (let missing = bodyVersion - 1; missing > input.previousBodyVersion; missing--) {
      const saved = await input.readHistoricalWork({ headerVersion, bodyVersion: missing }).catch(() => undefined);
      if (!input.isCurrent()) return;
      if (saved?.revision.bodyVersion !== missing) break;
      versions.push(saved);
    }
  }
  let before = input.previous;
  let beforeVersion = input.previousBodyVersion;
  for (const saved of versions.reverse()) {
    if (saved.revision.bodyVersion === beforeVersion + 1
      && saved.savedBy?.kind === 'agent' && saved.savedBy.accountId === input.selfAccountId) {
      const step = deriveObservedDesignLayerUndo(before, saved.work);
      if (step) input.recordAgentEdit(step, saved.revision, saved.savedBy.sessionId);
      else input.recordRestore(beforeVersion, saved.work);
    } else {
      input.invalidateOverlaps(before, saved, beforeVersion);
    }
    before = saved.work;
    beforeVersion = saved.revision.bodyVersion;
  }
}

export function designHistoryRequiresWorkRevision(entry: DesignLayerHistoryEntry): boolean {
  return designHistorySteps(entry).some(step => step.inverse.some(designLayerEditRequiresWorkRevision));
}

/** Undo replays onto the frame as it is now, so an edit inside one layer only needs that layer and its lock unchanged. */
function editedLayerChanged(before: DesignLayerTreeV1, after: DesignLayerTreeV1, edit: DesignLayerEditV1): boolean {
  // Parameter definitions are checked at the work level and do not write any frame layers.
  if (edit.op === 'set_parameters') return false;
  if (edit.op !== 'set_text' && edit.op !== 'set_styles' && edit.op !== 'set_attributes') return true;
  return !after.nodes[edit.nodeId] || !sameDesignLayer(before.nodes[edit.nodeId], after.nodes[edit.nodeId])
    || designLayerLockFor(before, edit.nodeId) !== designLayerLockFor(after, edit.nodeId);
}

export function designHistoryOverlaps(entry: DesignLayerHistoryEntry, previous: DesignWorkV1 | undefined,
  opened: DesignWorkV1, acceptedFrameId?: string, outsideBodyAdvance = false): boolean {
  if (outsideBodyAdvance && designHistoryRequiresWorkRevision(entry)) return true;
  for (const step of designHistorySteps(entry)) {
    if (step.inverse.some(designLayerEditUsesParameters)
      && !pluginJsonValuesEqual(previous?.parameters, opened.parameters)) return true;
    if (step.inverse.some(designLayerEditUsesMode) && !pluginJsonValuesEqual(previous?.themeModes, opened.themeModes)) return true;
    for (const edit of step.inverse.filter(designLayerEditRemovesToken)) {
      const mode = opened.themeModes.find(mode => mode.id === edit.modeId);
      if (!mode || !Object.hasOwn(mode.tokens, edit.token)) continue;
      const tokenScope = { ...opened, themeModes: [mode] };
      if (Object.values(opened.frames).some(frame => frame.frameId !== step.frameId
        && previous?.frames[frame.frameId]?.frameRevision !== frame.frameRevision
        && projectDesignFrameHandoff(tokenScope, frame).tokenNames.includes(edit.token))) return true;
    }
    if (step.frameId === acceptedFrameId) continue;
    const before = previous?.frames[step.frameId];
    const after = opened.frames[step.frameId];
    if (!before || !after) return true;
    // A checkout stores the mode override in the manifest, outside the frame's HTML and CSS revision.
    if (before.modeId !== after.modeId && step.inverse.some(edit => edit.op === 'set_frame_mode')) return true;
    // An Agent's edit is offered for the exact frame revision it produced.
    if (before.frameRevision !== after.frameRevision && (entry.agentFrameRevision !== undefined
      || step.inverse.some(edit => edit.op !== 'set_frame_mode'
        && editedLayerChanged(before.layerTree, after.layerTree, edit)))) return true;
  }
  return false;
}
