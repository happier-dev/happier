import type { ReactNode } from 'react';
import { isLegacyCustomAcpAgentId } from '@happier-dev/agents/compat/customAcp';
import { areSameAgentRoutingIdentity } from '@happier-dev/agents/runtime/identity/routing';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { readSessionRuntimeIssueNativeAuthAgentId, type SessionRuntimeIssueV1 } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';

import { readConfiguredAgentCatalogTitle } from '@/agents/backendCatalog/getResolvedBackendCatalogEntries';
import { useRoleEngineCatalog } from '@/components/roles/catalog/useRoleEnginePresentation';
import { useSessionListRowSelector } from '@/sync/domains/state/storage';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';

export function isConfiguredAcpRunner(agentId?: string | null): boolean {
    return Boolean(agentId && (isLegacyCustomAcpAgentId(agentId)
        || areSameAgentRoutingIdentity(agentId, CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1.localId)));
}

export function isConfiguredAcpStartSignInFailure(issue?: SessionRuntimeIssueV1 | null): boolean {
    const phase = issue?.failureCause?.phase;
    return (phase === 'client_start' || phase === 'authentication') && !issue?.teamCredential
        && isConfiguredAcpRunner(readSessionRuntimeIssueNativeAuthAgentId(issue));
}

function readAgentTargetKey(row: SessionListRenderableSession | null) {
    return row?.agentTargetKey ?? null;
}

type RenderTitle = (title: string | undefined) => ReactNode;

export function ConfiguredSessionAgentTitle({ serverId, sessionId, children }: Readonly<{
    serverId: string;
    sessionId: string;
    children: RenderTitle;
}>) {
    const targetKey = useSessionListRowSelector(serverId, sessionId, readAgentTargetKey);
    return targetKey ? <CatalogTitle serverId={serverId} targetKey={targetKey}>{children}</CatalogTitle> : children(undefined);
}

function CatalogTitle({ serverId, targetKey, children }: Readonly<{ serverId: string; targetKey: string; children: RenderTitle }>) {
    const { entries } = useRoleEngineCatalog(serverId);
    return children(readConfiguredAgentCatalogTitle(entries, targetKey));
}
