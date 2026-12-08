import type { z } from '../zodRuntimePolicy.js';
import { normalizeUsageQuery, type UsageHistoryReadState, type UsageQuery } from '../inputs/usageQuery.js';
import { projectSessionAccessCapabilitiesV1 } from '../sessions/access/sessionEffectiveAccessV1.js';
import { SessionCurrentProjectionRecordV1Schema } from '../sessions/listing/response.js';
import { createPlainSessionOwnerMetadataEnvelopeV1, createSessionOwnerMetadataV1,
    projectSessionSharedMetadataV1 } from '../sessions/metadata/sessionMetadataSchemasV1.js';
import type { UsageAnalyticsQueryResponse } from '../usage/usageAnalyticsContracts.js';
import type { UsageSessionEvidenceRequest, UsageSessionEvidenceResponse } from '../usage/usageSessionEvidence.js';

export type UsageHistoryConversionFixture = Readonly<{
    session: z.infer<typeof SessionCurrentProjectionRecordV1Schema>;
    query(sessionId?: string): UsageQuery;
    accounting: UsageAnalyticsQueryResponse;
    evidence(request: UsageSessionEvidenceRequest): UsageSessionEvidenceResponse;
    complete: UsageHistoryReadState;
    writes: readonly string[];
}>;

export function createUsageHistoryConversionFixture(): UsageHistoryConversionFixture {
    const id = 'requester-session';
    const metadata = { path: '/repo', host: 'fixture.local', flavor: 'codex' };
    const owner = createSessionOwnerMetadataV1({ metadata });
    if (!owner.ok) throw new Error('Invalid Usage History owner fixture');
    const session = SessionCurrentProjectionRecordV1Schema.parse({
        id, seq: 1, active: false, activeAt: 180, createdAt: 110, updatedAt: 180, archivedAt: null,
        encryptionMode: 'plain', metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
        ownerMetadata: createPlainSessionOwnerMetadataEnvelopeV1(owner.ownerMetadata), metadataLayoutVersion: 1,
        metadataVersion: 1, agentState: null, agentStateVersion: 0, dataEncryptionKey: null, share: null,
        effectiveAccess: { v: 1, level: 'owner', sources: [{ kind: 'owner' }],
            capabilities: projectSessionAccessCapabilitiesV1({ owner: true, grants: [] }) },
        responsibleAccountId: null, responsibleAccount: null,
    });
    const query = (sessionId = id) => normalizeUsageQuery({ period: { startMs: 100, endMs: 200 },
        session: [sessionId], includeSessionEvidence: true, includeWorkEvidence: false, includeComparison: false });
    const accounting: UsageAnalyticsQueryResponse = { v: 1, sessionIds: [id],
        totals: { eventCount: 0, tokens: { input: 0, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
            cost: { reportedUsd: 0, estimatedUsd: 0, currency: 'USD' } } };
    const evidence = ({ requests }: UsageSessionEvidenceRequest): UsageSessionEvidenceResponse => {
        const admitted = requests.map(read => ({ query: read.query, sessionIds: read.sessionIds ?? [id] }));
        return { requests: admitted, results: admitted.flatMap(({ sessionIds, query }) =>
            sessionIds.map((sessionId): UsageSessionEvidenceResponse['results'][number] => sessionId === id ? {
                sessionId, detail: { status: 200, body: { session } },
                turns: { status: 200, body: { v: 1, sessionId, updatedAt: 180, turns: [] } },
                ...(query.includeTranscriptEvidence ? { messagesComplete: true, messageEvidence: {
                    acceptedInputs: [], phaseEvents: [], collaboration: [],
                } } : {}),
            } : { sessionId, detail: { status: 403, body: { error: 'Forbidden', code: 'session_access_denied' } } })) };
    };
    return { session, query, accounting, evidence, complete: {
        status: 'complete', progress: { selected: 1, completed: 1, failed: 0, notRead: 0 },
    }, writes: ['coach', 'work'] };
}
