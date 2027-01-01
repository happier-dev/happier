import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import type { InjectOptions } from 'fastify';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { preparePlainAccountApiTokenLabel } from "@/testkit/privateLabelFixture";
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createCipheriv, randomBytes } from 'node:crypto';
import { brotliDecompressSync } from 'node:zlib';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import tweetnacl from 'tweetnacl';
import type { Prisma } from '@prisma/client';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { parseAccountStoredContentCompatibilityHttpHeadersV1 } from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { EXTERNAL_ACTION_EFFECT_ACTION_HEADER, EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
    EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER, EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
    type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import {
  computeExternalActionRequestEnvelopeDigestV1,
  encodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1 } from '@happier-dev/protocol/sessions/messages/sessionTranscriptPageLimits';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { QUESTION_CORRECTION_LOCAL_ID_PREFIX_V1 } from '@happier-dev/protocol/messages/structured/HappierMetaEnvelope';
import { SESSION_READ_BATCH_DECISION_HISTORY_PROJECTION, SessionReadBatchResponseV1Schema } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';
import { SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE, unpackSessionOwnerMetadataBatchV1 } from '@happier-dev/protocol/sessions/read/sessionOwnerMetadataBatchV1';
import { SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION, V2SessionListResponseSchema, V2SessionByIdResponseSchema, V2SessionRecordSchema } from '@happier-dev/protocol/sessions/control/contract';
import { normalizeSessionListFilterV1 } from '@happier-dev/protocol/sessions/listFilter/sessionListFilterV1';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createSessionOwnerMetadataV1, encodeSessionOwnerMetadataEnvelopeV1, projectSessionSharedMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { machineInstallationDataKeyContextV1, openMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { packSessionDataKeyBundle, serializeSessionDataKeyValue } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { projectSessionDisplayV1, sealSessionOwnerDisplayEnvelopeV1, sealSessionSharedDisplayEnvelopeV1,
    sealSessionSharedDisplayEnvelopeV1Sync, sealSessionDataKeyBundleV0, SessionListQueryV1Schema } from '@happier-dev/protocol';
import { SessionOwnerMetadataV1Schema, SessionSharedMetadataV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { removeMachineAccessGrantInTx } from '@/app/machines/machineAccess';
import { auth } from '@/app/auth/auth';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { enableApiCompression } from '@/app/api/utils/enableApiCompression';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { evaluateAccountStoredContentCompatibility } from '@/app/clientCompatibility/accountStoredContentCompatibility';
import type { Fastify } from '@/app/api/types';
import { readSessionDetails, registerSessionListingRoutes } from './registerSessionListingRoutes';
import { registerSessionReadBatchRoute } from './registerSessionReadBatchRoute';
import { registerAccountEncryptionRoutes } from '../account/registerAccountEncryptionRoutes';
import { SessionListQueryResponseV1Schema } from '@happier-dev/protocol/sessions/listing/response';
import { registerSessionMessageRoutes } from './registerSessionMessageRoutes';
import { registerSessionTurnMutationRoute } from './registerSessionTurnMutationRoute';
import { registerSessionPatchRoute } from './registerSessionPatchRoute';
import { registerSessionCreateOrLoadRoute } from './registerSessionCreateOrLoadRoute';
import { createMaterializedEphemeralRunnerFixture } from '@/app/ephemeralRunner/materializedRunner.testkit';
import { sourceKeyForSessionFollowSourceV1 } from '@/app/session/follow/sessionFollowSourceIdentity';
import { setAccountFollowRule } from '@/app/session/follow/accountFollowRuleService';
import { readSessionAccessAuthenticationFromRequest } from '@/app/session/access/sessionAccessAuthentication';
import * as requestPrincipalOwner from '@/app/api/utils/verifyRequestPrincipal';
import * as sessionAccessOwner from '@/app/session/access/sessionAccess';
import { sessionReadBatchCostContract } from './sessionReadBatchCost.testkit';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

const flowSql = vi.hoisted(() => ({ statements: 0 }));
// Observe the real adapter, including independent read-snapshot clients. No
// database request, access decision or result is substituted by this counter.
vi.mock('../../../../../generated/sqlite-client/index.js', async importOriginal => {
    const original = await importOriginal<typeof import('@prisma/client')>();
    return { ...original, PrismaClient: class extends original.PrismaClient<Prisma.PrismaClientOptions, 'query'> {
        constructor(options: Prisma.PrismaClientOptions) {
            super({ ...options, log: [{ emit: 'event', level: 'query' }] });
            this.$on('query', () => { flowSql.statements++; });
        }
    } };
});

// The actual read owners are sufficient; Session deletion and mutation registrars
// are not part of this transport's HTTP/authentication contract.
function registerSessionReadRoutes(app: Fastify) {
    registerSessionListingRoutes(app);
    registerSessionReadBatchRoute(app);
    registerSessionMessageRoutes(app);
    registerSessionTurnMutationRoute(app);
}

describe('Session id-batched reads (SQLite integration)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-session-read-batch-', initAuth: true, initEncrypt: true, env: {
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_SQL_TELEMETRY: '1',
            HAPPIER_FEATURE_SESSIONS_FILTERED_LISTING__ENABLED: '1',
            HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
        } });
    }, 120_000);
    afterAll(async () => { await harness?.close(); vi.unstubAllEnvs(); });

    sessionReadBatchCostContract('sqlite');

    it('projects only correction inputs from the Session transcript already admitted to its owner', async () => {
        const [owner, reader] = await Promise.all([0, 1].map(() => db.account.create({
            data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' },
        })));
        const session = await db.session.create({
            data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: '{"v":1}', metadataLayoutVersion: 1,
                ownerMetadata: '{"t":"plain","v":{"v":1}}', encryptionMode: 'plain', seq: 4 },
        });
        await db.sessionGrant.create({
            data: { principalKind: 'account', sessionId: session.id, accountId: reader.id, createdByAccountId: owner.id, accessLevel: 'view' },
        });
        const delivered = QUESTION_CORRECTION_LOCAL_ID_PREFIX_V1 + 'arrived';
        const failed = QUESTION_CORRECTION_LOCAL_ID_PREFIX_V1 + 'failed';
        const waiting = QUESTION_CORRECTION_LOCAL_ID_PREFIX_V1 + 'waiting';
        const content = {
            t: 'plain',
            v: { role: 'user', content: { type: 'text', text: 'Stored input' } },
        } satisfies Prisma.SessionMessageCreateManyInput['content'];
        await db.sessionMessage.createMany({
            data: [
                { seq: 1, localId: 'unrelated', turnStartWitnessId: 'turn' },
                { seq: 2, localId: delivered, turnStartWitnessId: 'turn' },
                { seq: 3, localId: failed, deliveryResolution: { notDelivered: { reason: 'abort' } }, turnStartWitnessId: 'turn' },
                { seq: 4, localId: waiting },
            ].map(row => ({ ...row, sessionId: session.id, messageRole: 'user', content })),
        });
        await withAuthenticatedTestApp(registerSessionReadRoutes, async app => {
            const read = async (accountId: string, corrections: boolean) => {
                const response = await app.inject({
                    method: 'POST',
                    url: '/v2/sessions/read-batch' + (corrections ? '?projection=' + SESSION_READ_BATCH_DECISION_HISTORY_PROJECTION : ''),
                    headers: { 'x-test-user-id': accountId, ...currentAccountStoredContentCompatibilityHeaders },
                    payload: { sessionIds: [session.id], includeSnapshot: true, includeTurns: false, includeMessages: false },
                });
                expect(response.statusCode, response.body).toBe(200);
                const [row] = SessionReadBatchResponseV1Schema.parse(response.json()).results;
                expect(row?.detail?.status, response.body).toBe(200);
                expect(row?.messages).toBeUndefined();
                return row?.questionCorrections;
            };
            expect(await read(owner.id, false)).toBeUndefined();
            expect(await read(reader.id, true)).toBeUndefined();
            const projected = await read(owner.id, true);
            expect(projected).toHaveLength(2);
            expect(projected).toEqual(expect.arrayContaining([
                expect.objectContaining({ localId: delivered, turnStartWitnessId: 'turn', content }),
                expect.objectContaining({ localId: failed, notDelivered: { reason: 'abort' } }),
            ]));
        });
    });

    it('uses one ordered Session access branch for a solo listing and preserves granted Sessions', async () => {
        const [reader, owner] = await Promise.all([0, 1].map(() => db.account.create({
            data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' },
        })));
        const [own, shared] = await Promise.all([reader, owner].map(account => db.session.create({
            data: { accountId: account.id, tag: crypto.randomUUID(), metadata: '{"v":1}', metadataLayoutVersion: 1,
                ownerMetadata: '{"t":"plain","v":{"v":1}}', encryptionMode: 'plain' },
        })));
        await withAuthenticatedTestApp(registerSessionReadRoutes, async app => {
            const headers = { 'x-test-user-id': reader.id, ...currentAccountStoredContentCompatibilityHeaders };
            const read = async () => {
                let branches = 0;
                const operations: Record<string, number> = {};
                const stop = observeSqliteRequests({ before: request => {
                    const key = `${request.model ?? 'raw'}.${request.action}`;
                    operations[key] = (operations[key] ?? 0) + 1;
                    if (request.model === 'Session' && request.action === 'findMany' && request.args
                        && typeof request.args === 'object' && 'orderBy' in request.args) branches++;
                } });
                try {
                    const { result, summary } = await captureSqlTelemetry(() => app.inject({ url: '/v2/sessions', headers }));
                    expect(result.statusCode, result.body).toBe(200);
                    return { ids: V2SessionListResponseSchema.parse(result.json()).sessions.map(row => row.id), branches, summary, operations };
                } finally { stop(); }
            };
            const solo = await read();
            const directGrant = await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: shared.id,
                accountId: reader.id, createdByAccountId: owner.id, accessLevel: 'view' } });
            const granted = await read();
            const detail = await captureSqlTelemetry(() => app.inject({ url: `/v2/sessions/${own.id}`, headers }));
            expect(detail.result.statusCode, detail.result.body).toBe(200);
            console.info('RUN_I_LIST_SQL', JSON.stringify({ solo, granted, detail: detail.summary }));
            expect(solo.ids).toEqual([own.id]);
            expect(new Set(granted.ids)).toEqual(new Set([own.id, shared.id]));
            expect(granted.branches).toBe(10);
            await db.sessionGrant.delete({ where: { id: directGrant.id } });
            const team = await db.team.create({ data: { name: 'Listing SQL Team' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: reader.id, role: 'member' } });
            await db.sessionGrant.create({ data: { principalKind: 'team', teamId: team.id, sessionId: shared.id,
                accessLevel: 'view', effectiveAt: new Date() } });
            const effective = await app.inject({ method: 'POST', url: '/v2/sessions/query', headers,
                payload: SessionListQueryV1Schema.parse({ v: 1, storage: 'active', includeInactive: true,
                    scope: 'all_accessible', attention: 'any', audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] } }) });
            expect(effective.statusCode, effective.body).toBe(200);
            expect(new Set(SessionListQueryResponseV1Schema.parse(effective.json()).sessions.map(row => row.id)))
                .toEqual(new Set([own.id, shared.id]));
            // The canonical activity order has five publication/recency partitions
            // per access arm (since e45e3f0a4b4 also Sessions whose conversation stays with the Agent).
            // Solo Accounts need only the five owner queries.
            expect(solo.branches).toBe(5);
            expect(solo.operations['Session.findMany']).toBe(solo.branches + 1);
            expect(solo.summary?.sqlCount).toBeLessThan(granted.summary?.sqlCount ?? 0);
        });
    });

    it('recovers finished turns with one managed-worker set read', async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const ids = Array.from({ length: 5 }, () => crypto.randomUUID());
        const now = new Date();
        await db.session.createMany({ data: ids.map(id => ({
            id, accountId: owner.id, tag: id, metadata: '{}', encryptionMode: 'plain',
            active: true, lastActiveAt: now, latestTurnId: id, latestTurnStatus: 'completed',
            latestTurnStatusObservedAt: BigInt(now.getTime()), runtimeActivityRevision: 1n,
            runtimeActivityObservedAt: BigInt(now.getTime()), runtimeActivityState: 'idle',
        })) });
        const read = async (sessionIds: string[]) => captureSqlTelemetry(() => readSessionDetails({
            userId: owner.id, sessionIds, authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user' }),
            accessProjectionVersion: 1, storedContentCompatibility: evaluateAccountStoredContentCompatibility(
                parseAccountStoredContentCompatibilityHttpHeadersV1(currentAccountStoredContentCompatibilityHeaders)),
            runtimeSnapshot: true, finishedTurn: true,
        }));
        const single = await read(ids.slice(0, 1));
        const multi = await read(ids);
        for (const id of ids) {
            expect(multi.result.get(id)).toMatchObject({ status: 'fulfilled', value: { status: 200, body: { session: { finishedTurnId: id } } } });
        }
        console.info('RUN_I_FINISHED_SQL', JSON.stringify({ single: single.summary, multi: multi.summary }));
        expect(single.summary?.sqlCount).toBeGreaterThan(0);
        expect(multi.summary?.sqlCount).toBe(single.summary?.sqlCount);

        const worker = await db.session.create({ data: {
            accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain',
            active: true, lastActiveAt: now, runtimeActivityRevision: 1n, runtimeActivityState: 'active',
            runtimeActivityObservedAt: BigInt(now.getTime()), runtimeActivityActiveCount: 1,
        } });
        await db.sessionFollowEdge.create({ data: {
            sourceSessionId: worker.id, destinationSessionId: ids[0]!, relation: 'manager',
            managerSourceSessionId: worker.id, policyJson: JSON.stringify({ preset: 'important' }),
            sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: worker.id }),
        } });
        const working = await read(ids);
        expect(working.result.get(ids[0]!)).toMatchObject({ status: 'fulfilled',
            value: { status: 200, body: { session: { finishedTurnId: null } } } });
        expect(working.result.get(ids[1]!)).toEqual(multi.result.get(ids[1]!));
    });

    it('serves the runtime snapshot projection for authorized batch details', async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const missing = crypto.randomUUID();
        await db.session.create({ data: { id, tag: id, accountId: owner.id, encryptionMode: 'plain',
            metadataLayoutVersion: 1, metadata: '{"v":1}', ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }) } });
        const projection = `projection=${SESSION_DETAIL_RUNTIME_SNAPSHOT_PROJECTION}`;
        const headers = { 'x-test-user-id': owner.id, ...currentAccountStoredContentCompatibilityHeaders };
        try {
            await withAuthenticatedTestApp(registerSessionReadRoutes, async app => {
                const exact = await app.inject({ method: 'GET', url: `/v2/sessions/${id}?${projection}`, headers });
                expect(exact.statusCode).toBe(200);
                const snapshot = V2SessionByIdResponseSchema.parse(exact.json()).session;
                expect(snapshot.ownerMetadata).toBeDefined();
                expect(snapshot.workflowOriginBound).toBe(false);
                const readBatch = async (query: string) => {
                    const response = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch' + query, headers,
                        payload: { sessionIds: [id, missing], includeSnapshot: true, includeTurns: false, includeMessages: false } });
                    expect(response.statusCode).toBe(200);
                    return SessionReadBatchResponseV1Schema.parse(response.json()).results;
                };
                expect((await readBatch(''))[0]?.detail).toMatchObject({ status: 200, body: { session: { viewer: expect.any(Object) } } });
                const [authorized, unavailable] = await readBatch(`?${projection}`);
                expect(authorized?.detail).toMatchObject({ status: 200, body: { session: { id, ownerMetadata: snapshot.ownerMetadata } } });
                if (authorized?.detail?.status !== 200) throw new Error('Authorized runtime snapshot missing');
                expect(authorized.detail.body.session.viewer).toBeUndefined();
                expect(authorized.detail.body.session.acceptedTeamCredentialBinding).toBeUndefined();
                expect(unavailable).toMatchObject({ sessionId: missing, detail: { status: 404 } });
                const run = await db.automationRun.create({ data: {
                    accountId: owner.id, originKind: 'direct', originSessionId: id, causeKind: null,
                    workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: 'opaque', scheduledAt: new Date(1), dueAt: new Date(1),
                } });
                try {
                    const [bound] = await readBatch(`?${projection}`);
                    expect(bound?.detail).toMatchObject({ status: 200, body: { session: { workflowOriginBound: true } } });
                    // A result handed to another Session is that Session's too, though it never started a Workflow.
                    const receiver = await db.session.create({ data: { id: crypto.randomUUID(), tag: crypto.randomUUID(), accountId: owner.id,
                        encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: '{"v":1}', ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }) } });
                    const readReceiver = async () => V2SessionByIdResponseSchema.parse((await app.inject({ method: 'GET',
                        url: `/v2/sessions/${receiver.id}?${projection}`, headers })).json()).session.workflowOriginBound;
                    expect(await readReceiver()).toBe(false);
                    await db.automationRun.update({ where: { id: run.id }, data: { resultRecipientSessionId: receiver.id } });
                    expect(await readReceiver()).toBe(true);
                } finally {
                    await db.automationRun.delete({ where: { id: run.id } });
                }
            });
        } finally {
            await db.session.deleteMany({ where: { accountId: owner.id } });
            await db.account.delete({ where: { id: owner.id } });
        }
    });

    it('discloses the Session Computer binding to a participant with a Machine grant that may start Sessions (C79)', async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const participant = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: owner.id,
            metadata: '{}', installationId: crypto.randomUUID() } });
        const id = crypto.randomUUID();
        const homeId = await getOrCreateServerIdentityId();
        await db.session.create({ data: { id, tag: id, accountId: owner.id, encryptionMode: 'plain',
            metadataLayoutVersion: 1, metadata: '{"v":1}', ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }),
            runtimeMachineTarget: { homeId, accountId: owner.id, sessionId: id, machineId: machine.id, installationId: machine.installationId } } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: id, accountId: participant.id,
            createdByAccountId: owner.id, accessLevel: 'edit' } });
        const grant = await db.machineGrant.create({ data: { principalKind: 'account', machineId: machine.id,
            accountId: participant.id, createdByAccountId: owner.id, accessLevel: 'view' } });
        try {
            await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
                const read = async (accountId: string) => {
                    const response = await app.inject({ method: 'GET', url: `/v2/sessions/${id}`,
                        headers: { 'x-test-user-id': accountId, ...currentAccountStoredContentCompatibilityHeaders } });
                    expect(response.statusCode, response.body).toBe(200);
                    return V2SessionByIdResponseSchema.parse(response.json()).session;
                };
                // Can use (`view`) may start a Session on this Machine, so it may route a Fork there.
                expect((await read(participant.id)).computerMachineBinding).toEqual({ homeId, machineId: machine.id });
                await db.machineGrant.update({ where: { id: grant.id }, data: { accessLevel: 'admin' } });
                const shared = await read(participant.id);
                expect(shared.computerMachineBinding).toEqual({ homeId, machineId: machine.id });
                expect(shared.ownerMetadata).toBeUndefined();
                expect(shared.agentState).toBeNull();
                expect((await read(owner.id)).ownerMetadata).toBeDefined();
                await db.machineGrant.delete({ where: { id: grant.id } });
                expect((await read(participant.id)).computerMachineBinding).toBeUndefined();
            });
        } finally {
            await db.session.delete({ where: { id } });
            await db.machine.delete({ where: { id: machine.id } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, participant.id] } } });
        }
    });

    it('tells a reader that the Session waits for its limit and until when, never which account, and a stranger nothing', async () => {
        const [owner, reader, stranger] = await Promise.all([0, 1, 2].map(() => db.account.create({
            data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } })));
        const metadata = { sessionUsageLimitRecoveryV1: { v: 1, status: 'waiting', resumePromptMode: 'custom',
            issueFingerprint: 'usage-limit:claude:turn-1:1000:9000', armedAtMs: 1_000, resetAtMs: 9_000, nextCheckAtMs: 9_500,
            attemptCount: 0, maxAttempts: 5, runtimeAuthRecoveryAttemptId: 'runtime-auth-report:attempt-1', lastProbeError: 'private-error',
            selectedAuth: { kind: 'profile', serviceId: 'claude-subscription', profileId: 'private-profile' } } };
        const ownerMetadata = createSessionOwnerMetadataV1({ metadata });
        if (!ownerMetadata.ok) throw new Error('Owner fixture refused');
        const id = crypto.randomUUID();
        await db.session.create({ data: { id, tag: id, accountId: owner.id, encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: JSON.stringify(projectSessionSharedMetadataV1({ metadata })),
            ownerMetadata: JSON.stringify({ t: 'plain', v: ownerMetadata.ownerMetadata }) } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: id, accountId: reader.id,
            createdByAccountId: owner.id, accessLevel: 'view' } });
        try {
            await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
                const read = (accountId: string) => app.inject({ method: 'GET', url: `/v2/sessions/${id}`,
                    headers: { 'x-test-user-id': accountId, ...currentAccountStoredContentCompatibilityHeaders } });
                const shared = await read(reader.id);
                expect(shared.statusCode, shared.body).toBe(200);
                expect(JSON.parse(V2SessionByIdResponseSchema.parse(shared.json()).session.metadata)).toMatchObject({ usageLimitWaitV1: {
                    status: 'waiting', resetAtMs: 9_000, nextCheckAtMs: 9_500, runtimeAuthRecoveryAttemptId: 'runtime-auth-report:attempt-1' } });
                expect(shared.body).not.toContain('private-');
                const refused = await read(stranger.id);
                expect(refused.statusCode).toBe(404);
                expect(refused.body).not.toContain('usageLimitWaitV1');
            });
        } finally {
            await db.session.delete({ where: { id } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, reader.id, stranger.id] } } });
        }
    });

    it('serves Restricted Session resume detail and the installation envelope only for current placement', async () => {
        const content = tweetnacl.box.keyPair();
        const owner = await db.account.create({ data: {
            ...createSignedAccountContentBinding(content.publicKey), encryptionMode: 'e2ee',
        } });
        const custodian = await db.account.create({ data: { encryptionMode: 'plain' } });
        const signIn = await db.accountSignIn.create({ data: { accountId: custodian.id, kind: 'terminal' } });
        const homeId = await getOrCreateServerIdentityId();
        const machineId = crypto.randomUUID();
        const installationId = crypto.randomUUID();
        const installationXWing = await createXWingDraft11Recipient(randomBytes(32));
        const machine = await db.machine.create({ data: { id: machineId, accountId: custodian.id, signInId: signIn.id,
            active: true, installationId, installationMlDsa65PublicKey: Buffer.from(installationKeyPairFixture().publicKey),
            installationXWingPublicKey: Buffer.from(installationXWing.publicKey), accessClass: 'restricted',
            metadata: encodePlainMachineStoredContent({ host: 'restricted', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/restricted', happyHomeDir: '/home/restricted/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64') } });
        await db.machineGrant.create({ data: { machineId, principalKind: 'account', accountId: owner.id,
            accessLevel: 'view', accessClass: 'restricted', createdByAccountId: custodian.id } });
        const other = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: custodian.id,
            installationId: crypto.randomUUID(), accessClass: 'restricted', metadata: '{}' } });
        const token = await auth.createToken(custodian.id, { restrictedMachine: { v: 1, homeId, machineId, installationId } },
            { kind: 'restricted_machine', authority: 'account_automation', signIn: { existing: signIn.id } });
        const sessionId = crypto.randomUUID();
        const otherSessionId = crypto.randomUUID();
        const keylessSessionId = crypto.randomUUID();
        const key = randomBytes(32);
        const metadata = encodeBase64(await sealSessionDataKeyBundleV0({ v: 1 }, key));
        const ownerMetadata = encodeSessionOwnerMetadataEnvelopeV1(sealSessionOwnerMetadataEnvelopeV1({
            writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: { type: 'dataKey', machineKey: content.secretKey },
            ownerMetadata: { v: 1 }, randomBytes,
        }));
        const recipient = { accountId: custodian.id, homeId, machineId, installationId };
        const scope = { purpose: 'session' as const, sessionId };
        const envelope = sealEncryptedDataKeyEnvelopeV1({ suite: 'other', purpose: 'session',
            context: machineInstallationDataKeyContextV1(recipient, scope), dataKey: key,
            recipientPublicKey: installationXWing.publicKey, kem: await loadXWingDraft11(), randomBytes });
        const accountEnvelope = sealEncryptedDataKeyEnvelopeV1({ suite: 'legacy', purpose: 'session', dataKey: key,
            recipientPublicKey: content.publicKey, randomBytes });
        const placement = { ...recipient, accountId: owner.id };
        try {
            await db.session.createMany({ data: [
                { id: sessionId, runtimeMachineTarget: { ...placement, sessionId } },
                { id: otherSessionId, runtimeMachineTarget: { ...placement, sessionId: otherSessionId,
                    machineId: other.id, installationId: other.installationId } },
                { id: keylessSessionId, runtimeMachineTarget: { ...placement, sessionId: keylessSessionId } },
            ].map(row => ({ ...row, accountId: owner.id, tag: row.id, encryptionMode: 'e2ee', publisherGeneration: 1n,
                metadataLayoutVersion: 1, metadata, ownerMetadata })) });
            await db.sessionDataKeyEnvelope.create({ data: { sessionId, recipientAccountId: owner.id, encryptedDataKey: Buffer.from(accountEnvelope) } });
            // A retained grant to the previous placement must not survive as read authority.
            await db.accessKey.createMany({ data: [sessionId, otherSessionId].map(id => ({
                accountId: owner.id, sessionId: id, machineId, data: 'account-only-key', machineEnvelope: Buffer.from(envelope),
            })) });
            await withAuthenticatedTestApp(app => {
                registerSessionListingRoutes(app);
                registerAccountEncryptionRoutes(app);
            }, async app => {
                const headers = { authorization: `Bearer ${token}`, ...currentAccountStoredContentCompatibilityHeaders };
                const read = (url: string) => app.inject({ method: 'GET', url, headers });
                const own = await read(`/v2/sessions/${sessionId}`);
                expect.soft(own.statusCode, own.body).toBe(200);
                if (own.statusCode === 200) {
                    const body = V2SessionByIdResponseSchema.parse(own.json());
                    expect(Object.keys(body).sort()).toEqual(['accessKey', 'session']);
                    expect(body.session).toMatchObject({ id: sessionId, metadata, encryptionMode: 'e2ee', dataEncryptionKey: null });
                    expect(own.body).not.toContain('account-only-key');
                    expect(own.json().accessKey).toEqual({ machineEnvelope: encodeBase64(envelope) });
                    const delivered = decodeBase64(own.json().accessKey.machineEnvelope);
                    expect(Buffer.from((await openMachineInstallationDataKeyEnvelopeV1({
                        envelope: delivered, recipient, installationXWing, scope,
                    }))!)).toEqual(key);
                }
                // F5: Restricted sign-in without a saved start must also lose detail access when the share ends.
                expect(await inTx(tx => removeMachineAccessGrantInTx(tx, {
                    actorAccountId: custodian.id, machineId, principal: { kind: 'account', accountId: owner.id },
                }))).toMatchObject({ kind: 'removed' });
                const revoked = await read(`/v2/sessions/${sessionId}`);
                expect.soft(revoked.statusCode, revoked.body).toBe(403);
                expect.soft(revoked.json()).toEqual({ error: 'credential_scope_denied' });
                expect.soft(revoked.body).not.toContain(encodeBase64(envelope));
                await db.machineGrant.create({ data: { machineId, principalKind: 'account', accountId: owner.id,
                    accessLevel: 'view', accessClass: 'restricted', createdByAccountId: custodian.id } });
                const foreign = await read(`/v2/sessions/${otherSessionId}`);
                expect.soft(foreign.statusCode).toBe(403);
                expect.soft(foreign.json()).toEqual({ error: 'credential_scope_denied' });
                const keyless = await read(`/v2/sessions/${keylessSessionId}`);
                expect.soft(keyless.statusCode, keyless.body).toBe(200);
                if (keyless.statusCode === 200) expect(keyless.json().accessKey).toEqual({ machineEnvelope: null });
                const currentness = await read('/v1/account/encryption/currentness');
                expect.soft(currentness.statusCode).toBe(403);
                expect.soft(currentness.json()).toEqual({ error: 'present_user_required' });
                await db.session.update({ where: { id: sessionId }, data: {
                    runtimeMachineTarget: { ...placement, sessionId, installationId: other.installationId },
                } });
                const replaced = await read(`/v2/sessions/${sessionId}`);
                expect.soft(replaced.statusCode).toBe(403);
                expect.soft(replaced.json()).toEqual({ error: 'credential_scope_denied' });
            }, { authentication: 'real' });
        } finally {
            await db.accessKey.deleteMany({ where: { accountId: owner.id } });
            await db.session.deleteMany({ where: { accountId: owner.id } });
            await db.machineGrant.deleteMany({ where: { machineId: { in: [machine.id, other.id] } } });
            await db.machine.deleteMany({ where: { id: { in: [machine.id, other.id] } } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, custodian.id] } } });
        }
    });

    async function measureSessionHttpFlow(route: 'list' | 'read-batch') {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        // FLOWBUDGET's foreground corpus is about 1k Sessions. Demand remains
        // a small page/set; retained inventory must not cause body hydration.
        const inventorySessions = 1_000;
        await db.session.createMany({ data: Array.from({ length: inventorySessions }, () => ({
            accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain',
        })) });
        const sessions = await db.session.findMany({ where: { accountId: owner.id }, select: { id: true }, take: 3 });
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const principal = vi.spyOn(requestPrincipalOwner, 'verifyRequestPrincipal');
        const scalarAccess = vi.spyOn(sessionAccessOwner, 'resolveSessionAccessForOperation');
        const batchAccess = vi.spyOn(sessionAccessOwner, 'resolveSessionAccessForRowsInTx');
        const observations: { resources: number; requestAdmissions: number; scalarAccess: number;
            admissionRows: number[]; documentReads: number; sqlStatements: number; databaseReads: Record<string, number> }[] = [];
        try {
            await withAuthenticatedTestApp(registerSessionReadRoutes, async app => {
                const headers = { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' };
                const read = (demanded: typeof sessions) => app.inject(route === 'list'
                    ? { method: 'GET', url: `/v2/sessions?limit=${demanded.length}`, headers }
                    : { method: 'POST', url: '/v2/sessions/read-batch', headers, payload: {
                        sessionIds: demanded.map(session => session.id), accessProjectionVersion: 1,
                        includeSnapshot: true, includeTurns: false, includeMessages: false,
                    } });
                // Bearer admission can load Home policy on first use. Compare
                // Session demand sizes after that one-time work on both paths.
                const warmup = await read(sessions.slice(0, 1));
                expect(warmup.statusCode, warmup.body).toBe(200);
                for (const demanded of [sessions.slice(0, 1), sessions]) {
                    principal.mockClear(); scalarAccess.mockClear(); batchAccess.mockClear();
                    flowSql.statements = 0;
                    const requests: string[] = [];
                    let documentReads = 0;
                    const stop = observeSqliteRequests({ before: request => {
                        requests.push(`${request.model ?? 'raw'}.${request.action}`);
                        const args = request.args as { select?: Record<string, unknown> } | undefined;
                        if (request.model === 'Session' && args?.select?.metadata === true) documentReads++;
                    } });
                    const response = await (async () => {
                        try { return await read(demanded); } finally { stop(); }
                    })();
                    expect(response.statusCode, response.body).toBe(200);
                    const bodies = route === 'list' ? V2SessionListResponseSchema.parse(response.json()).sessions
                        : SessionReadBatchResponseV1Schema.parse(response.json()).results.map(result => {
                            expect(result.detail?.status).toBe(200);
                            return result.detail?.status === 200 ? result.detail.body.session : undefined;
                        });
                    expect(bodies).toHaveLength(demanded.length);
                    if (route === 'read-batch') {
                        expect(bodies.map(body => body?.id).sort()).toEqual(demanded.map(session => session.id).sort());
                    } else {
                        for (const body of bodies) {
                            expect(body).not.toHaveProperty('metadata');
                            expect(body).not.toHaveProperty('agentState');
                        }
                    }
                    observations.push({ resources: demanded.length, requestAdmissions: principal.mock.calls.length,
                        scalarAccess: scalarAccess.mock.calls.length, admissionRows: batchAccess.mock.calls.map(([, , rows]) => rows.length),
                        documentReads, sqlStatements: flowSql.statements,
                        databaseReads: Object.fromEntries([...new Set(requests)].filter(key => !key.startsWith('raw.'))
                            .map(key => [key, requests.filter(value => value === key).length])),
                    });
                    console.info('FLOWBUDGET_SESSION_HTTP_DB', JSON.stringify({ route, inventorySessions, resources: demanded.length,
                        httpRequests: 1, requestAdmissions: principal.mock.calls.length,
                        scalarAccess: scalarAccess.mock.calls.length,
                        batchAccess: batchAccess.mock.calls.map(([, , rows]) => rows.length),
                        sqlStatements: flowSql.statements, documentReads,
                        databaseRequests: Object.fromEntries([...new Set(requests)].map(key => [key, requests.filter(value => value === key).length])),
                    }));
                }
            }, { authentication: 'real' });
            return observations;
        } finally { principal.mockRestore(); scalarAccess.mockRestore(); batchAccess.mockRestore(); }
    }

    it.each(['list', 'read-batch'] as const)('FLOWBUDGET real %s admits each HTTP request once and reads only demanded documents', async route => {
        const observations = await measureSessionHttpFlow(route);
        for (const observation of observations) {
            expect(observation.requestAdmissions).toBe(1); // One physical HTTP request.
            expect(observation.scalarAccess).toBe(0); // Set reads must not fall back to per-id acquisition.
            expect(observation.documentReads).toBe(route === 'list' ? 0 : 1); // One demanded document set.
            expect(observation.sqlStatements, 'The physical SQL observer must be live').toBeGreaterThan(0);
            if (route === 'list') {
                // The access-qualified query admits the compact rows once;
                // no later row-level decision re-admits the same list page.
                expect(observation.admissionRows).toEqual([]);
            }
        }
        // A larger page/set uses the same IO batches, not one query per row.
        // Compare real demand sizes; measured statement totals are not limits.
        expect(observations.at(-1)?.databaseReads).toEqual(observations[0]?.databaseReads);
    });

    it('FLOWBUDGET read-batch admits each demanded Session once without a capture/readmission recheck', async () => {
        const observations = await measureSessionHttpFlow('read-batch');
        for (const observation of observations) {
            expect(observation.admissionRows.reduce((total, rows) => total + rows, 0)).toBe(observation.resources);
        }
    });

    it('FLOWBUDGET exact Session read emits the producer record without a response re-parse', async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        await db.session.create({ data: { id, accountId: owner.id, tag: id, metadata: '{}', encryptionMode: 'plain' } });
        try {
            await withAuthenticatedTestApp(registerSessionListingRoutes, async app => {
                const recordParses = vi.spyOn(V2SessionRecordSchema.shape.metadata._zod, 'run');
                const response = await (async () => {
                    try {
                        const reply = await app.inject({ method: 'GET', url: `/v2/sessions/${id}`,
                            headers: { 'x-test-user-id': owner.id, ...currentAccountStoredContentCompatibilityHeaders } });
                        expect(recordParses.mock.calls).toHaveLength(0);
                        return reply;
                    } finally { recordParses.mockRestore(); }
                })();
                expect(response.statusCode, response.body).toBe(200);
                expect(V2SessionByIdResponseSchema.parse(response.json()).session.id).toBe(id);
            });
        } finally {
            await db.session.deleteMany({ where: { id } });
            await db.account.deleteMany({ where: { id: owner.id } });
        }
    });

    it('FLOWBUDGET read-batch emits producer records without a response re-parse and still refuses another Account', async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const ids = [crypto.randomUUID(), crypto.randomUUID()];
        await db.session.createMany({ data: ids.map(id => ({ id, accountId: owner.id, tag: id, metadata: '{}', encryptionMode: 'plain' })) });
        try {
            await withAuthenticatedTestApp(registerSessionReadBatchRoute, async app => {
                const recordParses = vi.spyOn(V2SessionRecordSchema.shape.metadata._zod, 'run');
                const owned = await (async () => {
                    try {
                        const reply = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch',
                            headers: { 'x-test-user-id': owner.id, ...currentAccountStoredContentCompatibilityHeaders },
                            payload: { sessionIds: ids, includeSnapshot: true, includeTurns: false } });
                        expect(recordParses.mock.calls).toHaveLength(0);
                        return reply;
                    } finally { recordParses.mockRestore(); }
                })();
                expect(owned.statusCode).toBe(200);
                expect(SessionReadBatchResponseV1Schema.parse(owned.json()).results.map(row => row.detail?.status)).toEqual([200, 200]);

                const refused = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch',
                    headers: { 'x-test-user-id': stranger.id, ...currentAccountStoredContentCompatibilityHeaders },
                    payload: { sessionIds: ids, includeSnapshot: true, includeTurns: false } });
                expect(refused.statusCode).toBe(200);
                expect(refused.json().results.map((row: { detail?: { status: number } }) => row.detail?.status)).not.toContain(200);
            });
        } finally {
            await db.session.deleteMany({ where: { id: { in: ids } } });
            await db.account.deleteMany({ where: { id: { in: [owner.id, stranger.id] } } });
        }
    });

    it('keeps owner-metadata batch bytes independent of Agent state size and preserves Session admission', async () => {
        const [owner, stranger] = await Promise.all([0, 1].map(() => db.account.create({
            data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' },
        })));
        const metadata = JSON.stringify({ machineId: 'legacy-machine', path: '/legacy/worktree' });
        const projectKey = 'accepted-project-without-checkout';
        const ownerMetadata = { t: 'plain', v: { v: 1, workspace: { path: '/current/worktree' } } };
        const [legacy, current] = await Promise.all([
            db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), metadata, encryptionMode: 'plain' } }),
            db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: '{"v":1}',
                metadataLayoutVersion: 1, ownerMetadata: JSON.stringify(ownerMetadata), projectKey, encryptionMode: 'plain' } }),
        ]);
        await withAuthenticatedTestApp(registerSessionReadBatchRoute, async app => {
            const read = (userId: string, projection = '') => app.inject({ method: 'POST',
                url: '/v2/sessions/read-batch' + projection,
                headers: { 'x-test-user-id': userId, ...currentAccountStoredContentCompatibilityHeaders },
                payload: { sessionIds: [legacy.id, current.id], accessProjectionVersion: 1,
                    includeSnapshot: true, includeTurns: false, includeMessages: false } });
            const projection = '?projection=owner-metadata';
            const before = await read(owner.id, projection);
            const agentState = JSON.stringify({ requests: {}, completedRequests: {}, extension: 'x'.repeat(16_000) });
            await db.session.updateMany({ where: { id: { in: [legacy.id, current.id] } }, data: { agentState } });
            const after = await read(owner.id, projection);
            expect(after.statusCode, after.body).toBe(200);
            const result = SessionReadBatchResponseV1Schema.parse(after.json()).results;
            expect(result.map(row => row.detail?.status)).toEqual([200, 200]);
            expect(result[0]?.detail).toMatchObject({ body: { session: { metadata, metadataVersion: legacy.metadataVersion } } });
            expect(result[1]?.detail).toMatchObject({ body: { session: { ownerMetadata, projectKey, metadataVersion: current.metadataVersion } } });
            expect(Buffer.byteLength(after.body)).toBe(Buffer.byteLength(before.body));
            const full = await read(owner.id);
            expect(full.json().results.map((row: { detail: { body: { session: { agentState: string } } } }) => row.detail.body.session.agentState)).toEqual([agentState, agentState]);
            const refused = await read(stranger.id, projection);
            expect(refused.json()).toEqual((await read(stranger.id)).json());
            expect(SessionReadBatchResponseV1Schema.parse(refused.json()).results.map(row => row.detail?.status)).toEqual([404, 404]);
        });
    });

    it('delivers the 282-Session encrypted Work batch within the decoded byte budget', async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'e2ee' } });
        const stranger = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'e2ee' } });
        const records = Array.from({ length: 282 }, () => ({
            id: crypto.randomUUID(), tag: crypto.randomUUID(), accountId: owner.id, encryptionMode: 'e2ee',
            metadata: encodeBase64(randomBytes(229)),
        }));
        await db.session.createMany({ data: records });
        await db.sessionDataKeyEnvelope.createMany({ data: records.map(record => ({
            sessionId: record.id, recipientAccountId: owner.id, encryptedDataKey: randomBytes(105),
        })) });
        await withAuthenticatedTestApp(async app => {
            await enableApiCompression(app);
            registerSessionReadBatchRoute(app);
        }, async app => {
            const sessionIds = [...records.map(record => record.id), 'missing-session'];
            const read = (userId: string, accept?: string, encoding = 'identity') => app.inject({ method: 'POST',
                url: '/v2/sessions/read-batch?projection=owner-metadata',
                headers: { 'x-test-user-id': userId, ...currentAccountStoredContentCompatibilityHeaders,
                    ...(accept && { accept }), 'accept-encoding': encoding },
                payload: { sessionIds, accessProjectionVersion: 1, includeSnapshot: true, includeTurns: false, includeMessages: false } });
            const packedType = SESSION_OWNER_METADATA_BATCH_MEDIA_TYPE;
            const packed = await read(owner.id, packedType);
            expect(packed.statusCode).toBe(200);
            expect(packed.rawPayload.length).toBeLessThanOrEqual(123_907);
            expect(packed.headers['content-type']).toBe(packedType);
            const ordinary = SessionReadBatchResponseV1Schema.parse((await read(owner.id)).json());
            expect(ordinary.results.map(row => row.detail?.status)).toEqual([...records.map(() => 200), 404]);
            expect(unpackSessionOwnerMetadataBatchV1(packed.rawPayload, sessionIds)).toEqual(ordinary);
            expect(() => unpackSessionOwnerMetadataBatchV1(packed.rawPayload.subarray(0, -1), sessionIds)).toThrow();
            const refused = await read(stranger.id, packedType);
            expect(unpackSessionOwnerMetadataBatchV1(refused.rawPayload, sessionIds)
                .results.every(row => row.detail?.status === 404)).toBe(true);
            const compressed = await read(owner.id, packedType, 'br');
            expect(compressed.statusCode).toBe(200);
            expect(compressed.headers['content-type']).toBe(packedType);
            expect(compressed.headers['content-encoding']).toBe('br');
            expect(compressed.rawPayload.length).toBeLessThan(packed.rawPayload.length);
            expect(brotliDecompressSync(compressed.rawPayload)).toEqual(packed.rawPayload);
            console.info('Work owner-metadata batch bytes', { ordinary: Buffer.byteLength(JSON.stringify(ordinary)),
                packed: packed.rawPayload.length, brotli: compressed.rawPayload.length });
        });
    });

    it('projects Usage detail at storage without hydrating unused owner cursor bodies', async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const metadata = JSON.stringify(SessionSharedMetadataV1Schema.parse({ v: 1, summary: { text: 'Keep shared facts', updatedAt: 1 } }));
        const agentState = (padding: number) => JSON.stringify({ requests: { permission: { tool: 'Read', turnId: 'turn', createdAt: 10, arguments: { privateText: 'a'.repeat(padding) } } },
            completedRequests: {}, providerExtension: { retained: 'Agent runtime state' } });
        const ownerValue = (padding: number) => SessionOwnerMetadataV1Schema.parse({ v: 1,
            workspace: { name: 'Workspace', path: '/workspace/repository' },
            runtime: { modelSelectionIntentV1: { v: 1, updatedAt: 2, selection: null },
                mcpSelectionV1: { v: 1, managedServersEnabled: false, forceIncludeServerIds: ['server'], forceExcludeServerIds: [] } },
            cursors: { externalSessionAttentionV1: { v: 1, observedProgressToken: 'p'.repeat(padding) } } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(),
            encryptionMode: 'plain', metadataLayoutVersion: 1, metadata, agentState: agentState(128),
            ownerMetadata: JSON.stringify({ t: 'plain', v: ownerValue(128) }) } });
        await withAuthenticatedTestApp((app: Fastify) => {
            registerSessionReadRoutes(app);
            for (const usageProjection of [false, true]) app.get(`/__usage-detail/${usageProjection ? 'usage' : 'full'}`, {
                preHandler: app.authenticate,
            }, async (request, reply) => {
                const result = (await readSessionDetails({ userId: request.userId, sessionIds: [session.id], accessProjectionVersion: 1,
                    usageProjection, authentication: readSessionAccessAuthenticationFromRequest(request),
                    storedContentCompatibility: evaluateAccountStoredContentCompatibility(
                        parseAccountStoredContentCompatibilityHttpHeadersV1(currentAccountStoredContentCompatibilityHeaders)) })).get(session.id)!;
                if (result.status === 'rejected') throw result.reason;
                return reply.code(result.value.status).send(result.value.body);
            });
        }, async app => {
            const headers = { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' };
            const bytes: number[] = [];
            const responseBytes: number[] = [];
            const fullOwnerHydrations: number[] = [];
            const publishedOwners: unknown[] = [];
            for (const padding of [128, 16_000]) {
                const actionConfirmationsV1 = { v: 1, requests: { confirmation: {
                    tool: 'Happier Action confirmation', kind: 'user_action', createdAt: 10, turnId: 'turn', source: 'happier_action',
                    arguments: { actionId: 'usage.query', preview: { privateText: 'c'.repeat(padding) }, sessionId: session.id, turnId: 'turn' },
                    responseTarget: { kind: 'happier_action_confirmation_v1', requestId: 'confirmation', actionId: 'usage.query',
                        inputDigestV1: `sha256:${'a'.repeat(64)}`, runtimeAccountId: owner.id, sessionId: session.id, turnId: 'turn' },
                } }, completedRequests: {} };
                await db.session.update({ where: { id: session.id }, data: {
                    metadata: JSON.stringify(SessionSharedMetadataV1Schema.parse({ ...JSON.parse(metadata), actionConfirmationsV1 })),
                    agentState: agentState(padding), ownerMetadata: JSON.stringify({ t: 'plain', v: ownerValue(padding) }) } });
                let databaseBytes = 0;
                let hydratedOwners = 0;
                const stop = observeSqliteRequests({ after: (request, result) => {
                    if (Array.isArray(result)) for (const row of result) {
                        if (row && typeof row === 'object') for (const field of ['ownerMetadata', 'agentState', 'metadata'] as const) {
                            if (field in row && typeof row[field] === 'string') databaseBytes += Buffer.byteLength(row[field]);
                        }
                    }
                    const args = request.args as { select?: { ownerMetadata?: boolean } } | undefined;
                    if (request.model === 'Session' && args?.select?.ownerMetadata === true) hydratedOwners++;
                } });
                const response = await (async () => {
                    try { return await app.inject({ method: 'GET', url: '/__usage-detail/usage', headers }); }
                    finally { stop(); }
                })();
                expect(response.statusCode, response.body).toBe(200);
                const projected = V2SessionByIdResponseSchema.parse(response.json()).session;
                expect(projected.metadata).toBe(metadata);
                expect(projected.agentState).toBeNull();
                expect(projected.ownerMetadata).toMatchObject({ t: 'plain', v: { v: 1,
                    workspace: { name: 'Workspace', path: '/workspace/repository' }, runtime: ownerValue(0).runtime } });
                publishedOwners.push(projected.ownerMetadata);
                bytes.push(databaseBytes); responseBytes.push(Buffer.byteLength(response.body)); fullOwnerHydrations.push(hydratedOwners);
            }
            expect(bytes[1]).toBe(bytes[0]);
            expect(responseBytes[1]).toBeLessThanOrEqual(responseBytes[0]!);
            expect(fullOwnerHydrations).toEqual([0, 0]);
            const expectedOwner = { t: 'plain', v: { v: 1, workspace: { name: 'Workspace', path: '/workspace/repository' },
                runtime: ownerValue(0).runtime } };
            expect(publishedOwners).toEqual([expectedOwner, expectedOwner]);
            const full = await app.inject({ method: 'GET', url: '/__usage-detail/full', headers });
            expect(full.statusCode, full.body).toBe(200);
            expect(full.json().session.ownerMetadata).toEqual({ t: 'plain', v: ownerValue(16_000) });
            expect(full.json().session.agentState).toBe(agentState(16_000));
            expect(JSON.parse(full.json().session.metadata).actionConfirmationsV1.requests.confirmation.arguments.preview.privateText).toHaveLength(16_000);
        });
    });

    it('keeps Usage detail encryption and recipient admission at the canonical mapper', async () => {
        const plain = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const content = tweetnacl.box.keyPair();
        const encrypted = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding(content.publicKey) } });
        const ownerEnvelope = sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), ownerMetadata: { v: 1,
            workspace: { path: '/encrypted/workspace' }, cursors: { externalSessionAttentionV1: { v: 1, observedProgressToken: 'opaque' } } },
            material: { type: 'dataKey', machineKey: content.secretKey }, randomBytes });
        const sealed = encodeSessionOwnerMetadataEnvelopeV1(ownerEnvelope);
        const rows = await Promise.all([
            db.session.create({ data: { accountId: encrypted.id, tag: crypto.randomUUID(), encryptionMode: 'plain',
                metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }), ownerMetadata: sealed } }),
            db.session.create({ data: { accountId: plain.id, tag: crypto.randomUUID(), encryptionMode: 'plain',
                metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }), ownerMetadata: sealed } }),
            db.session.create({ data: { accountId: plain.id, tag: crypto.randomUUID(), encryptionMode: 'plain',
                metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }), ownerMetadata: '{malformed' } }),
            db.session.create({ data: { accountId: plain.id, tag: crypto.randomUUID(), encryptionMode: 'plain',
                metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }), ownerMetadata: JSON.stringify({ t: 'unexpected', v: { v: 1 } }) } }),
        ]);
        const stateAdmissions = new Map<string, boolean>();
        const read = (userId: string, usageProjection: boolean) => readSessionDetails({ userId, sessionIds: rows.map(row => row.id),
            onUsageStateAdmission: (sessionId, admitted) => { stateAdmissions.set(sessionId, admitted); },
            accessProjectionVersion: 1, usageProjection,
            authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user' }),
            storedContentCompatibility: evaluateAccountStoredContentCompatibility(
                parseAccountStoredContentCompatibilityHttpHeadersV1(currentAccountStoredContentCompatibilityHeaders)) });
        for (const owner of [plain, encrypted]) {
            stateAdmissions.clear();
            const full = await read(owner.id, false);
            expect(stateAdmissions.size).toBe(0);
            const usage = await read(owner.id, true);
            expect([...stateAdmissions]).toEqual(owner.id === encrypted.id ? [[rows[0]!.id, true]] : []);
            expect(usage).toEqual(full);
            for (const result of usage.values()) if (result.status === 'rejected') throw result.reason;
            const first = usage.get(rows[0]!.id)!;
            expect(first).toMatchObject(owner.id === encrypted.id
                ? { status: 'fulfilled', value: { status: 200, body: { session: { ownerMetadata: JSON.parse(sealed) } } } }
                : { status: 'fulfilled', value: { status: 404 } });
            if (owner.id === plain.id) for (const row of rows.slice(1)) {
                expect(usage.get(row.id)).toMatchObject({ status: 'fulfilled', value: { status: 409,
                    body: { code: 'metadata_privacy_upgrade_required' } } });
            }
        }
    });

    it('captures each existing detail batch in one admission snapshot', async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const sessionIds = Array.from({ length: sessionAccessOwner.SESSION_ACCESS_SESSION_BATCH_SIZE + 1 }, () => crypto.randomUUID());
        await db.session.createMany({ data: sessionIds.map(id => ({ id, accountId: owner.id,
            tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' })) });
        const snapshots = new Set<string>();
        const stopObserving = observeSqliteRequests({ before: request => {
            if (request.model === 'Session' && request.transactionId) snapshots.add(request.transactionId);
        } });
        try {
            const details = await readSessionDetails({ userId: owner.id, sessionIds, accessProjectionVersion: 1,
                authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user' }),
                storedContentCompatibility: evaluateAccountStoredContentCompatibility(
                    parseAccountStoredContentCompatibilityHttpHeadersV1(currentAccountStoredContentCompatibilityHeaders)) });
            expect(details.size).toBe(sessionIds.length);
            for (const id of sessionIds) {
                const detail = details.get(id);
                if (detail?.status === 'rejected') throw detail.reason;
                expect(detail).toMatchObject({ status: 'fulfilled', value: { status: 200, body: { session: { id } } } });
            }
            expect(snapshots.size).toBe(Math.ceil(sessionIds.length / sessionAccessOwner.SESSION_ACCESS_SESSION_BATCH_SIZE));
            snapshots.clear();
            const empty = await readSessionDetails({ userId: owner.id, sessionIds: [], accessProjectionVersion: 1,
                authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user' }),
                storedContentCompatibility: evaluateAccountStoredContentCompatibility(
                    parseAccountStoredContentCompatibilityHttpHeadersV1(currentAccountStoredContentCompatibilityHeaders)) });
            expect(empty.size).toBe(0);
            expect(snapshots.size).toBe(0);
        } finally {
            stopObserving();
        }
    });

    it('preserves the scalar observation cut when the batch adds private Follow rule read states', async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(),
            metadata: '{}', encryptionMode: 'plain', seq: 1 } });
        const ruleId = crypto.randomUUID();
        const rule = await setAccountFollowRule({ accountId: owner.id, ruleId,
            authentication: readSessionAccessAuthenticationFromRequest({ authAuthority: 'present_user' }),
            mutation: { expectedVersion: -1, receiver: { kind: 'account' }, content: { t: 'plain', v: {
                v: 1, enabled: true, filter: normalizeSessionListFilterV1({ show: ['sessions'] }), policy: { preset: 'important' },
            } } } });
        expect(rule.ok).toBe(true);
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        await withAuthenticatedTestApp(registerSessionReadRoutes, async app => {
            const headers = { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' };
            const scalar = await app.inject({ method: 'GET', url: `/v2/sessions/${session.id}?accessProjectionVersion=1`, headers });
            expect(scalar.statusCode, scalar.body).toBe(200);
            expect(scalar.json().observationCursor).toEqual(expect.any(Number));
            const batch = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers,
                payload: { sessionIds: [session.id], accessProjectionVersion: 1,
                    includeSnapshot: true, includeTurns: false, includeMessages: false } });
            expect(batch.statusCode, batch.body).toBe(200);
            const detail = SessionReadBatchResponseV1Schema.parse(batch.json()).results[0]?.detail;
            expect(detail).toMatchObject({ status: 200, body: { session: { viewer: {
                ruleReadStates: [{ ruleId }],
            } } } });
            if (detail?.status !== 200) throw new Error('Expected an admitted batch detail');
            expect(detail.body.observationCursor).toBe(scalar.json().observationCursor);
        }, { authentication: 'real' });
    });

    it('atomically creates pre-encrypted display before the server allocates its Session id', async () => {
        const sessionKey = new Uint8Array(32).fill(8);
        const material = { type: 'dataKey' as const, machineKey: new Uint8Array(32).fill(7) };
        const owner = await db.account.create({ data: {
            ...createSignedAccountContentBinding(tweetnacl.box.keyPair.fromSecretKey(material.machineKey).publicKey),
            encryptionMode: 'e2ee',
        } });
        const random = (length: number) => new Uint8Array(length).fill(4);
        const sharedMetadata = SessionSharedMetadataV1Schema.parse({ v: 1, summary: { text: 'Before-id shared title', updatedAt: 0 } });
        const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1, workspace: { name: 'Before-id private title' } });
        const semantic = projectSessionDisplayV1({ sharedMetadata, ownerMetadata });
        const shared = await sealSessionSharedDisplayEnvelopeV1({ sessionMode: 'e2ee', display: semantic.shared,
            encryptPayload: async payload => encodeBase64(await sealSessionDataKeyBundleV0(payload, sessionKey), 'base64') });
        const privateDisplay = sealSessionOwnerDisplayEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), accountMode: 'e2ee', display: semantic.owner!,
            material, randomBytes: random });
        if (!shared.ok || !privateDisplay.ok || !owner.contentPublicKey) throw new Error('Canonical before-id display producer failed');
        const displayProjectionV1 = { v: 1, metadataLayoutVersion: 1, sourceMetadataVersion: 0,
            shared: shared.envelope, owner: privateDisplay.envelope };
        const metadataEnvelope = sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), ownerMetadata, material, randomBytes: random });
        const body = { tag: crypto.randomUUID(), metadataLayoutVersion: 1, encryptionMode: 'e2ee',
            sharedMetadata: { ciphertext: encodeBase64(await sealSessionDataKeyBundleV0(sharedMetadata, sessionKey), 'base64') },
            ownerMetadata: metadataEnvelope, agentState: null, displayProjectionV1,
            dataEncryptionKey: encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: sessionKey,
                recipientPublicKey: new Uint8Array(owner.contentPublicKey), randomBytes: random }), 'base64') };
        const token = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        await withAuthenticatedTestApp(app => { registerSessionReadRoutes(app); registerSessionCreateOrLoadRoute(app); }, async app => {
            const headers = { authorization: `Bearer ${token}`, 'x-happier-account-stored-content-protocol': '4' };
            expect(body).not.toHaveProperty('id');
            const created = await app.inject({ method: 'POST', url: '/v1/sessions', headers, payload: body });
            expect(created.statusCode, created.body).toBe(200);
            const sessionId = created.json().session.id as string;
            const stored = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
            expect(stored.metadataVersion).toBe(0);
            expect(JSON.parse(stored.displayProjectionV1 ?? 'null')).toEqual(displayProjectionV1);
            const listed = await app.inject({ method: 'GET', url: '/v2/sessions', headers });
            expect(listed.statusCode, listed.body).toBe(200);
            expect(listed.json().sessions.find((row: { id: string }) => row.id === sessionId).displayProjectionV1).toEqual(displayProjectionV1);
            const replayed = await app.inject({ method: 'POST', url: '/v1/sessions', headers,
                payload: { ...body, displayProjectionV1: null, sharedMetadata: { ciphertext: 'losing-create-content' } } });
            expect(replayed.statusCode, replayed.body).toBe(200);
            expect(replayed.json()).toMatchObject({ created: false, session: { id: sessionId } });
            const winner = await db.session.findUniqueOrThrow({ where: { id: sessionId } });
            expect(winner.metadata).toBe(stored.metadata);
            expect(winner.displayProjectionV1).toBe(stored.displayProjectionV1);
            const invalidRevision = await app.inject({ method: 'POST', url: '/v1/sessions', headers,
                payload: { ...body, tag: crypto.randomUUID(), displayProjectionV1: { ...displayProjectionV1, sourceMetadataVersion: 1 } } });
            expect(invalidRevision.statusCode, invalidRevision.body).toBe(400);
            const wrongMode = sealSessionSharedDisplayEnvelopeV1Sync({ sessionMode: 'plain', display: semantic.shared });
            if (!wrongMode.ok) throw new Error('Canonical plain display producer failed');
            const invalidMode = await app.inject({ method: 'POST', url: '/v1/sessions', headers,
                payload: { ...body, tag: crypto.randomUUID(), displayProjectionV1: { ...displayProjectionV1, shared: wrongMode.envelope } } });
            expect(invalidMode.statusCode, invalidMode.body).toBe(400);
            expect(await db.session.count({ where: { accountId: owner.id } })).toBe(1);
        }, { authentication: 'real' });
    }, 120_000);

    it('commits display with its metadata tuple and reads it through the compact list', async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const previousOwner = { t: 'plain', v: { v: 1 } } as const;
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(),
            encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
            ownerMetadata: JSON.stringify(previousOwner) } });
        const sharedMetadata = SessionSharedMetadataV1Schema.parse({ v: 1, summary: { text: 'Shared display title', updatedAt: 1 } });
        const ownerMetadata = SessionOwnerMetadataV1Schema.parse({ v: 1, workspace: { name: 'Private display title', path: '/private/repository' } });
        const display = projectSessionDisplayV1({ sharedMetadata, ownerMetadata });
        const shared = sealSessionSharedDisplayEnvelopeV1Sync({ sessionMode: 'plain', display: display.shared });
        const privateDisplay = sealSessionOwnerDisplayEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), accountMode: 'plain', display: display.owner! });
        if (!shared.ok || !privateDisplay.ok) throw new Error('Canonical plain display producer failed');
        const displayProjectionV1 = { v: 1, sourceMetadataVersion: 1, metadataLayoutVersion: 1,
            shared: shared.envelope, owner: privateDisplay.envelope };
        const ownerToken = await auth.createToken(owner.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const editor = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: owner.id,
            accountId: editor.id, accessLevel: 'edit' } });
        const editorToken = await auth.createToken(editor.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        await withAuthenticatedTestApp(app => { registerSessionReadRoutes(app); registerSessionPatchRoute(app); }, async app => {
            const headers = { authorization: `Bearer ${ownerToken}`, 'x-happier-account-stored-content-protocol': '4' };
            const payload = { mode: 'owner', metadataLayoutVersion: 1, expectedOwnerMetadata: previousOwner,
                ownerMetadata: { t: 'plain', v: ownerMetadata }, sharedMetadata: { ciphertext: JSON.stringify(sharedMetadata), expectedVersion: 0 },
                agentState: { ciphertext: null, expectedVersion: 0 }, displayProjectionV1 };
            const written = await app.inject({ method: 'PATCH', url: `/v2/sessions/${session.id}`, headers, payload });
            expect(written.statusCode, written.body).toBe(200);
            const stored = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(stored.metadataVersion).toBe(1);
            expect(JSON.parse(stored.displayProjectionV1 ?? 'null')).toEqual(displayProjectionV1);
            const list = await app.inject({ method: 'GET', url: '/v2/sessions', headers });
            expect(list.statusCode, list.body).toBe(200);
            expect(list.json().sessions.find((row: { id: string }) => row.id === session.id)).toMatchObject({
                documents: 'omitted', metadataVersion: 1, displayProjectionV1,
            });
            const ownerRetry = await app.inject({ method: 'PATCH', url: `/v2/sessions/${session.id}`, headers, payload });
            expect(ownerRetry.statusCode, ownerRetry.body).toBe(200);
            expect((await db.session.findUniqueOrThrow({ where: { id: session.id } })).metadataVersion).toBe(1);
            const wrongAccountMode = sealSessionOwnerDisplayEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), accountMode: 'e2ee', display: display.owner!,
                material: { type: 'dataKey', machineKey: new Uint8Array(32).fill(7) }, randomBytes: length => new Uint8Array(length).fill(4) });
            if (!wrongAccountMode.ok) throw new Error('Canonical encrypted display producer failed');
            const incompatibleOwner = await app.inject({ method: 'PATCH', url: `/v2/sessions/${session.id}`, headers,
                payload: { ...payload, expectedOwnerMetadata: payload.ownerMetadata,
                    sharedMetadata: { ...payload.sharedMetadata, expectedVersion: 1 },
                    agentState: { ...payload.agentState, expectedVersion: stored.agentStateVersion },
                    displayProjectionV1: { ...displayProjectionV1, sourceMetadataVersion: 2, owner: wrongAccountMode.envelope } } });
            expect(incompatibleOwner.statusCode, incompatibleOwner.body).toBe(400);
            const losingMetadata = SessionSharedMetadataV1Schema.parse({ v: 1, summary: { text: 'Losing title', updatedAt: 2 } });
            const losingDisplay = sealSessionSharedDisplayEnvelopeV1Sync({ sessionMode: 'plain',
                display: projectSessionDisplayV1({ sharedMetadata: losingMetadata }).shared });
            if (!losingDisplay.ok) throw new Error('Canonical stale display producer failed');
            const stale = await app.inject({ method: 'PATCH', url: `/v2/sessions/${session.id}`, headers,
                payload: { ...payload, sharedMetadata: { ...payload.sharedMetadata, ciphertext: JSON.stringify(losingMetadata) },
                    displayProjectionV1: { ...displayProjectionV1, shared: losingDisplay.envelope } } });
            expect(stale.statusCode, stale.body).toBe(409);
            const afterConflict = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(afterConflict.displayProjectionV1).toBe(stored.displayProjectionV1);
            const editorHeaders = { ...headers, authorization: `Bearer ${editorToken}` };
            const editedMetadata = SessionSharedMetadataV1Schema.parse({ v: 1, summary: { text: 'Edited shared display', updatedAt: 2 } });
            const editedDisplay = sealSessionSharedDisplayEnvelopeV1Sync({ sessionMode: 'plain',
                display: projectSessionDisplayV1({ sharedMetadata: editedMetadata }).shared });
            if (!editedDisplay.ok) throw new Error('Canonical editor display producer failed');
            const sharedOnly = { ...displayProjectionV1, sourceMetadataVersion: 2, shared: editedDisplay.envelope, owner: undefined };
            const sharedPatch = { mode: 'shared_editor', metadataLayoutVersion: 1,
                sharedMetadata: { ciphertext: JSON.stringify(editedMetadata), expectedVersion: 1 }, displayProjectionV1: sharedOnly };
            const forged = await app.inject({ method: 'PATCH', url: `/v2/sessions/${session.id}`, headers: editorHeaders,
                payload: { ...sharedPatch, displayProjectionV1: { ...sharedOnly, owner: privateDisplay.envelope } } });
            expect(forged.statusCode, forged.body).toBe(400);
            const tupleWrites: unknown[] = [];
            const stopObserving = observeSqliteRequests({ after: async request => {
                if (request.model === 'Session' && request.action === 'updateMany') tupleWrites.push(request.args);
            } });
            try {
                const edited = await app.inject({ method: 'PATCH', url: `/v2/sessions/${session.id}`, headers: editorHeaders, payload: sharedPatch });
                expect(edited.statusCode, edited.body).toBe(200);
            } finally { stopObserving(); }
            // The same durable UPDATE that advances the tuple must prove the
            // captured owner content did not change while retaining its leaf.
            expect(tupleWrites).toEqual(expect.arrayContaining([expect.objectContaining({
                where: expect.objectContaining({ id: session.id, metadataVersion: 1, ownerMetadata: stored.ownerMetadata }),
                data: expect.objectContaining({ metadataVersion: 2 }),
            })]));
            const preserved = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(JSON.parse(preserved.displayProjectionV1 ?? 'null')).toEqual({ ...sharedOnly, owner: privateDisplay.envelope });
            const sharedRetry = await app.inject({ method: 'PATCH', url: `/v2/sessions/${session.id}`, headers: editorHeaders,
                payload: sharedPatch });
            expect(sharedRetry.statusCode, sharedRetry.body).toBe(200);
            expect((await db.session.findUniqueOrThrow({ where: { id: session.id } })).displayProjectionV1).toBe(preserved.displayProjectionV1);
            const editorList = await app.inject({ method: 'GET', url: '/v2/sessions', headers: editorHeaders });
            expect(editorList.statusCode, editorList.body).toBe(200);
            const sharedRow = editorList.json().sessions.find((row: { id: string }) => row.id === session.id);
            expect(sharedRow.displayProjectionV1).toEqual(JSON.parse(JSON.stringify(sharedOnly)));
            expect(editorList.body).not.toContain('Private display title');
            expect(editorList.body).not.toContain('/private/repository');
            const invalidLink = await app.inject({ method: 'PATCH', url: `/v2/sessions/${session.id}`, headers: editorHeaders,
                payload: { ...sharedPatch, sharedMetadata: { ...sharedPatch.sharedMetadata, expectedVersion: 2 },
                    displayProjectionV1: { ...sharedOnly, sourceMetadataVersion: 99 } } });
            expect(invalidLink.statusCode, invalidLink.body).toBe(400);
            const omitted = await app.inject({ method: 'PATCH', url: `/v2/sessions/${session.id}`, headers: editorHeaders,
                payload: { mode: 'shared_editor', metadataLayoutVersion: 1,
                    sharedMetadata: { ciphertext: JSON.stringify({ v: 1, summary: { text: 'No display producer', updatedAt: 3 } }), expectedVersion: 2 } } });
            expect(omitted.statusCode, omitted.body).toBe(200);
            expect((await db.session.findUniqueOrThrow({ where: { id: session.id } })).displayProjectionV1).toBeNull();
            const ownerWithoutLeaf = await app.inject({ method: 'PATCH', url: `/v2/sessions/${session.id}`, headers,
                payload: { ...payload, expectedOwnerMetadata: payload.ownerMetadata,
                    sharedMetadata: { ...payload.sharedMetadata, expectedVersion: 3 },
                    agentState: { ...payload.agentState, expectedVersion: stored.agentStateVersion },
                    displayProjectionV1: { ...displayProjectionV1, owner: undefined, sourceMetadataVersion: 4 } } });
            expect(ownerWithoutLeaf.statusCode, ownerWithoutLeaf.body).toBe(200);
            const ownerDropped = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(JSON.parse(ownerDropped.displayProjectionV1 ?? 'null')).toEqual({
                v: 1, metadataLayoutVersion: 1, sourceMetadataVersion: 4, shared: shared.envelope,
            });
            await db.session.update({ where: { id: session.id }, data: { displayProjectionV1: '{invalid-retained-display' } });
            const full = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers,
                payload: { sessionIds: [session.id], accessProjectionVersion: 1,
                    includeSnapshot: true, includeTurns: false, includeMessages: false } });
            expect(full.statusCode, full.body).toBe(200);
            expect(full.json().results[0]).toMatchObject({ detail: { status: 200, body: { session: { metadataVersion: 4,
                metadata: payload.sharedMetadata.ciphertext } } } });
            expect(full.json().results[0].detail.body.session).not.toHaveProperty('displayProjectionV1');
            // A stale stored linkage is not proof that the exact old owner leaf
            // still describes this tuple, even though its ciphertext is present.
            await db.session.update({ where: { id: session.id }, data: {
                displayProjectionV1: JSON.stringify({ ...displayProjectionV1, sourceMetadataVersion: 3 }),
            } });
            const afterUnprovenOwner = { ...sharedOnly, sourceMetadataVersion: 5 };
            const unproven = await app.inject({ method: 'PATCH', url: `/v2/sessions/${session.id}`, headers: editorHeaders,
                payload: { ...sharedPatch, sharedMetadata: { ...sharedPatch.sharedMetadata, expectedVersion: 4 },
                    displayProjectionV1: afterUnprovenOwner } });
            expect(unproven.statusCode, unproven.body).toBe(200);
            const unprovenStored = await db.session.findUniqueOrThrow({ where: { id: session.id } });
            expect(JSON.parse(unprovenStored.displayProjectionV1 ?? 'null')).toEqual(JSON.parse(JSON.stringify(afterUnprovenOwner)));
        }, { authentication: 'real' });
    }, 120_000);

    it('hydrates only the current runtime managed subtree without granting exact detail or transcripts', async () => {
        const fixture = await createMaterializedEphemeralRunnerFixture();
        const sharedRoot = JSON.stringify(projectSessionSharedMetadataV1({ metadata: { summary: { text: 'shared-root', updatedAt: 0 } } }));
        const sharedChild = JSON.stringify(projectSessionSharedMetadataV1({ metadata: { summary: { text: 'shared-child', updatedAt: 0 } } }));
        const display = projectSessionDisplayV1({ sharedMetadata: SessionSharedMetadataV1Schema.parse(JSON.parse(sharedRoot)),
            ownerMetadata: SessionOwnerMetadataV1Schema.parse({ v: 1, workspace: { name: 'owner-only display' } }) });
        const sharedDisplay = sealSessionSharedDisplayEnvelopeV1Sync({ sessionMode: 'plain', display: display.shared });
        const ownerDisplay = sealSessionOwnerDisplayEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }), accountMode: 'plain', display: display.owner! });
        if (!sharedDisplay.ok || !ownerDisplay.ok) throw new Error('Canonical runtime display producer failed');
        const displayProjectionV1 = { v: 1 as const, sourceMetadataVersion: 0, metadataLayoutVersion: 1 as const,
            shared: sharedDisplay.envelope, owner: ownerDisplay.envelope };
        await db.session.update({ where: { id: fixture.sessionId }, data: {
            metadata: sharedRoot,
            displayProjectionV1: JSON.stringify(displayProjectionV1),
            ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1, workspace: { name: 'owner-only' } } }),
            agentState: 'owner-agent-state', agentStateVersion: 1,
        } });
        const child = await db.session.create({ data: { accountId: fixture.accountId, tag: crypto.randomUUID(),
            encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: sharedChild,
            ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }) } });
        const outside = await db.session.create({ data: { accountId: fixture.accountId, tag: crypto.randomUUID(),
            encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1, name: 'outside' }),
            ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }) } });
        const edge = await db.sessionFollowEdge.create({ data: {
            sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: child.id }),
            sourceSessionId: child.id, destinationSessionId: fixture.sessionId, relation: 'manager',
            managerSourceSessionId: child.id, policyJson: JSON.stringify({ preset: 'important' }),
        } });
        await withAuthenticatedTestApp(registerSessionReadRoutes, async app => {
            const headers = { authorization: `Bearer ${fixture.token}`, 'x-happier-account-stored-content-protocol': '4' };
            const demand = { sessionIds: [fixture.sessionId, child.id, outside.id], underSessionId: fixture.sessionId,
                accessProjectionVersion: 1, includeSnapshot: true, includeTurns: false, includeMessages: false };
            const read = () => app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers, payload: demand });
            const batch = await read();
            expect(batch.statusCode, batch.body).toBe(200);
            const { results } = SessionReadBatchResponseV1Schema.parse(batch.json());
            expect(results).toMatchObject([
                { sessionId: fixture.sessionId, detail: { status: 200, body: { session: { metadata: sharedRoot, agentState: null, effectiveAccess: { level: 'view', sources: [] } } } } },
                { sessionId: child.id, detail: { status: 200, body: { session: { metadata: sharedChild, agentState: null } } } },
                { sessionId: outside.id, detail: { status: 404 } },
            ]);
            for (const result of results) {
                expect(result).not.toHaveProperty('turns');
                expect(result).not.toHaveProperty('messages');
                if (result.detail?.status === 200) expect(result.detail.body).not.toHaveProperty('observationCursor');
                if (result.detail?.status === 200) for (const field of ['viewer', 'ownerMetadata', 'lastViewedSessionSeq', 'unreadSince', 'receivedRuleCount']) {
                    expect(result.detail.body.session).not.toHaveProperty(field);
                }
            }
            expect(batch.body).not.toContain('owner-only');
            expect(batch.body).not.toContain('owner-agent-state');
            const runtimeList = await app.inject({ method: 'POST', url: '/v2/sessions/query', headers,
                payload: SessionListQueryV1Schema.parse({ v: 1, storage: 'active', includeInactive: true,
                    scope: 'all_accessible', attention: 'any', audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, underSessionId: fixture.sessionId }) });
            expect(runtimeList.statusCode, runtimeList.body).toBe(200);
            const runtimeRow = runtimeList.json().sessions.find((row: { id: string }) => row.id === fixture.sessionId);
            expect(runtimeRow.displayProjectionV1).toEqual({ ...displayProjectionV1, owner: undefined });
            expect(runtimeRow.displayProjectionV1).not.toHaveProperty('owner');
            expect(results[0]?.detail).toMatchObject({ status: 200, body: { session: {
                displayProjectionV1: { shared: sharedDisplay.envelope },
            } } });
            if (results[0]?.detail?.status === 200) expect(results[0].detail.body.session.displayProjectionV1).not.toHaveProperty('owner');
            const ownSnapshot = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers,
                payload: { sessionIds: [fixture.sessionId], accessProjectionVersion: 1,
                    includeSnapshot: true, includeTurns: false, includeMessages: false } });
            expect(ownSnapshot.statusCode, ownSnapshot.body).toBe(403);
            expect(ownSnapshot.json()).toEqual({ error: 'present_user_required' });
            const accountBound = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch',
                headers: { ...headers, authorization: `Bearer ${fixture.accountToken}` }, payload: demand });
            expect(accountBound.statusCode, accountBound.body).toBe(200);
            expect(accountBound.json().results.map((result: { detail: { status: number } }) => result.detail.status)).toEqual([200, 200, 404]);
            const exact = await app.inject({ method: 'GET', url: `/v2/sessions/${child.id}?accessProjectionVersion=1`, headers });
            expect(exact.statusCode, exact.body).toBe(403);
            expect(exact.json()).toEqual({ error: 'present_user_required' });
            const unbounded = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers,
                payload: { sessionIds: [child.id], accessProjectionVersion: 1, includeSnapshot: true, includeTurns: false, includeMessages: false } });
            expect(unbounded.statusCode, unbounded.body).toBe(403);
            for (const mutation of [{ includeTurns: true }, { includeMessages: true }]) {
                const denied = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers, payload: { ...demand, ...mutation } });
                expect(denied.statusCode, denied.body).toBe(400);
            }
            const escaped = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers,
                payload: { ...demand, underSessionId: child.id } });
            expect(escaped.statusCode, escaped.body).toBe(403);
            let detached = false;
            const stop = observeSqliteRequests({ after: async request => {
                const select = (request.args as { select?: { metadata?: boolean } } | undefined)?.select;
                if (detached || request.model !== 'Session' || request.action !== 'findMany' || select?.metadata !== true) return;
                detached = true;
                await db.sessionFollowEdge.delete({ where: { destinationSessionId_sourceKey_relation: {
                    destinationSessionId: edge.destinationSessionId, sourceKey: edge.sourceKey, relation: edge.relation,
                } } });
            } });
            try {
                const captured = await read();
                expect(captured.statusCode, captured.body).toBe(200);
                expect(captured.json().results[0]).toMatchObject({ sessionId: fixture.sessionId, detail: { status: 200 } });
                // The finite read retains its admitted snapshot. The 10-29
                // owner ruling withdraws subtree access at the next request.
                expect(captured.json().results[1]).toMatchObject({ sessionId: child.id, detail: { status: 200 } });
                const next = await read();
                expect(next.statusCode, next.body).toBe(200);
                expect(next.json().results[1]).toMatchObject({ sessionId: child.id, detail: { status: 404 } });
            } finally { stop(); }
        }, { authentication: 'real' });
    }, 120_000);

    it('admits only signed snapshot preparation within requester access and applies subtree filters and currentness', async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const keyPair = installationKeyPairFixture();
        const machine = await db.machine.create({ data: { accountId: owner.id, id: crypto.randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'snapshot-controller', platform: 'linux', happyCliVersion: 'test',
                homeDir: '/home/controller', happyHomeDir: '/home/controller/.happier' }),
            dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: new Uint8Array(keyPair.publicKey) } });
        const createSession = (accountId = owner.id) => db.session.create({ data: { accountId, tag: crypto.randomUUID(),
            encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
            ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }), active: true, lastActiveAt: new Date() } });
        const foreignOwner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const [source, child, outside, foreign] = await Promise.all([
            createSession(), createSession(), createSession(), createSession(foreignOwner.id),
        ]);
        await db.accessKey.create({ data: { accountId: owner.id, sessionId: source.id, machineId: machine.id, data: 'source-key' } });
        await db.sessionFollowEdge.create({ data: { sourceSessionId: child.id,
            sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: child.id }),
            destinationSessionId: source.id, relation: 'manager', managerSourceSessionId: child.id,
            policyJson: JSON.stringify({ preset: 'important' }) } });
        const pat = await auth.createApiToken({ accountId: owner.id, tokenId: crypto.randomUUID(), label: await preparePlainAccountApiTokenLabel(owner.id, 'snapshot reader') });
        const principal = (await auth.verifyToken(pat.token))?.apiTokenPrincipal;
        if (!principal) throw new Error('Expected the real PAT principal');
        const homeId = await getOrCreateServerIdentityId();
        const mint = async (actionId: ActionId, input: unknown, options: { installed?: boolean; scoped?: boolean } = {}) => {
            const requestId = crypto.randomUUID();
            const target = { kind: 'machine' as const, machineId: machine.id };
            const parsedInput = normalizeStrictJsonValue(getActionSpec(actionId).inputSchema.parse(input));
            const envelope = { v: 1 as const, requestId, target, input: parsedInput };
            const routing = { serverIdentityId: homeId, accountId: owner.id, machineId: machine.id, actionId,
                requestId, requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope), target };
            if (options.installed) return auth.mintExternalActionExecutionAuthorization({ ...routing,
                authentication: { kind: 'account', tokenEpoch: owner.tokenEpoch },
                sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: source.id, starterDepth: 0, turnDepth: 0 },
                    sourceTurnId: 'snapshot-turn', callerPermissionMode: 'default', causalPermissionAuthority: null, requestId },
                sessionActionSource: { machineId: machine.id, installationId: machine.installationId! },
            }, { input: parsedInput, resolveCurrentSessionMachine: async () => machine.id });
            const grant = options.scoped ? { ...API_TOKEN_FULL_GRANT_V1,
                actions: { families: [], ids: [actionId] }, targets: { sessions: [source.id], machines: [machine.id] } }
                : { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: [actionId] } };
            await db.accountApiToken.update({ where: { id: pat.tokenId }, data: { accessGrant: grant } });
            return auth.mintExternalActionExecutionAuthorization({ ...routing, principalId: principal.principalId,
                credentialId: principal.credentialId, grant }, { input: parsedInput });
        };
        await withAuthenticatedTestApp(app => {
            // Current publisher discovery is a transport boundary; source custody and grant checks remain real.
            app.decorate('resolveCurrentSessionMachine', async () => machine.id);
            registerSessionReadRoutes(app);
        }, async app => {
            const path = '/v2/sessions/read-batch';
            const demand = { sessionIds: [source.id, foreign.id], includeSnapshot: true, includeTurns: false,
                includeMessages: false, accessProjectionVersion: 1 };
            const read = (root: ExternalActionExecutionAuthorizationV1, body: InjectOptions["payload"] = demand,
                effectActionId: string = root.binding.actionId, signedBody: unknown = body) => app.inject({ method: 'POST', url: path,
                payload: body, headers: { 'x-happier-account-stored-content-protocol': '4',
                    [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
                    [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: effectActionId,
                    [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(root.binding.target),
                    [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
                        effectActionId, target: root.binding.target, installationId: root.binding.installationId,
                        requestId: root.binding.requestId, method: 'POST', path, body: signedBody, privateKey: keyPair.secretKey }),
                } });
            for (const request of [
                { actionId: 'session.list', input: {} },
                { actionId: 'follow.preview', input: { receiver: { kind: 'account' }, filter: normalizeSessionListFilterV1({ show: ['sessions'] }) } },
                { actionId: 'discussion.candidates.list', input: { source: 'sessions' } },
                { actionId: 'session.status.get', input: { sessionId: { selector: 'self', of: source.id } } },
                { actionId: 'session.targets.resolve', input: { actionId: 'session.goal.get', target: { selector: 'workers', of: source.id } } },
                { actionId: 'session.goal.set', input: { objective: 'Selected goal', sessionId: { selector: 'self', of: source.id } } },
            ] as const) {
                const root = await mint(request.actionId, request.input);
                const response = await read(root);
                expect(response.statusCode, `${request.actionId}: ${response.body}`).toBe(200);
                const { results } = SessionReadBatchResponseV1Schema.parse(response.json());
                expect(results).toMatchObject([{ sessionId: source.id, detail: { status: 200 } },
                    { sessionId: foreign.id, detail: { status: 404 } }]);
                expect(results.every(result => result.turns === undefined && result.messages === undefined)).toBe(true);
                const { includeTurns: _turns, ...withoutTurns } = demand;
                for (const body of [{ ...demand, includeTurns: true }, withoutTurns, { ...demand, includeMessages: true }]) {
                    const denied = await read(root, body);
                    expect(denied.statusCode, `${request.actionId}: ${denied.body}`).toBe(401);
                }
                expect((await read(root, demand, 'session.message.send')).statusCode).toBe(401);
            }
            const root = await mint('session.list', {});
            expect((await read(root, { ...demand, includeSnapshot: false, includeMessages: true })).statusCode).toBe(401);
            expect((await read(root, { ...demand, unrecognized: true })).statusCode).toBe(400);
            expect((await read(root, { ...demand, sessionIds: [outside.id] }, root.binding.actionId, demand)).statusCode).toBe(401);
            expect((await app.inject({ method: 'POST', url: path, payload: demand,
                headers: { authorization: `Bearer ${pat.token}`, 'x-happier-account-stored-content-protocol': '4' } })).statusCode).toBe(403);
            const unrelated = await mint('agents.models.list', { agentId: 'codex', backendTargetKey: 'agent:happier.agent.codex/codex' });
            expect((await read(unrelated)).statusCode).toBe(401);

            const scoped = await mint('session.goal.set', { objective: 'Scoped goal',
                sessionId: { selector: 'self', of: source.id } }, { scoped: true });
            expect((await read(scoped, { ...demand, sessionIds: [source.id] })).statusCode).toBe(200);
            expect((await read(scoped, { ...demand, sessionIds: [source.id, outside.id] })).statusCode).toBe(401);
            await db.accountApiToken.update({ where: { id: pat.tokenId }, data: { accessGrant: API_TOKEN_FULL_GRANT_V1 } });
            expect((await read(scoped, { ...demand, sessionIds: [outside.id] })).statusCode).toBe(401);

            const installed = await mint('session.list', { underSessionId: source.id }, { installed: true });
            const subtreeDemand = { ...demand, sessionIds: [child.id, outside.id], underSessionId: source.id };
            const subtree = await read(installed, subtreeDemand);
            expect(subtree.statusCode, subtree.body).toBe(200);
            expect(subtree.json().results).toMatchObject([{ sessionId: child.id, detail: { status: 200 } },
                { sessionId: outside.id, detail: { status: 404 } }]);
            const requesterDemand = { ...demand, sessionIds: [child.id, outside.id, foreign.id] };
            const requesterSnapshot = await read(installed, requesterDemand);
            expect(requesterSnapshot.statusCode, requesterSnapshot.body).toBe(200);
            expect(SessionReadBatchResponseV1Schema.parse(requesterSnapshot.json()).results).toMatchObject([
                { sessionId: child.id, detail: { status: 200 } },
                { sessionId: outside.id, detail: { status: 200 } },
                { sessionId: foreign.id, detail: { status: 404 } },
            ]);

            const otherSubtree = await read(installed, { ...requesterDemand, underSessionId: outside.id });
            expect(otherSubtree.statusCode, otherSubtree.body).toBe(200);
            expect(SessionReadBatchResponseV1Schema.parse(otherSubtree.json()).results).toMatchObject([
                { sessionId: child.id, detail: { status: 404 } },
                { sessionId: outside.id, detail: { status: 200 } },
                { sessionId: foreign.id, detail: { status: 404 } },
            ]);
            await db.sessionFollowEdge.delete({ where: { destinationSessionId_sourceSessionId_relation: {
                destinationSessionId: source.id, sourceSessionId: child.id, relation: 'manager',
            } } });
            expect((await read(installed, subtreeDemand)).json().results[0]).toMatchObject({ sessionId: child.id, detail: { status: 404 } });
            await auth.revokeApiToken({ accountId: owner.id, tokenId: pat.tokenId });
            expect((await read(root)).statusCode).toBe(401);
            await db.machine.update({ where: { id: machine.id }, data: { revokedAt: new Date() } });
            expect((await read(installed, subtreeDemand)).statusCode).toBe(401);
        }, { authentication: 'real' });
    }, 120_000);

    it('serves compact V2 lists and full batched detail while the retired V1 list returns a typed 404', async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(),
            metadata: '{}', metadataVersion: 3, agentState: '{"requests":{}}', agentStateVersion: 4,
            encryptionMode: 'plain' } });
        await withAuthenticatedTestApp(registerSessionReadRoutes, async app => {
            const headers = { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' };
            const list = await app.inject({ method: 'GET', url: '/v2/sessions', headers });
            expect(list.statusCode, list.body).toBe(200);
            expect(list.json().sessions).toMatchObject([{ id: session.id, documents: 'omitted',
                metadataAudience: 'owner', agentStateDocument: 'omitted', metadataVersion: 3, agentStateVersion: 4 }]);
            expect(list.json().sessions[0]).not.toHaveProperty('metadata');
            expect(list.json().sessions[0]).not.toHaveProperty('agentState');
            const batch = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers,
                payload: { sessionIds: [session.id], accessProjectionVersion: 1, includeTurns: false } });
            expect(batch.statusCode, batch.body).toBe(200);
            const result = SessionReadBatchResponseV1Schema.parse(batch.json()).results[0];
            expect(result?.detail).toMatchObject({ status: 200, body: { session: {
                id: session.id, metadata: '{}', agentState: '{"requests":{}}', metadataVersion: 3, agentStateVersion: 4,
            } } });
            const retired = await app.inject({ method: 'GET', url: '/v1/sessions', headers });
            expect(retired.statusCode, retired.body).toBe(404);
            expect(retired.json()).toEqual({ error: 'Not found', path: '/v1/sessions', method: 'GET' });
        });
    });

    it('omits turns for explicit encryption-context demand while default full snapshots retain admitted turns', async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        await db.sessionTurn.create({ data: { sessionId: session.id, turnId: 'required-turn', status: 'completed',
            startedAt: 10n, updatedAt: 20n, terminalAt: 20n } });
        let turnReads = 0;
        const stopObserving = observeSqliteRequests({ before: request => {
            if (request.model === 'SessionTurn' && request.action === 'findMany') turnReads += 1;
        } });
        try {
            await withAuthenticatedTestApp(registerSessionReadRoutes, async app => {
                const headers = { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' };
                const read = (includeTurns?: boolean) => app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers,
                    payload: { sessionIds: [session.id, 'unreadable'], accessProjectionVersion: 1,
                        ...(includeTurns === undefined ? {} : { includeTurns }) } });
                const complete = await read();
                expect(complete.statusCode, complete.body).toBe(200);
                expect(SessionReadBatchResponseV1Schema.parse(complete.json()).results[0]).toMatchObject({
                    turns: { status: 200, body: { turns: [{ turnId: 'required-turn' }] } },
                });
                expect(turnReads).toBeGreaterThan(0);
                turnReads = 0;
                const context = await read(false);
                expect(context.statusCode, context.body).toBe(200);
                const { results } = SessionReadBatchResponseV1Schema.parse(context.json());
                expect(results[0]?.detail).toEqual(complete.json().results[0].detail);
                expect(results[0]?.turns).toBeUndefined();
                expect(results[0]?.messages).toBeUndefined();
                expect(results[1]).toMatchObject({ sessionId: 'unreadable', detail: { status: 404 } });
                expect(results[1]?.turns).toBeUndefined();
                expect(turnReads).toBe(0);
            });
        } finally { stopObserving(); }
    });

    it('captures the requested main first page under the same exact access resolution for the owner and an admitted guest', async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const { id: sessionId } = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(),
            metadata: '{"v":1}', metadataLayoutVersion: 1, encryptionMode: 'plain',
            ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }) } });
        const guest = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const grant = await db.sessionGrant.create({ data: { principalKind: 'account', sessionId, accountId: guest.id,
            createdByAccountId: owner.id, accessLevel: 'view' } });
        await db.sessionMessage.createMany({ data: Array.from({ length: 1200 }, (_, index) => ({
            sessionId, seq: index + 1, messageRole: 'user',
            sidechainId: index >= 1198 ? 'child' : null,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `message ${index + 1}` } } },
        })) });
        const bundles = vi.spyOn(sessionAccessOwner, 'resolveSessionAccessCapabilitiesForRowsInTx');
        const contentAdmissions = vi.spyOn(SessionStoredMessageContentSchema._zod, 'run');
        try {
            await withAuthenticatedTestApp(registerSessionReadRoutes, async app => {
                const url = '/v2/sessions/read-batch?initialTranscript=main';
                const payload = { sessionIds: [sessionId], accessProjectionVersion: 1 };
                for (const account of [owner, guest]) {
                    const token = await auth.createToken(account.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
                    const headers = { authorization: `Bearer ${token}`, ...currentAccountStoredContentCompatibilityHeaders };
                    const baseline = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers, payload });
                    expect(baseline.statusCode, baseline.body).toBe(200);
                    const [baselineResult] = SessionReadBatchResponseV1Schema.parse(baseline.json()).results;
                    expect(baselineResult?.detail?.status).toBe(200);
                    expect(baselineResult?.messages).toBeUndefined();
                    const page = await app.inject({ method: 'GET', url: `/v1/sessions/${sessionId}/messages?scope=main`, headers });
                    expect(page.statusCode).toBe(200);
                    bundles.mockClear();
                    contentAdmissions.mockClear();
                    const batch = await app.inject({ method: 'POST', url, headers, payload });
                    expect(batch.statusCode, batch.body).toBe(200);
                    expect(contentAdmissions.mock.calls).toHaveLength(0);
                    const [result] = SessionReadBatchResponseV1Schema.parse(batch.json()).results;
                    expect(result?.detail?.status, JSON.stringify(result?.detail?.body)).toBe(200);
                    expect(result?.turns?.status).toBe(200);
                    expect(result?.messages).toEqual({ status: 200, body: page.json() });
                    expect(result?.messages?.body).toMatchObject({ hasMore: true, nextBeforeSeq: 1049 });
                    expect(bundles.mock.calls.map(([, , rows, requests]) => [rows.length, requests.length])).toEqual([[1, 2]]);
                }
                await db.sessionGrant.delete({ where: { id: grant.id } });
                const guestToken = await auth.createToken(guest.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
                const revoked = await app.inject({ method: 'POST', url, payload,
                    headers: { authorization: `Bearer ${guestToken}`, ...currentAccountStoredContentCompatibilityHeaders } });
                expect(revoked.statusCode, revoked.body).toBe(200);
                const [result] = SessionReadBatchResponseV1Schema.parse(revoked.json()).results;
                expect(result?.detail?.status).toBe(404);
                expect(result?.messages).toBeUndefined();
            }, { authentication: 'real' });
        } finally {
            contentAdmissions.mockRestore();
            bundles.mockRestore();
        }
    });

    it('returns the existing admitted snapshot and first message page independently for mixed ids and modes', async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const foreign = await db.account.create({ data: { publicKey: crypto.randomUUID() } });
        const plain = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        const encrypted = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: 'sealed-metadata', encryptionMode: 'e2ee' } });
        const denied = await db.session.create({ data: { accountId: foreign.id, tag: crypto.randomUUID(), metadata: 'private' } });
        const corrupt = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        const retained = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        const empty = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        await db.sessionMessage.createMany({ data: Array.from({ length: 151 }, (_, index) => ({
            sessionId: plain.id, seq: index + 1, messageRole: 'user',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: `input ${index}` } } },
        })) });
        await db.sessionMessage.createMany({ data: [
            { sessionId: plain.id, seq: 152, messageRole: 'event', sidechainId: 'child', content: { t: 'plain', v: { type: 'event' } } },
            { sessionId: plain.id, seq: 153, messageRole: 'unknown', content: { t: 'plain', v: { type: 'excluded row' } } },
            { sessionId: encrypted.id, seq: 1, messageRole: 'agent', content: { t: 'encrypted', c: 'sealed-content' } },
            { sessionId: corrupt.id, seq: 1, messageRole: 'user', content: { t: 'plain', v: null } },
            { sessionId: retained.id, seq: 1, messageRole: 'user', content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'Retained input' } } } },
        ] });
        // Corrupt retained storage is a database boundary fixture, not a current writer shape.
        await db.$executeRaw`UPDATE "SessionMessage" SET "content" = ${JSON.stringify({ t: 'unexpected' })} WHERE "sessionId" = ${corrupt.id}`;
        const retainedAttribution = { v: 1, issuer: 'authenticatedAccount', actorAccountId: owner.id, sessionRelationship: 'owner' };
        // Real predecessor storage before selectedDelivery was required. Do not
        // send this through current write admission or synthesize a delivery vote.
        await db.$executeRaw`UPDATE "SessionMessage" SET "inputAdmissionReceipt" = ${JSON.stringify({ ...retainedAttribution,
            followSources: [{ sourceSessionId: plain.id, destinationSessionId: retained.id, evaluation: 'receiver',
                rule: { ruleId: 'retained-rule', ruleVersion: 1 }, sourceMessage: { localId: 'original', seq: 1 } }],
        })} WHERE "sessionId" = ${retained.id}`;
        await db.sessionTurn.create({ data: { sessionId: plain.id, turnId: 'completed-turn', status: 'completed',
            startedAt: 10n, updatedAt: 20n, terminalAt: 20n } });
        const ids = [plain.id, encrypted.id, denied.id, 'missing-session', corrupt.id, retained.id];
        await withAuthenticatedTestApp(registerSessionReadRoutes, async app => {
            const headers = { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' };
            const afterSeqs = [1, 0, 0, 0, 1, 1];
            const forward = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers,
                payload: { sessionIds: ids, includeSnapshot: false, includeMessages: true, messageAfterSeqs: afterSeqs } });
            expect(forward.statusCode, forward.body).toBe(200);
            const forwardResults = SessionReadBatchResponseV1Schema.parse(forward.json()).results;
            for (const [index, result] of forwardResults.entries()) {
                const scalar = await app.inject({ url: `/v1/sessions/${result.sessionId}/messages?scope=all&afterSeq=${afterSeqs[index]}&limit=${SESSION_TRANSCRIPT_MAX_PAGE_ROWS_V1}`, headers });
                expect(result.messages).toEqual({ status: scalar.statusCode, body: scalar.json() });
            }
            const measureInitial = async (sessionIds: string[]) => {
                const { result, summary } = await captureSqlTelemetry(() => app.inject({ method: 'POST',
                    url: '/v2/sessions/read-batch?initialTranscript=main', headers, payload: { sessionIds, accessProjectionVersion: 1 } }));
                expect(result.statusCode, result.body).toBe(200);
                return { summary, results: SessionReadBatchResponseV1Schema.parse(result.json()).results };
            };
            const single = await measureInitial([retained.id]);
            const multi = await measureInitial([...ids, empty.id]);
            expect(multi.results[5]).toEqual(single.results[0]);
            for (const result of multi.results) {
                if (result.detail?.status === 404) {
                    expect(result.messages).toBeUndefined();
                } else {
                    const scalar = await app.inject({ url: `/v1/sessions/${result.sessionId}/messages?scope=main`, headers });
                    expect(result.messages).toEqual({ status: scalar.statusCode, body: scalar.json() });
                }
            }
            console.info('RUN_I_INITIAL_SQL', JSON.stringify({ single: single.summary, multi: multi.summary }));
            expect(single.summary?.sqlCount).toBeGreaterThan(0);
            expect(multi.summary?.sqlCount).toBe(single.summary?.sqlCount);
            const response = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers,
                payload: { sessionIds: ids, accessProjectionVersion: 1, includeSnapshot: true, includeMessages: true } });
            expect(response.statusCode).toBe(200);
            const { results } = response.json();
            expect(SessionReadBatchResponseV1Schema.safeParse(response.json()).success).toBe(true);
            expect(results.map((result: { sessionId: string }) => result.sessionId)).toEqual(ids);
            for (const result of results) {
                const detail = await app.inject({ method: 'GET', url: `/v2/sessions/${result.sessionId}?accessProjectionVersion=1`, headers });
                expect(result.detail).toEqual({ status: detail.statusCode, body: detail.json() });
                if (detail.statusCode !== 200) {
                    expect(result.turns).toBeUndefined();
                } else {
                    const turns = await app.inject({ method: 'GET', url: `/v1/sessions/${result.sessionId}/turns`, headers });
                    expect(result.turns).toEqual({ status: turns.statusCode, body: turns.json() });
                }
                const messages = await app.inject({ method: 'GET', url: `/v1/sessions/${result.sessionId}/messages?scope=all&roles=user,agent,event`, headers });
                expect(result.messages).toEqual({ status: messages.statusCode, body: messages.json() });
            }
            expect(results[0].messages.body).toMatchObject({ hasMore: true, nextBeforeSeq: 3, nextAfterSeq: null });
            expect(results[0].turns.body.turns).toMatchObject([{ turnId: 'completed-turn', status: 'completed' }]);
            expect(results[0].messages.body.messages).toHaveLength(150);
            expect(results[0].messages.body.messages[0]).toMatchObject({ seq: 152, messageRole: 'event', sidechainId: 'child' });
            expect(results[1].messages.body.messages[0].content).toEqual({ t: 'encrypted', c: 'sealed-content' });
            expect(results[4]).toMatchObject({ detail: { status: 200 }, messages: { status: 503, body: { error: 'session_transcript_stored_content_unavailable' } } });
            expect(results[5]).toMatchObject({ detail: { status: 200 }, messages: { status: 200, body: { messages: [
                { inputAdmissionReceipt: retainedAttribution },
            ] } } });
            expect(results[5].messages.body.messages[0].inputAdmissionReceipt).not.toHaveProperty('followSources');

            // JSON null fails in storage decoding, before response projection can isolate a row.
            await db.$executeRaw`UPDATE "SessionMessage" SET "content" = 'null' WHERE "sessionId" = ${corrupt.id}`;
            const decodeFailure = await measureInitial([corrupt.id, retained.id]);
            expect(decodeFailure.results[0]?.messages).toEqual({ status: 503, body: { error: 'session_read_unavailable' } });
            expect(decodeFailure.results[1]?.messages).toEqual(results[5].messages);

            const snapshot = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers,
                payload: { sessionIds: [plain.id], accessProjectionVersion: 1 } });
            expect(snapshot.json().results[0]).toMatchObject({ detail: { status: 200 }, turns: { status: 200 } });
            expect(snapshot.json().results[0].messages).toBeUndefined();
            const transcript = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers,
                payload: { sessionIds: [plain.id], accessProjectionVersion: 1, includeSnapshot: false, includeMessages: true } });
            expect(transcript.json().results[0].detail).toBeUndefined();
            expect(transcript.json().results[0].turns).toBeUndefined();
            expect(transcript.json().results[0].messages).toEqual(results[0].messages);

            const latest = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers,
                payload: { sessionIds: [plain.id, encrypted.id, denied.id], includeSnapshot: false,
                    includeMessages: true, latestMessageOnly: true } });
            expect(latest.statusCode).toBe(200);
            const previews = SessionReadBatchResponseV1Schema.parse(latest.json()).results;
            expect(previews).toEqual([
                { sessionId: plain.id, messages: { status: 200, body: expect.objectContaining({
                    messages: [expect.objectContaining({ seq: 151, messageRole: 'user' })],
                }) } },
                { sessionId: encrypted.id, messages: { status: 200, body: expect.objectContaining({
                    messages: [expect.objectContaining({ content: { t: 'encrypted', c: 'sealed-content' } })],
                }) } },
                { sessionId: denied.id, messages: { status: 404, body: { error: 'Session not found' } } },
            ]);
            const invalid = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers,
                payload: { sessionIds: [plain.id], includeSnapshot: false, includeMessages: false } });
            expect(invalid.statusCode).toBe(400);
            const restricted = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch',
                headers: { ...headers, 'x-test-auth-token-kind': 'api_token' }, payload: { sessionIds: [plain.id] } });
            expect(restricted.statusCode).toBe(403);
        });
    });

    it('keeps Team continuation, unavailable authentication and revoked access local to their Session', async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const binding = createSignedAccountContentBinding();
        const reader = await db.account.create({ data: { publicKey: binding.publicKey, encryptionMode: 'e2ee',
            contentPublicKey: Buffer.from(binding.contentPublicKey), contentPublicKeySig: Buffer.from(binding.contentPublicKeySig) } });
        const team = await db.team.create({ data: { name: 'Restricted', authenticationPolicy: {
            v: 1, mode: 'restricted', accepted: [{ kind: 'home_method', methodId: 'key_challenge' }],
        } } });
        await db.teamMembership.createMany({ data: [
            { teamId: team.id, accountId: owner.id, role: 'owner' },
            { teamId: team.id, accountId: reader.id, role: 'member' },
        ] });
        const protectedSession = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(),
            encryptionMode: 'plain', metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }),
            ownerMetadata: JSON.stringify({ t: 'plain', v: { v: 1 } }), currentStorageState: 'hosted' } });
        await db.sessionGrant.create({ data: { principalKind: 'team', sessionId: protectedSession.id, teamId: team.id, accessLevel: 'view', effectiveAt: new Date() } });
        const own = await db.session.create({ data: { accountId: reader.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await withAuthenticatedTestApp(registerSessionReadRoutes, async app => {
            const read = async (qualified = false) => {
                const response = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch',
                    headers: { 'x-test-user-id': reader.id, 'x-happier-account-stored-content-protocol': '4',
                        ...(qualified ? { 'x-test-authentication-evidence': JSON.stringify([{ kind: 'home_method', methodId: 'key_challenge' }]) } : {}) },
                    payload: { sessionIds: [own.id, protectedSession.id], accessProjectionVersion: 1, includeMessages: true } });
                expect(response.statusCode, response.body).toBe(200);
                return SessionReadBatchResponseV1Schema.parse(response.json()).results;
            };
            const required = await read();
            expect(required[0]).toMatchObject({ detail: { status: 200 }, turns: { status: 200 }, messages: { status: 200 } });
            expect(required[1]).toMatchObject({ detail: { status: 403, body: { error: 'team_authentication_required', signInTeamId: team.id } },
                messages: { status: 403, body: { error: 'team_authentication_required' } } });
            vi.stubEnv('HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED', '0');
            try {
                const unavailable = await read();
                expect(unavailable[0]?.detail?.status).toBe(200);
                expect(unavailable[1]).toMatchObject({ detail: { status: 503, body: { error: 'team_authentication_unavailable' } },
                    messages: { status: 503, body: { error: 'team_authentication_unavailable' } } });
            } finally { vi.stubEnv('HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED', '1'); }
            const admitted = (await read(true))[1];
            expect(admitted).toMatchObject({ detail: { status: 200 }, turns: { status: 200 }, messages: { status: 200 } });
            const qualifiedHeaders = { 'x-test-user-id': reader.id, 'x-happier-account-stored-content-protocol': '4',
                'x-test-authentication-evidence': JSON.stringify([{ kind: 'home_method', methodId: 'key_challenge' }]) };
            const currentDetail = await app.inject({ method: 'GET', url: `/v2/sessions/${protectedSession.id}?accessProjectionVersion=1`, headers: qualifiedHeaders });
            expect(currentDetail.statusCode, currentDetail.body).toBe(200);
            expect(admitted?.detail).toEqual({ status: currentDetail.statusCode, body: currentDetail.json() });
            const legacyDetail = await app.inject({ method: 'GET', url: `/v2/sessions/${protectedSession.id}`, headers: qualifiedHeaders });
            expect(legacyDetail.statusCode, legacyDetail.body).toBe(404);
            const legacyBatch = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch', headers: qualifiedHeaders,
                payload: { sessionIds: [protectedSession.id] } });
            expect(legacyBatch.statusCode, legacyBatch.body).toBe(200);
            expect(legacyBatch.json().results[0].detail).toEqual({ status: legacyDetail.statusCode, body: legacyDetail.json() });
            await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: reader.id } });
            expect((await read(true))[1]).toMatchObject({ detail: { status: 404, body: { error: 'Session not found' } },
                messages: { status: 404, body: { error: 'Session not found' } } });
        });
    });

    it('keeps malformed message components isolated in the JSON batch', async () => {
        const owner = await db.account.create({ data: { publicKey: crypto.randomUUID(), encryptionMode: 'plain' } });
        const healthy = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        const malformed = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), encryptionMode: 'plain', metadata: '{}' } });
        await db.sessionMessage.create({ data: { id: '', sessionId: malformed.id, seq: 1, messageRole: 'user',
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'retained row without usable identity' } } } } });
        await withAuthenticatedTestApp(registerSessionReadRoutes, async app => {
            let response;
            try {
                response = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch',
                    headers: { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' },
                    payload: { sessionIds: [malformed.id, healthy.id], accessProjectionVersion: 1, includeMessages: true } });
            } finally {
                await db.sessionMessage.delete({ where: { id: '' } });
            }
            expect(response.statusCode, response.body).toBe(200);
            expect(response.headers['content-type']).toContain('application/json');
            expect(response.headers['cache-control']).toBe('no-store');
            const results = SessionReadBatchResponseV1Schema.parse(response.json()).results;
            expect(results).toHaveLength(2);
            expect(results).toMatchObject([
                { sessionId: malformed.id, detail: { status: 200 }, messages: { status: 503, body: { error: 'session_read_unavailable' } } },
                { sessionId: healthy.id, detail: { status: 200 }, messages: { status: 200, body: { messages: [] } } },
            ]);
            const empty = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch',
                headers: { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' },
                payload: { sessionIds: [], includeMessages: true } });
            expect(empty.statusCode).toBe(200);
            expect(empty.json()).toEqual({ results: [] });
        });
    });

    it.skipIf(process.env.HAPPIER_SRVQ_CHOOSER_MEASUREMENT !== '1')('measures the encrypted chooser payload floor through the real batch route', async () => {
        // Match FIN DIAG181's synthetic workload, not a production size limit.
        const count = 1000;
        const content = tweetnacl.box.keyPair();
        const material = { type: 'dataKey' as const, machineKey: content.secretKey, publicKey: content.publicKey };
        const binding = createSignedAccountContentBinding(content.publicKey);
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...binding } });
        const rows = Array.from({ length: count }, () => {
            const id = crypto.randomUUID();
            const key = randomBytes(32);
            // Native cipher boundary with the canonical Session frame/serializer;
            // no CLI/UI owner import or alternate production encryption path.
            const nonce = randomBytes(12);
            const cipher = createCipheriv('aes-256-gcm', key, nonce);
            const ciphertext = Buffer.concat([cipher.update(serializeSessionDataKeyValue({ v: 1 })), cipher.final()]);
            const metadata = encodeBase64(new Uint8Array(packSessionDataKeyBundle({ version: 0, nonce, ciphertext, authTag: cipher.getAuthTag() })));
            const ownerMetadata = encodeSessionOwnerMetadataEnvelopeV1(sealSessionOwnerMetadataEnvelopeV1({
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
                material, randomBytes,
                ownerMetadata: { v: 1, cursors: { externalSessionAttentionV1: {
                    v: 1, observedProgressToken: 'p'.repeat(14000),
                } } },
            }));
            return { id, key, metadata, ownerMetadata };
        });
        await db.session.createMany({ data: rows.map(row => ({ id: row.id, tag: row.id, accountId: owner.id,
            encryptionMode: 'e2ee', metadataLayoutVersion: 1, metadata: row.metadata, ownerMetadata: row.ownerMetadata })) });
        await db.sessionDataKeyEnvelope.createMany({ data: rows.map(row => ({ sessionId: row.id,
            recipientAccountId: owner.id, encryptedDataKey: Buffer.from(sealEncryptedDataKeyEnvelopeV1({
                purpose: 'session',
                suite: 'legacy',
                dataKey: row.key, recipientPublicKey: binding.contentPublicKey, randomBytes,
            })) })) });
        await withAuthenticatedTestApp(registerSessionReadRoutes, async app => {
            const started = performance.now();
            const response = await app.inject({ method: 'POST', url: '/v2/sessions/read-batch',
                headers: { 'x-test-user-id': owner.id, 'x-happier-account-stored-content-protocol': '4' },
                payload: { sessionIds: rows.map(row => row.id), accessProjectionVersion: 1,
                    includeSnapshot: true, includeTurns: false, includeMessages: false } });
            expect(response.statusCode).toBe(200);
            const { results } = SessionReadBatchResponseV1Schema.parse(response.json());
            expect(results).toHaveLength(count);
            const fieldBytes: Record<string, number> = {};
            let ownerCiphertextBytes = 0;
            let duplicateLargeFieldBytes = 0;
            for (const result of results) {
                expect(result.detail?.status).toBe(200);
                if (result.detail?.status !== 200) throw new Error('Measurement requires admitted rows');
                expect(result.turns).toBeUndefined();
                const seen = new Set<string>();
                for (const [field, value] of Object.entries(result.detail.body.session)) {
                    const serialized = JSON.stringify(value);
                    if (serialized === undefined) continue;
                    const valueBytes = Buffer.byteLength(serialized);
                    fieldBytes[field] = (fieldBytes[field] ?? 0) + valueBytes;
                    if (serialized.length > 140 && seen.has(serialized)) duplicateLargeFieldBytes += valueBytes;
                    seen.add(serialized);
                }
                const envelope = result.detail.body.session.ownerMetadata;
                expect(envelope?.t).toBe('encrypted');
                if (envelope?.t === 'encrypted') ownerCiphertextBytes += Buffer.byteLength(envelope.c);
            }
            console.info('SRVQ chooser real-route payload measurement', JSON.stringify({ count,
                elapsedMs: performance.now() - started, jsonBytes: Buffer.byteLength(response.body),
                jsonBytesPerSession: Buffer.byteLength(response.body) / count, ownerCiphertextBytes,
                duplicateLargeFieldBytes, fieldBytes: Object.fromEntries(Object.entries(fieldBytes).sort((a, b) => b[1] - a[1])) }));
        });
    });
});
