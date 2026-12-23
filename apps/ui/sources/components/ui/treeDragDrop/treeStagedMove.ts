import type { HappierStagedMoveKeyIntent } from '@happier-dev/plugin-ui/presentation';

type Candidate = Readonly<{ rowId: string; itemIndex: number }>;

export type TreeStagedMoveState = Readonly<{
    slot: number;
    originSlot: number;
    mode: 'line' | 'under' | 'top-level';
}>;

export type TreeStagedPlace =
    | Readonly<{ kind: 'origin' }>
    | Readonly<{ kind: 'line'; slot: number }>
    | Readonly<{ kind: 'under'; rowId: string }>
    | Readonly<{ kind: 'blocked'; reason: 'no-row-above' }>
    | Readonly<{ kind: 'top-level' }>;

export function treeStagedPlace(rows: readonly Candidate[], state: TreeStagedMoveState): TreeStagedPlace {
    if (state.mode === 'top-level') return { kind: 'top-level' };
    if (state.mode === 'under') {
        const above = rows[state.slot - 1];
        return above ? { kind: 'under', rowId: above.rowId } : { kind: 'blocked', reason: 'no-row-above' };
    }
    return state.slot === state.originSlot ? { kind: 'origin' } : { kind: 'line', slot: state.slot };
}

export function beginTreeStagedMove(rows: readonly Candidate[], sourceIndex: number) {
    const after = rows.findIndex(row => row.itemIndex > sourceIndex);
    const originSlot = after < 0 ? rows.length : after;
    const state: TreeStagedMoveState = { slot: originSlot, originSlot, mode: 'line' };
    return { ...state, place: treeStagedPlace(rows, state) };
}

export function stepTreeStagedMove(rows: readonly Candidate[], state: TreeStagedMoveState,
    intent: Extract<HappierStagedMoveKeyIntent, 'previous' | 'next' | 'in' | 'out'>, canMoveToRoot: boolean) {
    let next = state;
    switch (intent) {
        case 'previous':
        case 'next': {
            const slot = Math.max(0, Math.min(rows.length, state.slot + (intent === 'next' ? 1 : -1)));
            next = { ...state, slot, mode: 'line' };
            break;
        }
        case 'in':
            if (state.mode === 'line') next = { ...state, mode: 'under' };
            break;
        case 'out':
            if (state.mode === 'under') next = { ...state, mode: 'line' };
            else if (state.mode === 'line' && canMoveToRoot) next = { ...state, mode: 'top-level' };
            break;
    }
    return { ...next, place: treeStagedPlace(rows, next) };
}
