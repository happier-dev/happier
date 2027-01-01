import { installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { signExternalActionMachineRequestV1, signExternalActionMachineRpcRequestV1 } from '@happier-dev/protocol/actions/externalActionMachineSignature';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ArtifactJsonCreateHttpInputV1Schema, ArtifactJsonUpdateHttpInputV1Schema } from '@happier-dev/protocol/artifacts/artifactMutationHttpV1';
import { encodeArtifactKindV1, REVIEW_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ArtifactRecipientKeyEnvelopeCommitInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { SESSION_DATA_KEY_ENVELOPE_BYTES_V1 } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { ExternalActionExecutionAuthorizationV1Schema, ExternalActionRequestEnvelopeV1Schema,
    EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER, EXTERNAL_ACTION_EFFECT_ACTION_HEADER,
    EXTERNAL_ACTION_RESOLVED_TARGET_HEADER, EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER } from '@happier-dev/protocol/actions/externalActionApi';
import { createCliWorkflowRunStorage } from '../../../../../../cli/src/session/actions/workflowRunStorage';
import { resolveExternalActionServerRequestHeaders } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import * as currentMachineInstallation from '../../../../../../cli/src/daemon/identity/currentMachineInstallation';
import { computeExternalActionRequestEnvelopeDigestV1, encodeExternalActionResolvedTargetV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { SessionMetadataTuplePatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { FollowPolicyV1Schema } from '@happier-dev/protocol/sessions/follow/sessionFollowPolicyV1';
import { SessionListQueryV1Schema } from '@happier-dev/protocol/sessions/listing/query';
import { auth } from '@/app/auth/auth';
import { verifyCurrentExternalActionPrincipal, verifyExternalActionDomainExecutionRequest, verifyExternalActionMachineRpcExecution } from '@/app/auth/externalActionExecutionAuthorization';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { createTargetedActionRpcRequestV1 } from '@happier-dev/protocol/actions/actionRpcTransport';
import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { sourceKeyForSessionFollowSourceV1 } from '@/app/session/follow/sessionFollowSourceIdentity';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { createV2SessionListServerTiming } from '@/app/session/listing/timing';
import { listSessionsForAccount } from '@/app/session/listing/service';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

describe('installed Session signed lifecycle scope', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-lifecycle-scope-', initAuth: true,
            env: { AUTH_REQUIRED_LOGIN_PROVIDERS: '' } });
    }, 300_000);
    afterAll(async () => { await harness?.close(); });

    const observationQuery = (underSessionId?: string) => SessionListQueryV1Schema.parse({
        v: 1, storage: 'active', includeInactive: true, scope: 'all_accessible', attention: 'any', audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, ...(underSessionId ? { underSessionId } : {}),
    });

    async function fixture(actionId: 'session.stop' | 'session.archive' | 'session.unarchive' | 'session.open' | 'discussion.second_opinion.start' | 'review.start' | 'review.new_round' | 'review.prepare_round' | 'review.settle_round' | 'usage.recap.compose' | 'usage.recap.export' | 'usage.recap.deliver' | 'usage.coach.dismiss' | 'usage.coach.snooze' | 'usage.coach.apply' | 'usage.coach.undo' | 'artifact.get' | 'action.operations.cancel' | 'scm.commit.create', installed = true, sessionTarget = false, projectDirectory?: string, guest = false) {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const keys = installationKeyPairFixture();
        const machine = await db.machine.create({ data: { id: crypto.randomUUID(), accountId: account.id,
            metadata: encodePlainMachineStoredContent(MachinePublishedMetadataV1Schema.parse({ host: 'fixture', platform: 'linux',
                happyCliVersion: '0.3.0', homeDir: '/fixture', happyHomeDir: '/fixture' })), dataEncryptionKey: decodeBase64(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            installationId: crypto.randomUUID(), installationMlDsa65PublicKey: keys.publicKey } });
        // A guest's own Session on the owner's Machine is signed for the guest.
        const requester = guest ? await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } }) : account;
        if (guest) await db.machineGrant.create({ data: { principalKind: 'account', machineId: machine.id, accountId: requester.id,
            accessLevel: 'admin', createdByAccountId: account.id } });
        const createSession = (accountId = requester.id) => db.session.create({ data: { accountId,
            tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        const root = await createSession();
        const child = await createSession();
        const grandchild = await createSession();
        const otherRoot = await createSession();
        await db.accessKey.create({ data: { accountId: requester.id, machineId: machine.id, sessionId: root.id, data: 'source' } });
        const attach = async (sourceSessionId: string, destinationSessionId: string) => db.sessionFollowEdge.create({ data: {
            sourceKey: sourceKeyForSessionFollowSourceV1({ kind: 'session', sessionId: sourceSessionId }),
            sourceSessionId, managerSourceSessionId: sourceSessionId, destinationSessionId, relation: 'manager',
            policyJson: JSON.stringify(FollowPolicyV1Schema.parse({ preset: 'important' })),
        } });
        await attach(child.id, root.id);
        await attach(grandchild.id, child.id);
        let publisherCurrent = true;
        const resolveCurrentSessionMachine = async () => publisherCurrent ? machine.id : null;
        const requestId = crypto.randomUUID();
        const target = sessionTarget ? { kind: 'session' as const, sessionId: root.id }
            : { kind: 'machine' as const, machineId: machine.id,
                ...(projectDirectory ? { project: { machineId: machine.id, directory: projectDirectory } } : {}) };
        const envelope = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, requestId,
            target,
            input: actionId === 'discussion.second_opinion.start' ? {
                intent: 'preview', source: { kind: 'session', message: { kind: 'session',
                    session: { serverId: 'home-1', sessionId: root.id }, messageId: 'answer-1' } },
                title: 'Review', question: 'Please check', reviewers: [],
                retry: { creationLocalId: 'create-opinion', quoteLocalId: 'quote-opinion', questionLocalId: 'ask-opinion' },
            } : actionId === 'review.start' ? { sessionId: sessionTarget ? root.id : grandchild.id,
                ...(sessionTarget ? { cwd: '/repo' } : {}),
                reviewers: sessionTarget ? [{ kind: 'session', session: { serverId: 'home-1', sessionId: root.id } }]
                    : [{ kind: 'engine', engineId: 'codex', includeSessionTranscript: true }], instructions: 'Review source claims.',
                sourceSession: { serverId: 'home-1', sessionId: otherRoot.id } }
                : { sessionId: grandchild.id, ...(actionId === 'session.open' ? { intent: 'resume' } : {}) } });
        // The production issuer and strict signed consumer use a disposable real
        // database. Only live publisher discovery is a process boundary fixture.
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(await auth.mintExternalActionExecutionAuthorization({
            serverIdentityId: await getOrCreateServerIdentityId(), accountId: requester.id,
            authentication: { kind: 'account', tokenEpoch: requester.tokenEpoch }, actionId,
            machineId: machine.id, target, requestId,
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            ...(installed ? { sessionActionOrigin: { v: 1 as const,
                caller: { kind: 'session' as const, sessionId: root.id, starterDepth: 0, turnDepth: 0 },
                sourceTurnId: 'turn', callerPermissionMode: null, requestId },
                sessionActionSource: { machineId: machine.id, installationId: machine.installationId! } } : {}),
        }, { resolveCurrentSessionMachine }));
        const verifyRequest = async (method: string, path: string, body?: unknown, sessionId?: string, effectActionId: string = actionId, sessionRouteActionId?: 'session.transcript.get') => {
            return verifyExternalActionDomainExecutionRequest({ authorizationToken: authorization.token,
                effectActionId, encodedTarget: encodeExternalActionResolvedTargetV1(authorization.binding.target),
                method, path, body, ...(sessionId ? { sessionRouteTarget: { kind: 'session' as const, sessionId, ...(sessionRouteActionId ? { actionId: sessionRouteActionId } : {}) } } : {}), resolveCurrentSessionMachine,
                machineSignature: signExternalActionMachineRequestV1({ authorizationToken: authorization.token,
                    effectActionId, target: authorization.binding.target, installationId: machine.installationId!,
                    requestId: authorization.binding.requestId, method, path, body, privateKey: keys.secretKey }),
            });
        };
        const verify = (sessionId: string, method = 'GET', body?: unknown, suffix = '', effectActionId = actionId) =>
            verifyRequest(method, `/v2/sessions/${encodeURIComponent(sessionId)}${suffix}`, body, sessionId, effectActionId);
        const observe = (underSessionId?: string) => verifyRequest('POST', '/v2/sessions/query', observationQuery(underSessionId));
        const verifyStopRpc = (effectActionId: 'session.stop' | 'session.archive' = 'session.stop') => {
            const method = `${machine.id}:${RPC_METHODS.STOP_SESSION}`;
            const requestId = crypto.randomUUID();
            const params = { sessionId: grandchild.id };
            return verifyExternalActionMachineRpcExecution({ v: 1, authorization, effectActionId,
                target: authorization.binding.target, installationId: machine.installationId!,
                machineSignature: signExternalActionMachineRpcRequestV1({ authorizationToken: authorization.token,
                    effectActionId, target: authorization.binding.target, installationId: machine.installationId!,
                    method, requestId, params, privateKey: keys.secretKey }),
            }, { method, requestId, params, resolveCurrentSessionMachine });
        };
        return { account, machine, root, child, grandchild, otherRoot, createSession, attach, verify, observe, verifyRequest, verifyStopRpc, authorization, keys,
            requesterAccountId: requester.id, resolveCurrentSessionMachine,
            withdrawCallerSession: async () => { publisherCurrent = false;
                await db.accessKey.deleteMany({ where: { machineId: machine.id, sessionId: root.id } }); } };
    }

    it.each(['usage.recap.compose', 'usage.recap.export', 'usage.recap.deliver',
        'usage.coach.dismiss', 'usage.coach.snooze', 'usage.coach.apply', 'usage.coach.undo', 'artifact.get', 'action.operations.cancel'] as const)(
        'admits shared feature discovery before the specialized Account purpose for %s', async actionId => {
            const f = await fixture(actionId);
            expect(await f.verifyRequest('GET', '/v1/features/authenticated')).not.toBeNull();
            expect(await f.verifyRequest('GET', '/v1/features/authenticated?extra=1')).toBeNull();
        });

    it('checks Account mode, epoch and status in one Account read for a signed Action', async () => {
        const f = await fixture('session.stop');
        const { binding } = f.authorization;
        expect(binding.accountEncryptionMode).toBe('plain');
        let accountReads = 0;
        const stop = observeSqliteRequests({
            before({ model, action, args }) {
                if (model !== 'Account' || action !== 'findUnique' || !args || typeof args !== 'object'
                    || !('select' in args) || !args.select || typeof args.select !== 'object') return;
                if ('encryptionMode' in args.select || 'tokenEpoch' in args.select) accountReads++;
            },
        });
        try {
            expect(await verifyCurrentExternalActionPrincipal(binding)).toMatchObject({ accountId: f.account.id });
            expect(accountReads).toBe(1);
        } finally {
            stop();
        }
        await db.account.update({ where: { id: f.account.id }, data: { encryptionMode: 'e2ee' } });
        expect(await verifyCurrentExternalActionPrincipal(binding)).toBeNull();
        await db.account.update({ where: { id: f.account.id }, data: { encryptionMode: 'plain', status: 'suspended' } });
        expect(await verifyCurrentExternalActionPrincipal(binding)).toBeNull();
        await db.account.update({ where: { id: f.account.id }, data: { status: 'active', tokenEpoch: { increment: 1 } } });
        expect(await verifyCurrentExternalActionPrincipal(binding)).toBeNull();
    });

    it.each(['session.stop', 'session.archive', 'session.unarchive'] as const)(
        'admits the requester\'s own Sessions for %s with or without a leading Session, and not another Account\'s', async actionId => {
            const f = await fixture(actionId);
            const mutation = (sessionId = f.grandchild.id) => actionId === 'session.stop'
                ? f.verify(sessionId, 'PATCH', SessionMetadataTuplePatchV1Schema.parse({ mode: 'owner', metadataLayoutVersion: 1,
                    expectedOwnerMetadata: { t: 'plain', v: { v: 1 } }, ownerMetadata: { t: 'plain', v: { v: 1 } },
                    sharedMetadata: { ciphertext: '{}', expectedVersion: 0 }, agentState: { ciphertext: null, expectedVersion: 0 } }))
                : f.verify(sessionId, 'POST', {}, actionId === 'session.archive' ? '/archive' : '/unarchive');
            expect(await f.verify(f.grandchild.id)).not.toBeNull();
            expect(await mutation()).not.toBeNull();
            expect(await f.verify(f.root.id)).not.toBeNull();
            expect(await f.verify(f.otherRoot.id)).not.toBeNull();
            expect(await mutation(f.otherRoot.id)).not.toBeNull();
            expect(await f.verify(f.grandchild.id, 'GET', undefined, '?unexpected=1')).toBeNull();

            // The manager tree organizes Sessions of one Account; it grants and withdraws no access.
            await db.sessionFollowEdge.deleteMany({ where: { sourceSessionId: f.child.id, relation: 'manager' } });
            await f.attach(f.child.id, f.otherRoot.id);
            expect(await mutation()).not.toBeNull();
            await db.sessionFollowEdge.deleteMany({ where: { sourceSessionId: f.child.id, relation: 'manager' } });
            expect(await mutation()).not.toBeNull();

            const foreignAccount = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
            const foreign = await f.createSession(foreignAccount.id);
            await f.attach(foreign.id, f.root.id);
            // Stop settles through this verifier, so it refuses here, even under a full share. Archive and
            // Unarchive are refused by their route: sessionArchiveActionAuthorization.sqlite.integration.spec.ts.
            await db.sessionGrant.create({ data: { principalKind: 'account', sessionId: foreign.id, createdByAccountId: foreignAccount.id,
                accountId: f.requesterAccountId, accessLevel: 'admin' } });
            if (actionId === 'session.stop') {
                expect(await f.verify(foreign.id)).toBeNull();
                expect(await mutation(foreign.id)).toBeNull();
            }
            await f.withdrawCallerSession();
            expect(await f.verify(f.grandchild.id)).toBeNull();
            expect(await mutation()).toBeNull();
        });

    it('keeps signed Session Open bound to the caller even while the child remains led', async () => {
        const f = await fixture('session.open');
        expect(await f.verify(f.child.id)).toBeNull();
        expect(await f.verify(f.root.id)).not.toBeNull();
        expect(await f.observe(f.root.id)).not.toBeNull();
    });

    it('admits lifecycle observation only under a named root, and lists nothing under one the requester cannot read', async () => {
        const f = await fixture('session.archive');
        // Keep cross-Account isolation observable even if a later subtree assertion fails.
        const foreignAccount = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const foreign = await f.createSession(foreignAccount.id);
        await f.attach(foreign.id, f.root.id);
        // The signature admits the read; the listing it reaches decides access for the admitted principal.
        const listed = async (underSessionId: string) => {
            const verified = await f.observe(underSessionId);
            if (!verified) throw new Error('Expected an admitted observation');
            const page = await listSessionsForAccount({ userId: verified.principal.accountId,
                authentication: createPresentUserSessionAccessAuthentication({ env: {} }),
                source: { kind: 'query', query: observationQuery(underSessionId) },
                rowRepresentabilityWhere: {}, timing: createV2SessionListServerTiming({}) });
            return page?.sessions.map(session => session.id).sort();
        };
        expect(await listed(foreign.id)).toEqual([]);
        expect(await listed(f.root.id)).toEqual([f.root.id, f.child.id, f.grandchild.id].sort());
        expect(await listed(f.otherRoot.id)).toEqual([f.otherRoot.id]);
        expect(await f.observe()).toBeNull();
        await db.sessionFollowEdge.deleteMany({ where: { sourceSessionId: f.child.id, relation: 'manager' } });
        expect(await listed(f.root.id)).toEqual([f.root.id]);
        await f.withdrawCallerSession();
        expect(await f.observe(f.child.id)).toBeNull();
    });

    it('keeps Second opinion source transcript reads from admitting other caller Session GETs', async () => {
        const f = await fixture('discussion.second_opinion.start');
        expect(await f.verifyRequest('GET', `/v1/sessions/${f.root.id}/messages`, undefined,
            f.root.id, 'discussion.second_opinion.start', 'session.transcript.get')).not.toBeNull();
        expect(await f.verifyRequest('GET', `/v2/sessions/${f.root.id}/messages/replies/pending`, undefined,
            f.root.id, 'discussion.second_opinion.start', 'session.transcript.get')).toBeNull();
    });

    it.each([true, false] as const)(
        'admits Review source transcript preparation without granting sibling Session reads (installed=%s)', async installed => {
        const f = await fixture('review.start', installed);
        expect(await f.verifyRequest('GET', '/v1/account/encryption/currentness')).not.toBeNull();
        expect(await f.verifyRequest('GET', `/v2/sessions/${f.root.id}`, undefined,
            f.root.id, 'review.start', 'session.transcript.get')).toMatchObject({
            principal: { accountId: f.account.id },
        });
        expect(await f.verifyRequest('GET', `/v1/sessions/${f.root.id}/messages`, undefined,
            f.root.id, 'review.start', 'session.transcript.get')).not.toBeNull();
        expect(await f.verifyRequest('GET', `/v2/sessions/${f.root.id}?accessProjectionVersion=1`, undefined,
            f.root.id, 'review.start', 'session.transcript.get')).not.toBeNull();
        expect(await f.verifyRequest('GET', `/v1/sessions/${f.otherRoot.id}/messages`, undefined,
            f.otherRoot.id, 'review.start', 'session.transcript.get')).not.toBeNull();
        // Wrong-purpose negatives: sibling metadata/pending route, mutation, or mismatched effectActionId.
        expect(await f.verifyRequest('GET', `/v2/sessions/${f.root.id}/messages/replies/pending`, undefined,
            f.root.id, 'review.start', 'session.transcript.get')).toBeNull();
        expect(await f.verifyRequest('POST', `/v1/sessions/${f.root.id}/messages`, { text: 'nope' },
            f.root.id, 'review.start', 'session.transcript.get')).toBeNull();
        expect(await f.verifyRequest('GET', `/v2/sessions/${f.root.id}`, undefined,
            f.root.id, 'session.transcript.get', 'session.transcript.get')).toBeNull();
        // Cross-person negative: another Account's installation key cannot sign under the requester's Review token.
        const foreignKeys = installationKeyPairFixture();
        expect(await verifyExternalActionDomainExecutionRequest({
            authorizationToken: f.authorization.token,
            effectActionId: 'review.start',
            encodedTarget: encodeExternalActionResolvedTargetV1(f.authorization.binding.target),
            method: 'GET',
            path: `/v2/sessions/${f.root.id}`,
            sessionRouteTarget: { kind: 'session', sessionId: f.root.id, actionId: 'session.transcript.get' },
            machineSignature: signExternalActionMachineRequestV1({
                authorizationToken: f.authorization.token,
                effectActionId: 'review.start',
                target: f.authorization.binding.target,
                installationId: f.machine.installationId!,
                requestId: f.authorization.binding.requestId,
                method: 'GET',
                path: `/v2/sessions/${f.root.id}`,
                privateKey: foreignKeys.secretKey,
            }),
        })).toBeNull();
    });

    it.each(['review.start', 'review.new_round', 'review.prepare_round'] as const)(
        'admits %s requester Review records without granting unrelated Artifact mutations', async actionId => {
        const f = await fixture(actionId, false, true);
        const id = crypto.randomUUID();
        const path = `/v1/artifacts/${id}`;
        const kind = encodeArtifactKindV1({ kind: 'other', kindHint: REVIEW_ARTIFACT_KIND_V1 });
        const reviewMetadata = { projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            state: 'running', currentRoundOrdinal: 1, startedAt: Date.now(), finishedAt: null };
        // Home verifies signed JSON grammar and non-content Review metadata;
        // the Artifact route owns access and the Account codec owns sealed bytes.
        const create = ArtifactJsonCreateHttpInputV1Schema.parse({ id, kind, reviewMetadata,
            header: 'sealed-header', body: 'sealed-body', dataEncryptionKey: 'sealed-key' });
        const update = ArtifactJsonUpdateHttpInputV1Schema.parse({ kind, reviewMetadata,
            header: 'sealed-header', body: 'sealed-body', expectedHeaderVersion: 0, expectedBodyVersion: 0 });
        expect.soft(await f.verifyRequest('GET', path)).not.toBeNull();
        expect.soft(await f.verifyRequest('POST', '/v1/artifacts', create)).not.toBeNull();
        // The stored kind decides: an update may not turn another document into a Review.
        const store = async (artifactId: string, storedKind: string) => await db.artifact.create({ data: { id: artifactId, accountId: f.account.id,
            kind: storedKind, header: Buffer.from('{}'), headerVersion: 0, body: Buffer.from('{}'), bodyVersion: 0,
            dataEncryptionKey: Buffer.from('key'), seq: 0 } });
        await store(id, kind);
        const otherId = crypto.randomUUID();
        await store(otherId, encodeArtifactKindV1({ kind: 'other', kindHint: 'prompt_doc.v2' }));
        expect.soft(await f.verifyRequest('POST', path, update)).not.toBeNull();
        expect.soft(await f.verifyRequest('POST', `/v1/artifacts/${otherId}`, update), 'other document as a Review').toBeNull();
        const envelopes = ArtifactRecipientKeyEnvelopeCommitInputV1Schema.parse({ artifactId: id,
            expectedDataEncryptionKey: Buffer.alloc(SESSION_DATA_KEY_ENVELOPE_BYTES_V1).toString('base64'),
            recipientKeyEnvelopes: [] });
        expect.soft(await f.verifyRequest('GET', `${path}/access/recipients`)).not.toBeNull();
        expect.soft(await f.verifyRequest('POST', `${path}/access/key-envelopes`, envelopes)).not.toBeNull();
        expect(await f.verifyRequest('GET', `${path}/access/recipients?extra=1`)).toBeNull();
        expect(await f.verifyRequest('POST', `${path}/access/key-envelopes`, { ...envelopes, artifactId: 'other' })).toBeNull();
        expect(await f.verifyRequest('PUT', path, { body: 'changed' })).toBeNull();
        expect(await f.verifyRequest('GET', `${path}/access/grants`)).toBeNull();
        expect(await f.verifyRequest('GET', `${path}?extra=1`)).toBeNull();
        expect(await f.verifyRequest('POST', '/v1/artifacts', { ...create, kind: 'prompt' })).toBeNull();
        const { reviewMetadata: _reviewMetadata, ...unrelatedUpdate } = update;
        expect(await f.verifyRequest('POST', path, unrelatedUpdate)).toBeNull();
        expect(await f.verifyRequest('POST', `${path}/revisions/0/restore`, update)).toBeNull();
        expect(await f.verifyRequest('POST', path, update, undefined,
            actionId === 'review.start' ? 'review.new_round' : 'review.start')).toBeNull();
    });

    it('refuses Review settlement as a signed root, because only an admitted Workflow step settles', async () => {
        const f = await fixture('review.settle_round', false, true);
        expect(await f.verifyRequest('GET', `/v1/artifacts/${crypto.randomUUID()}`)).toBeNull();
    });

    it.each([
        { rootAction: 'review.start', childAction: 'scm.diffSummary.capture', sessionTarget: false },
        { rootAction: 'review.prepare_round', childAction: 'scm.diffSummary.capture', sessionTarget: true },
        { rootAction: 'review.new_round', childAction: 'scm.diffSummary.capture', sessionTarget: false },
        { rootAction: 'review.start', childAction: 'scm.status.snapshot', sessionTarget: false },
        { rootAction: 'review.new_round', childAction: 'scm.status.snapshot', sessionTarget: false },
    ] as const)('admits $rootAction SCM preparation $childAction under its signed workspace', async ({ rootAction, childAction, sessionTarget }) => {
        const f = await fixture(rootAction, false, sessionTarget, '/repo');
        const target = f.authorization.binding.target;
        const prepared = await f.verifyRequest('GET', `/v1/machines/${f.machine.id}`, undefined, undefined, childAction);
        expect.soft(prepared).toMatchObject({ effectActionId: childAction, target,
            principal: { accountId: f.account.id } });
        expect(await f.verifyRequest('GET', `/v1/machines/${crypto.randomUUID()}`, undefined, undefined, childAction)).toBeNull();
        expect(await f.verifyRequest('DELETE', `/v1/machines/${f.machine.id}`, undefined, undefined, childAction)).toBeNull();
        expect(await f.verifyRequest('GET', '/v1/features/authenticated', undefined, undefined, childAction)).toBeNull();
        expect(await f.verifyRequest('GET', `/v1/machines/${f.machine.id}`, undefined, undefined, 'scm.remote.push')).toBeNull();

        const nativeMethod = getActionSpec(childAction).bindings?.rpcMethod;
        if (!nativeMethod) throw new Error('Expected addressed SCM preparation');
        const method = `${f.machine.id}:${nativeMethod}`;
        const requestId = crypto.randomUUID();
        const input = childAction === 'scm.diffSummary.capture'
            ? { cwd: '/repo', source: { kind: 'branch', base: 'main', head: 'HEAD' }, projection: { kind: 'index' } }
            : { cwd: '/repo', detail: 'facts', operationStateVersion: 1, outcomeVersion: 1 };
        const params = createTargetedActionRpcRequestV1(input, target);
        const signature = signExternalActionMachineRpcRequestV1({ authorizationToken: f.authorization.token,
            effectActionId: childAction, target, installationId: f.machine.installationId!, method, requestId, params,
            privateKey: f.keys.secretKey });
        const execution = { v: 1 as const, authorization: f.authorization, effectActionId: childAction, target,
            installationId: f.machine.installationId!, machineSignature: signature };
        expect.soft(await verifyExternalActionMachineRpcExecution(execution, { method, requestId, params }))
            .toMatchObject({ effectActionId: childAction, target, principal: { accountId: f.account.id } });
        // The admitted target owns workspace identity; the signature owns the child bytes.
        if (target.kind === 'machine' && target.project) {
            const changedTarget = { ...target, project: { ...target.project, directory: '/other-repo' } };
            const changedParams = createTargetedActionRpcRequestV1({ ...input, cwd: '/other-repo' }, changedTarget);
            const changedSignature = signExternalActionMachineRpcRequestV1({ authorizationToken: f.authorization.token,
                effectActionId: childAction, target: changedTarget, installationId: f.machine.installationId!, method,
                requestId, params: changedParams, privateKey: f.keys.secretKey });
            expect(await verifyExternalActionMachineRpcExecution({ ...execution, target: changedTarget, machineSignature: changedSignature },
                { method, requestId, params: changedParams })).toBeNull();
        }
        expect(await verifyExternalActionMachineRpcExecution(execution, { method, requestId,
            params: createTargetedActionRpcRequestV1({ ...input, cwd: '/other-repo', source: { kind: 'branch', base: 'private', head: 'HEAD' } }, target) })).toBeNull();
        const wrongMethod = `${f.machine.id}:${getActionSpec('scm.remote.push').bindings?.rpcMethod}`;
        const wrongMethodSignature = signExternalActionMachineRpcRequestV1({ authorizationToken: f.authorization.token,
            effectActionId: childAction, target, installationId: f.machine.installationId!, method: wrongMethod,
            requestId, params, privateKey: f.keys.secretKey });
        expect(await verifyExternalActionMachineRpcExecution({ ...execution, machineSignature: wrongMethodSignature },
            { method: wrongMethod, requestId, params })).toBeNull();
        for (const unrelatedRoot of ['review.settle_round', 'execution.run.action']) {
            const unrelated = await fixture(unrelatedRoot, false, false, '/repo');
            expect(await unrelated.verifyRequest('GET', `/v1/machines/${unrelated.machine.id}`, undefined, undefined, childAction)).toBeNull();
        }
    });

    it.each(['owner', 'guest'] as const)('admits the %s\'s own Agent commit at the Machine and not a push under it', async requester => {
        const f = await fixture('scm.commit.create', true, false, '/repo', requester === 'guest');
        const target = f.authorization.binding.target;
        const requestId = crypto.randomUUID();
        const params = createTargetedActionRpcRequestV1({ cwd: '/repo', message: 'Fix', scope: { kind: 'all-pending' } }, target);
        const verify = (rpcMethod: string) => {
            const method = `${f.machine.id}:${rpcMethod}`;
            return verifyExternalActionMachineRpcExecution({ v: 1, authorization: f.authorization, effectActionId: 'scm.commit.create',
                target, installationId: f.machine.installationId!,
                machineSignature: signExternalActionMachineRpcRequestV1({ authorizationToken: f.authorization.token,
                    effectActionId: 'scm.commit.create', target, installationId: f.machine.installationId!, method, requestId, params,
                    privateKey: f.keys.secretKey }) }, { method, requestId, params, resolveCurrentSessionMachine: f.resolveCurrentSessionMachine });
        };
        expect(await verify(RPC_METHODS.SCM_COMMIT_CREATE)).toMatchObject({ effectActionId: 'scm.commit.create',
            principal: { accountId: f.requesterAccountId } });
        expect(await verify(RPC_METHODS.SCM_REMOTE_PUSH)).toBeNull();
    });

    it.each([
        { rootAction: 'review.start', childAction: 'workflow.run.start', sessionTarget: true },
        { rootAction: 'review.new_round', childAction: 'workflow.run.get', sessionTarget: false },
        { rootAction: 'review.new_round', childAction: 'workflow.run.start', sessionTarget: false },
    ] as const)('admits $rootAction child $childAction through the real Workflow storage adapter', async ({ rootAction, childAction, sessionTarget }) => {
        const f = await fixture(rootAction, false, sessionTarget);
        // Replace HTTP and the local installation lookup; retain storage, signing and server admission.
        const post = vi.spyOn(axios, 'post').mockResolvedValue({ data: null });
        const installation = vi.spyOn(currentMachineInstallation, 'readCurrentMachineInstallation').mockResolvedValue(null);
        try {
            const storage = createCliWorkflowRunStorage({ token: 'unused-daemon-token', serverHttpBaseUrl: 'https://home.test' },
                async () => null, (context, effectActionId, request) => {
                    const resolved = resolveExternalActionServerRequestHeaders({ context, effectActionId, ...request,
                        daemonToken: 'unused-daemon-token', serverIdentityId: f.authorization.binding.serverIdentityId,
                        installationId: f.machine.installationId!, privateKey: f.keys.secretKey });
                    if (!resolved.ok) throw new Error(resolved.reason);
                    return resolved.headers;
                }, value => typeof value === 'string' && value.trim() ? value.trim() : null);
            const execute = async (targetId: string) => {
                const target = sessionTarget ? { kind: 'session' as const, sessionId: targetId }
                    : { kind: 'machine' as const, machineId: targetId };
                // workflowFamily passes the actual child Action and unchanged context to this factory.
                await storage.createWorkflowRunStorage({ actionId: childAction, context: {
                    surface: 'ui', authority: 'present_user', externalActionExecutionAuthorization: f.authorization,
                    externalActionTarget: target,
                } }).execute({ operation: 'get', runId: crypto.randomUUID() }, { publisherMachineId: f.machine.id });
                const call = post.mock.calls.at(-1)!;
                const header = (name: string) => {
                    const value: unknown = call[2]?.headers?.[name];
                    if (typeof value !== 'string') throw new Error(`Missing signed header ${name}`);
                    return value;
                };
                expect(header(EXTERNAL_ACTION_EFFECT_ACTION_HEADER)).toBe(childAction);
                expect(header(EXTERNAL_ACTION_RESOLVED_TARGET_HEADER)).toBe(encodeExternalActionResolvedTargetV1(target));
                const refusals: string[] = [];
                const verified = await verifyExternalActionDomainExecutionRequest({
                    authorizationToken: header(EXTERNAL_ACTION_EXECUTION_AUTHORIZATION_HEADER),
                    effectActionId: header(EXTERNAL_ACTION_EFFECT_ACTION_HEADER),
                    encodedTarget: header(EXTERNAL_ACTION_RESOLVED_TARGET_HEADER),
                    machineSignature: header(EXTERNAL_ACTION_MACHINE_SIGNATURE_HEADER),
                    method: 'POST', path: new URL(call[0]).pathname, body: call[1],
                    resolveCurrentSessionMachine: async () => f.machine.id,
                    onRefusal: phase => refusals.push(phase),
                });
                expect(refusals).toEqual(targetId === (sessionTarget ? f.root.id : f.machine.id) ? [] : ['resolved_target']);
                return verified;
            };
            expect.soft(await execute(sessionTarget ? f.root.id : f.machine.id)).not.toBeNull();
            expect(await execute(f.otherRoot.id)).toBeNull();
            expect(await f.verifyRequest('POST', '/v3/automations/runs/workflow-storage',
                { operation: 'cancel', runId: crypto.randomUUID(), publisherMachineId: f.machine.id, expectedRevision: 1 },
                undefined, 'workflow.run.cancel')).toBeNull();
        } finally { post.mockRestore(); installation.mockRestore(); }
    });

    it('retains the Archive root while admitting only its Stop preparation effect', async () => {
        const f = await fixture('session.archive');
        const effect = 'session.stop';
        expect(await f.verify(f.grandchild.id, 'GET', undefined, '', effect)).toMatchObject({
            binding: { actionId: 'session.archive' }, effectActionId: effect,
        });
        const patch = SessionMetadataTuplePatchV1Schema.parse({ mode: 'owner', metadataLayoutVersion: 1,
            expectedOwnerMetadata: { t: 'plain', v: { v: 1 } }, ownerMetadata: { t: 'plain', v: { v: 1 } },
            sharedMetadata: { ciphertext: '{}', expectedVersion: 0 }, agentState: { ciphertext: null, expectedVersion: 0 } });
        expect(await f.verify(f.grandchild.id, 'PATCH', patch, '', effect)).not.toBeNull();
        expect(await f.verifyRequest('GET', '/v1/account/encryption/currentness', undefined, undefined, effect)).not.toBeNull();
        expect(await f.verifyRequest('GET', `/v1/machines/${f.machine.id}`, undefined, undefined, effect)).not.toBeNull();
        expect(await f.verify(f.otherRoot.id, 'GET', undefined, '', effect)).not.toBeNull();
        expect(await f.verify(f.grandchild.id, 'POST', {}, '/unarchive', 'session.unarchive')).toBeNull();
        const foreignAccount = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const foreign = await f.createSession(foreignAccount.id);
        await f.attach(foreign.id, f.root.id);
        expect(await f.verify(foreign.id, 'GET', undefined, '', effect)).toBeNull();
        expect(await f.verify(foreign.id, 'PATCH', patch, '', effect)).toBeNull();
    });

    it.each(['session.stop', 'session.open'] as const)('preserves owned %s preparation for a present user without an installed origin', async actionId => {
        const f = await fixture(actionId, false);
        expect(await f.verify(f.otherRoot.id)).not.toBeNull();
        const foreignAccount = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const foreign = await f.createSession(foreignAccount.id);
        expect(await f.verify(foreign.id)).toBeNull();
    });

    it('preserves the signed present-user Archive Stop phase without an installed Session origin', async () => {
        const f = await fixture('session.archive', false);
        expect(await f.verifyStopRpc()).toMatchObject({ binding: { actionId: 'session.archive' }, effectActionId: 'session.stop' });
        expect(await f.verifyStopRpc('session.archive')).toBeNull();
        // The original Archive owner keeps its HTTP purpose; only the native
        // Stop packet changes its effect identity, never its signed root.
        expect(await f.verifyRequest('GET', '/v1/account/encryption/currentness')).not.toBeNull();
    });
});
