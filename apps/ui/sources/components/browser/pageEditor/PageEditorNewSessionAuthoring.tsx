import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useProjectSessionDefaultsSelection } from '@/hooks/projects/useProjectSessionDefaults';
import type { PageEditorSessionSubmission } from '@/sync/domains/browser/pageEdits/sessionBinding';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { NewSessionEmbeddedHostProvider } from '@/components/sessions/new/navigation/newSessionHost';
import { resolveNewSessionDraftRouteIdentity } from '@/components/sessions/new/navigation/newSessionDraftRouteIdentity';
import { buildNewSessionLaunchRouteParams } from '@/components/sessions/new/navigation/newSessionRouteParams';
import { useNewSessionEmbeddedHostState } from '@/components/sessions/new/navigation/useNewSessionEmbeddedHostState';
import { useNewSessionScreenModel } from '@/components/sessions/new/hooks/useNewSessionScreenModel';

import { submitPageEditorFirstMessage, type PageEditorNewSession, type PageEditorSayDraftIdentity } from './usePageEditorSay';

type Props = Readonly<{
    checkout: WorkspaceScopeBase;
    workspaceRef: WorkspaceRefV1;
    lifetime: ServerAccountScopeLifetime;
    draftIdentity: PageEditorSayDraftIdentity;
    onChange: (owner: PageEditorNewSession | null) => void;
}>;

/** Mount the incumbent New Session authoring model without rendering a second composer. */
export function PageEditorNewSessionAuthoring(props: Props) {
    const { checkout, lifetime, draftIdentity } = props;
    const draftId = useMemo(() => resolveNewSessionDraftRouteIdentity({ routeDraftId: undefined }).draftId,
        [lifetime, draftIdentity, checkout.machineId, checkout.rootPath, checkout.serverId]);
    if (!lifetime.isCurrent() || !areServerProfileIdentifiersEquivalent(checkout.serverId, lifetime.scope.serverId)) return null;
    return <ScopedAuthoring key={draftId} {...props} draftId={draftId} />;
}

function ScopedAuthoring(props: Props & { draftId: string }) {
    const { checkout, lifetime, draftId } = props;
    const params = useMemo(() => ({
        ...buildNewSessionLaunchRouteParams({ draftId, targetServerId: checkout.serverId,
            machineId: checkout.machineId, directory: checkout.rootPath }),
        draftServerId: lifetime.scope.serverId,
        draftAccountId: lifetime.scope.accountId,
    }), [draftId, checkout.serverId, checkout.machineId, checkout.rootPath, lifetime.scope.serverId, lifetime.scope.accountId]);
    const { host } = useNewSessionEmbeddedHostState(params, { receivePickerReturns: false });
    const authoringHost = useMemo(() => ({
        ...host, demanded: true, createdSessionPresentation: 'inPlace' as const,
        onHandedOff: () => {},
    }), [host]);
    return (
        <NewSessionEmbeddedHostProvider host={authoringHost}>
            <ObserveAuthoring {...props} />
        </NewSessionEmbeddedHostProvider>
    );
}

function ObserveAuthoring({ checkout, workspaceRef, onChange, draftId, draftIdentity, lifetime }: Props & { draftId: string }) {
    const projectContext = useProjectSessionDefaultsSelection(workspaceRef);
    const { checkoutSubmission } = useNewSessionScreenModel({
        draftId, projectContext, submissionCheckout: checkout, fixedDirectoryIntent: { kind: 'path', path: checkout.rootPath },
    });
    const committed = useRef<typeof checkoutSubmission>(undefined);
    // The editor's Session binding serializes sends. Only its first Send can be waiting here.
    const waiting = useRef<((submission: typeof checkoutSubmission) => void) | null>(null);
    useLayoutEffect(() => {
        committed.current = checkoutSubmission;
        waiting.current?.(checkoutSubmission);
    }, [checkoutSubmission]);
    useLayoutEffect(() => () => {
        committed.current = undefined;
        waiting.current?.(undefined);
    }, []);

    const submit = useEventCallback<Parameters<PageEditorNewSession['submit']>, Promise<PageEditorSessionSubmission>>((input) =>
        new Promise((resolve, reject) => {
            const { signal } = input;
            const clear = () => {
                waiting.current = null;
                signal.removeEventListener('abort', abort);
            };
            const abort = () => {
                clear();
                resolve({ kind: 'blocked', errorCode: 'action_account_scope_changed' });
            };
            const resume = (submission: typeof checkoutSubmission) => {
                if (!submission) {
                    clear();
                    resolve({ kind: 'blocked', errorCode: 'browser_context_navigation_stale' });
                } else if (submission.submit) {
                    clear();
                    submitPageEditorFirstMessage(submission.submit, input).then(resolve, reject);
                } else if (submission.reason) {
                    clear();
                    const errorCode = 'session_authoring_unavailable';
                    resolve({ kind: 'blocked', errorCode, failure: { ok: false, errorCode, error: submission.reason } });
                } else {
                    waiting.current = resume;
                }
            };
            if (signal.aborted) {
                abort();
                return;
            }
            signal.addEventListener('abort', abort, { once: true });
            resume(committed.current);
        }));
    const report = useEventCallback(onChange);
    const agentId = checkoutSubmission?.agent?.agentId;
    const agentName = checkoutSubmission?.agent?.agentName;

    useEffect(() => {
        report({ lifetime, draftIdentity, agent: agentId && agentName ? { agentId, agentName } : null, submit });
    }, [agentId, agentName, draftIdentity, lifetime, report, submit]);
    useEffect(() => () => report(null), [report]);
    return null;
}
