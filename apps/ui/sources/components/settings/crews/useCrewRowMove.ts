import * as React from 'react';
import { I18nManager } from 'react-native';
import { resolveHappierStagedMoveKey } from '@happier-dev/plugin-ui/presentation';
import type { EntityDragGripKeyEvent } from '@/components/ui/treeDragDrop/ui/EntityReleasePreview';
import { beginTreeStagedMove, stepTreeStagedMove, treeStagedPlace, type TreeStagedMoveState } from '@/components/ui/treeDragDrop/treeStagedMove';
import type { TreeInstruction } from '@/components/ui/treeDragDrop/treeDragDropTypes';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { crewBranch, resolveCrewMove, type CrewRows } from './crewRows';

export function useCrewRowMove(rows: CrewRows, depthLimit: number | null, onDrop: (rowId: string, instruction: TreeInstruction) => void) {
    const [staged, setStaged] = React.useState<{ rowId: string; state: TreeStagedMoveState } | null>(null);
    const candidatesFor = (rowId: string) => {
        const excluded = new Set(crewBranch(rows, rowId).map(entry => entry.row.rowId));
        return rows.ordered.filter(entry => !excluded.has(entry.row.rowId))
            .map(entry => ({ rowId: entry.row.rowId, itemIndex: entry.index }));
    };

    const instructionFor = (rowId: string, state: TreeStagedMoveState): TreeInstruction => {
        const candidates = candidatesFor(rowId);
        const place = treeStagedPlace(candidates, state);
        if (place.kind === 'under') return resolveCrewMove(rows, rowId, place.rowId, 'inside', depthLimit);
        if (place.kind === 'top-level') {
            const lead = rows.ordered[0];
            return lead?.depth === 0
                ? resolveCrewMove(rows, rowId, lead.row.rowId, 'inside', depthLimit)
                : resolveCrewMove(rows, rowId, candidates[0]?.rowId ?? '', 'before', depthLimit);
        }
        if (place.kind === 'line') {
            const below = place.slot > state.originSlot;
            const target = candidates[below ? place.slot - 1 : place.slot];
            if (target) return resolveCrewMove(rows, rowId, target.rowId, below ? 'after' : 'before', depthLimit);
        }
        return place.kind === 'blocked' ? { kind: 'blocked', reason: 'no-target' } : { kind: 'idle' };
    };

    const onKeyDown = useEventCallback((rowId: string, event: EntityDragGripKeyEvent) => {
        const active = staged?.rowId === rowId ? staged : null;
        const intent = resolveHappierStagedMoveKey({ key: event.key, staged: active !== null, repeat: event.repeat, rtl: I18nManager.isRTL });
        if (!intent) return false;
        const row = rows.byId.get(rowId);
        if (!row || row.depth === 0) return false;
        event.preventDefault();
        event.stopPropagation();
        if (intent === 'pickUp') {
            setStaged({ rowId, state: beginTreeStagedMove(candidatesFor(rowId), row.index) });
        } else if (intent === 'drop' || intent === 'cancel') {
            if (!active) return true;
            setStaged(null);
            if (intent === 'drop') onDrop(rowId, instructionFor(rowId, active.state));
        } else if (active) {
            setStaged({ rowId, state: stepTreeStagedMove(candidatesFor(rowId), active.state, intent, true) });
        }
        return true;
    });

    return { staged, instruction: staged ? instructionFor(staged.rowId, staged.state) : null, onKeyDown };
}
