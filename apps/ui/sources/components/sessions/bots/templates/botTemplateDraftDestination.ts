import type { BotTemplateOpenInputV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import type { BotTemplateDraftV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';

import { selectArtifactDestination, showArtifactCopyDestinationSheet } from '@/components/artifacts/owner/ArtifactCopyDestinationSheet';
import type { ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import type { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { SessionChooserModal } from '@/components/sessions/selection/SessionChooserModal';
import { sortSessionSelectionCandidates } from '@/components/sessions/selection/sortSessionSelectionCandidates';
import { Modal } from '@/modal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { storage } from '@/sync/domains/state/storageStore';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { sync } from '@/sync/sync';
import { t } from '@/text';
import { copyBotTemplateDraft, requestBotTemplateDraft } from './botTemplateDraftActions';
import { readSessionTemplateDraftRef } from './openBotTemplate';
import { prepareBotTemplateCopy } from './prepareBotTemplateCopy';

type Execution = ReturnType<typeof useMountedActionExecution>;
type Open = (address: BotTemplateOpenInputV1) => void;

function chooseBot(scope: ServerAccountScope, title: string, onSelectSession: (address: SessionAddress) => void | Promise<void>) {
    Modal.show({
        component: SessionChooserModal,
        closeOnBackdrop: true,
        props: {
            title, testID: 'bot-template-source',
            searchPlaceholder: t('screenCapture.chooser.search'),
            emptyStateLabel: t('screenCapture.chooser.empty'),
            serverIds: [scope.serverId],
            selectSessions: sessions => sortSessionSelectionCandidates(sessions.filter(session => session.serverId === scope.serverId
                && session.access?.role === 'owner' && readSessionBotV1(session.metadata?.bot)?.kind === 'bot')),
            onSelectSession, onDismiss: () => undefined,
        },
    });
}

export function showBotTemplateDraftNew(scope: ServerAccountScope, owner: ArtifactTeamOwner, execution: Execution, open: Open) {
    chooseBot(scope, t('botTemplates.createTemplate'), async ({ sessionId, serverId }) => {
        if (!execution.binding || !execution.isCurrent()) return;
        try {
            const destination = await selectArtifactDestination({ lifetime: execution.binding, purpose: 'create',
                initialOwner: owner, isCurrent: execution.isCurrent, signal: execution.getSignal() });
            if (destination.kind === 'cancelled') return;
            await sync.ensureSessionVisibleForMessageRoute(sessionId, { serverId, hydrateMessages: false, signal: execution.getSignal() });
            if (!execution.isCurrent()) return;
            const source = selectHomeQualifiedSession(storage.getState(), sessionId, serverId, getActiveServerSnapshot().serverId);
            if (!source) throw new Error('session_target_unavailable');
            const result = await requestBotTemplateDraft(execution.execute, source, serverId, destination.owner ?? undefined, open,
                Boolean(readSessionTemplateDraftRef(source, serverId)));
            if (!result.ok) throw result;
        } catch (error) {
            if (execution.isCurrent()) Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, t('botTemplates.unavailable'), { closedCodesOnly: true }));
        }
    });
}

export function showBotTemplateDraftCopy(scope: ServerAccountScope, readDraft: () => Promise<BotTemplateDraftV1>,
    open: Open, isCurrent: () => boolean) {
    chooseBot(scope, t('artifacts.browser.actions.copyTo'), ({ serverId, sessionId }) => {
        if (!isCurrent()) return;
        showArtifactCopyDestinationSheet({ scope, copy: async (owner, execution) => {
            try {
                const draft = await readDraft();
                if (!execution.isCurrent()) return false;
                const content = await prepareBotTemplateCopy(draft, owner, scope.serverId, execution);
                if (!content || !execution.isCurrent()) return false;
                const result = await copyBotTemplateDraft(execution.execute, {
                    content, owner, sourceSessionRef: { serverId, sessionId },
                    open: value => { if (execution.isCurrent()) open(value); },
                });
                if (!result.ok) throw result;
                return true;
            } catch (error) {
                if (execution.isCurrent()) Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(error, t('botTemplates.unavailable'), { closedCodesOnly: true }));
                return false;
            }
        } });
    });
}
