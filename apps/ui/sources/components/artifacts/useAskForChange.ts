import * as React from 'react';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { useSessionMachineAccessRemoved } from '@/components/sessions/access/sessionMachineAccessRemoved';
import { planComposerReferenceInsertion } from '@/components/sessions/composer/composerReferenceInsertion';
import {
    applySessionDraftComposerTransaction, isSessionComposerClosed, readSessionDraftComposerSnapshot,
    readMountedComposerPresentationSnapshot,
    requestRegisteredSessionComposerFocus, subscribeComposerPresentationTarget,
} from '@/components/sessions/presentation/sessionComposerPresentationTargets';
import { buildScopedSessionRouteHref } from '@/hooks/session/sessionRouteServerScope';
import { buildComposerEntityReferenceSelection } from '@/sync/domains/input/composerReferenceSelection';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { canSendUserMessageToSession } from '@/sync/domains/session/input/sessionMessageSendEligibility';
import { useSession } from '@/sync/domains/state/storage';
import { t } from '@/text';

/**
 * Back to the Agent that made a result: the result, named with its version, goes into that conversation's message as
 * the reference a drop or an "@" puts there, and the person writes on. Null where nobody made it in a conversation, or
 * the person can't write in that one.
 */
export function useAskForChange(input: Readonly<{
    artifactId: string;
    title: string;
    bodyVersion: number | undefined;
    sessionId: string | null;
    scope: ServerAccountScope | null;
    /** The conversation the result stands beside: it is on screen already. */
    besideSessionId?: string;
}>): (() => void) | null {
    const { artifactId, title, bodyVersion, sessionId, scope, besideSessionId } = input;
    const router = useRouter();
    const ref = React.useMemo(() => sessionId ? { kind: 'session' as const, sessionId } : null, [sessionId]);
    const subscribe = React.useCallback((listener: () => void) => ref ? subscribeComposerPresentationTarget(ref, listener) : () => {}, [ref]);
    const readDraft = () => {
        if (!ref || !scope || isSessionComposerClosed({ serverId: scope.serverId, sessionId: ref.sessionId })) return null;
        const snapshot = readSessionDraftComposerSnapshot(ref, scope);
        return snapshot?.state.editable && snapshot.capabilities.references ? snapshot : null;
    };
    const readCanWrite = () => readDraft() !== null;
    const canWrite = React.useSyncExternalStore(subscribe, readCanWrite, readCanWrite);
    const session = useSession(sessionId ?? '', scope?.serverId);
    const accessRemoved = useSessionMachineAccessRemoved(session, scope?.serverId);
    if (!canWrite || !ref || !scope || !session || accessRemoved) return null;
    // It ended for good: that chat shows its notice where the message was. A chat on screen knows by itself.
    if (!canSendUserMessageToSession(session) && !readMountedComposerPresentationSnapshot({ ref, scope })) return null;
    return () => {
        const snapshot = readDraft();
        if (!snapshot) return;
        const label = bodyVersion === undefined ? title : `${title} · ${t('artifacts.browser.history.version', { n: bodyVersion })}`;
        const selection = buildComposerEntityReferenceSelection('artifact', artifactId, label);
        // Pressed twice, it is still named once.
        if (!snapshot.references.some(held => held.ref === selection.ref && held.label === selection.label)) {
            applySessionDraftComposerTransaction({ ref, scope, transaction: { expectedRevision: snapshot.revision,
                operations: planComposerReferenceInsertion({ snapshot, reference: { ...selection.payload, payload: selection.payload },
                    at: { kind: 'offset', offset: snapshot.text.length } }) } });
        }
        const address = { serverId: scope.serverId, sessionId: ref.sessionId };
        if (besideSessionId !== ref.sessionId) router.push(buildScopedSessionRouteHref(address) as never);
        requestRegisteredSessionComposerFocus(address);
    };
}
