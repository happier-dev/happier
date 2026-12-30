import { useEffect, useMemo } from 'react';
import type { WorkspaceRefV1 } from '@happier-dev/protocol/workspaces/workspaceRefV1';

import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { useProjectSessionDefaultsSelection } from '@/hooks/projects/useProjectSessionDefaults';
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
    const submit = useEventCallback((input: Parameters<PageEditorNewSession['submit']>[0]) =>
        submitPageEditorFirstMessage(checkoutSubmission?.submit ?? null, input));
    const report = useEventCallback(onChange);
    const agentId = checkoutSubmission?.agent?.agentId;
    const agentName = checkoutSubmission?.agent?.agentName;

    useEffect(() => {
        report({ lifetime, draftIdentity, agent: agentId && agentName ? { agentId, agentName } : null, submit });
    }, [agentId, agentName, draftIdentity, lifetime, report, submit]);
    useEffect(() => () => report(null), [report]);
    return null;
}
