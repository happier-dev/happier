import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { UsageEventIngestRequestSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { buildProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import { eventRouter } from '@/app/events/eventRouter';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { registerAccountUsageRoutes } from '@/app/api/routes/account/registerAccountUsageRoutes';
import { recordNativeUsageEventBatch, recordUsageEvent } from './usageWriteService';
import { recordTeamCredentialAdmissionCountersInTx } from '@/app/teams/credentials/teamCredentialUsageCounters';
import { TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE } from './usageSourceClassifier';
import {
    deleteQualifiedProviderAccountUsageRecord,
    requestQualifiedProviderAccountUsageRefresh,
} from '@/app/api/routes/connect/qualifiedConnectedAccounts/usageRepository';
import {
    createQualifiedConnectedAccountIdentityDigest,
    createQualifiedConnectedAccountServiceDigest,
} from '@/app/api/routes/connect/qualifiedConnectedAccounts/identity';

vi.mock('@/utils/logging/log', () => ({ log: vi.fn() }));

describe('W26-O Server usage/analytics/quota SQL cost contracts (SQLite)', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        vi.spyOn(eventRouter, 'emitEphemeral').mockImplementation(() => {});
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'w26o-usage-sql-cost-',
            initAuth: true,
            initEncrypt: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' },
        });
    }, 120_000);

    afterAll(async () => {
        await harness?.close();
    });

    afterEach(async () => {
        await harness.resetDbTables([
            () => db.usageEventTeamCredentialGroupAttribution.deleteMany(),
            () => db.usageEvent.deleteMany(),
            () => db.usageAccountingProjection.deleteMany(),
            () => db.teamCredentialUsageLimit.deleteMany(),
            () => db.teamCredentialResource.deleteMany(),
            () => db.team.deleteMany(),
            () => db.connectedServiceUsageSource.deleteMany(),
            () => db.providerAccountUsageRecord.deleteMany(),
            () => db.serviceAccountToken.deleteMany(),
            () => db.session.deleteMany(),
            () => db.machine.deleteMany(),
            () => db.account.deleteMany(),
        ]);
    });

    it('batches native link witness lookups in 1 SQL query on SQLite instead of N+1 findFirst queries', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const machine = await db.machine.create({
            data: { id: randomUUID(), accountId: account.id, metadata: '{}' },
        });
        const sessionCount = 12;
        const agent = BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.claude;
        const sessions = await Promise.all(
            Array.from({ length: sessionCount }, (_, index) =>
                db.session.create({
                    data: {
                        id: randomUUID(),
                        accountId: account.id,
                        tag: `w26o-native-link-${index}`,
                        encryptionMode: 'plain',
                        metadata: '{}',
                    },
                }),
            ),
        );

        // Seed runtime link witness UsageEvents for half the sessions (even indices).
        await db.usageEvent.createMany({
            data: sessions
                .filter((_, index) => index % 2 === 0)
                .map((session, idx) => ({
                    accountId: account.id,
                    sessionId: session.id,
                    machineId: machine.id,
                    observedAt: new Date(1_700_000_000_000 + idx * 1000),
                    agentId: 'claude',
                    source: 'claude-runtime',
                    scope: 'turn_delta',
                    isCumulative: false,
                    metadata: {
                        captureOrigin: 'runtime',
                        accountingSubject: {
                            kind: 'native',
                            machineId: machine.id,
                            agent,
                            sourceRootKey: 'root-1',
                            nativeSessionKey: `native-sess-${idx * 2}`,
                        },
                    },
                })),
        });

        const events = sessions.map((session, index) => {
            const parsed = UsageEventIngestRequestSchema.parse({
                observedAt: 1_700_000_100_000 + index * 1000,
                agentId: 'claude',
                machineId: machine.id,
                source: 'claude-native',
                scope: 'turn_delta',
                externalKey: `ext-${index}`,
                isCumulative: false,
                subject: {
                    kind: 'native',
                    machineId: machine.id,
                    agent,
                    sourceRootKey: 'root-1',
                    nativeSessionKey: `native-sess-${index}`,
                    ...(index % 2 === 0 ? { linkedSessionId: session.id } : {}),
                },
                ...(index % 2 === 1
                    ? { nativeSessionLink: { sessionId: session.id, externalIdentityTag: `direct:v1:${'a'.repeat(64)}` } }
                    : {}),
                tokens: { input: 100, output: 50, reasoning: 0, cacheRead: 0, cacheWrite: 0, total: 150 },
                cost: { reportedUsd: 0.01, estimatedUsd: 0.01, currency: 'USD' },
            });
            return { ...parsed, subject: parsed.subject! };
        });

        const missing = { ...events[0]!, externalKey: 'missing-witness', subject: {
            ...events[0]!.subject, sourceRootKey: 'different-root',
        } };
        let singleSearches = 0;
        const stop = observeSqliteRequests({
            before(request) {
                if (request.model === 'UsageEvent' && request.action === 'findFirst') singleSearches++;
            },
        });
        const prepared: Array<{ sql: string; args: Parameters<ReturnType<DatabaseSync['prepare']>['all']> }> = [];
        const prototype = DatabaseSync.prototype;
        const prepare = prototype.prepare;
        const spy = vi.spyOn(prototype, 'prepare').mockImplementation(function (this: DatabaseSync, sql: string) {
            const statement = prepare.call(this, sql);
            if (/^\s*SELECT\b/i.test(sql) && sql.includes('UsageEvent') && sql.includes('captureOrigin')) {
                const all = statement.all;
                statement.all = function (...args) {
                    prepared.push({ sql, args });
                    return all.apply(this, args);
                };
            }
            return statement;
        });
        const expectSubjectSeeks = async () => {
            for (const { sql, args } of prepared.splice(0)) {
                const plan = await db.$queryRawUnsafe<Array<{ detail: string }>>('EXPLAIN QUERY PLAN ' + sql, ...args);
                expect(plan.map(row => row.detail)).toEqual(expect.arrayContaining([
                    expect.stringMatching(/SEARCH .*UsageEvent_account_native_subject_idx.*accountId=\?.*<expr>=\?.*<expr>=\?/),
                ]));
            }
        };
        try {
            const result = await recordNativeUsageEventBatch(account.id, events, () => false, events.length);
            expect(result.acknowledgedCount).toBe(sessionCount);
            expect(result.refusal).toBeUndefined();
            expect(prepared).toHaveLength(1);
            await expectSubjectSeeks();
            // Without the external key, the ordinary writer must use the same indexed witness read.
            const { externalKey: _externalKey, ...single } = missing;
            await expect(recordUsageEvent(account.id, single)).resolves.toEqual({ ok: false, error: 'native-link-not-found' });
            expect(prepared).toHaveLength(1);
            await expectSubjectSeeks();
            expect(singleSearches).toBe(0);
        } finally {
            spy.mockRestore();
            stop();
        }
    });

    it('deduplicates candidate session admission and evidence window queries across batched requests', async () => {
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const sessions = await Promise.all(
            Array.from({ length: 4 }, (_, index) =>
                db.session.create({
                    data: {
                        id: randomUUID(),
                        accountId: owner.id,
                        tag: `w26o-evidence-${index}`,
                        encryptionMode: 'plain',
                        metadata: '{}',
                    },
                }),
            ),
        );
        const candidateSessionIds = sessions.map((s) => s.id);
        const baseQuery = normalizeUsageQuery({
            period: { relative: '30days' },
            includeWorkEvidence: true,
            includeTranscriptEvidence: false,
        });

        let sessionAdmissionReads = 0;
        let windowQueries = 0;
        const stop = observeSqliteRequests({
            before(request) {
                if (request.model === 'Session' && request.action === 'findMany') {
                    sessionAdmissionReads++;
                }
                if (request.action === 'queryRaw' && JSON.stringify(request.args).includes('usageTimingV1')) {
                    windowQueries++;
                }
            },
        });
        try {
            await withAuthenticatedTestApp(registerAccountUsageRoutes, async (app) => {
                // 8 widget demands with identical candidateSessionIds and window.
                const requests = Array.from({ length: 8 }, () => ({
                    candidateSessionIds,
                    query: baseQuery,
                }));
                const response = await app.inject({
                    method: 'POST',
                    url: '/v2/usage/session-evidence',
                    headers: { 'x-test-user-id': owner.id, ...currentAccountStoredContentCompatibilityHeaders },
                    payload: { nowMs: Date.now(), requests },
                });
                expect(response.statusCode).toBe(200);
                expect(response.json().requests).toHaveLength(8);
                // Candidate access admission and window selection must run once per distinct scope, not 8x.
                expect(sessionAdmissionReads).toBeLessThanOrEqual(2);
                expect(windowQueries).toBeLessThanOrEqual(1);
            });
        } finally {
            stop();
        }
    });

    it('batches team group limit attribution checks in 1 SQL query on admission instead of N findFirst queries', async () => {
        const custodian = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const actor = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const team = await db.team.create({
            data: { id: randomUUID(), name: 'W26O Team' },
        });
        const resource = await db.teamCredentialResource.create({
            data: {
                id: randomUUID(),
                teamId: team.id,
                custodianAccountId: custodian.id,
                displayName: JSON.stringify({ t: 'plain', v: 'Shared OpenAI' }),
                sourceBindingJson: '{}',
                disclosureCeiling: 'brokered_only',
                sessionUsePolicy: 'team_context_required',
                allMembersDeliveryMode: 'brokered',
            },
        });
        const session = await db.session.create({
            data: { id: randomUUID(), accountId: custodian.id, tag: 'w26o-team-turn', encryptionMode: 'plain', metadata: '{}' },
        });
        const groupIds = Array.from({ length: 10 }, (_, index) => `group-${index}`);
        const now = new Date(1_700_000_500_000);

        await db.teamCredentialUsageLimit.createMany({
            data: groupIds.map((groupId, index) => ({
                id: randomUUID(),
                resourceId: resource.id,
                subjectKind: 'team_group',
                subjectId: groupId,
                period: 'month',
                metric: 'total_tokens',
                maximum: '100000',
                enabled: true,
                createdAt: new Date(1_700_000_000_000 + index),
            })),
        });

        // Seed an earlier admission for the same turn carrying all 10 groups so none triggers a refresh.
        const earlierEvent = await db.usageEvent.create({
            data: {
                id: randomUUID(),
                accountId: custodian.id,
                sessionId: session.id,
                turnId: 'turn-1',
                observedAt: new Date(1_700_000_400_000),
                agentId: 'team_credential_broker',
                source: TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE,
                scope: 'turn_delta',
                isCumulative: false,
                teamCredentialResourceId: resource.id,
                teamCredentialActorAccountId: actor.id,
                credentialDeliveryMode: 'brokered',
                requestCount: 1,
            },
        });
        await db.usageEventTeamCredentialGroupAttribution.createMany({
            data: groupIds.map((teamGroupId) => ({ usageEventId: earlierEvent.id, teamGroupId })),
        });

        const currentEvent = await db.usageEvent.create({
            data: {
                id: randomUUID(),
                accountId: custodian.id,
                sessionId: session.id,
                turnId: 'turn-1',
                observedAt: now,
                agentId: 'team_credential_broker',
                source: TEAM_CREDENTIAL_ADMISSION_USAGE_SOURCE,
                scope: 'turn_delta',
                isCumulative: false,
                teamCredentialResourceId: resource.id,
                teamCredentialActorAccountId: actor.id,
                credentialDeliveryMode: 'brokered',
                requestCount: 1,
            },
        });

        let groupAttributionQueries = 0;
        const stop = observeSqliteRequests({
            before(request) {
                if (request.model === 'UsageEventTeamCredentialGroupAttribution') {
                    groupAttributionQueries++;
                }
            },
        });
        try {
            await inTx((tx) =>
                recordTeamCredentialAdmissionCountersInTx(tx, {
                    usageEventId: currentEvent.id,
                    resourceId: resource.id,
                    actorAccountId: actor.id,
                    sessionId: session.id,
                    turnId: 'turn-1',
                    observedAt: now,
                    deliveryMode: 'brokered',
                    groupIds,
                }),
            );
            // Must batch all 10 group-limit checks into 1 SQL query instead of 10 findFirst queries.
            expect(groupAttributionQueries).toBeLessThanOrEqual(1);
        } finally {
            stop();
        }
    });

    it('reuses joined credentials during qualified PAU refresh and delete instead of N+1 ServiceAccountToken reads', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const recordKey = {
            providerId: 'openai' as const,
            accountSubjectId: 'acct-shared-w26o',
            subjectKind: 'account' as const,
            quotaScope: 'account' as const,
        };
        const recordId = buildProviderAccountUsageRecordId(recordKey);
        const now = new Date(1_700_000_000_000);

        await db.providerAccountUsageRecord.create({
            data: {
                accountId: account.id,
                recordId,
                providerId: 'openai',
                accountSubjectId: 'acct-shared-w26o',
                subjectKind: 'account',
                quotaScope: 'account',
                quotaScopeIdKey: '',
                payloadMode: 'plain_json_v1',
                status: 'ok',
                recordKeyJson: recordKey,
                snapshot: {
                    v: 1,
                    recordId,
                    recordKey,
                    providerId: 'openai',
                    accountSubject: { kind: 'providerSubject', id: 'acct-shared-w26o' },
                    observedAtMs: now.getTime(),
                    fetchedAtMs: now.getTime(),
                    staleAfterMs: 60_000,
                    source: 'providerHttp',
                    confidence: 'confirmed',
                    state: 'loaded_data',
                    meters: [],
                },
                fetchedAt: now,
                staleAfterMs: 60_000,
            },
        });

        // Link 8 distinct revisioned connected-account sources to the same PAU record.
        const service = { pluginId: 'happier.bundled', localId: 'openai' };
        const serviceDigest = createQualifiedConnectedAccountServiceDigest(service);
        for (let index = 0; index < 8; index++) {
            const ref = { service, accountId: `acct-${index}` };
            const identityDigest = createQualifiedConnectedAccountIdentityDigest(ref);
            const cred = await db.serviceAccountToken.create({
                data: {
                    id: randomUUID(),
                    accountId: account.id,
                    vendor: `openai-${index}`,
                    token: Buffer.from('token'),
                    servicePluginId: service.pluginId,
                    serviceLocalId: service.localId,
                    qualifiedServiceDigest: serviceDigest,
                    connectedAccountId: ref.accountId,
                    qualifiedIdentityDigest: identityDigest,
                    authenticationModeId: 'oauth',
                    metadata: {
                        v: 4,
                        storage: 'stored_envelope_v1',
                        credentialRevision: `csr_${'a'.repeat(24)}`,
                        values: {
                            providerIdentity: { accountId: 'acct-shared-w26o' },
                        },
                    },
                },
            });
            await db.connectedServiceUsageSource.create({
                data: {
                    id: randomUUID(),
                    accountId: account.id,
                    sourceKey: `src-w26o-${index}`,
                    servicePluginId: service.pluginId,
                    serviceLocalId: service.localId,
                    qualifiedServiceDigest: serviceDigest,
                    connectedAccountId: ref.accountId,
                    qualifiedIdentityDigest: identityDigest,
                    credentialId: cred.id,
                    bindingKind: 'account',
                    providerAccountUsageRecordId: recordId,
                },
            });
        }

        let credentialReReads = 0;
        const stop = observeSqliteRequests({
            before(request) {
                if (request.model === 'ServiceAccountToken' && request.action === 'findUnique') {
                    credentialReReads++;
                }
            },
        });
        try {
            const refreshed = await requestQualifiedProviderAccountUsageRefresh({ accountId: account.id, recordId });
            expect(refreshed).toBe('written');
            expect(credentialReReads).toBe(0);

            const deleted = await deleteQualifiedProviderAccountUsageRecord({ accountId: account.id, recordId });
            expect(deleted).toBe('deleted');
            expect(credentialReReads).toBe(0);
        } finally {
            stop();
        }
    });
});
