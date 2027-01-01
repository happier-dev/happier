import type { ReactNode } from 'react';
import type { MessageActionReferenceV1 } from '@happier-dev/protocol/sessions/messages/messageActionReferenceV1';
import { useScopedSharingRead } from '@/components/sharing/sharePrincipalNames';
import { readTranscriptNavigationMessagePreview } from '@/components/sessions/transcript/navigation/buildTranscriptNavigationLoadedMessages';
import { useSessionRecordingVisibility } from '@/hooks/session/useSessionListRecordingPrivacy';
import { matchesMessageActionReference, readMessageActionTranscriptRow } from '@/sync/api/session/sessionMessageActionReference';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { isSessionContentReadable, readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import { readSessionRowPresentationAgentId } from '@/sync/domains/session/presentation/readSessionPresentationAgentId';
import { useStorage } from '@/sync/domains/state/storage';
import { useMessage, useResolvedSessionMessageRouteId } from '@/sync/store/hooks';
import { t } from '@/text';
import type { ApprovalFieldsPresentation } from './approvalFieldRows';
import { useApprovalSessionReading } from './useApprovalSessionReading';

const readTranscriptScope = (state: { sessionLocalStateScope: Parameters<typeof areServerAccountScopesEqual>[0] }) => state.sessionLocalStateScope;

export function MessageActionApprovalFields({ presentation, reference, serverId, homeUnavailable, children }: Readonly<{
    presentation: ApprovalFieldsPresentation;
    reference: MessageActionReferenceV1;
    serverId: string | null;
    homeUnavailable?: boolean;
    children: (presentation: ApprovalFieldsPresentation) => ReactNode;
}>) {
    const { resolution, binding } = useServerCredentialAccountScopeBinding(serverId);
    const { name, session } = useApprovalSessionReading(serverId, reference.sessionId, resolution, { exactRead: true, homeUnavailable });
    const isRecordingVisible = useSessionRecordingVisibility();
    const isReadable = binding !== null && binding.isCurrent()
        && isRecordingVisible({ serverId, sessionId: reference.sessionId })
        && session?.access?.capabilities.readTranscript === true
        && isSessionContentReadable(readSessionContentAvailability(session));
    const transcriptScope = useStorage(readTranscriptScope, { sessionLocalStateScope: true });
    const cachedSessionId = isReadable && areServerAccountScopesEqual(transcriptScope, binding.scope) ? reference.sessionId : '';
    const cachedMessageId = useResolvedSessionMessageRouteId(cachedSessionId, `server:${reference.messageId}`);
    const cached = useMessage(cachedSessionId, cachedMessageId ?? reference.messageId);
    const mode = isReadable ? session.encryptionMode : undefined;
    const agentId = isReadable ? readSessionRowPresentationAgentId(session) : null;
    const remote = useScopedSharingRead(!cached && mode ? JSON.stringify([reference.sessionId, reference.messageId, reference.observedRevision, mode, agentId]) : null,
        serverId, (scope, signal, isCurrent) => mode
            ? readMessageActionTranscriptRow({ scope, signal, isCurrent, reference, mode, agentId }) : Promise.resolve([]));
    const messages = cached
        ? (matchesMessageActionReference(cached.messageActionReference, reference) ? [cached] : [])
        : remote.value ?? [];
    let preview: string | null = null;
    for (const message of messages) {
        preview = readTranscriptNavigationMessagePreview(message, undefined, session?.ownerAccountId);
        if (preview) break;
    }
    const message = preview?.replace(/\s*[\r\n]+\s*/g, ' ')
        ?? (remote.resolving ? t('common.loading') : t('common.unavailable'));
    return children({ ...presentation, rows: [
        ...(name ? [{ kind: 'value' as const, path: 'messageSubject.session', title: t('settings.session'), value: name, lead: true }] : []),
        { kind: 'value', path: 'messageSubject.message', title: t('common.message'), value: message, singleLine: true, lead: true },
        ...presentation.rows,
    ] });
}
