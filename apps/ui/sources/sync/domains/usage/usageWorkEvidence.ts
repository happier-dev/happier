import { normalizeBundledAgentRoutingId } from '@happier-dev/agents/runtime/identity/routing';
import { projectUsageQueryWorkEvidence as projectOpenedUsageQueryWorkEvidence,
    projectUsageSessionInput as projectOpenedUsageSessionInput,
    selectUsageQueryWorkEvidenceSessionIds as selectOpenedUsageQueryWorkEvidenceSessionIds,
    type OpenedUsageSession, type UsageSessionStateEvidence } from '@happier-dev/protocol/usage/usageWorkEvidence';
import type { UsageHowYouWorkDetailInput } from '@happier-dev/protocol/usage/resolveUsageHowYouWork';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readSessionContentAvailability } from '@/sync/domains/session/encryptedContentAvailability';
import type { Session } from '@/sync/domains/state/storageTypes';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { projectUsageCoachRemedySession } from './buildUsageCoachRemedies';

export function selectUsageQueryWorkEvidenceSessionIds(
    input: Omit<Parameters<typeof selectOpenedUsageQueryWorkEvidenceSessionIds>[0], 'normalizeAgentRoutingId'>,
): readonly string[] {
    return selectOpenedUsageQueryWorkEvidenceSessionIds({ ...input, normalizeAgentRoutingId: normalizeBundledAgentRoutingId });
}
type UsageSession = Pick<Session, 'id' | 'metadata' | 'metadataLayoutVersion' | 'ownerMetadataView' | 'agentState' | 'sessionTurns' | 'active'>
    & Partial<Pick<Session, 'createdAt' | 'origin' | 'manager'>> & { stateEvidence?: UsageSessionStateEvidence };
type UsageSessionIdentity = Pick<Session, 'serverId' | 'seq' | 'updatedAt' | 'metadataVersion' | 'agentStateVersion'
    | 'metadataLayoutVersion' | 'encryptionMode' | 'encryptedContentAvailability' | 'access'>;
export type UsageSessionInput = OpenedUsageSession & Omit<UsageSessionIdentity, 'access'>
    & Readonly<{ access?: NonNullable<Session['access']> }>
    & Pick<ReturnType<typeof projectUsageCoachRemedySession>, 'active' | 'ownerMetadata' | 'agentTarget'>;

/** Combine the admitted transcript capability and the Session content owner's typed result. */
export function readUsageSessionInputAvailability(session: Pick<UsageSessionIdentity,
    'access' | 'encryptionMode' | 'encryptedContentAvailability'>) {
    return session.access?.capabilities.readTranscript === false ? 'forbidden' : readSessionContentAvailability(session);
}

/** Keep the owning admission identity beside only the canonical consumed facts. */
export function projectUsageSessionInput(session: UsageSession & UsageSessionIdentity): UsageSessionInput {
    return { ...projectOpenedUsageSessionInput({ ...session, metadata: readSessionOwnerMetadataView(session) }),
        ...projectUsageCoachRemedySession(session),
        serverId: session.serverId, seq: session.seq, updatedAt: session.updatedAt,
        metadataVersion: session.metadataVersion, agentStateVersion: session.agentStateVersion,
        metadataLayoutVersion: session.metadataLayoutVersion, encryptionMode: session.encryptionMode,
        encryptedContentAvailability: session.encryptedContentAvailability, access: session.access ?? undefined };
}

/** UI admission stays at its captured Account/content owners; projection is shared with CLI. */
export function projectUsageQueryWorkEvidence(input: Omit<Parameters<typeof projectOpenedUsageQueryWorkEvidence>[0], 'sessions' | 'normalizeAgentRoutingId'> & Readonly<{
    scope: ServerAccountScope; currentScope: ServerAccountScope | null; isCurrent: boolean;
    sessions: readonly (OpenedUsageSession & UsageSessionIdentity)[];
}>): UsageHowYouWorkDetailInput {
    if (!input.isCurrent || !areServerAccountScopesEqual(input.scope, input.currentScope)) return { status: 'unknown' };
    const sessions = input.sessions.filter(session => (!session.serverId || session.serverId === input.scope.serverId)
        && readUsageSessionInputAvailability(session) === 'ready');
    return projectOpenedUsageQueryWorkEvidence({ ...input, sessions, normalizeAgentRoutingId: normalizeBundledAgentRoutingId });
}
