import { installationKeyPairFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { randomUUID } from 'node:crypto';
import Fastify from 'fastify';
import { serializerCompiler, validatorCompiler, type ZodTypeProvider } from 'fastify-type-provider-zod';
import type { Socket } from 'socket.io';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MACHINE_PLAIN_DATA_KEY_MARKER, encodePlainMachineStoredContent } from '@happier-dev/protocol';
import { ApiTokenGrantV1Schema } from '@happier-dev/protocol/auth/apiTokenGrant';
import { SessionInputAdmissionReceiptV1Schema } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';
import { PENDING_RESET_START_RECEIVERS_PATH_V1, PendingResetStartReceiversV1Schema, PendingResetStartsReadResultV1Schema } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { publishSessionUsageLimitWaitInTx } from '@/app/session/metadata/sessionUsageLimitWait';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createSessionMachineAccessKeyInTx } from '@/app/accessKeys/sessionMachineAccessKeyMutations';
import { createSessionPublisherPresence } from '@/app/presence/sessionPublisherPresence';
import { createFakeSocket } from '@/app/api/testkit/socketHarness';
import { getSocketHandler } from '@/app/api/testkit/socketHarness';
import { machineUpdateHandler } from '@/app/api/socket/machineUpdateHandler';
import { VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY } from '@/app/api/socket/machineSocketInstallationProof';
import { auth } from '@/app/auth/auth';
import { eventRouter } from '@/app/events/eventRouter';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { sessionPendingRoutes } from '@/app/api/routes/session/pendingRoutes';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createProviderAccountUsageHistoryRetentionRule } from '@/app/retention/rules/providerAccountUsageHistoryRetentionRule';
import { readRetentionPolicyFromEnv } from '@/app/retention/config/readRetentionPolicyFromEnv';
import { createUsageSnapshot } from '@/app/api/routes/connect/providerAccountUsageTestkit';
import { writeProviderAccountUsageRecordWithPolicy } from '@/app/api/routes/connect/providerAccountUsage/routeWritePolicy';
import { readProviderAccountUsageHistoryWitness } from '@/app/api/routes/connect/providerAccountUsage/recordStorage';
import { readProviderAccountUsageDaySummaries, writeProviderAccountUsageDaySummary } from '@/app/api/routes/connect/providerAccountUsage/daySummaryStorage';
import { buildProviderAccountUsageDaySummaryV1, PROVIDER_ACCOUNT_USAGE_DAY_MS } from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import {
  EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
  EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER,
  EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER,
  EXTERNAL_ACTION_RESOLVED_TARGET_HEADER,
  encodeExternalActionResolvedTargetV1,
} from '@happier-dev/protocol/actions';
import { PENDING_RESET_STARTS_READ_BATCH_PATH } from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { setEligibleMachineAccessGrantInTx } from '@/testkit/machineAccessGrant.testkit';
import { currentAccountStoredContentCompatibilityHeaders } from '@/app/api/testkit/accountStoredContentCompatibility';
import { deletePendingMessage, enqueuePendingMessage, materializeNextPendingMessage, updatePendingRequestedAction, listPendingResetStartsForSource } from './pendingMessageService';

const authentication = createPresentUserSessionAccessAuthentication();
const reset = {
    source: { bindingKind: 'account', ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai' }, accountId: 'account' } },
    recordId: 'paug_v1_abcdefgh', meterId: 'weekly', witness: { id: 'accepted-history-entry', observedAtMs: 1000 },
} as const;
const held = { v: 1, kind: 'reset_start', reset } as const;

describe('Pending reset start custody (real SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-pending-reset-', initAuth: true,
        env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional', HAPPIER_SERVER_IDENTITY_ID: 'srv_01234567890123456789012345678901' } }); }, 120_000);
    afterAll(async () => { if (harness) await harness.close(); });

    async function fixture(supported = true, existingAccountId?: string) {
        const account = existingAccountId ? await db.account.findUniqueOrThrow({ where: { id: existingAccountId } })
            : await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain', active: false } });
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: account.id, installationId: randomUUID(),
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')),
            operationProtocolCapabilities: { sessionInputAdmission: { protocolVersions: [1, 2] }, ...(supported ? { sessionPendingResetStart: { protocolVersions: [1] } } : {}) },
            operationProtocolCapabilitiesRevision: 1 } });
        expect(await inTx(tx => createSessionMachineAccessKeyInTx(tx, { accountId: account.id, sessionId: session.id, machineId: machine.id, data: 'key' }))).toMatchObject({ ok: true });
        const localId = randomUUID();
        const params = { actorUserId: account.id, authentication, sessionId: session.id, localId };
        await db.providerAccountUsageRecord.upsert({ where: { accountId_recordId: { accountId: account.id, recordId: reset.recordId } }, update: {}, create: { accountId: account.id, recordId: reset.recordId,
            providerId: 'openai', accountSubjectId: 'account', subjectKind: 'account', quotaScope: 'account', quotaScopeIdKey: '',
            recordKeyJson: {}, payloadMode: 'plain_json_v1', status: 'ok',
            history: { create: { id: `${reset.witness.id}-${account.id}`, observedAt: new Date(reset.witness.observedAtMs), payload: {} } },
        } });
        expect(await enqueuePendingMessage({ ...params, targetMachineId: machine.id, requestedAction: { v: 1, kind: 'enqueue' },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'existing input' } } } })).toMatchObject({ ok: true });
        const presence = createSessionPublisherPresence();
        const binding = { accountId: account.id, sessionId: session.id, machineId: machine.id };
        const registration = await presence.registerPublisher({ socket: createFakeSocket() as unknown as Socket, binding, completeActivitySnapshot: { state: 'idle', activeCount: 0 } });
        if (registration.status !== 'registered') throw new Error('Publisher not registered');
        const claim = { actorUserId: account.id, sessionId: session.id, deliveryState: 'provider', foregroundState: 'ready', deliveryTiming: 'after_foreground_ready',
            publisherAuthority: { ...binding, committedFence: registration.committedFence } } as const;
        return { params, claim, machine, session, held: { ...held, reset: { ...reset,
            witness: { ...reset.witness, id: `${reset.witness.id}-${account.id}` } } } };
    }

    it.each(['reset', 'failed check', 'switch after the old reset'] as const)('holds an ordinary message while the Session waits for its limit, lets Send now pass, and releases it after the %s', async ending => {
        const f = await fixture();
        const publish = (intentRevision: number, wait: Parameters<typeof publishSessionUsageLimitWaitInTx>[1]['wait']) => inTx(tx => publishSessionUsageLimitWaitInTx(tx, {
            sessionId: f.session.id, accountId: f.session.accountId, archived: false, intentRevision, wait }));
        const enqueue = async (kind: 'steer_if_active' | 'send_now') => {
            const localId = randomUUID();
            expect(await enqueuePendingMessage({ ...f.params, localId, targetMachineId: f.machine.id, requestedAction: { v: 1, kind },
                content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: kind } } } })).toMatchObject({ ok: true });
            return localId;
        };
        const queued = (localId: string) => db.sessionPendingMessage.findUnique({
            where: { sessionId_localId: { sessionId: f.session.id, localId } }, select: { status: true, deliveryState: true } });
        const resetOffset = ending === 'switch after the old reset' ? -60_000 : 60_000;
        await publish(1, { status: 'armed', dueAtMs: Date.now() + resetOffset });
        const steerIfActive = await enqueue('steer_if_active');
        expect(await materializeNextPendingMessage(f.claim)).toMatchObject({ ok: true, didMaterialize: false, deferredReason: 'waiting_for_quota_reset' });
        // A turn that is still finishing does not take a held message either.
        expect(await materializeNextPendingMessage({ ...f.claim, foregroundState: 'active_steerable' }))
            .toMatchObject({ ok: true, didMaterialize: false, deferredReason: 'waiting_for_quota_reset' });
        for (const localId of [f.params.localId, steerIfActive]) expect(await queued(localId)).toEqual({ status: 'queued', deliveryState: null });
        expect(await db.sessionMessage.count({ where: { sessionId: f.session.id } })).toBe(0);

        const urgent = await enqueue('send_now');
        expect(await materializeNextPendingMessage(f.claim)).toMatchObject({ ok: true, didMaterialize: true,
            message: { localId: urgent, providerAction: 'send' } });
        expect(await queued(f.params.localId)).toEqual({ status: 'queued', deliveryState: null });
        await db.sessionPendingMessage.delete({ where: { sessionId_localId: { sessionId: f.session.id, localId: urgent } } });

        // A check that failed leaves the wait saved with nothing due that could end it.
        await publish(2, { status: ending === 'failed check' ? 'armed' : 'cleared', dueAtMs: null });
        expect(await materializeNextPendingMessage(f.claim)).toMatchObject({ ok: true, didMaterialize: true,
            message: { localId: f.params.localId, providerAction: 'send' } });
    });

    it('holds the exact admitted input until an exact binding release, without another enqueue', async () => {
        const f = await fixture();
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: f.held })).toMatchObject({ ok: true, requestedAction: f.held });
        expect(await materializeNextPendingMessage(f.claim)).toMatchObject({ ok: true, didMaterialize: false, deferredReason: 'waiting_for_quota_reset' });
        const different = { ...held, reset: { ...reset, witness: { ...reset.witness, id: 'other-window' } } };
        const automaticResetReleaseTarget = { machineId: f.machine.id, installationId: f.machine.installationId! };
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: { v: 1, kind: 'enqueue' }, expectedRequestedAction: different })).toMatchObject({ ok: false, error: 'action-conflict' });
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: { v: 1, kind: 'enqueue' }, expectedRequestedAction: f.held })).toMatchObject({ ok: false, error: 'action-conflict' });
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: { v: 1, kind: 'enqueue' }, expectedRequestedAction: f.held, automaticResetReleaseTarget })).toMatchObject({ ok: true });
        expect(await materializeNextPendingMessage(f.claim)).toMatchObject({ ok: true, didMaterialize: true, message: { localId: f.params.localId, providerAction: 'send' } });
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.session.id } })).toBe(1);
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: f.held })).toMatchObject({ ok: false, error: 'action-conflict' });
        expect(await deletePendingMessage({ ...f.params, withdraw: true })).toMatchObject({ ok: true, outcome: 'delivery_unknown' });
    });

    async function seedPrunableWitness(accountId: string) {
        const day = PROVIDER_ACCOUNT_USAGE_DAY_MS;
        const dayStartAtMs = Math.floor(Date.now() / day) * day - 7 * day;
        const records = [1000, 2000].map(offset => createUsageSnapshot({ fetchedAt: dayStartAtMs + offset }));
        const first = records[0]!;
        const key = { accountId, recordId: first.recordId };
        for (const snapshot of records) {
            await writeProviderAccountUsageRecordWithPolicy({ ...key, recordKey: first.recordKey,
                payloadMode: 'plain_json_v1', status: 'ok', fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs, snapshot });
        }
        const captured = await db.providerAccountUsageHistory.findFirstOrThrow({ where: key, orderBy: { observedAt: 'asc' } });
        const witness = { id: captured.id, observedAtMs: captured.observedAt.getTime() };
        const binding = { ...held, reset: { ...reset, recordId: first.recordId, witness } };
        await inTx(async tx => {
            const summaries = await readProviderAccountUsageDaySummaries({ ...key,
                range: { startAtMs: dayStartAtMs, endAtMs: dayStartAtMs + day }, includeMissingDays: true }, tx);
            expect(await writeProviderAccountUsageDaySummary({ accountId: key.accountId, value: {
                recordId: key.recordId, dayStartAtMs, payload: { v: 1, coverage: summaries.missingDays[0]!.coverage,
                    content: { t: 'plain', v: buildProviderAccountUsageDaySummaryV1({ ...key, dayStartAtMs, snapshots: records }) } },
            } }, tx)).toBe('written');
        });
        return { key, witness, binding };
    }

    function pruneHistory(rule = createProviderAccountUsageHistoryRetentionRule(), batchSize = 10) {
        const policy = readRetentionPolicyFromEnv({});
        return rule.run({ policy: { ...policy, enabled: true,
            domains: { ...policy.domains, providerAccountUsageHistory: { mode: 'delete_older_than', days: 1 } } },
            now: new Date(), batchSize, maxDeletesPerRulePerRun: 10, dryRun: false });
    }

    it('preserves the original reset witness through configured history pruning until the hold releases', async () => {
        const f = await fixture();
        const { key, witness, binding } = await seedPrunableWitness(f.params.actorUserId);
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: binding })).toMatchObject({ ok: true });
        const rule = createProviderAccountUsageHistoryRetentionRule();
        expect(await pruneHistory(rule, 1)).toMatchObject({ deleted: 0, hasMore: true });
        expect((await pruneHistory(rule, 1)).deleted).toBe(1);
        expect(await readProviderAccountUsageHistoryWitness({ ...key, witness })).toMatchObject({ id: witness.id });
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: { v: 1, kind: 'enqueue' },
            expectedRequestedAction: binding, automaticResetReleaseTarget: { machineId: f.machine.id, installationId: f.machine.installationId! } }))
            .toMatchObject({ ok: true });
        expect((await pruneHistory()).deleted).toBe(1);
        expect(await readProviderAccountUsageHistoryWitness({ ...key, witness })).toBeNull();
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: binding }))
            .toMatchObject({ ok: false, error: 'invalid-params' });
        expect(await materializeNextPendingMessage(f.claim)).toMatchObject({ didMaterialize: true, message: { localId: f.params.localId } });
    });

    it('withdraws a held input and cannot later release it', async () => {
        const f = await fixture();
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: f.held })).toMatchObject({ ok: true });
        expect(await deletePendingMessage({ ...f.params, withdraw: true })).toMatchObject({ ok: true, outcome: 'removed' });
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: { v: 1, kind: 'enqueue' }, expectedRequestedAction: f.held })).toMatchObject({ ok: false, error: 'not-found' });
        expect(await materializeNextPendingMessage(f.claim)).toMatchObject({ ok: true, didMaterialize: false });
    });

    it('refuses unsupported reset admission without changing the existing input or activation', async () => {
        const f = await fixture(false);
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: f.held })).toMatchObject({ ok: false, error: 'reset-start-unsupported' });
        const row = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: f.session.id, localId: f.params.localId } } });
        expect(row.requestedAction).toEqual({ v: 1, kind: 'enqueue' });
        expect(row.deliveryState).toBeNull();
        expect((await db.session.findUniqueOrThrow({ where: { id: f.session.id } })).pendingActivationRequestId).toBeNull();
    });

    it('refuses a lost Machine binding before changing pending intent', async () => {
        const f = await fixture();
        await db.machine.update({ where: { id: f.machine.id }, data: { installationId: randomUUID() } });
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: f.held })).toMatchObject({ ok: false, error: 'reset-start-unsupported' });
    });

    it('withholds shared Session reset authority without changing ordinary shared input support', async () => {
        const f = await fixture();
        const editor = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await db.session.update({ where: { id: f.session.id }, data: { currentStorageState: 'hosted' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: f.session.id, createdByAccountId: f.params.actorUserId,
            accountId: editor.id, accessLevel: 'edit' } });
        const shared = { ...f.params, actorUserId: editor.id };
        expect(await updatePendingRequestedAction({ ...shared, requestedAction: { v: 1, kind: 'steer_now' } })).toMatchObject({ ok: true });
        expect.soft(await updatePendingRequestedAction({ ...shared, requestedAction: f.held })).toMatchObject({ ok: false, error: 'reset-start-unsupported' });
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: f.held })).toMatchObject({ ok: true });
        expect(await listPendingResetStartsForSource({ actorUserId: editor.id, authentication, source: reset.source }))
            .toMatchObject({ entries: [{ localId: f.params.localId, authorityCurrent: false }] });
    });

    it('refuses guest-authored resets before pruning and keeps their ordinary input queued', async () => {
        const f = await fixture();
        const guest = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await db.session.update({ where: { id: f.session.id }, data: { currentStorageState: 'hosted' } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: f.session.id, createdByAccountId: f.params.actorUserId,
            accountId: guest.id, accessLevel: 'edit' } });
        const { key, witness, binding } = await seedPrunableWitness(guest.id);
        expect(await readProviderAccountUsageHistoryWitness({ ...key, witness })).toMatchObject({ id: witness.id });

        const guestInput = { ...f.params, actorUserId: guest.id, localId: randomUUID(), targetMachineId: f.machine.id,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'guest input' } } } } as const;
        const enqueue = { v: 1, kind: 'enqueue' } as const;
        expect(await enqueuePendingMessage({ ...guestInput, requestedAction: enqueue })).toMatchObject({ ok: true });
        const directReset = { ...guestInput, localId: randomUUID(), requestedAction: binding };
        expect(await enqueuePendingMessage(directReset)).toMatchObject({ ok: false, error: 'invalid-params',
            admissionRejectionCode: 'session_input_target_update_required' });
        expect(await updatePendingRequestedAction({ ...guestInput, requestedAction: binding }))
            .toMatchObject({ ok: false, error: 'reset-start-unsupported' });
        expect(await updatePendingRequestedAction({ ...f.params, localId: guestInput.localId, requestedAction: binding }))
            .toMatchObject({ ok: false, error: 'reset-start-unsupported' });

        expect(await pruneHistory()).toMatchObject({ deleted: 2 });
        expect(await readProviderAccountUsageHistoryWitness({ ...key, witness })).toBeNull();

        const token = await auth.createToken(f.params.actorUserId, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const socket = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: f.machine.id,
            authAuthority: 'present_user', [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: f.machine.installationId } }),
            { handshake: { auth: { token } } });
        machineUpdateHandler(f.params.actorUserId, socket as unknown as Socket, { operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
        let outcome: unknown;
        await getSocketHandler(socket, 'session-pending-reset-start-release-v1')({
            v: 1, sessionId: f.session.id, localId: guestInput.localId, reset: binding.reset,
        }, (value: unknown) => { outcome = value; });
        expect(outcome).toEqual({ v: 1, ok: false, reason: 'action_conflict' });
        expect(await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: f.session.id, localId: guestInput.localId } },
            select: { authorAccountId: true, requestedAction: true, status: true } }))
            .toEqual({ authorAccountId: guest.id, requestedAction: enqueue, status: 'queued' });
        expect(await db.sessionPendingMessage.findUnique({ where: { sessionId_localId: { sessionId: f.session.id, localId: directReset.localId } } }))
            .toBeNull();
    });

    it('releases a retained requester input through its current foreign custodian and starts the Session for its owner', async () => {
        const f = await fixture();
        const held = { ...f.held, reset: { ...f.held.reset, resetAtMs: Date.now() + 60_000 } };
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: held })).toMatchObject({ ok: true });
        const custodian = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await db.machine.update({ where: { id: f.machine.id }, data: { accountId: custodian.id } });
        await db.machineGrant.create({ data: { principalKind: 'account' as const, machineId: f.machine.id, accountId: f.params.actorUserId, accessLevel: 'view', createdByAccountId: custodian.id } });
        expect(await enqueuePendingMessage({ ...f.params, localId: randomUUID(), targetMachineId: f.machine.id,
            requestedAction: { v: 1, kind: 'enqueue' }, content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'ordinary shared Machine input' } } } }))
            .toMatchObject({ ok: true });
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: held })).toMatchObject({ ok: true });
        expect(await listPendingResetStartsForSource({ actorUserId: f.params.actorUserId, authentication, source: reset.source }))
            .toMatchObject({ entries: [{ localId: f.params.localId, authorityCurrent: true }] });
        const requesterToken = await auth.createToken(f.params.actorUserId, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const oldCustodianSocket = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: f.machine.id,
            authAuthority: 'present_user', [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: f.machine.installationId } }),
            { handshake: { auth: { token: requesterToken } } });
        machineUpdateHandler(f.params.actorUserId, oldCustodianSocket as unknown as Socket, { operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
        let deniedOutcome: unknown;
        await getSocketHandler(oldCustodianSocket, 'session-pending-reset-start-release-v1')({ v: 1, sessionId: f.session.id,
            localId: f.params.localId, reset: held.reset }, (value: unknown) => { deniedOutcome = value; });
        expect(deniedOutcome).toMatchObject({ ok: false, reason: 'authority_unavailable' });
        expect(await materializeNextPendingMessage(f.claim)).toMatchObject({ didMaterialize: false, deferredReason: 'waiting_for_quota_reset' });
        const token = await auth.createToken(custodian.id, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const socket = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: f.machine.id,
            authAuthority: 'present_user', [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: f.machine.installationId } }),
            { handshake: { auth: { token } } });
        machineUpdateHandler(custodian.id, socket as unknown as Socket, { operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
        const release = getSocketHandler(socket, 'session-pending-reset-start-release-v1');
        let outcome: unknown;
        await release({ v: 1, sessionId: f.session.id, localId: f.params.localId, reset: held.reset }, (value: unknown) => { outcome = value; });
        expect(outcome).toMatchObject({ ok: true, didUpdate: true });
        // The held message is its owner's request to start, as it is on the owner's own computer.
        expect(await db.session.findUniqueOrThrow({ where: { id: f.session.id }, select: {
            pendingActivationRequestId: true, pendingActivationStatus: true,
        } })).toEqual({ pendingActivationRequestId: f.params.localId, pendingActivationStatus: 'waiting' });
        expect(await materializeNextPendingMessage(f.claim)).toMatchObject({ didMaterialize: true, message: { localId: f.params.localId } });
    });

    it('releases only through the current installed Machine socket and exact held witness', async () => {
        const f = await fixture();
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: f.held })).toMatchObject({ ok: true });
        const token = await auth.createToken(f.params.actorUserId, undefined, { signIn: { none: "readiness" }, kind: 'account', authority: 'present_user' });
        const socket = Object.assign(createFakeSocket({ data: { clientType: 'machine-scoped', machineId: f.machine.id,
            authAuthority: 'present_user', [VERIFIED_MACHINE_INSTALLATION_ID_SOCKET_DATA_KEY]: f.machine.installationId } }),
            { handshake: { auth: { token } } });
        machineUpdateHandler(f.params.actorUserId, socket as unknown as Socket, { operationSocketBatchLimits: { ok: true, limits: { maxItems: 200, maxSerializedBytes: 524_288 } } });
        let outcome: unknown;
        const release = getSocketHandler(socket, 'session-pending-reset-start-release-v1');
        const payload = { v: 1, sessionId: f.session.id, localId: f.params.localId, reset: f.held.reset };
        await release({ ...payload, reset: { ...reset, witness: { ...reset.witness, id: 'changed' } } }, (result: unknown) => { outcome = result; });
        expect(outcome).toMatchObject({ ok: false, reason: 'action_conflict' });
        expect(await materializeNextPendingMessage(f.claim)).toMatchObject({ didMaterialize: false });
        await release(payload, (result: unknown) => { outcome = result; });
        expect(outcome).toMatchObject({ v: 1, ok: true, didUpdate: true });
        // The same socket can arm activation only through its current owner admission.
        expect(await db.session.findUniqueOrThrow({ where: { id: f.session.id }, select: {
            pendingActivationRequestId: true, pendingActivationStatus: true,
        } })).toEqual({ pendingActivationRequestId: f.params.localId, pendingActivationStatus: 'waiting' });
        expect(await materializeNextPendingMessage(f.claim)).toMatchObject({ didMaterialize: true, message: { localId: f.params.localId } });
    });

    it('reads source-filtered waiting metadata only under current Session access and installed-target authority', async () => {
        const f = await fixture();
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: f.held })).toMatchObject({ ok: true });
        const read = { actorUserId: f.params.actorUserId, authentication, source: reset.source };
        expect(await listPendingResetStartsForSource(read)).toEqual({ entries: [{ sessionId: f.session.id, localId: f.params.localId, reset: f.held.reset, authorityCurrent: true }] });
        const outsider = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        expect(await listPendingResetStartsForSource({ ...read, actorUserId: outsider.id })).toEqual({ entries: [] });
        expect(await listPendingResetStartsForSource({ ...read, source: { ...reset.source, ref: { ...reset.source.ref, accountId: 'different' } } })).toEqual({ entries: [] });
        await db.machine.update({ where: { id: f.machine.id }, data: { installationId: randomUUID() } });
        expect(await listPendingResetStartsForSource(read)).toMatchObject({ entries: [{ localId: f.params.localId, authorityCurrent: false }] });
        expect(await deletePendingMessage({ ...f.params, withdraw: true })).toMatchObject({ outcome: 'removed' });
        expect(await listPendingResetStartsForSource(read)).toEqual({ entries: [] });
    });

    it('selects only owner Sessions with a held reset start for reconnect recovery', async () => {
        const f = await fixture();
        const ordinary = await fixture(true, f.params.actorUserId);
        const foreign = await fixture();
        expect(await updatePendingRequestedAction({ ...f.params, requestedAction: f.held })).toMatchObject({ ok: true });
        expect(await updatePendingRequestedAction({ ...foreign.params, requestedAction: foreign.held })).toMatchObject({ ok: true });
        const { listOwnedPendingResetStartReceivers } = await import('./pendingMessageService');
        expect(await listOwnedPendingResetStartReceivers(f.params.actorUserId)).toEqual({ sessionIds: [f.session.id] });
        expect(await deletePendingMessage({ ...f.params, withdraw: true })).toMatchObject({ outcome: 'removed' });
        expect(await listOwnedPendingResetStartReceivers(f.params.actorUserId)).toEqual({ sessionIds: [] });
        expect(ordinary.session.id).not.toBe(f.session.id);
    });

    it('lists owned unbound Pending across Sessions without exposing message content or consumed input', async () => {
        const f = await fixture();
        const anotherOwned = await fixture(true, f.params.actorUserId);
        const foreign = await fixture();
        const read = { actorUserId: f.params.actorUserId, authentication, source: reset.source };
        const result = await listPendingResetStartsForSource(read);
        expect(result.entries).toEqual([]);
        expect(result.unboundEntries).toEqual(expect.arrayContaining([
            { sessionId: f.session.id, localId: f.params.localId, authorityCurrent: true },
            { sessionId: anotherOwned.session.id, localId: anotherOwned.params.localId, authorityCurrent: true },
        ]));
        expect(result.unboundEntries).toHaveLength(2);
        expect(JSON.stringify(result)).not.toContain('existing input');
        expect(JSON.stringify(result)).not.toContain(foreign.session.id);
        expect(await materializeNextPendingMessage(anotherOwned.claim)).toMatchObject({ didMaterialize: true });
        const denied = { ...authentication, apiTokenGrant: { v: 1 as const,
            actions: { families: [], ids: ['session.message.send'] }, targets: { sessions: [f.session.id], machines: [] },
            approve: false, origins: [], models: null, permissionModes: null, create: null } };
        ApiTokenGrantV1Schema.parse(denied.apiTokenGrant);
        expect(await listPendingResetStartsForSource({ ...read, authentication: denied })).toMatchObject({ entries: [] });
        expect((await listPendingResetStartsForSource({ ...read, authentication: denied })).unboundEntries ?? []).toEqual([]);
        const wrongTarget = { ...denied, apiTokenGrant: { ...denied.apiTokenGrant,
            actions: { families: [], ids: ['session.message.send', 'session.pending.resetStart.set'] },
            targets: { sessions: [foreign.session.id], machines: [] } } };
        ApiTokenGrantV1Schema.parse(wrongTarget.apiTokenGrant);
        expect((await listPendingResetStartsForSource({ ...read, authentication: wrongTarget })).unboundEntries ?? []).toEqual([]);
        const resetOnly = { ...denied, apiTokenGrant: { ...denied.apiTokenGrant,
            actions: { families: [], ids: ['session.pending.resetStart.set'] } } };
        ApiTokenGrantV1Schema.parse(resetOnly.apiTokenGrant);
        expect((await listPendingResetStartsForSource({ ...read, authentication: resetOnly })).unboundEntries).toEqual([
            { sessionId: f.session.id, localId: f.params.localId, authorityCurrent: true },
        ]);
        await db.machine.update({ where: { id: f.machine.id }, data: { installationId: randomUUID() } });
        expect(await listPendingResetStartsForSource(read)).toMatchObject({
            unboundEntries: [{ sessionId: f.session.id, localId: f.params.localId, authorityCurrent: false }],
        });
    });

    it('reads only relevant Pending actions for twelve sources and reconnect as ordinary queues grow', async () => {
        const heldInput = await fixture();
        const unbound = await fixture(true, heldInput.params.actorUserId);
        const foreign = await fixture();
        expect(await updatePendingRequestedAction({ ...heldInput.params, requestedAction: heldInput.held })).toMatchObject({ ok: true });
        const ordinaryCount = 500;
        const enqueued = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
            sessionId: heldInput.session.id, localId: heldInput.params.localId,
        } } });
        await db.sessionPendingMessage.createMany({ data: Array.from({ length: ordinaryCount }, (_, index) => ({
            sessionId: heldInput.session.id, localId: randomUUID(), position: index + 2, status: 'queued',
            messageRole: 'user', authorAccountId: heldInput.params.actorUserId, content: enqueued.content!,
            requestedAction: { v: 1, kind: 'enqueue' },
        })) });
        const sources = [reset.source, ...Array.from({ length: 11 }, (_, i) => ({
            ...reset.source, ref: { ...reset.source.ref, accountId: `other-${i}` },
        }))];
        const token = await auth.createToken(heldInput.params.actorUserId, undefined, { signIn: { none: 'readiness' }, kind: 'account', authority: 'present_user' });
        const headers = { authorization: `Bearer ${token}` };
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app);
        sessionPendingRoutes(app);
        let pendingReads = 0;
        let pendingRows = 0;
        const stop = observeSqliteRequests({ after: ({ model, action }, rows) => {
            if (model === 'SessionPendingMessage' && action === 'findMany' && Array.isArray(rows)) {
                pendingReads += 1;
                pendingRows += rows.length;
            }
        } });
        try {
            const control = await app.inject({ method: 'POST', url: '/v2/pending/reset-starts/read', headers, payload: { source: reset.source } });
            expect(control.statusCode, control.body).toBe(200);
            const expected = PendingResetStartsReadResultV1Schema.parse(control.json());
            expect(expected.entries).toEqual([{ sessionId: heldInput.session.id, localId: heldInput.params.localId, reset: heldInput.held.reset, authorityCurrent: true }]);
            expect(expected.unboundEntries).toEqual([{ sessionId: unbound.session.id, localId: unbound.params.localId, authorityCurrent: true }]);
            expect(pendingRows).toBe(2);
            pendingReads = 0;
            pendingRows = 0;
            const response = await app.inject({ method: 'POST', url: '/v2/pending/reset-starts/read-batch', headers, payload: { sources } });
            expect(response.statusCode, response.body).toBe(200);
            expect(PendingResetStartsReadResultV1Schema.parse(response.json())).toEqual(expected);
            expect(response.body.length).toBe(control.body.length);
            expect(response.body).not.toContain(foreign.session.id);
            expect(pendingReads).toBe(1);
            expect(pendingRows).toBe(2);
            pendingReads = 0;
            pendingRows = 0;
            const receivers = await app.inject({ method: 'GET', url: PENDING_RESET_START_RECEIVERS_PATH_V1, headers });
            expect(receivers.statusCode, receivers.body).toBe(200);
            expect(PendingResetStartReceiversV1Schema.parse(receivers.json())).toEqual({ sessionIds: [heldInput.session.id] });
            expect(pendingReads).toBe(1);
            expect(pendingRows).toBe(1);
        } finally {
            stop();
            await app.close();
        }
    });

    it('preserves every distinct target beyond the SQLite access-query batch boundary', async () => {
        const f = await fixture();
        const produced = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: {
            sessionId: f.session.id, localId: f.params.localId,
        } } });
        const receipt = SessionInputAdmissionReceiptV1Schema.parse(produced.inputAdmissionReceipt);
        const sessions = Array.from({ length: 205 }, () => ({ id: randomUUID(), accountId: f.params.actorUserId,
            tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' as const }));
        await db.session.createMany({ data: sessions });
        await db.accessKey.createMany({ data: sessions.map(session => ({ accountId: f.params.actorUserId,
            sessionId: session.id, machineId: f.machine.id, data: 'key' })) });
        const expected = [{ sessionId: f.session.id, localId: f.params.localId, authorityCurrent: true }];
        await db.sessionPendingMessage.createMany({ data: sessions.map((session, index) => {
            const localId = randomUUID();
            const authorityCurrent = index !== sessions.length - 1;
            expected.push({ sessionId: session.id, localId, authorityCurrent });
            return { sessionId: session.id, localId, position: 1, status: 'queued', messageRole: 'user', authorAccountId: f.params.actorUserId,
                content: produced.content!, requestedAction: { v: 1, kind: 'enqueue' },
                inputAdmissionReceipt: SessionInputAdmissionReceiptV1Schema.parse({ ...receipt, admittedTarget: { ...receipt.admittedTarget!,
                    sessionId: session.id, ...(authorityCurrent ? {} : { installationId: randomUUID() }) } }) };
        }) });
        const result = PendingResetStartsReadResultV1Schema.parse(await listPendingResetStartsForSource({
            actorUserId: f.params.actorUserId, authentication, source: reset.source,
        }));
        expect(result).toEqual({ entries: [], unboundEntries: expected.sort((a, b) => a.sessionId.localeCompare(b.sessionId)) });
    });

    it('atomically admits composer reset input held from its first Pending write', async () => {
        const f = await fixture();
        const initialHeld = f.held;
        await deletePendingMessage({ ...f.params, withdraw: true });
        expect(await enqueuePendingMessage({ ...f.params, targetMachineId: f.machine.id, requestedAction: initialHeld,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'send at reset' } } } })).toMatchObject({ ok: true });
        expect(await materializeNextPendingMessage(f.claim)).toMatchObject({ didMaterialize: false, deferredReason: 'waiting_for_quota_reset' });
        const row = await db.sessionPendingMessage.findUniqueOrThrow({ where: { sessionId_localId: { sessionId: f.session.id, localId: f.params.localId } } });
        expect(row.requestedAction).toEqual(initialHeld);
        expect((await db.session.findUniqueOrThrow({ where: { id: f.session.id } })).pendingActivationRequestId).toBeNull();
        const unsupported = await fixture(false);
        const localId = randomUUID();
        expect(await enqueuePendingMessage({ ...unsupported.params, localId, targetMachineId: unsupported.machine.id, requestedAction: unsupported.held,
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'do not send immediately' } } } })).toMatchObject({ ok: false });
        expect(await db.sessionPendingMessage.count({ where: { sessionId: unsupported.session.id, localId } })).toBe(0);
    });
    it.each(['initial', 'existing'] as const)('wakes only the installed Machine when a reset hold is admitted on %s input', async (input) => {
        const f = await fixture();
        const held = { ...f.held, reset: { ...f.held.reset, resetAtMs: Date.now() + 60_000 } };
        const custodian = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
        await db.machine.update({ where: { id: f.machine.id }, data: { accountId: custodian.id } });
        await db.machineGrant.create({ data: { principalKind: 'account', machineId: f.machine.id,
            accountId: f.params.actorUserId, accessLevel: 'view', createdByAccountId: custodian.id } });
        const token = await auth.createToken(f.params.actorUserId, undefined, { signIn: { none: 'readiness' },
            kind: 'account', authority: 'present_user' });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        enableAuthentication(app);
        sessionPendingRoutes(app);

        const siblings = [
            { userId: custodian.id, machineId: f.machine.id },
            { userId: custodian.id, machineId: randomUUID() },
            { userId: f.params.actorUserId, machineId: f.machine.id },
        ].map(({ userId, machineId }) => {
            const wire = createFakeSocket({ id: randomUUID(), data: { userId, clientType: 'machine-scoped', machineId } });
            const connection = { connectionType: 'machine-scoped' as const, userId, machineId, socket: wire as unknown as Socket };
            return { connection, wire };
        });
        for (const { connection } of siblings) eventRouter.addConnection(connection.userId, connection);
        try {
            const localId = input === 'initial' ? randomUUID() : f.params.localId;
            const path = `/v2/sessions/${f.session.id}/pending`;
            const response = await app.inject({
                method: input === 'initial' ? 'POST' : 'PATCH',
                url: input === 'initial' ? path : `${path}/${localId}/action`,
                headers: { authorization: `Bearer ${token}`, ...currentAccountStoredContentCompatibilityHeaders },
                payload: input === 'initial' ? { localId, targetMachineId: f.machine.id, requestedAction: held,
                    content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'send at reset' } } } }
                    : { requestedAction: held },
            });
            expect(response.statusCode).toBe(200);
            expect(response.json()).toMatchObject({ requestedAction: held });
            expect(siblings[0]!.wire.emit).toHaveBeenCalledWith('update', expect.objectContaining({ body: expect.objectContaining({
                t: 'pending-changed', sid: f.session.id, hasPendingResetStartDemand: true,
            }) }));
            for (const { wire } of siblings.slice(1)) expect(wire.emit).not.toHaveBeenCalledWith('update',
                expect.objectContaining({ body: expect.objectContaining({ t: 'pending-changed', hasPendingResetStartDemand: true }) }));
        } finally {
            for (const { connection } of siblings) eventRouter.removeConnection(connection.userId, connection);
            await app.close();
        }
    });

    it('refuses an invented initial reset witness before writing any Pending input', async () => {
        const f = await fixture();
        const localId = randomUUID();
        expect(await enqueuePendingMessage({ ...f.params, localId, targetMachineId: f.machine.id,
            requestedAction: { ...held, reset: { ...reset, witness: { ...reset.witness, id: 'never-accepted' } } },
            content: { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'withhold' } } } })).toMatchObject({ ok: false });
        expect(await db.sessionPendingMessage.count({ where: { sessionId: f.session.id, localId } })).toBe(0);
    });

    it('serves a signed Pending reset-start batch to the agent Session requester only', async () => {
        const requester = await fixture();
        const custodian = await fixture();
        expect(await updatePendingRequestedAction({ ...requester.params, requestedAction: requester.held })).toMatchObject({ ok: true });
        expect(await updatePendingRequestedAction({ ...custodian.params, requestedAction: custodian.held })).toMatchObject({ ok: true });
        const requesterId = requester.params.actorUserId;
        const custodianId = custodian.params.actorUserId;
        // The agent runs on the custodian's installed Machine, shared with the requester.
        const keys = installationKeyPairFixture();
        const machine = await db.machine.create({ data: { id: randomUUID(), accountId: custodianId, installationId: randomUUID(),
            installationMlDsa65PublicKey: new Uint8Array(keys.publicKey),
            metadata: encodePlainMachineStoredContent({ host: 'host', platform: 'linux', happyCliVersion: 'test', homeDir: '/home/test', happyHomeDir: '/home/test/.happier' }),
            dataEncryptionKey: new Uint8Array(Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64')) } });
        expect(await inTx(tx => setEligibleMachineAccessGrantInTx(tx, { actorAccountId: custodianId, machineId: machine.id,
            principal: { kind: 'account', accountId: requesterId }, level: 'view' }))).toMatchObject({ kind: 'saved' });
        const agentSession = await db.session.create({ data: { accountId: requesterId, tag: randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        await db.accessKey.create({ data: { accountId: requesterId, machineId: machine.id, sessionId: agentSession.id, data: 'source' } });
        const resolveCurrentSessionMachine = async () => machine.id;
        const actionId = 'connectedServices.quota.get';
        const target = { kind: 'machine', machineId: machine.id } as const;
        const requestId = randomUUID();
        const requesterAccount = await db.account.findUniqueOrThrow({ where: { id: requesterId } });
        const root = await auth.mintExternalActionExecutionAuthorization({
            accountId: requesterId, serverIdentityId: await getOrCreateServerIdentityId(),
            authentication: { kind: 'account', tokenEpoch: requesterAccount.tokenEpoch }, actionId,
            machineId: machine.id, target, requestId, requestEnvelopeDigest: 'a'.repeat(43),
            sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: agentSession.id, starterDepth: 0, turnDepth: 0 },
                sourceTurnId: 'turn', callerPermissionMode: null, requestId },
            sessionActionSource: { machineId: machine.id, installationId: machine.installationId! },
        }, { resolveCurrentSessionMachine });
        const signed = (body: unknown) => ({
            ...currentAccountStoredContentCompatibilityHeaders,
            [EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER]: root.token,
            [EXTERNAL_ACTION_EFFECT_ACTION_HEADER]: actionId,
            [EXTERNAL_ACTION_RESOLVED_TARGET_HEADER]: encodeExternalActionResolvedTargetV1(target),
            [EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER]: signExternalActionMachineRequestV1({ authorizationToken: root.token,
                effectActionId: actionId, target, installationId: machine.installationId!, requestId, method: 'POST',
                path: PENDING_RESET_STARTS_READ_BATCH_PATH, body, privateKey: keys.secretKey }),
        });
        const app = Fastify().withTypeProvider<ZodTypeProvider>();
        app.setValidatorCompiler(validatorCompiler);
        app.setSerializerCompiler(serializerCompiler);
        app.decorate('resolveCurrentSessionMachine', resolveCurrentSessionMachine);
        enableAuthentication(app);
        sessionPendingRoutes(app);
        try {
            const sibling = { ...reset.source, ref: { ...reset.source.ref, accountId: 'not-connected' } };
            const body = { sources: [reset.source, sibling] };
            const response = await app.inject({ method: 'POST', url: PENDING_RESET_STARTS_READ_BATCH_PATH, headers: signed(body), payload: body });
            expect(response.statusCode, response.body).toBe(200);
            // The requester's own held reset returns; the sibling source adds nothing and the custodian's stays private.
            expect(PendingResetStartsReadResultV1Schema.parse(response.json()).entries).toEqual([
                { sessionId: requester.session.id, localId: requester.params.localId, reset: requester.held.reset, authorityCurrent: true },
            ]);
            expect(response.body).not.toContain(custodian.session.id);
            expect(response.body).not.toContain('existing input');
            const smuggled = { ...body, accountId: custodianId };
            const refused = await app.inject({ method: 'POST', url: PENDING_RESET_STARTS_READ_BATCH_PATH, headers: signed(smuggled), payload: smuggled });
            expect(refused.statusCode).toBeGreaterThanOrEqual(400);
            expect(refused.body).not.toContain(custodian.session.id);
        } finally {
            await app.close();
        }
    });
});
