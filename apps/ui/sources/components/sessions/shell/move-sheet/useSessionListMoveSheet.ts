import * as React from 'react';
import type { EntityDropOutcomeV1 } from '@happier-dev/protocol/plugins/ui';
import type { EntityDragDropRuntime } from '@/components/ui/treeDragDrop';
import { Modal } from '@/modal';
import { isComposerEntityDropDestination } from '@/components/ui/treeDragDrop/useEntityDragChooser';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import type { SessionListFolderMoveChoices } from './SessionListMoveSheet';

type SessionListMoveSheetSource = Readonly<{ sourceId: string; dispose: () => void }>;
export type OpenSessionListMoveSheetParams = Readonly<{
    sourceLabel: string;
    runtime: EntityDragDropRuntime;
    prepareSource: () => SessionListMoveSheetSource | null;
    composerOnly?: boolean;
    signal?: AbortSignal;
    /** Limits the sheet to the destinations one operation offers (a list's own Move to section). */
    includeDestination?: (destination: Readonly<{ targetId: string; destination?: unknown }>) => boolean;
    folderChoices?: SessionListFolderMoveChoices;
    /** What the search looks through, when it isn't sections and folders. */
    searchPlaceholder?: string;
}>;
export type UseSessionListMoveSheetResult = Readonly<{ openMoveSheet: (params: OpenSessionListMoveSheetParams) => Promise<EntityDropOutcomeV1 | null> }>;

export function useSessionListMoveSheet(): UseSessionListMoveSheetResult {
    const openMoveSheet = React.useCallback(async (params: OpenSessionListMoveSheetParams) => {
        let source: SessionListMoveSheetSource | null = null;
        try {
            if (params.signal?.aborted) return null;
            source = params.prepareSource();
            if (!source) {
                Modal.alert(t('sessionsList.moveToFolder'), t('sessionsList.moveSheetEmpty'));
                return null;
            }
            const sourceId = source.sourceId;
            if (params.composerOnly) {
                const open = params.runtime.getDestinations(sourceId)
                    .filter(entry => entry.admission.status === 'allowed' && isComposerEntityDropDestination(entry));
                // One composer leaves nothing to choose.
                if (open.length === 1) return await params.runtime.perform(sourceId, open[0]!.targetId, open[0]!.destination);
            }
            const { SessionListMoveSheet } = await import('./SessionListMoveSheet');
            if (params.signal?.aborted) return null;
            return await new Promise<EntityDropOutcomeV1 | null>(resolve => {
                let settled = false;
                let modalId: string | null = null;
                const settle = (outcome: EntityDropOutcomeV1 | null) => {
                    if (settled) return;
                    settled = true;
                    params.signal?.removeEventListener('abort', cancel);
                    if (modalId) Modal.hide(modalId);
                    resolve(outcome);
                };
                const cancel = () => settle(null);
                modalId = Modal.show({ component: SessionListMoveSheet,
                    chrome: { kind: 'card', title: params.composerOnly ? t('entityDragDrop.composer.mentionInComposer') : t('sessionsList.moveSheetTitle', { item: params.sourceLabel }) },
                    closeOnBackdrop: true, onRequestClose: () => settle(null),
                    props: { sourceLabel: params.sourceLabel, runtime: params.runtime, sourceId, composerOnly: params.composerOnly,
                        includeDestination: params.includeDestination, folderChoices: params.folderChoices,
                        searchPlaceholder: params.searchPlaceholder, onComplete: settle, onCancel: () => settle(null) },
                });
                params.signal?.addEventListener('abort', cancel, { once: true });
                if (params.signal?.aborted) cancel();
            });
        } catch (error) {
            Modal.alert(t('common.error'), error instanceof HappyError ? error.message : t('errors.unknownError'));
            return null;
        } finally {
            source?.dispose();
        }
    }, []);
    return { openMoveSheet };
}
