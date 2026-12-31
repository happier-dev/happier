import * as React from 'react';

import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { retryableLazy } from '@/components/ui/performance/retryableLazy';
import { Modal } from '@/modal';
import { t } from '@/text';

import type { SessionFolderAdoptionResult, SessionFolderLeadIntent } from './adoptSessionFolderUnderLead';
import type { MakeCoordinatorDialogProps } from './MakeCoordinatorDialogBody';

const LazyMakeCoordinatorDialogBody = retryableLazy(() =>
    import('./MakeCoordinatorDialogBody').then((module) => ({
        default: module.MakeCoordinatorDialogBody,
    })),
);

/**
 * The notice a finished Make coordinator leaves (also drawn by `/dev/work-sections?scene=states`). Coordinator is
 * derived from the Follow relation (Z1): with no rule on, the session is only set up until it manages a session.
 */
export function publishMakeCoordinatorNotice(input: Readonly<{ serverId: string; sessionId: string; name: string; ruleOn: boolean }>) {
    publishPresentationNotice({
        key: `session-coordinator:${input.serverId}:${input.sessionId}`,
        severity: 'info',
        message: input.ruleOn
            ? t('sessionCoordinator.make.done', { name: input.name })
            : t('sessionCoordinator.make.doneNoRule', { name: input.name }),
        emphasis: input.name,
    });
}

/**
 * "Make coordinator…" (C1 §6, lab P3 M/M1/M2/MA): one dialog that shows what will happen and asks only what it
 * can't answer for you. Role, Managed by, where to keep it and what it hears about start from Settings →
 * Coordination; Protocol prepares the suggestions and the one `session.coordinator.enable` Action applies the
 * ordinary pieces (role, Bot/pin, manager, rule follows) and reports each one.
 */
export function MakeCoordinatorDialog(props: MakeCoordinatorDialogProps) {
    return (
        <React.Suspense fallback={null}>
            <LazyMakeCoordinatorDialogBody {...props} />
        </React.Suspense>
    );
}

export function showMakeCoordinatorDialog(params: Pick<MakeCoordinatorDialogProps, 'sessionId' | 'serverId' | 'onCoordinatorReady'>): void {
    Modal.show({ component: MakeCoordinatorDialog, props: params });
}

/** The folder surface names its folder and candidate; Make coordinator owns when the lead is ready. */
export function showFolderLeadCoordinatorDialog(input: Readonly<{
    folder: SessionFolderLeadIntent;
    sessionId: string;
    onSettled: (result: SessionFolderAdoptionResult) => void;
}>): void {
    showMakeCoordinatorDialog({
        sessionId: input.sessionId,
        serverId: input.folder.serverId,
        onCoordinatorReady: async lead => {
            const { adoptSessionFolderUnderLead } = await import('./adoptSessionFolderUnderLead');
            input.onSettled(await adoptSessionFolderUnderLead(input.folder, async () => lead));
        },
    });
}
