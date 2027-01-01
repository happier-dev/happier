import * as React from 'react';
import { readSessionStateFieldFromMetadata } from '@happier-dev/agents';
import type { BotTemplateOpenInputV1 } from '@happier-dev/protocol/bots/templates/botTemplateActionsV1';
import type { ArtifactTeamOwner } from '@/components/artifacts/owner/useArtifactOwnerChoices';
import { selectArtifactDestination } from '@/components/artifacts/owner/ArtifactCopyDestinationSheet';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useCurrentUiContextLocalCommands, type CurrentUiContextCommandInvocation,
    type CurrentUiContextLocalCommand } from '@/components/appShell/currentUiContext/CurrentUiContextCommands';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { t } from '@/text';
import { Modal } from '@/modal';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { buildBotTemplateEditorRoute, BOT_TEMPLATE_EDITOR_DESTINATION, createBotTemplateEditorDetailsTab } from './botTemplateEditorDestination';
import { useOptionalDetailsRegionTabOpener } from '@/components/appShell/panes/hooks/useAppPaneScope';
import { createSessionPaneScopeId } from '@/components/sessions/panes/sessionPaneScopeId';
import { useDestinationPaneScopeId } from '@/components/appShell/workspace/DestinationInstanceHost';
import { readSessionBotV1 } from '@happier-dev/protocol/sessions/identity/sessionBotV1';
export { buildBotTemplateEditorRoute, createBotTemplateEditorDetailsTab, readBotTemplateEditorResource } from './botTemplateEditorDestination';
export type SessionBotTemplateSource = Pick<Session, 'id' | 'metadata' | 'metadataLayoutVersion' | 'ownerMetadataView' | 'access'>;

/**
 * Every authored entry reads the owner-private address, never a whole Artifact inventory. A draft lives in its
 * Session's own Home; the stored id can be the name only the computer that wrote it uses for that Home.
 */
export function readSessionTemplateDraftRef(session: SessionBotTemplateSource, serverId: string) {
    const metadata = readSessionOwnerMetadataView(session);
    const ref = metadata ? readSessionStateFieldFromMetadata(metadata, 'intent.templateDraftRef') : null;
    return ref ? { serverId, artifactId: ref.artifactId } : null;
}

export function useOpenBotTemplate(session: SessionBotTemplateSource | null, serverId: string, registerCommand = false) {
    const sessionId = session?.id ?? '';
    const open = usePresentBotTemplate(sessionId, serverId);
    const executorOptions = React.useMemo(() => ({ openBotTemplate: open }), [open]);
    const actions = useMountedActionExecution(serverId, { executorOptions });
    const current = React.useRef(session);
    current.current = session;
    const available = session !== null && readSessionBotV1(session.metadata?.bot)?.kind === 'bot'
        && (readSessionTemplateDraftRef(session, serverId) !== null || session.access?.capabilities.submitAgentInput === true);
    const invoke = React.useCallback(async (invocation?: CurrentUiContextCommandInvocation) => {
        const source = current.current;
        if (!source) return;
        const ref = readSessionTemplateDraftRef(source, serverId);
        const execute: typeof actions.execute = (actionId, input, operation) => invocation
            ? invocation.execute(actions, actionId, input, operation) : actions.execute(actionId, input, operation);
        let owner: ArtifactTeamOwner | undefined;
        if (!ref && !invocation) {
            if (!actions.binding) return;
            const selected = await selectArtifactDestination({
                lifetime: actions.binding, purpose: 'create', isCurrent: actions.isCurrent, signal: actions.getSignal(),
            });
            if (selected.kind === 'cancelled') return;
            owner = selected.owner ?? undefined;
        }
        const result = ref ? await execute('template.open', { draftArtifactId: ref.artifactId,
            sourceSessionRef: { serverId: ref.serverId, sessionId }, presentation: 'pane' })
            : await import('./botTemplateDraftActions').then(
                ({ requestBotTemplateDraft }) => requestBotTemplateDraft(execute, source, serverId, owner),
            );
        // Taking Info's pane retires its mounted command. That cancellation says
        // nothing about the template now presented by the successor view.
        if (!result.ok && actions.isCurrent()) Modal.alert(t('common.error'), resolveActionExecutionErrorMessage(result, t('botTemplates.unavailable'), { closedCodesOnly: true }));
        return result;
    }, [actions.execute, actions.executeForCaller, actions.binding, actions.isCurrent, actions.getSignal, serverId, sessionId]);
    const commands = React.useMemo<readonly CurrentUiContextLocalCommand[]>(() => registerCommand && available ? [{ key: BOT_TEMPLATE_EDITOR_DESTINATION,
        title: t('botTemplates.giveCopy'), description: t('botTemplates.giveCopyDescription'),
        invoke: async (_input, _caller, invocation) => {
            const result = await invoke(invocation);
            return result?.ok === false ? { ok: false, code: 'denied', errorCode: result.errorCode } : { ok: true };
        } }] : [], [invoke, registerCommand, available]);
    useCurrentUiContextLocalCommands(commands);
    const touch = React.useCallback(() => invoke(), [invoke]);
    return available ? touch : null;
}

export function usePresentBotTemplate(sessionId: string, serverId: string) {
    const router = useRouter();
    const scopeId = useDestinationPaneScopeId(createSessionPaneScopeId(sessionId, serverId));
    const openDetailsTab = useOptionalDetailsRegionTabOpener();
    const open = React.useCallback(async (input: BotTemplateOpenInputV1) => {
        if (input.presentation === 'page') router.pushRetainingCurrent(buildBotTemplateEditorRoute(input) as never);
        else {
            const tab = createBotTemplateEditorDetailsTab({ artifactId: input.draftArtifactId, serverId: input.sourceSessionRef.serverId });
            openDetailsTab?.(scopeId, tab, { intent: 'pinned', start: true });
        }
    }, [router, openDetailsTab, scopeId]);
    return open;
}
