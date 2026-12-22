import type { EntityDropEffectV1 } from '@happier-dev/protocol/plugins/ui';
import * as React from 'react';

import { announceAccessibilityMessage } from '@/components/ui/accessibility/announceAccessibilityMessage';
import type { BlockedReason, TreeDropResult } from '@/components/ui/treeDragDrop';
import { t } from '@/text';
import type {
    SessionListInstructionBlockReason,
    SessionListTreeDropResult,
} from '../drop-resolution/sessionListTreeTypes';
import { describeSessionListDropReason } from '../dropPreview/sessionListDropPresentation';

export type SessionListA11yAnnouncementSubject = Readonly<{
    label: string;
}>;

export type SessionListA11yDropAnnouncement = SessionListA11yAnnouncementSubject & Readonly<{
    destinationLabel?: string | null;
    result: TreeDropResult | SessionListTreeDropResult;
}>;

export type UseSessionListA11yAnnouncementsResult = Readonly<{
    announcePickedUp: (subject: SessionListA11yAnnouncementSubject) => void;
    announceCancelled: (subject: SessionListA11yAnnouncementSubject) => void;
    announceDropResult: (announcement: SessionListA11yDropAnnouncement) => void;
    announceDropResultAfterCommit: (
        committed: Promise<boolean>,
        announcement: SessionListA11yDropAnnouncement,
    ) => Promise<void>;
    /** A keyboard move that was applied: the row and where it went, from the effect the dock previewed. */
    announceStagedDropAfterCommit: (committed: Promise<boolean>, drop: SessionListA11yAnnouncementSubject & Readonly<{ effect: EntityDropEffectV1 }>) => Promise<void>;
    announceSelectionCount: (announcement: Readonly<{ count: number }>) => void;
}>;

function formatBlockedReason(reason: BlockedReason): string {
    switch (reason) {
        case 'descendant-cycle':
            return t('sessionsList.dragA11yBlockedDescendantCycle');
        case 'leaf-cannot-be-parent':
            return t('sessionsList.dragA11yBlockedLeafCannotBeParent');
        case 'max-depth-exceeded':
            return t('sessionsList.dragA11yBlockedMaxDepth');
        case 'same-position':
            return t('sessionsList.dragA11yBlockedSamePosition');
        case 'workspace-scope-mismatch':
            return t('sessionsList.dragA11yBlockedWorkspaceScope');
        case 'no-target':
        default:
            return t('sessionsList.dragA11yBlockedNoTarget');
    }
}

function formatSessionListBlockReason(reason: SessionListInstructionBlockReason): string {
    switch (reason) {
        case 'folder_project_mismatch':
        case 'folder_scope_mismatch':
        case 'scope-mismatch':
        case 'no-row-above':
            return describeSessionListDropReason(reason).message;
        case 'feature-disabled':
            return t('sessionsList.dragA11yBlockedFeatureDisabled');
        case 'scope-unavailable':
        case 'unsupported-item':
        default:
            return t('sessionsList.dragA11yBlockedUnsupportedItem');
    }
}

function formatDropAnnouncement(input: SessionListA11yDropAnnouncement): string {
    const destination = input.destinationLabel ?? '';
    switch (input.result.instruction.kind) {
        case 'reorder-before':
        case 'reorder-after':
            return t('sessionsList.dragA11yDroppedReorder', {
                item: input.label,
                destination,
            });
        case 'nest-into':
            return t('sessionsList.dragA11yDroppedNest', {
                item: input.label,
                destination,
            });
        case 'move-to-root':
            return t('sessionsList.dragA11yDroppedRoot', {
                item: input.label,
                destination,
            });
        case 'blocked':
            return t('sessionsList.dragA11yBlocked', {
                item: input.label,
                reason: 'sessionListBlockReason' in input.result && input.result.sessionListBlockReason
                    ? formatSessionListBlockReason(input.result.sessionListBlockReason)
                    : formatBlockedReason(input.result.instruction.reason),
            });
        case 'idle':
        default:
            return t('sessionsList.dragA11yCancelled', { item: input.label });
    }
}

export function useSessionListA11yAnnouncements(): UseSessionListA11yAnnouncementsResult {
    const announcePickedUp = React.useCallback((subject: SessionListA11yAnnouncementSubject) => {
        announceAccessibilityMessage(t('sessionsList.dragA11yPickedUp', { item: subject.label }));
    }, []);

    const announceCancelled = React.useCallback((subject: SessionListA11yAnnouncementSubject) => {
        announceAccessibilityMessage(t('sessionsList.dragA11yCancelled', { item: subject.label }));
    }, []);

    const announceDropResult = React.useCallback((drop: SessionListA11yDropAnnouncement) => {
        announceAccessibilityMessage(formatDropAnnouncement(drop));
    }, []);

    const announceDropResultAfterCommit = React.useCallback(async (
        committed: Promise<boolean>,
        drop: SessionListA11yDropAnnouncement,
    ) => {
        if (!await committed) return;
        announceAccessibilityMessage(formatDropAnnouncement(drop));
    }, []);

    const announceStagedDropAfterCommit = React.useCallback(async (
        committed: Promise<boolean>,
        { label, effect }: SessionListA11yAnnouncementSubject & Readonly<{ effect: EntityDropEffectV1 }>,
    ) => {
        if (!await committed) return;
        // Out of every folder the preview's words are the whole effect ("Back to project"), with no place to name.
        if (effect.preview.verb === effect.preview.target) {
            announceAccessibilityMessage(`${label}. ${effect.preview.verb}`);
            return;
        }
        const drop = { item: label, destination: effect.preview.target };
        announceAccessibilityMessage(effect.actionId === 'session.organization.move' || effect.actionId === 'session.folders.reorder'
            ? t('sessionsList.dragA11yDroppedReorder', drop) : t('sessionsList.dragA11yDroppedNest', drop));
    }, []);

    const announceSelectionCount = React.useCallback((selection: Readonly<{ count: number }>) => {
        announceAccessibilityMessage(t('sessionsList.selectionA11ySelectedCount', { count: selection.count }));
    }, []);

    return React.useMemo(() => ({
        announcePickedUp,
        announceCancelled,
        announceDropResult,
        announceDropResultAfterCommit,
        announceStagedDropAfterCommit,
        announceSelectionCount,
    }), [announceCancelled, announceDropResult, announceDropResultAfterCommit, announcePickedUp, announceSelectionCount, announceStagedDropAfterCommit]);
}
