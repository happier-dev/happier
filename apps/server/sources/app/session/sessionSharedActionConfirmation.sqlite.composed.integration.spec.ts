import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createPlainSessionOwnerMetadataEnvelopeV1, encodeSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { createSocketTransportAdapter } from '@happier-dev/sync-client';
import { SessionActionConfirmationsV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionActionConfirmationsV1';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { decodeSessionStoredContent } from '@/storage/sessionMachineStoredContent';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createAuthenticatedFakeSocket, getSocketHandler } from '@/app/api/testkit/socketHarness';
import { sessionUpdateHandler } from '@/app/api/socket/sessionUpdateHandler';
import { registerSessionPatchRoute } from '@/app/api/routes/session/registerSessionPatchRoute';
import { registerSessionListingRoutes } from '@/app/api/routes/session/registerSessionListingRoutes';
import { createPresentUserSessionAccessAuthentication } from './access/sessionAccessAuthentication.testkit';
import { loadSessionViewerProjection } from './personal/projection';
import { countSessionPersonalAttentionRowsInTx } from './personal/queries';
import { updateSessionMetadataEnvelopeTuple } from './sessionWriteService';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { ApiSessionClient } from '../../../../cli/src/api/session/sessionClient';
import { createPlainSessionFixture } from '../../../../cli/src/testkit/backends/sessionFixtures';
import { createApiSessionSocketStub } from '../../../../cli/src/testkit/backends/apiSessionSocketHarness';
import { ProviderEnforcedPermissionHandler } from '../../../../cli/src/agent/permissions/providerEnforced/handler';
import { AgentStateRequestStore } from '../../../../cli/src/agent/permissions/agentStateRequestStore';
import { createSessionActionConfirmationAdapter } from '../../../../cli/src/session/actions/approvals/sessionActionConfirmation';
import { readSessionMetadataEnvelopeTupleSnapshot, readSessionMetadataSharedEditorTupleSnapshot, updateSessionMetadataEnvelopeTupleWithRetry } from '../../../../cli/src/session/metadata/updateSessionMetadataWithRetry';
import { encryptStoredSessionPayload } from '../../../../cli/src/session/transport/encryption/sessionEncryptionContext';
import type { SessionStoredContentCryptoContext } from '../../../../cli/src/session/transport/encryption/sessionEncryptionContext';
import type { Metadata } from '../../../../cli/src/api/types';
import { createSessionFixture, createSessionAccessFixture } from '../../../../ui/sources/dev/testkit/fixtures/sessionFixtures';
import { buildSessionListRenderableFromSession } from '../../../../ui/sources/sync/domains/session/listing/sessionListRenderable';
import { buildPendingNavigationFromSource, selectPendingNavigationTarget } from '../../../../ui/sources/activity/source/buildPendingNavigationFromSource';
import { planPendingNavigationRoute } from '../../../../ui/sources/activity/source/navigateToPendingRequest';
import { listPendingSessionRequests } from '../../../../ui/sources/sync/domains/session/pending/listPendingSessionRequests';

// The network check before a socket opens; the socket itself is the fixture's.
vi.mock('../../../../cli/src/api/connection/createLoopbackReadinessProbe', () => ({
    createLoopbackReadinessProbe: () => async () => ({ status: 'ready' as const }),
}));

describe('shared-editor Action confirmation → cold viewer → Next (SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-shared-confirmation-', initAuth: false,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    it.each([
        { name: 'retries without retired shared and owner fields', retired: true },
        { name: 'keeps a field Home knows and the writer does not', retired: false },
    ])('renames a plaintext Session and $name', async ({ retired }) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: {
            accountId: owner.id, tag: randomUUID(), encryptionMode: 'plain', metadataLayoutVersion: 1,
            metadata: JSON.stringify({ v: 1, ...(retired ? { retiredShared: 'old shared field' } : {}) }),
            ownerMetadata: JSON.stringify({ t: 'plain', v: {
                v: 1,
                workspace: { path: '/repo', host: 'local', name: 'Before', ...(retired ? {} : { branch: 'current' }) },
                ...(retired ? { retiredOwner: 'old owner field' } : {}),
            } }),
        } });
        const credentials = { token: 'fixture', encryption: null };
        const accountEncryptionCurrentness = {
            mode: 'plain' as const, version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
            recipientEnvelopeReadiness: { status: 'unavailable' as const, reason: 'plain_account' as const },
        };
        const app = createAuthenticatedTestApp();
        const results: { status: number; body: unknown }[] = [];
        app.addHook('onRequest', async request => { request.headers['x-test-user-id'] = owner.id; });
        app.addHook('onSend', async (_request, reply, payload) => {
            if (typeof payload === 'string') results.push({ status: reply.statusCode, body: JSON.parse(payload) });
            return payload;
        });
        registerSessionPatchRoute(app);
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        try {
            const opened = await readSessionMetadataEnvelopeTupleSnapshot({
                credentials, accountEncryptionCurrentness, rawSession: { ...decodeSessionStoredContent(session),
                    ownerMetadata: JSON.parse(session.ownerMetadata!),
                },
            });
            if (opened.ownerMetadataEnvelope.t !== 'plain' || !opened.value.ownerMetadata?.workspace) {
                throw new Error('Expected plaintext owner workspace');
            }
            // In the mixed-schema case, the older writer's parser omits branch
            // from the known view while keeping the exact admitted payload.
            const { branch: _knownToHome, ...workspace } = opened.value.ownerMetadata.workspace;
            const { branch: _flattened, ...metadata } = opened.value.metadata;
            const ownerMetadata = { ...opened.value.ownerMetadata, workspace };
            const initialSnapshot = retired ? opened : {
                ...opened,
                ownerMetadataEnvelope: { t: 'plain' as const, v: ownerMetadata },
                value: { ...opened.value, ownerMetadata, metadata },
            };
            await runWithServerHttpBaseUrl(origin, () => updateSessionMetadataEnvelopeTupleWithRetry({
                token: credentials.token, sessionId: session.id, mode: 'plain', ctx: null,
                authority: { kind: 'owner', credentials, accountEncryptionCurrentness }, initialSnapshot,
                mutation: { kind: 'metadata', update: metadata => ({ ...metadata, name: 'After' }) },
            }));
            expect(results).toEqual([
                ...(retired ? [{ status: 400, body: { error: 'Invalid parameters' } }] : []),
                { status: 200, body: expect.objectContaining({ sharedMetadata: { version: session.metadataVersion + 1 } }) },
            ]);
            const stored = decodeSessionStoredContent(await db.session.findUniqueOrThrow({ where: { id: session.id } }));
            expect(JSON.parse(stored.metadata)).toEqual({ v: 1 });
            const storedOwner = JSON.parse(stored.ownerMetadata!);
            expect(storedOwner).toMatchObject({
                t: 'plain', v: { v: 1, workspace: { path: '/repo', host: 'local', name: 'After' } },
            });
            expect(storedOwner).not.toHaveProperty('v.retiredOwner');
            if (!retired) expect(storedOwner).toHaveProperty('v.workspace.branch', 'current');
        } finally {
            await app.close();
        }
    });

    it.each(['plain', 'e2ee'] as const)('publishes, retries and settles %s confirmations without replacing the owner summary', async mode => {
        const owner = await db.account.create({ data: mode === 'plain' ? { encryptionMode: mode }
            : { encryptionMode: mode, ...createSignedAccountContentBinding() } });
        const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const crypto: SessionStoredContentCryptoContext = mode === 'plain' ? { mode, ctx: null }
            : { mode, ctx: { encryptionKey: randomBytes(32), encryptionVariant: 'dataKey' } };
        const seal = (payload: unknown) => encryptStoredSessionPayload({ ...crypto, payload });
        const ownerEnvelope = mode === 'plain' ? createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 })
            : sealSessionOwnerMetadataEnvelopeV1({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), ownerMetadata: { v: 1 }, material: { type: 'legacy', secret: randomBytes(32) }, randomBytes });
        const session = await db.session.create({ data: { accountId: owner.id, tag: randomUUID(), encryptionMode: mode,
            active: true, metadataLayoutVersion: 1, metadata: seal({ v: 1 }),
            ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1(ownerEnvelope), agentState: seal({}) } });
        if (crypto.mode === 'e2ee') await db.sessionDataKeyEnvelope.create({ data: { sessionId: session.id, recipientAccountId: owner.id,
            encryptedDataKey: sealEncryptedDataKeyEnvelopeV1({ purpose: 'session', suite: 'legacy', dataKey: crypto.ctx.encryptionKey,
                recipientPublicKey: new Uint8Array(owner.contentPublicKey!), randomBytes }) } });
        await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: owner.id,
            accountId: editor.id, accessLevel: 'edit', canApprovePermissions: false } });
        await db.accountSessionFollow.create({ data: { accountId: editor.id, sessionId: session.id } });
        const authentication = createPresentUserSessionAccessAuthentication();
        const readViewer = (accountId = owner.id) => loadSessionViewerProjection({ accountId, sessionId: session.id, authentication });
        const readRaw = async () => decodeSessionStoredContent(await db.session.findUniqueOrThrow({ where: { id: session.id } }));
        let snapshot = readSessionMetadataSharedEditorTupleSnapshot({ ...crypto, rawSession: await readRaw() });
        const ownerPatch = async (count: number) => {
            const raw = await readRaw();
            return updateSessionMetadataEnvelopeTuple({ actorUserId: owner.id, sessionId: session.id, mode: 'owner', metadataLayoutVersion: 1,
                expectedOwnerMetadata: ownerEnvelope, ownerMetadata: ownerEnvelope,
                sharedMetadata: { ciphertext: raw.metadata, expectedVersion: raw.metadataVersion },
                agentState: { ciphertext: seal({}), expectedVersion: raw.agentStateVersion },
                activitySummaryV1: { pendingPermissionRequestCount: count, pendingUserActionRequestCount: 0, pendingRequestNewestCreatedAt: count ? 1 : null } });
        };
        // A real owner CAS makes the editor's captured snapshot stale before creation.
        expect(await ownerPatch(0)).toMatchObject({ ok: true });
        const app = createAuthenticatedTestApp();
        app.addHook('onRequest', async request => { request.headers['x-test-user-id'] = editor.id; });
        // Test-only packet subtraction: remove the producer's summary at the HTTP boundary.
        app.addHook('preValidation', async request => {
            if (process.env.HAPPIER_TEST_SUBTRACT_SHARED_CONFIRMATION_SUMMARY === '1' && request.body && typeof request.body === 'object') {
                Reflect.deleteProperty(request.body, 'sharedActionConfirmationSummaryV1');
            }
        });
        registerSessionPatchRoute(app);
        registerSessionListingRoutes(app);
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        const lifetime = new AbortController();
        let adapter: ReturnType<typeof createSessionActionConfirmationAdapter> | undefined;
        try {
            await runWithServerHttpBaseUrl(origin, async () => {
                const published = Promise.withResolvers<void>();
                // The persistence port writes through the real CLI tuple producer,
                // strict HTTP route and SQLite transaction; request custody stays real.
                const store = new AgentStateRequestStore({ logPrefix: '[shared-confirmation-composed]', target: {
                    scopeId: session.id,
                    readState: () => SessionActionConfirmationsV1Schema.parse(snapshot.value.sharedMetadata.actionConfirmationsV1
                        ?? { v: 1, requests: {}, completedRequests: {} }),
                    updateState: async updater => {
                        const updated = await updateSessionMetadataEnvelopeTupleWithRetry({ ...crypto, token: 'fixture', sessionId: session.id,
                            authority: { kind: 'shared_editor' }, initialSnapshot: snapshot,
                            mutation: { kind: 'metadata', update: metadata => {
                                const current = SessionActionConfirmationsV1Schema.parse(metadata.actionConfirmationsV1
                                    ?? { v: 1, requests: {}, completedRequests: {} });
                                const next = updater(current);
                                return { ...metadata, actionConfirmationsV1: SessionActionConfirmationsV1Schema.parse({ v: 1,
                                    requests: next.requests ?? {}, completedRequests: next.completedRequests ?? {} }) } as Metadata;
                            } } }).catch((error: unknown) => {
                                published.reject(error);
                                throw error;
                            });
                        if (updated.mode !== 'shared_editor') throw new Error('Shared writer changed authority');
                        snapshot = updated;
                        if (Object.keys(updated.value.sharedMetadata.actionConfirmationsV1?.requests ?? {}).length > 0) published.resolve();
                    },
                } });
                adapter = createSessionActionConfirmationAdapter({ sessionId: session.id, store, sessionSignal: lifetime.signal,
                    getAuthenticatedAccountId: async () => editor.id });
                const pending = adapter.confirm({ sessionId: session.id, actionId: 'session.activity.get', input: { sessionId: session.id },
                    preview: { sessionId: session.id }, context: { surface: 'agent', authority: 'account_automation', defaultSessionId: session.id,
                        sessionInputSource: { sourceSessionId: session.id, sourceTurnId: 'turn-1', via: 'action' } } },
                { turnId: 'turn-1', lifetimeSignal: lifetime.signal, isCurrent: () => true });
                // Wait for the acknowledged write, then verify the persisted confirmation in a fresh read.
                await Promise.race([published.promise, pending.then(({ decision }) => {
                    throw new Error(`Confirmation ended before publication: ${decision}`);
                })]);
                const stored = readSessionMetadataSharedEditorTupleSnapshot({ ...crypto, rawSession: await readRaw() });
                expect(Object.keys(stored.value.sharedMetadata.actionConfirmationsV1?.requests ?? {})).toHaveLength(1);
                const viewer = await readViewer();
                expect(viewer?.attention.reasons).toContain('permission_required');
                expect(viewer?.attention.reasons).not.toContain('user_action_required');
                const attentionCount = (accountId: string) => inTx(tx => countSessionPersonalAttentionRowsInTx(tx,
                    { accountId, authentication, where: { id: session.id } }));
                expect(await attentionCount(owner.id)).toBe(1);
                expect(await attentionCount(editor.id)).toBe(0);
                const cold = createSessionFixture({ id: session.id, serverId: 'home', active: true, viewer: viewer!, agentState: null });
                const source = (row: typeof cold) => ({ isDataReady: true, sessionsById: {}, activeServerId: 'home',
                    sessionListRowsByServerId: { home: { [row.id]: buildSessionListRenderableFromSession(row) } },
                    ordinarySessionListMembershipByServerId: { home: [row.id] }, sessionListIndexByServerId: {}, concurrentSessionListCacheByServerId: {} });
                const candidates = buildPendingNavigationFromSource({ source: source(cold), nowMs: Date.now() });
                expect(candidates.map(candidate => candidate.address)).toEqual([{ serverId: 'home', sessionId: session.id }]);
                const deniedViewer = await readViewer(editor.id);
                expect(deniedViewer?.attention.reasons).not.toContain('permission_required');
                const denied = createSessionFixture({ ...cold, viewer: deniedViewer!, access: createSessionAccessFixture('edit') });
                expect(buildPendingNavigationFromSource({ source: source(denied), nowMs: Date.now() })).toEqual([]);
                const hydrated = createSessionFixture({ ...cold, metadataLayoutVersion: 1, metadata: snapshot.value.metadata });
                const requests = listPendingSessionRequests(hydrated, []);
                const target = selectPendingNavigationTarget(requests.map(request => ({ address: candidates[0]!.address, requestId: request.id,
                    requestKind: request.kind, requestSource: request.source, createdAt: request.createdAt })));
                expect(target).toMatchObject({ requestSource: 'happier_action' });
                expect(planPendingNavigationRoute({ target: target!, nowMs: Date.now(),
                    details: { kind: 'available', session: hydrated, messages: [], requests } })).toMatchObject({ kind: 'route', state: 'pending', focusTarget: 'prompt' });
                expect(await ownerPatch(0)).toMatchObject({ ok: true });
                expect((await readViewer())?.attention.reasons).toContain('permission_required');
                expect(await ownerPatch(1)).toMatchObject({ ok: true });
                await adapter.dispose();
                await expect(pending).resolves.toMatchObject({ decision: 'canceled' });
                expect((await readViewer())?.attention.reasons).toContain('permission_required');
                expect((await readRaw()).pendingPermissionRequestCount).toBe(1);
                expect(await ownerPatch(0)).toMatchObject({ ok: true });
                expect((await readViewer())?.attention.reasons).not.toContain('permission_required');
            });
        } finally {
            lifetime.abort();
            await runWithServerHttpBaseUrl(origin, async () => { await adapter?.dispose(); });
            await app.close();
        }
    });

    it("shows a confirmation on another person's computer to the person who asked, and to no guest", async () => {
        const [requester, reader, approver] = await Promise.all([0, 1, 2].map(() => db.account.create({ data: { encryptionMode: 'plain' } })));
        if (!requester || !reader || !approver) throw new Error('Expected three people');
        const session = await db.session.create({ data: { accountId: requester.id, tag: randomUUID(), encryptionMode: 'plain', active: true,
            metadataLayoutVersion: 1, metadata: JSON.stringify({ v: 1 }), agentState: JSON.stringify({}),
            ownerMetadata: encodeSessionOwnerMetadataEnvelopeV1(createPlainSessionOwnerMetadataEnvelopeV1({ v: 1 })) } });
        for (const [guest, accessLevel] of [[reader, 'view'], [approver, 'edit']] as const) {
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: session.id, createdByAccountId: requester.id,
                accountId: guest.id, accessLevel, canApprovePermissions: guest === approver } });
            await db.accountSessionFollow.create({ data: { accountId: guest.id, sessionId: session.id } });
        }
        const reasons = async (accountId: string) => (await loadSessionViewerProjection({ accountId, sessionId: session.id,
            authentication: createPresentUserSessionAccessAuthentication() }))?.attention.reasons;
        const app = createAuthenticatedTestApp();
        // The computer's signed read and socket admission are the transport boundary; both sides' reads and writes stay real.
        const proof = 'x-fixture-computer-proof';
        app.addHook('onRequest', async request => { if (request.headers[proof]) request.headers['x-test-user-id'] = requester.id; });
        app.addHook('onSend', async (request, _reply, payload) => request.headers[proof] && typeof payload === 'string'
            ? JSON.stringify({ ...JSON.parse(payload), accessKey: { machineEnvelope: null } }) : payload);
        registerSessionListingRoutes(app);
        const features = FeaturesResponseSchema.parse({ features: {}, capabilities: {} });
        app.get('/v1/features', async () => features);
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        const read = async (accountId: string) => {
            const response = await app.inject({ method: 'GET', url: `/v2/sessions/${session.id}`,
                headers: { 'x-test-user-id': accountId, 'x-happier-account-stored-content-protocol': '4' } });
            expect(response.statusCode, response.body).toBe(200);
            return response.body;
        };
        const homeSocket = createAuthenticatedFakeSocket({ data: { ephemeralRunnerAdmission: { kind: 'restricted-session',
            sessionId: session.id, scope: { accountId: requester.id } } } });
        sessionUpdateHandler(requester.id, homeSocket as never, { connectionType: 'session-scoped', userId: requester.id,
            sessionId: session.id, socket: homeSocket } as never);
        const refused: unknown[] = [];
        const socket = createApiSessionSocketStub({ connected: true, emitWithAck: async (event, input) => {
            let answer: unknown;
            await getSocketHandler(homeSocket, event)(input, (value: unknown) => { answer = value; });
            if (event === 'update-state' && !(answer as { success?: boolean }).success) refused.push(answer);
            return answer;
        } });
        const client = new ApiSessionClient('computer', createPlainSessionFixture({ id: session.id, metadataLayoutVersion: 1,
            metadataVersion: session.metadataVersion, agentState: {}, agentStateVersion: session.agentStateVersion }), {
            metadataAuthority: { kind: 'shared_editor' }, runtimePrincipalAccountId: requester.id,
            durableMutationDeliveryInitiallyActive: false,
            transport: { serverId: 'home', serverUrl: origin, sessionDetailProof: { [proof]: 'signed' },
                createSessionSocketTransport: () => ({ socket: socket as never, transport: createSocketTransportAdapter(socket as never) }) },
            getServerFeaturesSnapshot: () => ({ status: 'ready', features }),
        });
        const handler = new ProviderEnforcedPermissionHandler(client, { logPrefix: '[restricted-confirmation-composed]' });
        const lifetime = new AbortController();
        try {
            const secret = 'only the person who asked reads this';
            const pending = client.confirmSessionAction({ sessionId: session.id, actionId: 'session.activity.get',
                input: { sessionId: session.id }, preview: { note: secret }, context: { surface: 'agent', authority: 'account_automation',
                    defaultSessionId: session.id, sessionInputSource: { sourceSessionId: session.id, sourceTurnId: 'turn-1', via: 'action' } } },
            { turnId: 'turn-1', lifetimeSignal: lifetime.signal, isCurrent: () => true });
            void pending.catch(() => {});
            await expect.poll(async () => ({ refused, shown: (await read(requester.id)).includes(secret) }), { timeout: 10_000 }).toEqual({ refused: [], shown: true });
            expect(await reasons(requester.id)).toContain('permission_required');
            expect(await reasons(reader.id)).not.toContain('permission_required');
            for (const guest of [reader, approver]) {
                const seen = await read(guest.id);
                for (const hidden of [secret, 'Happier Action confirmation', 'inputDigestV1']) expect(seen).not.toContain(hidden);
            }
            const [id, request] = Object.entries(client.getAgentStateSnapshot()?.requests ?? {})[0]!;
            expect(await client.rpcHandlerManager.invokeLocal(RPC_METHODS.SESSION_PERMISSION_RESPOND,
                { id, turnId: 'turn-1', requestCreatedAt: request.createdAt, approved: true, decision: 'approved' },
                // The Home's admission of this person arrives with the call.
                { admissionResult: { ok: true, localSessionAuthorization: { kind: 'session.permission.respond', sessionId: session.id,
                    actor: { kind: 'accountUser', accountId: requester.id, relationship: 'owner' } } as never } })).toBeUndefined();
            await expect(pending).resolves.toMatchObject({ decision: 'approve' });
            await expect.poll(() => reasons(requester.id)).not.toContain('permission_required');
            for (const guest of [reader, approver]) {
                const seen = await read(guest.id);
                for (const hidden of [secret, 'inputDigestV1']) expect(seen).not.toContain(hidden);
            }
        } finally {
            lifetime.abort();
            await handler.reset();
            await client.close();
            await app.close();
        }
    }, 60_000);
});
