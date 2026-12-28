import type { EntityDropPreviewV1, EntityDropReasonV1 } from '@happier-dev/protocol/plugins/ui';
import type { SessionSpaceMembershipSetInputV1 } from '@happier-dev/protocol/actions';

import { t } from '@/text';
import type { SessionListDropPlacement } from '../drag/resolveSessionListEntityDrop';
import type { SessionListTreeRowMetadata } from '../drop-resolution/sessionListTreeTypes';
import { ENTITY_DROP_UNCHANGED_CODES } from '@/components/ui/treeDragDrop/entityDropNoChange';

/**
 * The words of a Session-list drop (DnD lab E1): what releasing does and its limit, or why the place
 * refuses it. The Session domain resolver decides (`drag/resolveSessionListEntityDrop`); this is the
 * one place that words its previews and reasons; the shared outcome presenter
 * (`ui/treeDragDrop/ui/entityDropOutcome`) turns them into the carried card, the docked keyboard
 * preview and the screen-reader announcement alike.
 *
 * `preview.verb` is the complete localized phrase naming the target ("Put under Fix settings modal
 * remount"), so every locale keeps its own word order; `preview.target` is the target's bare name.
 */

export type SessionListDropTargetPreview =
    | Readonly<{ kind: 'space-membership'; spaceName: string; operation: SessionSpaceMembershipSetInputV1['operation'] }>
    | Readonly<{ kind: 'put-under'; leadName: string }>
    | Readonly<{ kind: 'reorder'; edge: 'above' | 'below'; siblingName: string }>
    /** `sessions`: how many Sessions the drop files; a carried folder files none, so nothing "keeps running". */
    | Readonly<{ kind: 'folder'; folderName: string; sessions?: number }>
    /** A section member dropped back on its own project: it leaves the section, nothing else changes. */
    | Readonly<{ kind: 'project'; sessions?: number }>
    | Readonly<{ kind: 'top-level' }>;

export function describeSessionListDropPreview(target: SessionListDropTargetPreview): EntityDropPreviewV1 {
    switch (target.kind) {
        case 'space-membership':
            return {
                verb: target.operation === 'add' ? t('sessionsList.spacesMembershipAddToNamed', { name: target.spaceName })
                    : target.operation === 'move' ? t('sessionsList.spacesMembershipMoveToNamed', { name: target.spaceName })
                        : t('sessionsList.spacesMembershipRemoveFromNamed', { name: target.spaceName }),
                target: target.spaceName,
                consequence: target.operation === 'add' ? t('entityDragDrop.preview.folderDetail')
                    : t('sessionsList.spacesMembershipSmartMayRemain'),
            };
        case 'put-under':
            return {
                glyph: 'nest',
                verb: t('entityDragDrop.preview.putUnder', { target: target.leadName }),
                target: target.leadName,
                consequence: t('entityDragDrop.preview.putUnderDetail'),
            };
        case 'reorder':
            return {
                glyph: target.edge,
                verb: target.edge === 'above'
                    ? t('entityDragDrop.preview.moveAbove', { target: target.siblingName })
                    : t('entityDragDrop.preview.moveBelow', { target: target.siblingName }),
                target: target.siblingName,
                consequence: t('entityDragDrop.preview.orderDetail'),
            };
        case 'folder': {
            const sessions = target.sessions ?? 1;
            return {
                glyph: 'folder',
                verb: t('entityDragDrop.preview.moveToFolder', { folder: target.folderName }),
                target: target.folderName,
                ...(sessions > 0 ? { consequence: sessions > 1
                    ? t('sessionsList.selectionA11ySelectedCount', { count: sessions }) : t('entityDragDrop.preview.folderDetail') } : {}),
            };
        }
        case 'project':
            return {
                glyph: 'folder',
                verb: t('sessionsList.moveToWorkspaceRoot'),
                target: t('sessionsList.moveToWorkspaceRoot'),
                consequence: (target.sessions ?? 1) > 1
                    ? t('sessionsList.selectionA11ySelectedCount', { count: target.sessions! }) : t('entityDragDrop.preview.leaveSectionDetail'),
            };
        case 'top-level':
            return {
                glyph: 'topLevel',
                verb: t('entityDragDrop.preview.moveToTopLevel'),
                target: t('entityDragDrop.keyboard.topLevel'),
                consequence: t('entityDragDrop.preview.topLevelDetail'),
            };
    }
}

/** Words the resolver's placement. A Session filed nowhere goes back to its Project; a folder goes to the top level. */
export function describeSessionListPlacementPreview(placement: SessionListDropPlacement,
    rowName: (row: SessionListTreeRowMetadata) => string): EntityDropPreviewV1 {
    if (placement.kind === 'put-under') return describeSessionListDropPreview({ kind: 'put-under', leadName: rowName(placement.lead) });
    if (placement.kind === 'membership' && placement.folder) {
        return describeSessionListDropPreview({ kind: 'folder', folderName: rowName(placement.folder), sessions: placement.sessionIds.length });
    }
    if (placement.kind === 'membership' && placement.source.kind === 'session') {
        return describeSessionListDropPreview({ kind: 'project', sessions: placement.sessionIds.length });
    }
    if (placement.kind === 'order' && placement.sibling) {
        return describeSessionListDropPreview({ kind: 'reorder', edge: placement.edge, siblingName: rowName(placement.sibling) });
    }
    return describeSessionListDropPreview({ kind: 'top-level' });
}

/** The refusal headline when the place is a Session that will not take reports. */
export function describeSessionListRefusedPutUnder(leadName: string): EntityDropPreviewV1 {
    return { glyph: 'refused', verb: t('entityDragDrop.preview.cantPutUnder', { target: leadName }), target: leadName };
}

/** The list's code for a pointer over no row or zone; it carries no refusal to say. */
export const SESSION_LIST_NO_TARGET_CODE = 'no-target';

function reasonMessage(code: string): string {
    if (ENTITY_DROP_UNCHANGED_CODES.has(code)) return t('entityDragDrop.reasons.noChange');
    switch (code) {
        case 'no-row-above': return t('entityDragDrop.reasons.noRowAbove');
        case 'read': return t('entityDragDrop.reasons.read');
        case 'input': return t('entityDragDrop.reasons.input');
        case 'pairwise': return t('entityDragDrop.reasons.pairwise');
        case 'cycle':
        case 'manager_cycle':
            return t('entityDragDrop.reasons.cycle');
        case 'already_under': return t('entityDragDrop.reasons.alreadyUnder');
        case 'archived': return t('entityDragDrop.reasons.archived');
        case 'different_home':
            return t('entityDragDrop.reasons.differentHome');
        case 'scope-mismatch':
            return t('entityDragDrop.surface.scopeMismatch');
        case 'unavailable':
        case 'admission-unavailable':
            return t('entityDragDrop.reasons.unavailable');
        case 'date-ordering-mode':
        case 'ordering-mode':
            return t('entityDragDrop.reasons.dateOrder');
        case 'descendant-cycle': return t('entityDragDrop.reasons.descendantCycle');
        case 'max-depth-exceeded': return t('entityDragDrop.reasons.maxDepth');
        // The tree's structural blocks: each says why, so a refusal never reads "can't · can't".
        case 'folder_project_mismatch': return t('entityDragDrop.reasons.otherGroup');
        case 'folder_scope_mismatch': return t('entityDragDrop.reasons.folderScope');
        case 'invalid-parent-folder':
        case 'leaf-cannot-be-parent': return t('entityDragDrop.reasons.cantHold');
        case 'workspace-scope-mismatch':
        case 'unsupported-item': return t('entityDragDrop.reasons.fixedItem');
        case 'scope-unavailable': return t('entityDragDrop.reasons.unavailable');
        case 'feature-disabled': return t('entityDragDrop.reasons.foldersOff');
        case 'target-retired':
        case 'source-retired':
        case 'target-missing':
        case 'source-missing':
        case 'session-not-found':
        case 'folder_not_found':
        case 'container-missing':
            return t('entityDragDrop.reasons.gone');
        default:
            return t('entityDragDrop.reasons.generic');
    }
}

export function describeSessionListDropReason(code: string): EntityDropReasonV1 {
    return { code, message: reasonMessage(code) };
}
