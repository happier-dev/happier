import * as React from 'react';
import { Platform, type View } from 'react-native';
import { CREW_UPDATE_ACTION_ID_V1 } from '@happier-dev/protocol/sessions';
import type { EntityDragScopeV1, EntityDropAdmissionV1, EntityDropOutcomeV1 } from '@happier-dev/protocol/plugins/ui';

import { useSessionListMoveSheet } from '@/components/sessions/shell/move-sheet/useSessionListMoveSheet';
import {
    useEntityDragDropRuntime, useEntityDragSource, useEntityDragSourceState, useEntityDropTarget, useEntityDropTargetState,
} from '@/components/ui/treeDragDrop/entityDragDropHooks';
import { useDragSessionWindowBounds } from '@/components/ui/treeDragDrop/registry/useDragSessionWindowBounds';
import { useEntityDragDomBinding, useEntityDropDomBinding } from '@/components/ui/treeDragDrop/useEntityDragDomBinding';
import type { EntityDropResolveContext } from '@/components/ui/treeDragDrop/entityDragDropTypes';
import type { TreeInstruction } from '@/components/ui/treeDragDrop/treeDragDropTypes';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import { acceptsCrewChildren, crewBranch, resolveCrewMove, type CrewRows } from './crewRows';
import type { CrewActionFailure } from './crewEditorActions';

type Place = 'before' | 'inside' | 'after';
type MoveInstruction = Extract<TreeInstruction, { kind: 'nest-into' | 'reorder-before' | 'reorder-after' }>;

export type CrewRowDragContext = Readonly<{
    scope: EntityDragScopeV1 | null;
    editorId: string;
    rows: CrewRows;
    depthLimit: number | null;
    drop: (rowId: string, instruction: MoveInstruction) => Promise<CrewActionFailure | null>;
}>;

const KINDS = ['crew-row'] as const;
const PLACES = ['before', 'inside', 'after'] as const;
const INACTIVE_SCOPE = { serverId: 'unavailable', accountId: 'unavailable' };
const isPlace = (value: unknown): value is Place => value === 'before' || value === 'inside' || value === 'after';
const isMove = (instruction: TreeInstruction): instruction is MoveInstruction =>
    instruction.kind === 'nest-into' || instruction.kind === 'reorder-before' || instruction.kind === 'reorder-after';

const labels = {
    before: (name: string) => t('crews.beforeRow', { name }),
    inside: (name: string) => t('crews.underRow', { name }),
    after: (name: string) => t('crews.afterRow', { name }),
};
const glyphs = { before: 'above', inside: 'nest', after: 'below' } as const;

export function useCrewRowDrag(context: CrewRowDragContext, rowId: string, title: string, isLead: boolean, editable: boolean) {
    const runtime = useEntityDragDropRuntime();
    const { openMoveSheet } = useSessionListMoveSheet();
    const hostRef = React.useRef<React.ComponentRef<typeof View> | null>(null);
    const { getBounds, measure, onLayout } = useDragSessionWindowBounds(runtime, hostRef);
    const sourceId = JSON.stringify(['crew-row', context.editorId, rowId]);
    const scope = context.scope ?? INACTIVE_SCOPE;
    const enabled = editable && context.scope !== null;
    const canDrag = enabled && !isLead;
    const source = useEntityDragSourceState(runtime, sourceId);
    const target = useEntityDropTargetState(runtime, sourceId);
    const dragRef = useEntityDragDomBinding({
        runtime, sourceId, enabled: canDrag, describe: () => title,
    });
    const dropRef = useEntityDropDomBinding(enabled ? runtime : undefined);
    const setHostRef = React.useCallback((node: React.ComponentRef<typeof View> | null) => {
        hostRef.current = node;
        dropRef(node);
    }, [dropRef]);

    useEntityDragSource(runtime, {
        id: sourceId, scope, getBounds,
        getItem: () => canDrag ? { kind: 'crew-row', scope, editorId: context.editorId, rowId } : null,
        isCurrent: () => canDrag,
        describe: () => ({ title }),
    }, canDrag);

    const blocked = (code: string, message: string): EntityDropAdmissionV1 => ({ status: 'refused', reason: { code, message } });
    const resolve = ({ item, pointer, destination, hitBounds }: EntityDropResolveContext) => {
        if (item.kind !== 'crew-row' || item.editorId !== context.editorId) return null;
        const bounds = hitBounds ?? getBounds();
        const place = isPlace(destination) ? destination : pointer && bounds ? { pointer, bounds } : null;
        return place ? resolveCrewMove(context.rows, item.rowId, rowId, place, context.depthLimit) : null;
    };

    useEntityDropTarget(runtime, {
        id: sourceId, scope, acceptedKinds: KINDS, getBounds, measureBounds: measure,
        isCurrent: () => enabled,
        // Move to… chooses whom a row reports to: one line per member that can have one. Only a list without a lead,
        // where no row stands for its top, still names the places around each row.
        listDestinations: item => {
            if (item.kind !== 'crew-row' || item.editorId !== context.editorId) return [];
            if (crewBranch(context.rows, item.rowId).some(entry => entry.row.rowId === rowId)) return [];
            if (context.rows.ordered[0]?.depth !== 0) return PLACES.map(place => ({ destination: place, label: labels[place](title) }));
            const own = context.rows.byId.get(rowId)?.row;
            return own && acceptsCrewChildren(own) ? [{ destination: 'inside', label: title, group: t('crews.reportTo') }] : [];
        },
        resolve: dropContext => {
            const moved = dropContext.item.kind === 'crew-row' ? context.rows.byId.get(dropContext.item.rowId) : undefined;
            if (dropContext.destination === 'inside' && moved && (moved.row.parentRowId ?? context.rows.ordered[0]?.row.rowId) === rowId)
                return blocked('same-position', t('crews.cannotMove'));
            const instruction = resolve(dropContext);
            if (!instruction || !isMove(instruction)) {
                if (instruction?.kind === 'blocked' && instruction.reason === 'max-depth-exceeded')
                    return blocked(instruction.reason, t('crews.depthExceeded'));
                return blocked(instruction?.kind === 'blocked' ? instruction.reason : 'no-target', t('crews.cannotMove'));
            }
            const place = instruction.kind === 'nest-into' ? 'inside' : instruction.kind === 'reorder-before' ? 'before' : 'after';
            return { status: 'allowed', effect: {
                actionId: CREW_UPDATE_ACTION_ID_V1,
                input: place,
                preview: { verb: labels[place](title), target: title, glyph: glyphs[place] },
            } };
        },
        getDestinationKey: (_context, admission) => typeof admission.effect.input === 'string' ? admission.effect.input : null,
        execute: async (_effect, dropContext): Promise<EntityDropOutcomeV1> => {
            const instruction = resolve(dropContext);
            if (dropContext.item.kind !== 'crew-row' || !instruction || !isMove(instruction))
                return { status: 'refused', reason: { code: 'no-target', message: t('crews.cannotMove') } };
            const failure = await context.drop(dropContext.item.rowId, instruction);
            return failure ? { status: 'refused', reason: {
                code: failure.errorCode, message: presentActionExecutionFailure(failure, t('crews.saveFailed')).reason,
            } } : { status: 'applied' };
        },
    });

    const open = () => {
        if (!canDrag) return;
        void openMoveSheet({ runtime, sourceLabel: title, searchPlaceholder: t('crews.searchCrew'), prepareSource: () => ({ sourceId, dispose: () => {} }) });
    };
    return {
        setHostRef, onLayout, dragRef,
        open: canDrag ? open : undefined, active: source.active,
        pointerPlace: target?.phase === 'carrying' && isPlace(target.destinationKey) ? target.destinationKey : null,
        webPointer: Platform.OS === 'web',
    };
}
