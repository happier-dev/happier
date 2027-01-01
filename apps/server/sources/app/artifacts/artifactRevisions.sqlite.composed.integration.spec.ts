import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as privacyKit from "privacy-kit";
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION, FeaturesResponseSchema, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent, sealEncryptedDataKeyEnvelopeV1, sealSessionDataKeyBundleV0 } from "@happier-dev/protocol";
import { buildPlainArtifactRevisionFrameV1, encodeArtifactRevisionDetailsFrameV1, openPlainArtifactRevisionDetailsV1,
    sealArtifactPrivateRevisionMetadata } from '@happier-dev/protocol/artifacts/artifactRevisionDetailsV1';
import type { ArtifactRevisionProvenanceV1 } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import tweetnacl from "tweetnacl";
import { createHash } from "node:crypto";
import { request as requestHttp } from 'node:http';
import { Readable } from 'node:stream';
import { readFiniteTransferConfig } from '@happier-dev/transfers/node';
import { readPrivateFile } from "@/storage/blob/files";
import * as privateFiles from '@/storage/blob/files';
import * as logging from '@/utils/logging/log';
import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import { createLightSqliteHarness, type LightSqliteHarness } from "@/testkit/lightSqliteHarness";
import { createEnrolledE2eeFixtureAccount, createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { createRotatedE2eeAccount } from "@/testkit/rotatedAccount";
import { sealEnrolledRecipientKey } from "@/app/deployments/deploymentAccountRecipient.testkit";
import { getOrCreateServerIdentityId } from "@/app/serverIdentity/serverIdentity";
import { registerAccountEncryptionRoutes } from "@/app/api/routes/account/registerAccountEncryptionRoutes";
import { createAuthenticatedTestApp, withAuthenticatedTestApp } from "@/app/api/testkit/sqliteFastify";
import { artifactsRoutes } from "@/app/api/routes/artifacts/artifactsRoutes";
import { kvRoutes } from "@/app/api/routes/kv/kvRoutes";
import { readArtifactRecipientCensusInTx } from "./artifactAccessService";
import { createArtifact, updateArtifact, updateArtifactTx } from './artifactWriteService';
import { listArtifactRevisionHeaders } from './artifactRevisionService';
import { eventRouter } from '@/app/events/connectionEventRouter';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { openArtifactStoredContentBytes, preparePlainArtifactTeamTransfersInTx, storePlainArtifactDbBytes } from './artifactStoredContent';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1 } from '@happier-dev/protocol/artifacts/deploymentArtifactKindsV1';
import { deleteAccountForErasure } from "@/app/plugins/data/accountDataErase";
import { TargetActionApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { createActionExecutor, type ActionExecutorContext } from '@happier-dev/protocol/actions/actionExecutor';
import { ActionsSettingsV1Schema } from '@happier-dev/protocol/actions/actionSettings';
import { ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1 } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { createCliArtifactActions } from '../../../../cli/src/session/actions/artifactActions';
import { createCliApprovalsArtifactStore } from '../../../../cli/src/session/actions/approvals/artifactStore';
import { createUnavailableActionTransportDeps } from '../../../../cli/src/testkit/actionTransportDeps';
import { createAccountArtifactStore } from '../../../../cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../cli/src/api/client/serverHttpBaseUrl';
import { createTargetActionApprovalLifecycle } from '../../../../cli/src/session/actions/approvals/targetActionLifecycle';

describe("Artifact revisions and storage budgets (real SQLite)", () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: "happier-artifact-history-", initEncrypt: true, initFiles: true,
            env: { HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST: "server_sealed" } });
    }, 180_000);
    beforeEach(() => {
        harness.resetEnv();
        delete process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES;
        delete process.env.HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES;
        delete process.env.HAPPIER_ARTIFACT_REVISION_RETENTION_COUNT;
    });
    afterAll(async () => { if (harness) await harness.close(); });

    const headers = (accountId: string) => ({ "x-test-user-id": accountId,
        "x-happier-account-stored-content-protocol": String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION) });
    const body = (value: string) => encodePlainArtifactStoredContent({ body: value });
    const plainDetails = (artifactId: string, bodyVersion: number, provenance: ArtifactRevisionProvenanceV1) =>
        encodeArtifactRevisionDetailsFrameV1('plain', buildPlainArtifactRevisionFrameV1({ artifactId, bodyVersion, provenance, writeManagers: true }));


    it.each(['plain', 'e2ee'] as const)('keeps a private returned Artifact outside %s Session grants', async mode => {
        const createAccount = () => mode === 'e2ee' ? createEnrolledE2eeFixtureAccount() : db.account.create({ data: { encryptionMode: mode } });
        const owner = await createAccount();
        const guest = await createAccount();
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: mode } });
        const artifactId = crypto.randomUUID();
        const url = `/v1/artifacts/${artifactId}`;
        const returned = { v: 1, at: 1, by: { kind: 'session', id: session.id }, forSessionId: session.id, bodyVersion: 1 } as const;
        const { resolveEffectiveSessionAccess } = await import('@/app/session/access/sessionAccess');
        const { createPresentUserSessionAccessAuthentication } = await import('@/app/session/access/sessionAccessAuthentication.testkit');
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            if (mode === 'plain') {
                expect((await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(owner.id), payload: {
                    id: artifactId, header: encodePlainArtifactStoredContent({ title: 'Private return' }), provenance: plainDetails(artifactId, 1, { returned }),
                    body: body('Private picture'), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                } })).statusCode).toBe(200);
                expect((await app.inject({ method: 'POST', url, headers: headers(owner.id), payload: {
                    body: body('New edition'), expectedBodyVersion: 1, provenance: plainDetails(artifactId, 2, { returned }),
                } })).statusCode).toBe(200);
            } else {
                const key = tweetnacl.randomBytes(32);
                const ownerEnvelope = await sealEnrolledRecipientKey(owner.id, key, 'artifact');
                const seal = async (value: object) => privacyKit.encodeBase64(await sealSessionDataKeyBundleV0(value, key));
                const header = await seal({ title: 'Private return' });
                const details = (bodyVersion: number) => sealArtifactPrivateRevisionMetadata({
                    mode, artifactId, bodyVersion, provenance: { returned }, writeManagers: false, sealReaders: seal,
                });
                expect((await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(owner.id), payload: {
                    id: artifactId, header, body: await seal({ body: 'Private picture' }), provenance: await details(1),
                    dataEncryptionKey: ownerEnvelope.encryptedDataKey,
                    expectedOwnerContentPublicKeyFingerprint: ownerEnvelope.recipientContentPublicKeyFingerprint,
                } })).statusCode).toBe(200);
                expect((await app.inject({ method: 'POST', url, headers: headers(owner.id), payload: {
                    body: await seal({ body: 'New edition' }), expectedHeaderVersion: 1, expectedBodyVersion: 1, provenance: await details(2),
                } })).statusCode).toBe(200);
            }
            const exact = (accountId: string) => app.inject({ url, headers: headers(accountId) });
            const revision = (accountId: string) => app.inject({ url: `${url}/revisions/1`, headers: headers(accountId) });
            const batch = (accountId: string, projection?: 'headers') => app.inject({
                method: 'POST', url: '/v1/artifacts/read', headers: headers(accountId),
                payload: { artifactIds: [artifactId], ...(projection ? { projection } : {}) },
            });
            const list = (accountId: string) => app.inject({ url: '/v1/artifacts', headers: headers(accountId) });
            expect((await exact(owner.id)).json()).toMatchObject({ id: artifactId, bodyVersion: 2, provenance: expect.any(String) });
            expect((await revision(owner.id)).json()).toMatchObject({ bodyVersion: 1, provenance: expect.any(String) });
            expect((await batch(owner.id)).json()).toMatchObject({ items: [{ artifactId, ok: true }] });
            expect((await list(owner.id)).json()).toMatchObject([{ id: artifactId }]);
            for (const accessLevel of ['view', 'edit', 'admin'] as const) {
                await db.sessionGrant.upsert({
                    where: { sessionId_accountId: { sessionId: session.id, accountId: guest.id } },
                    create: { sessionId: session.id, accountId: guest.id, principalKind: 'account', createdByAccountId: owner.id, accessLevel },
                    update: { accessLevel },
                });
                expect(await inTx(tx => resolveEffectiveSessionAccess(tx, { sessionId: session.id, accountId: guest.id,
                    authentication: createPresentUserSessionAccessAuthentication() }))).toMatchObject({ level: accessLevel });
                const inventory = await list(guest.id);
                expect(inventory.statusCode).toBe(200);
                expect(inventory.json()).toEqual([]);
                for (const response of [await exact(guest.id), await revision(guest.id)]) {
                    expect(response.statusCode).toBe(404);
                    expect(response.json()).toEqual({ error: 'Artifact not found' });
                }
                for (const projection of [undefined, 'headers'] as const) {
                    const response = await batch(guest.id, projection);
                    expect(response.statusCode).toBe(200);
                    expect(response.json()).toEqual({ ...(projection ? { projection } : {}), items: [
                        { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false },
                    ] });
                }
            }
        });
    });

    it('opens the returned revision after deleting the worker and lead Sessions and their attached Run history', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const [worker, lead] = await Promise.all(['worker', 'lead'].map(tag => db.session.create({
            data: { accountId: owner.id, tag: crypto.randomUUID() + tag, metadata: '{}', encryptionMode: 'plain' },
        })));
        const runId = crypto.randomUUID();
        const message = await db.sessionMessage.create({ data: {
            sessionId: worker.id, sidechainId: `${runId}-sidechain`, seq: 1, messageRole: 'agent', content: { t: 'plain', v: { role: 'agent', text: 'Run history' } },
        } });
        const { deleteOwnedSession } = await import('@/app/session/delete/deleteOwnedSession');
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const urls = [];
            for (const by of [{ kind: 'session', id: worker.id }, { kind: 'execution_run', id: runId, sessionId: worker.id }] as const) {
                const artifactId = crypto.randomUUID();
                const url = `/v1/artifacts/${artifactId}`;
                const header = encodePlainArtifactStoredContent({ title: 'Return' });
                const returned = { v: 1, at: 1, by, forSessionId: lead.id, bodyVersion: 1 } as const;
                expect((await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(owner.id), payload: {
                    id: artifactId, header, body: body('Returned edition'), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    provenance: plainDetails(artifactId, 1, { returned }),
                } })).statusCode).toBe(200);
                expect((await app.inject({ method: 'POST', url, headers: headers(owner.id), payload: {
                    body: body('Later edition'), expectedBodyVersion: 1, provenance: plainDetails(artifactId, 2, { returned }),
                } })).statusCode).toBe(200);
                urls.push({ url, header, artifactId, returned });
            }
            expect(await db.sessionMessage.findUnique({ where: { id: message.id } })).not.toBeNull();
            for (const session of [worker, lead]) {
                expect(await deleteOwnedSession({ sessionId: session.id, ownerAccountId: owner.id, reason: 'user_request' })).toEqual({ ok: true });
                expect(await db.sessionMessage.findUnique({ where: { id: message.id } })).toBeNull();
                for (const { url, artifactId, header, returned } of urls) {
                    const head = (await app.inject({ url, headers: headers(owner.id) })).json();
                    expect(head).toMatchObject({ header, bodyVersion: 2, body: body('Later edition') });
                    const retained = (await app.inject({ url: `${url}/revisions/1`, headers: headers(owner.id) })).json();
                    expect(retained).toMatchObject({ bodyVersion: 1, body: body('Returned edition') });
                    for (const { bodyVersion, provenance } of [head, retained]) {
                        expect(openPlainArtifactRevisionDetailsV1({ artifactId, bodyVersion, provenance })).toEqual({ returned });
                    }
                }
            }
        });
    });

    it.each(['person', 'session', 'approved session', 'workflowRun'] as const)('records the %s initiating actor through the CLI Action and Home', async (kind) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: owner.id, tag: crypto.randomUUID(), metadata: '{}', encryptionMode: 'plain' } });
        const artifactId = crypto.randomUUID();
        const serverIdentityId = await getOrCreateServerIdentityId();
        const runId = crypto.randomUUID();
        const app = createAuthenticatedTestApp();
        app.addHook('onRequest', async request => { Object.assign(request.headers, headers(owner.id)); });
        artifactsRoutes(app);
        const input = { artifactId, bodyVersion: 1 };
        const acceptAction = ARTIFACT_REVISIONS_ACCEPT_ACTION_ID_V1;
        const person: ActionExecutorContext = {
            surface: 'cli', authority: 'present_user', actionCaller: { kind: 'host' },
            serverId: serverIdentityId, serverIdentityId, runtimeAccountId: owner.id,
            actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, approvalWaivedSurfaces: { [acceptAction]: ['cli'] } }),
        };
        const automation = {
            ...person, surface: 'agent' as const, authority: 'account_automation' as const, defaultSessionId: session.id,
            actionsSettings: ActionsSettingsV1Schema.parse(kind === 'approved session'
                ? { v: 1, actions: { [acceptAction]: { approvalRequiredSurfaces: ['agent'] } } }
                : { v: 1, approvalWaivedSurfaces: { [acceptAction]: ['agent'] } }),
        };
        const caller: ActionExecutorContext = kind === 'person' ? person : kind === 'workflowRun'
            ? { ...automation, actionCaller: { kind: 'workflowRun', runId, stepSavedByOwner: true, startApprovedByOwner: true, authorization: {
                principal: { kind: 'host' }, admittedPermissionCeiling: 'default',
            } } }
            : { ...automation, actionCaller: { kind: 'session', sessionId: session.id, starterDepth: 0, turnDepth: 0 } };
        const actor = kind === 'person' ? { kind: 'person' } : kind === 'workflowRun'
            ? { kind: 'workflowRun', runId } : { kind: 'session', sessionId: session.id };
        try {
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(owner.id), payload: {
                id: artifactId, header: encodePlainArtifactStoredContent({ title: 'Returned edition' }),
                body: body('Corrected edition'), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            } });
            expect(created.statusCode, created.body).toBe(200);
            const origin = await app.listen({ host: '127.0.0.1', port: 0 });
            await runWithServerHttpBaseUrl(origin, async () => {
                const token = `fixture.${Buffer.from(JSON.stringify({ sub: owner.id })).toString('base64url')}.signature`;
                const credentials = { token, encryption: null };
                const getAccountEncryptionMode = async () => 'plain' as const;
                const store = createAccountArtifactStore({ credentials, serverIdentityId, getAccountEncryptionMode });
                const approvals = createCliApprovalsArtifactStore({ credentials, serverId: serverIdentityId,
                    serverHttpBaseUrl: origin, getAccountEncryptionMode });
                const executor = createActionExecutor({ ...createUnavailableActionTransportDeps(), ...approvals,
                    artifactAction: createCliArtifactActions({ store, beforeDelete: async () => {}, resolvePublishCaller: async () => null }),
                    isApprovalExecutionOriginCurrent: async () => true,
                });
                const claimed = await executor.execute(acceptAction, { ...input, actor: { kind: 'session', sessionId: session.id } }, {
                    ...caller, actionRequestId: crypto.randomUUID(),
                });
                expect(claimed).toMatchObject({ ok: false, errorCode: 'invalid_parameters' });
                expect(await db.artifactRevisionAcceptance.count({ where: { artifactId } })).toBe(0);
                const accepted = await executor.execute(acceptAction, input, {
                    ...caller, actionRequestId: crypto.randomUUID(),
                });
                let result = accepted;
                if (kind === 'approved session') {
                    expect(accepted, JSON.stringify(accepted)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
                    if (!accepted.ok || !accepted.result || typeof accepted.result !== 'object'
                        || !('artifactId' in accepted.result) || typeof accepted.result.artifactId !== 'string') {
                        throw new Error('Expected the initiating Session to create a deferred approval');
                    }
                    expect(await db.artifactRevisionAcceptance.count({ where: { artifactId } })).toBe(0);
                    result = await executor.execute('approval.request.decide', { artifactId: accepted.result.artifactId, decision: 'approve' },
                        { ...person, actionRequestId: crypto.randomUUID() });
                    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
                } else {
                    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { acceptedAt: expect.any(Number) } });
                }
                const row = await db.artifactRevisionAcceptance.findFirstOrThrow({ where: { artifactId } });
                expect(row).toMatchObject({ acceptedBy: owner.id, actorKind: actor.kind,
                    actorId: kind === 'person' ? null : kind === 'workflowRun' ? runId : session.id });
                const receipt = { acceptedBy: { bodyVersion: 1, displayName: null }, acceptedAt: row.acceptedAt.getTime(), actor };
                expect(result).toMatchObject({ result: kind === 'approved session' ? { execution: { result: receipt } } : receipt });
                const read = await app.inject({ url: `/v1/artifacts/${artifactId}/revisions/1`,
                    headers: { ...headers(owner.id), accept: 'application/vnd.happier.artifact-revision-acceptance.v1+json' } });
                expect(read.statusCode, read.body).toBe(200);
                expect(read.json().acceptance).toEqual(receipt);
            });
        } finally {
            await app.close();
        }
    });

    it("accepts one exact version and changes only its negotiated ETag", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const artifactId = crypto.randomUUID();
        const bytes = (value: string) => privacyKit.decodeBase64(body(value));
        await db.artifact.create({ data: {
            id: artifactId, accountId: owner.id, bodyVersion: 3,
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
            header: bytes("returned"), body: bytes("corrected"),
            revisions: { create: { bodyVersion: 2, body: bytes("reviewed") } },
        } });
        const app = createAuthenticatedTestApp();
        artifactsRoutes(app);
        try {
            const url = `/v1/artifacts/${artifactId}/revisions`;
            const accept = (version: number) => app.inject({ method: "POST", url: `${url}/${version}/accept`, headers: headers(owner.id) });
            const read = (version: number, ifNoneMatch?: string) => app.inject({
                method: "GET", url: `${url}/${version}`, headers: { ...headers(owner.id),
                    accept: "application/vnd.happier.artifact-revision-acceptance.v1+json",
                    ...(ifNoneMatch ? { "if-none-match": ifNoneMatch } : {}) },
            });
            const before = await read(3);
            expect(before.json().acceptance).toBeNull();
            const accepted = await accept(3);
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(accepted.json()).toEqual({
                acceptedBy: { bodyVersion: 3, displayName: null }, acceptedAt: expect.any(Number), actor: { kind: 'person' },
            });
            expect((await accept(3)).json()).toEqual(accepted.json());
            const after = await read(3, String(before.headers.etag));
            expect(after.statusCode).toBe(200);
            expect(after.json().acceptance).toEqual(accepted.json());
            expect((await read(3, String(after.headers.etag))).statusCode).toBe(304);
            expect((await read(2)).json().acceptance).toBeNull();
            expect((await accept(4)).statusCode).toBe(404);
        } finally {
            await app.close();
        }
    });

    it('keeps acceptance with its version when a managers part carries forward', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = crypto.randomUUID();
        const source = { machineId: 'machine-1', path: 'notes.md', rootPath: '/workspace', sha: 'a'.repeat(64) };
        const provenance = (bodyVersion: number, facts: ArtifactRevisionProvenanceV1, writeManagers = false) =>
            encodeArtifactRevisionDetailsFrameV1('plain', buildPlainArtifactRevisionFrameV1({ artifactId, bodyVersion, provenance: facts, writeManagers }));
        const app = createAuthenticatedTestApp();
        artifactsRoutes(app);
        try {
            const url = `/v1/artifacts/${artifactId}`;
            const create = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(owner.id), payload: {
                id: artifactId, header: encodePlainArtifactStoredContent({ title: 'Carried managers' }), body: body('first'),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                provenance: provenance(1, { savedBy: { kind: 'person', accountId: owner.id }, source }, true),
            } });
            expect(create.statusCode, create.body).toBe(200);
            const accepted = await app.inject({ method: 'POST', url: `${url}/revisions/1/accept`, headers: headers(owner.id) });
            expect(accepted.statusCode, accepted.body).toBe(200);
            const updated = await app.inject({ method: 'POST', url, headers: headers(owner.id), payload: {
                body: body('second'), expectedBodyVersion: 1,
                provenance: provenance(2, { savedBy: { kind: 'person', accountId: owner.id } }),
            } });
            expect(updated.statusCode, updated.body).toBe(200);
            const head = await app.inject({ url, headers: headers(owner.id) });
            expect(head.statusCode, head.body).toBe(200);
            expect(openPlainArtifactRevisionDetailsV1({ artifactId, bodyVersion: 2, provenance: head.json().provenance }))
                .toEqual({ savedBy: { kind: 'person', accountId: owner.id } });
            const read = (bodyVersion: number) => app.inject({ url: `${url}/revisions/${bodyVersion}`, headers: {
                ...headers(owner.id), accept: 'application/vnd.happier.artifact-revision-acceptance.v1+json',
            } });
            expect((await read(1)).json().acceptance).toEqual(accepted.json());
            expect((await read(2)).json().acceptance).toBeNull();
        } finally {
            await app.close();
        }
    });

    it.each(['plain', 'e2ee'] as const)('keeps durable approval history but settles live-only input out of the %s head and revisions (DBW R17)', async mode => {
        const custody = mode === 'e2ee' ? await createRotatedE2eeAccount() : null;
        const owner = custody ? { id: custody.accountId } : await db.account.create({ data: { encryptionMode: mode } });
        const serverIdentityId = await getOrCreateServerIdentityId();
        const token = `fixture.${Buffer.from(JSON.stringify({ sub: owner.id })).toString('base64url')}.signature`;
        const app = createAuthenticatedTestApp();
        app.addHook('onRequest', async request => { request.headers['x-test-user-id'] = owner.id; });
        artifactsRoutes(app);
        registerAccountEncryptionRoutes(app);
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        try {
            await runWithServerHttpBaseUrl(origin, async () => {
                const accountArtifactStore = createAccountArtifactStore({ credentials: { token, encryption: custody
                    ? { type: 'dataKey', publicKey: custody.retiredContent.publicKey, machineKey: custody.retiredContent.secretKey,
                        contentRoot: custody.rotatedRoot } : null }, serverIdentityId, getAccountEncryptionMode: async () => mode,
                    resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                        features: { artifacts: { queryHints: { enabled: true } } }, capabilities: {},
                    }) }) });
                const lifecycle = createTargetActionApprovalLifecycle({ accountArtifactStore, getAccountId: () => owner.id,
                    newId: () => crypto.randomUUID(), prepareRequesterRecipient: async () => {} });
                // G1: prove ordinary replayable approvals retain history before the live-only refusal assertion.
                for (const custody of ['durable', 'live_only'] as const) {
                    const request = TargetActionApprovalRequestV1Schema.parse({ v: 1, kind: 'plugin_target_action', status: 'open',
                        createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'cli' }, requestedSurface: 'cli',
                        qualifiedActionId: 'acme.database/actions/statement', input: { sql: 'DELETE FROM private_records', parameters: [] },
                        secretInputPaths: ['parameters.[]'], ...(custody === 'live_only' ? { approvalInputCustody: custody } : {}),
                        sourceCustody: { kind: 'development', registeredRootId: 'database-test' },
                        policyFingerprint: 'b'.repeat(64), subjectFingerprint: 'a'.repeat(64), summary: 'Run statement' });
                    const { artifactId } = await lifecycle.targetActionApprovalsCreate({ request });
                    expect(await lifecycle.targetActionApprovalsGet({ artifactId })).toEqual(request);
                    const approved = TargetActionApprovalRequestV1Schema.parse({ ...request, status: 'approved', updatedAtMs: 2,
                        decision: { kind: 'approve', decidedAtMs: 2 } });
                    const executing = TargetActionApprovalRequestV1Schema.parse({ ...approved, status: 'executing', updatedAtMs: 3 });
                    const terminal = TargetActionApprovalRequestV1Schema.parse({ ...executing, status: 'executed', updatedAtMs: 4,
                        execution: { executedAtMs: 4, ok: true } });
                    for (const next of [approved, executing]) {
                        expect(await lifecycle.targetActionApprovalsUpdate({ artifactId, request: next })).toEqual({ ok: true });
                    }
                    if (custody === 'durable') {
                        // A pending approval keeps its history until it settles.
                        expect((await accountArtifactStore.revisions.list({ artifactId })).revisions
                            .map(revision => JSON.parse(String(revision.body)).status)).toEqual(['approved', 'open']);
                    }
                    expect(await lifecycle.targetActionApprovalsUpdate({ artifactId, request: terminal })).toEqual({ ok: true });
                    const head = await lifecycle.targetActionApprovalsGet({ artifactId });
                    const revisions = await accountArtifactStore.revisions.list({ artifactId });
                    if (custody === 'durable') {
                        // Owner 2026-11-23: a settled approval keeps no earlier version.
                        expect(head).toEqual(terminal);
                        expect(revisions.revisions).toEqual([]);
                        expect(await db.artifactRevision.count({ where: { artifactId } })).toBe(0);
                    } else {
                        expect.soft(head).toMatchObject({ status: 'executed', input: null });
                        expect.soft(revisions.revisions).toEqual([]);
                        expect(await db.artifactRevision.count({ where: { artifactId } })).toBe(0);
                        expect(await lifecycle.targetActionApprovalsUpdate({ artifactId, request: terminal })).toEqual({ ok: true });
                        expect(await db.artifactRevision.count({ where: { artifactId } })).toBe(0);
                    }
                }
            });
        } finally { await app.close(); }
    });

    it('rebinds sealed head and revision bytes to the Team without changing Artifact history', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Deployment custodians' } });
        const artifactId = crypto.randomUUID();
        const kind = DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1;
        const dataEncryptionKey = privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER);
        const plain = (value: object) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        const header = plain({ title: 'Environment' });
        const head = plain({ body: 'head', future: { v: 2 } });
        const history = plain({ body: 'history' });
        const randomProject = crypto.randomUUID();
        const randomSource = `project-${crypto.randomUUID()}`;
        const facts = { savedBy: { kind: 'agent', accountId: account.id, sessionId: 'author-session' } as const,
            source: { machineId: 'machine', path: '/work/repo', sha: 'a'.repeat(64), sessionId: 'author-session' } };
        const provenance = (bodyVersion: number) => privacyKit.decodeBase64(plainDetails(artifactId, bodyVersion, {
            ...facts, projectKey: bodyVersion === 1 ? randomProject : '/private/project',
            projectSourceId: bodyVersion === 1 ? randomSource : 'private-source',
        }));
        const seal = (field: 'header' | 'body' | 'provenance', content: Uint8Array) =>
            storePlainArtifactDbBytes({ accountId: account.id, artifactId, field, content })!;
        const before = await db.artifact.create({ data: { id: artifactId, accountId: account.id, kind, dataEncryptionKey,
            header: seal('header', header), headerVersion: 4, body: seal('body', head), bodyVersion: 3,
            provenance: seal('provenance', provenance(3)), seq: 9, updatedAt: new Date('2026-01-02T03:04:05.000Z'),
            lastUpdateOperation: 'retained-operation', grants: { create: { principalKind: 'team', teamId: team.id, accessLevel: 'admin' } },
            revisions: { create: { bodyVersion: 1, body: seal('body', history), provenance: seal('provenance', provenance(1)) } },
        }, include: { grants: true, revisions: true } });

        // A move must keep already sealed records sealed even after an operator changes the default for new writes.
        const setting = 'HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST';
        const previous = process.env[setting];
        process.env[setting] = 'none';
        try {
            await inTx(async tx => {
                const prepared = await preparePlainArtifactTeamTransfersInTx(tx, account.id, new Map([[artifactId, team.id]]));
                expect(prepared.ok).toBe(true);
                if (!prepared.ok) throw new Error('Artifact handover was refused');
                expect(await tx.artifact.findUniqueOrThrow({ where: { id: artifactId }, select: { accountId: true, ownerTeamId: true } }))
                    .toEqual({ accountId: account.id, ownerTeamId: null });
                await prepared.apply();
            });
        } finally {
            if (previous === undefined) delete process.env[setting];
            else process.env[setting] = previous;
        }

        const after = await db.artifact.findUniqueOrThrow({ where: { id: artifactId }, include: { grants: true, revisions: true } });
        expect(after).toMatchObject({ accountId: null, ownerTeamId: team.id, teamEncryptionMode: 'plain', kind,
            dataEncryptionKey, headerVersion: 4, bodyVersion: 3, seq: 9, updatedAt: before.updatedAt,
            lastUpdateOperation: before.lastUpdateOperation, grants: before.grants });
        expect(after.revisions).toMatchObject([{ bodyVersion: 1, createdAt: before.revisions[0]?.createdAt }]);
        const check = (field: 'header' | 'body' | 'provenance', content: Uint8Array, expected: Uint8Array) => {
            const input = { artifactId, dataEncryptionKey, mode: 'plain' as const, field, content };
            expect(openArtifactStoredContentBytes({ ...input, owner: { kind: 'team', teamId: team.id } })).toEqual(expected);
            expect(openArtifactStoredContentBytes({ ...input, accountId: account.id })).toBeNull();
        };
        check('header', after.header, header);
        check('body', after.body, head);
        check('provenance', after.provenance!, privacyKit.decodeBase64(plainDetails(artifactId, 3, facts)));
        check('body', after.revisions[0]!.body, history);
        check('provenance', after.revisions[0]!.provenance!, provenance(1));
    });

    it('hands over old-form provenance as absent details without changing Artifact history', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Legacy details custodians' } });
        const artifactId = crypto.randomUUID();
        const kind = DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1;
        const dataEncryptionKey = privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER);
        const plain = (value: object) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        const header = plain({ title: 'Legacy details' });
        const head = plain({ body: 'head' });
        const history = plain({ body: 'history' });
        const oldForm = plain({ savedBy: { kind: 'person', accountId: account.id } });
        const seal = (field: 'header' | 'body' | 'provenance', content: Uint8Array) =>
            storePlainArtifactDbBytes({ accountId: account.id, artifactId, field, content })!;
        await db.artifact.create({ data: { id: artifactId, accountId: account.id, kind, dataEncryptionKey,
            header: seal('header', header), headerVersion: 1, body: seal('body', head), bodyVersion: 2,
            provenance: seal('provenance', oldForm), seq: 1, grants: { create: { principalKind: 'team', teamId: team.id, accessLevel: 'admin' } },
            revisions: { create: { bodyVersion: 1, body: seal('body', history), provenance: seal('provenance', oldForm) } },
        } });

        await inTx(async tx => {
            const prepared = await preparePlainArtifactTeamTransfersInTx(tx, account.id, new Map([[artifactId, team.id]]));
            expect(prepared.ok).toBe(true);
            if (!prepared.ok) throw new Error('Artifact handover was refused');
            await prepared.apply();
        });

        const after = await db.artifact.findUniqueOrThrow({ where: { id: artifactId }, include: { revisions: true } });
        expect(after).toMatchObject({ accountId: null, ownerTeamId: team.id, teamEncryptionMode: 'plain',
            bodyVersion: 2, provenance: null });
        expect(after.revisions).toMatchObject([{ bodyVersion: 1, provenance: null }]);
        expect(openArtifactStoredContentBytes({ artifactId, dataEncryptionKey, mode: 'plain', field: 'body', content: after.body,
            owner: { kind: 'team', teamId: team.id } })).toEqual(head);
        expect(openArtifactStoredContentBytes({ artifactId, dataEncryptionKey, mode: 'plain', field: 'body', content: after.revisions[0]!.body,
            owner: { kind: 'team', teamId: team.id } })).toEqual(history);
    });

    it('lets the owning Team manager update hosted Plain Deployment content', async () => {
        const manager = await db.account.create({ data: { encryptionMode: 'plain' } });
        const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Deployment custodians', memberships: { create: [
            { accountId: manager.id, role: 'owner' }, { accountId: editor.id, role: 'member' },
        ] } } });
        const artifactId = crypto.randomUUID();
        const owner = { kind: 'team' as const, teamId: team.id };
        const dataEncryptionKey = privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER);
        const plain = (value: object) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        const store = (field: 'header' | 'body', content: Uint8Array) => storePlainArtifactDbBytes({ owner, artifactId, field, content })!;
        await db.artifact.create({ data: { id: artifactId, ownerTeamId: team.id, teamEncryptionMode: 'plain', dataEncryptionKey,
            kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_STORED_KIND_V1,
            header: store('header', plain({ kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: 'Environment' })),
            body: store('body', plain({ body: 'first' })),
            grants: { create: { principalKind: 'account', accountId: editor.id, accessLevel: 'edit' } },
        } });
        const content = plain({ body: 'next' });
        const update = (actorUserId: string) => inTx(tx => updateArtifactTx(tx, {
            actorUserId, artifactId, hostedDeploymentContent: true, body: { bytes: content, expectedVersion: 0 },
        }));
        expect(await update(editor.id)).toEqual({ ok: false, error: 'invalid-params' });
        expect(await update(manager.id)).toMatchObject({ ok: true, didWrite: true });
        const stored = await db.artifact.findUniqueOrThrow({ where: { id: artifactId } });
        expect(stored.bodyVersion).toBe(1);
        expect(openArtifactStoredContentBytes({ owner, artifactId, mode: 'plain', dataEncryptionKey, field: 'body', content: stored.body }))
            .toEqual(content);
    });

    it('shares a manager’s first encrypted details with the owner while a View reader keeps opening the body', async () => {
        const [owner, manager, reader] = [await createRotatedE2eeAccount(), await createRotatedE2eeAccount(), await createRotatedE2eeAccount()];
        const team = await db.team.create({ data: { name: 'Shared plans' } });
        const serverIdentityId = await getOrCreateServerIdentityId();
        const app = createAuthenticatedTestApp();
        app.addHook('onRequest', async request => {
            const payload = String(request.headers.authorization).split('.')[1] ?? '';
            request.headers['x-test-user-id'] = JSON.parse(Buffer.from(payload, 'base64url').toString()).sub;
        });
        artifactsRoutes(app);
        kvRoutes(app);
        registerAccountEncryptionRoutes(app);
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        try {
            await runWithServerHttpBaseUrl(origin, async () => {
                const storeOf = (account: typeof owner) => createAccountArtifactStore({ serverIdentityId, getAccountEncryptionMode: async () => 'e2ee',
                    credentials: { token: `fixture.${Buffer.from(JSON.stringify({ sub: account.accountId })).toString('base64url')}.signature`,
                        encryption: { type: 'dataKey', publicKey: account.retiredContent.publicKey, machineKey: account.retiredContent.secretKey,
                            contentRoot: account.rotatedRoot } } });
                // Content of a Team's Project: whoever can open it passes its key on to the people the Home names.
                const header = { kind: 'prompt_doc.v2', title: 'Plan', projectSource: { id: 'project', owner: { kind: 'team', teamId: team.id } } };
                const { artifactId } = await storeOf(owner).create({ header, body: 'first' });
                for (const [account, accessLevel] of [[manager, 'admin'], [reader, 'view']] as const) {
                    await db.artifactGrant.create({ data: { principalKind: 'account', artifactId, accountId: account.accountId, accessLevel, createdByAccountId: owner.accountId } });
                }
                await storeOf(owner).prepareRecipients([artifactId]);
                const readerCopy = () => db.artifactKeyEnvelope.findUniqueOrThrow({ where: { artifactId_recipientAccountId: { artifactId, recipientAccountId: reader.accountId } } });
                const before = await readerCopy();
                expect(before.encryptedProvenanceDataKey).toBeNull();
                expect((await db.artifact.findUniqueOrThrow({ where: { id: artifactId } })).provenanceDataEncryptionKey).toBeNull();

                const opened = (await storeOf(manager).read(artifactId, { includeSharedAudience: false }))!;
                const savedBy = { kind: 'agent' as const, accountId: manager.accountId, sessionId: crypto.randomUUID() };
                expect(await storeOf(manager).update({ artifactId, expectedRevision: opened.revision, header: opened.header, body: 'second', savedBy }))
                    .toMatchObject({ ok: true });

                const after = await readerCopy();
                expect(Buffer.from(after.encryptedDataKey).equals(Buffer.from(before.encryptedDataKey))).toBe(true);
                expect(after.encryptedProvenanceDataKey).toBeNull();
                const openedByReader = await storeOf(reader).read(artifactId, { includeSharedAudience: false, prepareRecipients: false });
                expect(openedByReader?.body).toBe('second');
                expect(openedByReader?.provenance).toEqual({ savedBy: { kind: 'agent', accountId: manager.accountId } });
                for (const account of [owner, manager]) {
                    expect(await storeOf(account).read(artifactId, { includeSharedAudience: false, prepareRecipients: false }))
                        .toMatchObject({ body: 'second', provenance: { savedBy } });
                }
            });
        } finally { await app.close(); }
    });

    it('shows encrypted Team revisions to their editor with session-free Agent attribution', async () => {
        const { artifactWriteAttributionFromActionContextV1 } = await import('@happier-dev/protocol/artifacts/artifactBinaryV1');
        const { DESIGN_WORK_ARTIFACT_KIND_V1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
        const { createCliArtifactActions } = await import('../../../../cli/src/session/actions/artifactActions');
        const { readDesignWorkDocument } = await import('../../../../../packages/plugins/design/src/ui/designArtifactReads');
        const { designActions } = await import('../../../../../packages/plugins/design/src/actions/designActions');
        const { DESIGN_ACTION_IDS } = await import('../../../../../packages/plugins/design/src/actions/designActionIds');
        const { DesignWorkV1Schema, deriveObservedDesignLayerUndo, editDesignWorkLayers } = await import('../../../../../packages/plugins/design/src/artifacts/designWorkV1');
        const { reconcileObservedDesignSaves } = await import('../../../../../packages/plugins/design/src/ui/editor/designLayerHistory');
        const [owner, member] = await Promise.all([createRotatedE2eeAccount({ seed: 70 }), createRotatedE2eeAccount({ seed: 71 })]);
        const team = await db.team.create({ data: { name: 'Design Team', memberships: { create: [
            { accountId: owner.accountId, role: 'owner' }, { accountId: member.accountId, role: 'member' },
        ] } } });
        const serverIdentityId = await getOrCreateServerIdentityId();
        const app = createAuthenticatedTestApp();
        app.addHook('onRequest', async request => {
            const payload = String(request.headers.authorization).split('.')[1] ?? '';
            request.headers['x-test-user-id'] = JSON.parse(Buffer.from(payload, 'base64url').toString()).sub;
        });
        artifactsRoutes(app);
        kvRoutes(app);
        registerAccountEncryptionRoutes(app);
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        try {
            await runWithServerHttpBaseUrl(origin, async () => {
                const storeOf = (account: typeof owner) => createAccountArtifactStore({ serverIdentityId, getAccountEncryptionMode: async () => 'e2ee',
                    credentials: { token: `fixture.${Buffer.from(JSON.stringify({ sub: account.accountId })).toString('base64url')}.signature`,
                        encryption: { type: 'dataKey', publicKey: account.retiredContent.publicKey, machineKey: account.retiredContent.secretKey,
                            contentRoot: account.rotatedRoot } } });
                const memberStore = storeOf(member);
                const ownerStore = storeOf(owner);
                const sessionId = crypto.randomUUID();
                const author = { kind: 'agent', accountId: member.accountId, sessionId };
                const attribution = artifactWriteAttributionFromActionContextV1({
                    authority: 'present_user', surface: 'ui', runtimeAccountId: member.accountId,
                    approvedActionReplay: { artifactId: crypto.randomUUID(), origin: {
                        surface: 'agent', accountId: member.accountId, caller: { kind: 'session', sessionId },
                    } },
                }, true);
                expect(attribution).toEqual({ authorityCeiling: 'account_automation', savedBy: author });
                const header = { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Design' };
                const design = (text: string, frameRevision: number) => DesignWorkV1Schema.parse({
                    v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['desktop'], viewports: [], themeModes: [], assets: [],
                    nodes: { desktop: { kind: 'frame', title: 'Desktop', children: [] } },
                    frames: { desktop: { frameId: 'desktop', frameRevision, styles: {}, stylesheet: '',
                        layerTree: { roots: ['label'], nodes: { label: { kind: 'text', text } } } } },
                });
                const saveTwice = async (artifactId: string) => {
                    const initial = await memberStore.read(artifactId, { prepareRecipients: false });
                    const before = initial?.revision;
                    if (!initial || !before) throw new Error('Expected the member to open the Design');
                    for (let step = 1; step <= 2; step++) {
                        const saved = await memberStore.update({ artifactId, expectedRevision: { ...before,
                            headerVersion: before.headerVersion + step - 1, bodyVersion: before.bodyVersion + step - 1 },
                            header: initial.header, body: `Agent save ${step}`, ...attribution });
                        expect(saved).toMatchObject({ ok: true, revision: { bodyVersion: before.bodyVersion + step } });
                    }
                };
                const personal = await memberStore.create({ header, body: 'Original' });
                await saveTwice(personal.artifactId);
                const checkAuthors = async (store: typeof ownerStore, artifactId: string, reader: string, readerCanManage = true) => {
                    const expected = { provenance: { savedBy: readerCanManage ? author : { kind: 'agent', accountId: member.accountId } } };
                    const latest = await store.read(artifactId, { prepareRecipients: false });
                    const retained = await store.read(artifactId, { prepareRecipients: false, bodyVersion: 2 });
                    const history = await store.revisions.list({ artifactId });
                    expect.soft(latest, `${reader} head`).toMatchObject({ body: 'Agent save 2', ...expected });
                    expect.soft(retained, `${reader} exact version`).toMatchObject({ body: 'Agent save 1', ...expected });
                    expect.soft(history, `${reader} revision list`).toMatchObject({ revisions: expect.arrayContaining([
                        expect.objectContaining({ bodyVersion: 2, ...expected }),
                    ]) });
                };
                await checkAuthors(memberStore, personal.artifactId, 'Personal Account');
                const shared = await ownerStore.create({ owner: { kind: 'team', teamId: team.id }, header, body: 'Original',
                    savedBy: { kind: 'person', accountId: owner.accountId } });
                await db.artifactGrant.create({ data: { principalKind: 'team', teamId: team.id, artifactId: shared.artifactId,
                    accessLevel: 'edit', createdByAccountId: owner.accountId } });
                const editorEnvelope = await db.artifactKeyEnvelope.findUniqueOrThrow({ where: {
                    artifactId_recipientAccountId: { artifactId: shared.artifactId, recipientAccountId: member.accountId },
                } });
                expect(editorEnvelope.encryptedProvenanceDataKey).toBeNull();
                await saveTwice(shared.artifactId);
                await checkAuthors(memberStore, shared.artifactId, 'Team editor', false);
                await checkAuthors(ownerStore, shared.artifactId, 'Team owner', false);

                const work = await ownerStore.create({ owner: { kind: 'team', teamId: team.id }, header,
                    body: JSON.stringify(design('Original', 1)) });
                await db.artifactGrant.create({ data: { principalKind: 'team', teamId: team.id, artifactId: work.artifactId,
                    accessLevel: 'edit', createdByAccountId: owner.accountId } });
                const action = createCliArtifactActions({ store: memberStore, beforeDelete: async () => {},
                    resolvePublishCaller: async () => null });
                const signal = new AbortController().signal;
                const readWork = async (revision?: { headerVersion: number; bodyVersion: number }) => {
                    const { artifact, work: opened, savedBy } = await readDesignWorkDocument((_id, input) => action({
                        actionId: 'artifact.get', input, signal, readOnly: true,
                        context: { authority: 'present_user', surface: 'ui', runtimeAccountId: member.accountId },
                    }), undefined, work.artifactId, { revision }, { signal });
                    return { revision: artifact.revision, work: opened, savedBy };
                };
                const save = async (store: typeof ownerStore, expectedRevision: Awaited<ReturnType<typeof readWork>>['revision'],
                    text: string, actor: typeof attribution) => {
                    const result = await store.update({ artifactId: work.artifactId, expectedRevision, header,
                        body: JSON.stringify(design(text, expectedRevision.bodyVersion + 1)), ...actor });
                    if (!result.ok) throw new Error(result.error);
                    return result.revision;
                };
                const original = await readWork();
                const typedRevision = await save(memberStore, original.revision, 'Typed by the member',
                    { savedBy: { kind: 'person', accountId: member.accountId } });
                const typed = await readWork();
                const firstAgentRevision = await save(memberStore, typedRevision, 'First Agent change', attribution);
                await save(memberStore, firstAgentRevision, 'Second Agent change', attribution);
                const latest = await readWork();
                type AgentSave = NonNullable<ReturnType<typeof deriveObservedDesignLayerUndo>>;
                const undoSteps: { bodyVersion: number; step: AgentSave }[] = [];
                const reconcile = (previous: typeof typed, opened: typeof typed) => reconcileObservedDesignSaves({
                    previous: previous.work, previousBodyVersion: previous.revision.bodyVersion, opened,
                    selfAccountId: member.accountId, readHistoricalWork: readWork, isCurrent: () => true,
                    recordRestore: () => { throw new Error('Expected an inverse for an Agent text edit'); },
                    recordAgentEdit: (step, revision) => undoSteps.push({ bodyVersion: revision.bodyVersion - 1, step }),
                    invalidateOverlaps: () => {},
                });
                await reconcile(typed, latest);

                let head = latest;
                for (const previous of [firstAgentRevision, typedRevision]) {
                    const undo = undoSteps.pop();
                    expect(undo?.bodyVersion).toBe(previous.bodyVersion);
                    if (!undo) throw new Error('Expected the Agent save to be undoable');
                    const retained = await readWork(previous);
                    const { frameId, inverse } = undo.step;
                    const { work: restored } = editDesignWorkLayers(head.work, frameId, inverse, head.revision.bodyVersion + 1);
                    expect(restored.frames[frameId]?.layerTree).toEqual(retained.work.frames[frameId]?.layerTree);
                    const writeAsOwner = createCliArtifactActions({ store: ownerStore, beforeDelete: async () => {},
                        resolvePublishCaller: async () => null });
                    const result = await writeAsOwner({
                        actionId: 'artifact.update', readOnly: false, signal,
                        input: { artifactId: work.artifactId, expectedRevision: head.revision, header,
                            body: JSON.stringify(restored), restoredFromBodyVersion: retained.revision.bodyVersion },
                        context: { authority: 'present_user', surface: 'ui', runtimeAccountId: owner.accountId },
                    });
                    expect(result, JSON.stringify(result)).toHaveProperty('revision.bodyVersion', head.revision.bodyVersion + 1);
                    const restoredForOwner = await ownerStore.read(work.artifactId, { prepareRecipients: false });
                    expect(restoredForOwner?.provenance).toMatchObject({
                        savedBy: { kind: 'person', accountId: owner.accountId },
                        restoredFromBodyVersion: retained.revision.bodyVersion,
                    });
                    const restoredForEditor = await memberStore.read(work.artifactId, { prepareRecipients: false });
                    expect(restoredForEditor?.provenance).toMatchObject({ savedBy: { kind: 'person', accountId: owner.accountId },
                        restoredFromBodyVersion: retained.revision.bodyVersion });
                    head = await readWork();
                }
                expect(undoSteps).toHaveLength(0);
                expect(head.work.frames.desktop?.layerTree?.nodes.label).toMatchObject({ text: 'Typed by the member' });

                const otherAuthor = artifactWriteAttributionFromActionContextV1({
                    authority: 'present_user', surface: 'ui', runtimeAccountId: owner.accountId,
                    approvedActionReplay: { artifactId: crypto.randomUUID(), origin: {
                        surface: 'agent', accountId: owner.accountId, caller: { kind: 'session', sessionId: crypto.randomUUID() },
                    } },
                }, true);
                await save(ownerStore, head.revision, 'Other person’s Agent change', otherAuthor);
                const other = await readWork();
                expect(other.savedBy).toEqual({ kind: 'agent', accountId: owner.accountId });
                await reconcile(head, other);
                expect(undoSteps).toHaveLength(0);

                const projectKey = crypto.randomUUID();
                const context = {
                    accountScope: { serverId: serverIdentityId },
                    signal,
                    services: { actions: { execute: async (actionId: 'artifact.get' | 'artifact.update' | 'artifact.list', input: unknown) =>
                        action({ actionId, input, signal, ...(actionId === 'artifact.update' ? {} : { readOnly: true as const }),
                            context: { authority: 'present_user', surface: 'ui', runtimeAccountId: member.accountId } }),
                    } },
                } as unknown as import('@happier-dev/plugin-sdk').PluginAccountActionContext;
                expect(await memberStore.read(work.artifactId, { prepareRecipients: false })).toMatchObject({ canManageGrants: false });
                expect(await designActions[DESIGN_ACTION_IDS.list].run({ projectKey }, context)).toMatchObject({ items: [] });
                const filed = await designActions[DESIGN_ACTION_IDS.update].run({
                    ref: { kind: 'artifact', artifactId: work.artifactId, serverId: serverIdentityId }, expectedRevision: other.revision, projectKey,
                }, context);
                expect(filed).toMatchObject({ revision: { bodyVersion: other.revision.bodyVersion } });
                expect(await designActions[DESIGN_ACTION_IDS.list].run({ projectKey }, context)).toMatchObject({
                    items: [expect.objectContaining({ artifactId: work.artifactId })],
                });
            });
        } finally { await app.close(); }
    });

    it('publishes both Artifact kinds when an admitted header edit changes its list membership', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = crypto.randomUUID();
        const bytes = (value: unknown) => privacyKit.decodeBase64(encodePlainArtifactStoredContent(value));
        expect(await createArtifact({ actorUserId: owner.id, artifactId,
            header: bytes({ kind: 'prompt_doc.v2', title: 'Document' }), body: bytes({ body: 'Content' }),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) })).toMatchObject({ ok: true });
        const emit = vi.fn();
        eventRouter.setIo({ to: () => ({ emit, disconnectSockets: vi.fn() }) });
        try {
            expect(await updateArtifact({ actorUserId: owner.id, artifactId,
                header: { bytes: bytes({ kind: 'bot_template.v1', title: 'Template' }), expectedVersion: 1 } })).toMatchObject({ ok: true });
            const wakes = emit.mock.calls.map(([, wire]) => UpdateContainerSchema.parse(wire).body)
                .filter(wake => wake.t === 'account-change');
            expect(wakes).toHaveLength(1);
            expect(wakes[0]).toMatchObject({ artifactKinds: ['v1:prompt:prompt_doc.v2', 'v1:other:bot_template.v1'] });
        } finally { eventRouter.clearIo(); }
    });

    it.each(['revoked', 'owner', 'grantee'] as const)('finishes admitted blob bytes after private-file IO (%s)', async caller => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const grantee = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const blobId = crypto.randomUUID();
        const bytes = Uint8Array.of(0, 255, 12);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts/content/binary', headers: headers(owner.id), payload: {
                id, header: encodePlainArtifactStoredContent({ title: 'Blob admission' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                body: encodePlainArtifactStoredContent({ body: { blobId, mime: 'application/octet-stream', sizeBytes: bytes.length,
                    sha256: createHash('sha256').update(bytes).digest('hex') } }),
                blob: { blobId, content: { t: 'plain', v: privacyKit.encodeBase64(bytes) } },
            } });
            expect(created.statusCode, created.body).toBe(200);
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: grantee.id, accessLevel: 'view', createdByAccountId: owner.id } });
            const url = `/v1/artifacts/${id}/blobs/${blobId}`;
            const callerHeaders = headers(caller === 'owner' ? owner.id : grantee.id);
            expect((await app.inject({ method: 'GET', url, headers: callerHeaders })).json()).toEqual({
                blobId, content: { t: 'plain', v: privacyKit.encodeBase64(bytes) },
            });
            let entered!: () => void;
            let resume!: () => void;
            const reached = new Promise<void>(resolve => { entered = resolve; });
            const release = new Promise<void>(resolve => { resume = resolve; });
            const original = privateFiles.readPrivateFile;
            // Delay only the real file boundary, with routing, storage and ACL owners intact.
            const boundary = vi.spyOn(privateFiles, 'readPrivateFile').mockImplementationOnce(async key => {
                const stored = await original(key);
                entered();
                await release;
                return stored;
            });
            const response = app.inject({ method: 'GET', url, headers: callerHeaders });
            try {
                expect(await Promise.race([reached.then(() => 'file'), response.then(() => 'response')])).toBe('file');
                if (caller === 'revoked') await db.artifactGrant.deleteMany({ where: { principalKind: 'account', artifactId: id, accountId: grantee.id } });
                resume();
                const result = await response;
                if (caller === 'revoked') {
                    expect((await app.inject({ method: 'GET', url, headers: callerHeaders })).statusCode).toBe(404);
                }
                expect(result.statusCode, result.body).toBe(200);
                expect(result.json()).toEqual({ blobId, content: { t: 'plain', v: privacyKit.encodeBase64(bytes) } });
            } finally {
                resume();
                await response;
                boundary.mockRestore();
            }
        });
    });

    it.each(['Retained Board content', null])('restores stored envelope extensions while keeping replacement admission strict (%s)', async value => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const header = encodePlainArtifactStoredContent({ title: 'Retained document' });
        const canonicalBody = encodePlainArtifactStoredContent({ body: value });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            expect((await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(owner.id), payload: {
                id, header, body: canonicalBody, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            } })).statusCode).toBe(200);
            expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(owner.id), payload: {
                body: body('Current content'), expectedBodyVersion: 1,
            } })).statusCode).toBe(200);
            // Retained bytes predate strict write admission; use the real at-rest owner to seed that storage boundary.
            const retained = storePlainArtifactDbBytes({ accountId: owner.id, artifactId: id, field: 'body',
                content: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ body: value,
                    provenance: { savedBy: { kind: 'person', accountId: 'untrusted-actor' } }, extension: true })) });
            if (!retained) throw new Error('Expected retained at-rest body');
            await db.artifactRevision.update({ where: { artifactId_bodyVersion: { artifactId: id, bodyVersion: 1 } },
                data: { body: retained } });
            const restore = (replacement: string) => app.inject({ method: 'POST',
                url: `/v1/artifacts/${id}/revisions/1/restore`, headers: headers(owner.id),
                payload: { header, body: replacement, expectedHeaderVersion: 1, expectedBodyVersion: 2 } });
            expect((await restore(body('Different content'))).statusCode).toBe(400);
            expect((await restore(encodePlainArtifactStoredContent({ body: value, provenance: { savedBy: 'untrusted' } }))).statusCode).toBe(400);
            expect((await db.artifact.findUniqueOrThrow({ where: { id } })).bodyVersion).toBe(2);
            const restored = await restore(canonicalBody);
            expect(restored.statusCode, restored.body).toBe(200);
            const current = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: headers(owner.id) });
            expect(current.json()).toMatchObject({ headerVersion: 2, bodyVersion: 3, provenance: null });
            expect(decodePlainArtifactStoredContent(current.json().body)).toEqual({ body: value });
        });
    });

    it('shows the writer of an earlier Team version and reserves the Session and source for managers', async () => {
        const manager = await db.account.create({ data: { encryptionMode: 'plain' } });
        const viewer = await db.account.create({ data: { encryptionMode: 'plain' } });
        const team = await db.team.create({ data: { name: 'Release team' } });
        await db.teamMembership.createMany({ data: [{ teamId: team.id, accountId: manager.id, role: 'admin' },
            { teamId: team.id, accountId: viewer.id, role: 'member' }] });
        const id = crypto.randomUUID();
        const writer = { kind: 'agent', accountId: manager.id } as const;
        const full = { savedBy: { ...writer, sessionId: 'manager-session' },
            source: { machineId: 'manager-laptop', path: 'private/notes.md', sha: 'a'.repeat(64), sessionId: 'manager-session' } };
        const provenance = (bodyVersion: number) => plainDetails(id, bodyVersion, full);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(manager.id), payload: {
                id, owner: { kind: 'team', teamId: team.id }, header: encodePlainArtifactStoredContent({ title: 'Release notes' }),
                body: body('First'), provenance: provenance(1), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER } });
            expect(created.statusCode, created.body).toBe(200);
            const updated = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(manager.id), payload: {
                body: body('Second'), expectedBodyVersion: 1, provenance: provenance(2) } });
            expect(updated.json()).toMatchObject({ success: true, bodyVersion: 2 });
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: viewer.id,
                accessLevel: 'view', createdByAccountId: manager.id } });
            for (const [reader, details] of [[manager, full], [viewer, { savedBy: writer }]] as const) {
                const read = async (path: string) => {
                    const response = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}${path}`, headers: headers(reader.id) });
                    expect(response.statusCode, response.body).toBe(200);
                    return response.json();
                };
                const head = await read('');
                const { revisions } = await read('/revisions');
                expect(revisions).toHaveLength(1);
                const retained = await read('/revisions/1');
                expect(head).toMatchObject({ bodyVersion: 2, body: body('Second') });
                expect(retained).toMatchObject({ bodyVersion: 1, body: body('First') });
                expect(revisions[0]).toMatchObject({ bodyVersion: 1, body: body('First') });
                for (const { bodyVersion, provenance } of [head, retained, revisions[0]]) {
                    expect(openPlainArtifactRevisionDetailsV1({ artifactId: id, bodyVersion, provenance })).toEqual(details);
                }
            }
        });
    });

    it.each(['plain', 'e2ee'] as const)('keeps one stored body and zero earlier versions once a built-in %s approval settles', async mode => {
        const owner = await db.account.create({ data: { encryptionMode: mode, ...(mode === 'e2ee' ? createSignedAccountContentBinding() : {}) } });
        const id = crypto.randomUUID();
        const kind = 'v1:other:approval_request.v1';
        const write = (status: string, value: string) => mode === 'plain'
            ? { header: encodePlainArtifactStoredContent({ v: 1, kind: 'approval_request.v1', title: 'Delete', approvalStatus: status }), body: body(value) }
            : { header: privacyKit.encodeBase64(new TextEncoder().encode(`h-${status}`)), body: privacyKit.encodeBase64(new TextEncoder().encode(value)),
                kind, approvalState: status, approvalSessionId: null };
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            expect((await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(owner.id), payload: { id, ...write('open', 'request'),
                dataEncryptionKey: mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER : privacyKit.encodeBase64(sealEncryptedDataKeyEnvelopeV1({
                    purpose: 'artifact',
                    suite: 'legacy',
                    dataKey: tweetnacl.randomBytes(32), recipientPublicKey: owner.contentPublicKey!, randomBytes: tweetnacl.randomBytes })) } })).statusCode).toBe(200);
            const transitions = ['approved', 'executing', 'executed', 'executed'] as const;
            for (const [index, status] of transitions.entries()) {
                const response = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(owner.id), payload: {
                    ...write(status, status === 'executed' ? 'receipt' : `request-${status}`), expectedHeaderVersion: index + 1, expectedBodyVersion: index + 1 } });
                expect(response.json()).toMatchObject({ success: true, bodyVersion: index + 2 });
                // Pending writes keep history; the settling write and any later one keep none.
                expect(await db.artifactRevision.count({ where: { artifactId: id } })).toBe(status === 'executed' ? 0 : index + 1);
            }
            expect((await db.artifact.findUniqueOrThrow({ where: { id } })).approvalState).toBe('executed');
        });
    });

    it("never lets another person's write shorten the owner's history with a settled approval state", async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const editor = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            expect((await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(owner.id), payload: { id,
                header: encodePlainArtifactStoredContent({ title: 'Shared' }), body: body('1'), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER } })).statusCode).toBe(200);
            expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(owner.id),
                payload: { body: body('2'), expectedBodyVersion: 1 } })).statusCode).toBe(200);
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: editor.id, accessLevel: 'edit', createdByAccountId: owner.id } });
            const response = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(editor.id), payload: {
                header: encodePlainArtifactStoredContent({ v: 1, kind: 'approval_request.v1', title: 'Shared', approvalStatus: 'executed' }),
                expectedHeaderVersion: 1, body: body('3'), expectedBodyVersion: 2 } });
            // Whether or not the edit is admitted, the owner's earlier versions survive it.
            expect(response.statusCode, response.body).toBeLessThan(500);
            expect(await db.artifactRevision.count({ where: { artifactId: id } })).toBeGreaterThanOrEqual(1);
        });
    });

    it('rejects unsupported private keys for legacy Artifact ids before recording cleanup custody', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        // The authenticated socket create owner accepts non-UUID legacy ids.
        const id = `legacy:${crypto.randomUUID()}`;
        const created = await createArtifact({ actorUserId: owner.id, artifactId: id,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Legacy id' })),
            body: privacyKit.decodeBase64(body('Original')),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) });
        expect(created.ok).toBe(true);
        if (!created.ok) throw new Error('Legacy Artifact creation failed');
        const blobId = crypto.randomUUID();
        const bytes = Uint8Array.of(0, 255, 12);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const updated = await app.inject({ method: 'POST', url: `/v1/artifacts/${encodeURIComponent(id)}/content/binary`,
                headers: headers(owner.id), payload: {
                    body: encodePlainArtifactStoredContent({ body: { blobId, mime: 'application/octet-stream', sizeBytes: bytes.length,
                        sha256: createHash('sha256').update(bytes).digest('hex') } }),
                    expectedBodyVersion: created.artifact.bodyVersion,
                    blob: { blobId, content: { t: 'plain', v: privacyKit.encodeBase64(bytes) } },
                } });
            expect(updated.statusCode).toBe(500);
            expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);
            expect(await db.artifact.findUnique({ where: { id } })).toMatchObject({ bodyVersion: created.artifact.bodyVersion, currentBlobId: null });
            await expect(deleteAccountForErasure({ accountId: owner.id })).resolves.toMatchObject({ status: 'deleted' });
        });
    });

    it.each([false, true])('erases the Account during a held upload; the late upload removes its own file (storage refuses: %s)', async storageRefuses => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const blobId = crypto.randomUUID();
        const bytes = Uint8Array.of(0, 255, 12);
        let releaseWrite!: () => void;
        let enteredWrite!: () => void;
        let storageKey = '';
        const paused = new Promise<void>(resolve => { releaseWrite = resolve; });
        const entered = new Promise<void>(resolve => { enteredWrite = resolve; });
        const write = privateFiles.writePrivateFile;
        const boundary = vi.spyOn(privateFiles, 'writePrivateFile').mockImplementationOnce(async (key, content) => {
            storageKey = key;
            enteredWrite();
            await paused;
            await write(key, content);
        });
        const refuseDelete = vi.spyOn(privateFiles, 'deletePrivateFile');
        const warning = vi.spyOn(logging, 'warn');
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const request = Promise.resolve(app.inject({ method: 'POST', url: '/v1/artifacts/content/binary', headers: headers(owner.id), payload: {
                id, header: encodePlainArtifactStoredContent({ title: 'Pending upload' }),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                body: encodePlainArtifactStoredContent({ body: { blobId, mime: 'application/octet-stream', sizeBytes: bytes.length,
                    sha256: createHash('sha256').update(bytes).digest('hex') } }),
                blob: { blobId, content: { t: 'plain', v: privacyKit.encodeBase64(bytes) } },
            } }));
            try {
                await entered;
                await expect(deleteAccountForErasure({ accountId: owner.id })).resolves.toMatchObject({ status: 'deleted' });
                expect(await db.uploadedFile.count({ where: { path: storageKey } })).toBe(0);
                if (storageRefuses) refuseDelete.mockRejectedValueOnce(new Error('object store unavailable'));
                releaseWrite();
                expect((await request).statusCode).not.toBe(200);
                expect(await db.uploadedFile.count({ where: { path: storageKey } })).toBe(0);
                expect(await db.artifact.count({ where: { id } })).toBe(0);
                if (storageRefuses) {
                    // Nothing else records this file any more, so the log names the place an administrator has to clear.
                    await expect(readPrivateFile(storageKey)).resolves.toBeInstanceOf(Uint8Array);
                    expect(warning).toHaveBeenCalledWith(expect.objectContaining({ module: 'private-files', path: storageKey }), expect.any(String));
                } else {
                    await expect(readPrivateFile(storageKey)).rejects.toThrow();
                }
            } finally {
                releaseWrite();
                await request;
                boundary.mockRestore();
                refuseDelete.mockRestore();
                warning.mockRestore();
            }
        });
    });

    it.each(['plain', 'e2ee'] as const)('keeps a request-owned %s upload alive while awaiting more bytes beyond the transfer TTL', async mode => {
        const owner = await db.account.create({ data: { encryptionMode: mode,
            ...(mode === 'e2ee' ? createSignedAccountContentBinding() : {}) } });
        const id = crypto.randomUUID();
        const blobId = crypto.randomUUID();
        const bytes = Uint8Array.of(0, 255, 12);
        const content = privacyKit.encodeBase64(bytes);
        const metadata = { kind: 'create', artifactId: id, blobId, t: mode === 'plain' ? 'plain' : 'encrypted',
            sizeBytes: bytes.length,
            header: mode === 'plain' ? encodePlainArtifactStoredContent({ title: 'Slow upload' }) : content,
            body: mode === 'plain' ? encodePlainArtifactStoredContent({ body: { blobId, mime: 'application/octet-stream',
                sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } }) : content,
            dataEncryptionKey: mode === 'plain' ? ARTIFACT_PLAIN_DATA_KEY_MARKER
                : privacyKit.encodeBase64(sealEncryptedDataKeyEnvelopeV1({ purpose: 'artifact', suite: 'legacy', dataKey: tweetnacl.randomBytes(32),
                    recipientPublicKey: owner.contentPublicKey!, randomBytes: tweetnacl.randomBytes })) };
        const ttlMs = readFiniteTransferConfig(process.env).ttlMs;
        const clock = vi.spyOn(Date, 'now');
        // Supply the network boundary as a demand-driven stream. Its next body
        // chunk is requested only after the real route has admitted metadata and
        // opened the real temporary file; no internal lifecycle is replaced.
        const stream = new Readable({ read() {} });
        Object.defineProperty(stream, Symbol.asyncIterator, { value: async function* () {
            yield Buffer.from(`${JSON.stringify(metadata)}\n`);
            clock.mockReturnValue(Date.now() + ttlMs + 1);
            yield bytes;
        } });
        try {
            await withAuthenticatedTestApp(app => {
                app.addHook('preHandler', async (request: { body: unknown; url: string }) => {
                    if (request.url === '/v1/artifacts/content/upload') request.body = stream;
                });
                artifactsRoutes(app);
            }, async app => {
                const response = await app.inject({ method: 'POST', url: '/v1/artifacts/content/upload',
                    headers: { ...headers(owner.id), 'content-type': 'application/vnd.happier.artifact-upload-v1' }, payload: '' });
                expect(response.statusCode, response.body).toBe(200);
                const read = await app.inject({ method: 'GET', url: `/v1/artifacts/${id}/blobs/${blobId}`, headers: headers(owner.id) });
                expect(read.statusCode, read.body).toBe(200);
                expect(read.json()).toEqual({ blobId, content: mode === 'plain' ? { t: 'plain', v: content } : { t: 'encrypted', c: content } });
            });
        } finally { clock.mockRestore(); stream.destroy(); }
    });

    it('records the approval creation refusal under the configured document quota (owner decision pending)', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const token = `fixture.${Buffer.from(JSON.stringify({ sub: owner.id })).toString('base64url')}.signature`;
        const app = createAuthenticatedTestApp();
        app.addHook('onRequest', async request => { request.headers['x-test-user-id'] = owner.id; });
        artifactsRoutes(app);
        const origin = await app.listen({ host: '127.0.0.1', port: 0 });
        try {
            await runWithServerHttpBaseUrl(origin, async () => {
                const store = createAccountArtifactStore({ credentials: { token, encryption: null }, getAccountEncryptionMode: async () => 'plain',
                    resolveServerFeaturesSnapshot: () => ({ status: 'ready', features: FeaturesResponseSchema.parse({
                        features: { artifacts: { queryHints: { enabled: true } } }, capabilities: {},
                    }) }) });
                const lifecycle = createTargetActionApprovalLifecycle({ accountArtifactStore: store, getAccountId: () => owner.id,
                    newId: () => crypto.randomUUID(), prepareRequesterRecipient: async () => {} });
                const request = TargetActionApprovalRequestV1Schema.parse({ v: 1, kind: 'plugin_target_action', status: 'open',
                    createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'cli' }, requestedSurface: 'cli',
                    qualifiedActionId: 'acme.database/actions/statement', input: { sql: 'SELECT 1', parameters: ['x'.repeat(1024)] },
                    sourceCustody: { kind: 'development', registeredRootId: 'database-test' },
                    policyFingerprint: 'b'.repeat(64), subjectFingerprint: 'a'.repeat(64), summary: 'Run statement' });
                const control = await lifecycle.targetActionApprovalsCreate({ request });
                expect(await lifecycle.targetActionApprovalsGet({ artifactId: control.artifactId })).toEqual(request);
                vi.stubEnv('HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES', '1024');
                // Characterize today's refusal; changing approval quota policy requires the owner's decision.
                await expect(lifecycle.targetActionApprovalsCreate({ request: { ...request, subjectFingerprint: 'c'.repeat(64), createdAtMs: 2, updatedAtMs: 2 } })).rejects.toMatchObject({
                    code: 'quota_exceeded', details: { budget: 'document', limitBytes: 1024 },
                });
            });
        } finally { await app.close(); }
    });

    it('admits a capped 45-byte binary upload and returns typed document and Account refusals', async () => {
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST', 'none');
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const bytes = new TextEncoder().encode('STACK-PROBE-ENV-1119 capped export recovery.\n');
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const upload = async () => {
                const id = crypto.randomUUID(), blobId = crypto.randomUUID();
                const metadata = { kind: 'create', artifactId: id, blobId, t: 'plain', sizeBytes: bytes.length,
                    header: encodePlainArtifactStoredContent({ title: 'Capped recovery.txt' }),
                    body: encodePlainArtifactStoredContent({ body: { blobId, mime: 'text/plain', sizeBytes: bytes.length,
                        sha256: createHash('sha256').update(bytes).digest('hex') } }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER };
                return app.inject({ method: 'POST', url: '/v1/artifacts/content/upload',
                    headers: { ...headers(owner.id), 'content-type': 'application/vnd.happier.artifact-upload-v1' },
                    payload: Buffer.concat([Buffer.from(`${JSON.stringify(metadata)}\n`), bytes]) });
            };
            // Same real upload path is the control before either cap is enabled.
            const control = await upload();
            expect(control.statusCode, control.body).toBe(200);
            vi.stubEnv('HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES', '1024');
            vi.stubEnv('HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES', '4096');
            const admitted = await upload();
            expect(admitted.statusCode, admitted.body).toBe(200);
            vi.stubEnv('HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES', '1');
            const document = await upload();
            expect(document.statusCode, document.body).toBe(413);
            expect(document.json()).toMatchObject({ error: 'quota_exceeded', budget: 'document' });
            vi.stubEnv('HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES', '1024');
            vi.stubEnv('HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES', '1');
            const account = await upload();
            expect(account.statusCode, account.body).toBe(413);
            expect(account.json()).toMatchObject({ error: 'quota_exceeded', budget: 'account' });
        });
    });

    it('uploads binary bytes beyond the JSON body boundary through authenticated finite chunks', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const blobId = crypto.randomUUID();
        const bytes = new Uint8Array(1_100_000).fill(255);
        bytes[0] = 0;
        const payload = { kind: 'create' as const, artifactId: id, blobId, t: 'plain' as const,
            sizeBytes: bytes.length, header: encodePlainArtifactStoredContent({ title: 'Chunked file' }),
            body: encodePlainArtifactStoredContent({ body: { blobId, mime: 'application/octet-stream', sizeBytes: bytes.length,
                sha256: createHash('sha256').update(bytes).digest('hex') } }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER };
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const upload = (content: Uint8Array) => app.inject({ method: 'POST', url: '/v1/artifacts/content/upload',
                headers: { ...headers(owner.id), 'content-type': 'application/vnd.happier.artifact-upload-v1' },
                payload: Buffer.concat([Buffer.from(`${JSON.stringify(payload)}\n`), content]),
            });
            const incomplete = await upload(bytes.subarray(0, 1));
            expect(incomplete.statusCode, incomplete.body).toBe(400);
            expect(await db.artifact.findUnique({ where: { id } })).toBeNull();
            const complete = await upload(bytes);
            expect(complete.statusCode, complete.body).toBe(200);
            expect(complete.json()).toMatchObject({ id, bodyVersion: 1, encryptionMode: 'plain' });
            expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}/blobs/${blobId}`, headers: headers(owner.id) })).json())
                .toEqual({ blobId, content: { t: 'plain', v: privacyKit.encodeBase64(bytes) } });
        });
    });

    it('stages request-bound conversion bytes only for their owner and cancels finalized stage custody', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const other = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const blobId = crypto.randomUUID();
        const source = Uint8Array.of(0, 255, 12);
        const target = Uint8Array.of(4, 0, 255, 17);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            expect((await app.inject({ method: 'POST', url: '/v1/artifacts/content/binary', headers: headers(owner.id), payload: {
                id, header: encodePlainArtifactStoredContent({ title: 'Stage' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                body: encodePlainArtifactStoredContent({ body: { blobId, mime: 'application/octet-stream', sizeBytes: source.length,
                    sha256: createHash('sha256').update(source).digest('hex') } }),
                blob: { blobId, content: { t: 'plain', v: privacyKit.encodeBase64(source) } },
            } })).statusCode).toBe(200);
            const metadata = { kind: 'encryption-conversion', artifactId: id, blobId, t: 'encrypted', sizeBytes: target.length };
            const upload = (accountId: string) => app.inject({ method: 'POST', url: '/v1/artifacts/content/upload',
                headers: { ...headers(accountId), 'content-type': 'application/vnd.happier.artifact-upload-v1' },
                payload: Buffer.concat([Buffer.from(`${JSON.stringify(metadata)}\n`), target]),
            });
            expect((await upload(other.id)).statusCode).toBe(404);
            const staged = await upload(owner.id);
            expect(staged.statusCode, staged.body).toBe(200);
            const stage = staged.json() as { uploadId: string; contentSha256: string; t: string };
            expect(stage).toMatchObject({ t: 'encrypted', contentSha256: createHash('sha256').update(target).digest('hex') });
            expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}/blobs/${blobId}`, headers: headers(owner.id) })).json())
                .toEqual({ blobId, content: { t: 'plain', v: privacyKit.encodeBase64(source) } });
            expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(1);
            expect((await app.inject({ method: 'DELETE', url: `/v1/artifacts/content/uploads/${stage.uploadId}`, headers: headers(other.id) })).statusCode).toBe(200);
            expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(1);
            expect((await app.inject({ method: 'DELETE', url: `/v1/artifacts/content/uploads/${stage.uploadId}`, headers: headers(owner.id) })).statusCode).toBe(200);
            expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);
        });
    });

    it('cancels an unacknowledged conversion stage when the HTTP connection closes during private finalization', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const blobId = crypto.randomUUID();
        let closed!: () => void;
        const socketClosed = new Promise<void>(resolve => { closed = resolve; });
        await withAuthenticatedTestApp(app => {
            app.addHook('onRequest', (request: { url: string }, reply: { raw: import('node:http').ServerResponse }, done: () => void) => {
                if (request.url === '/v1/artifacts/content/upload') reply.raw.once('close', () => {
                    if (!reply.raw.writableFinished) closed();
                });
                done();
            });
            artifactsRoutes(app);
        }, async app => {
            const source = Uint8Array.of(0, 255, 12);
            expect((await app.inject({ method: 'POST', url: '/v1/artifacts/content/binary', headers: headers(owner.id), payload: {
                id, header: encodePlainArtifactStoredContent({ title: 'Cancel stage' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                body: encodePlainArtifactStoredContent({ body: { blobId, mime: 'application/octet-stream', sizeBytes: source.length,
                    sha256: createHash('sha256').update(source).digest('hex') } }), blob: { blobId, content: { t: 'plain', v: privacyKit.encodeBase64(source) } },
            } })).statusCode).toBe(200);
            let release!: () => void;
            let entered!: () => void;
            let storageKey = '';
            const paused = new Promise<void>(resolve => { release = resolve; });
            const writing = new Promise<void>(resolve => { entered = resolve; });
            const write = privateFiles.writePrivateFile;
            const boundary = vi.spyOn(privateFiles, 'writePrivateFile').mockImplementationOnce(async (key, content) => {
                storageKey = key;
                entered();
                await paused;
                await write(key, content);
            });
            const endpoint = await app.listen({ host: '127.0.0.1', port: 0 });
            const client = requestHttp(`${endpoint}/v1/artifacts/content/upload`, { method: 'POST',
                headers: { ...headers(owner.id), 'content-type': 'application/vnd.happier.artifact-upload-v1' },
            });
            client.on('error', () => { /* Destroyed transport is the exercised external boundary. */ });
            client.end(Buffer.concat([Buffer.from(`${JSON.stringify({ kind: 'encryption-conversion', artifactId: id, blobId,
                t: 'encrypted', sizeBytes: 3 })}\n`), Buffer.from([4, 0, 255])]));
            try {
                await writing;
                expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(1);
                client.destroy();
                await socketClosed;
                release();
                await vi.waitFor(async () => { expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0); });
                await expect(readPrivateFile(storageKey)).rejects.toThrow();
            } finally { release(); client.destroy(); boundary.mockRestore(); }
        });
    });

    it.each(['retry', 'erase'] as const)('keeps rejected upload custody without an Artifact parent until private deletion succeeds ($0)', async recovery => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const blobId = crypto.randomUUID();
        const bytes = Uint8Array.of(0, 255, 12);
        const header = encodePlainArtifactStoredContent({ title: 'Rejected upload' });
        const payload = { id, header, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            body: encodePlainArtifactStoredContent({ body: { blobId, mime: 'application/octet-stream', sizeBytes: bytes.length,
                sha256: createHash('sha256').update(bytes).digest('hex') } }),
            blob: { blobId, content: { t: 'plain' as const, v: privacyKit.encodeBase64(bytes) } } };
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            // The limit drops while the bytes are being stored, so the commit refuses an upload that already has custody.
            const write = privateFiles.writePrivateFile;
            const storing = vi.spyOn(privateFiles, 'writePrivateFile').mockImplementationOnce(async (key, content) => {
                await write(key, content);
                process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES = '1';
            });
            const deletion = vi.spyOn(privateFiles, 'deletePrivateFile').mockRejectedValueOnce(new Error('Storage unavailable'));
            try {
                const refused = await app.inject({ method: 'POST', url: '/v1/artifacts/content/binary', headers: headers(owner.id), payload });
                expect(refused.statusCode, refused.body).toBe(413);
                expect(refused.json()).toMatchObject({ budget: 'document', limitBytes: 1 });
                expect(await db.artifact.findUnique({ where: { id } })).toBeNull();
                expect(await db.artifactBlob.findUnique({ where: { id: blobId } })).toBeNull();
                const custody = await db.uploadedFile.findMany({ where: { accountId: owner.id } });
                expect(custody).toHaveLength(1);
                await expect(readPrivateFile(custody[0]!.path)).resolves.toBeInstanceOf(Uint8Array);
                if (recovery === 'erase') {
                    await expect(deleteAccountForErasure({ accountId: owner.id })).resolves.toMatchObject({ status: 'deleted' });
                    await expect(readPrivateFile(custody[0]!.path)).rejects.toThrow();
                    expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);
                    return;
                }
                delete process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES;
                expect((await app.inject({ method: 'POST', url: '/v1/artifacts/content/binary', headers: headers(owner.id), payload })).statusCode).toBe(200);
                expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);
                await expect(readPrivateFile(custody[0]!.path)).rejects.toThrow();
                expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}/blobs/${blobId}`, headers: headers(owner.id) })).json())
                    .toEqual({ blobId, content: { t: 'plain', v: privacyKit.encodeBase64(bytes) } });
            } finally { storing.mockRestore(); deletion.mockRestore(); }
        });
    });

    it('refuses the predecessor E2EE body-only mutation of a file, preserves header-only writes and allows explicit file-to-text replacement', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
        const id = crypto.randomUUID();
        const blobId = crypto.randomUUID();
        const bytes = Uint8Array.of(0, 255, 12);
        const encoded = privacyKit.encodeBase64(bytes);
        const encryptedKey = privacyKit.encodeBase64(new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
            purpose: 'artifact',
            suite: 'legacy',
            dataKey: tweetnacl.randomBytes(32), recipientPublicKey: owner.contentPublicKey!, randomBytes: tweetnacl.randomBytes,
        })));
        const ciphertext = privacyKit.encodeBase64(Uint8Array.of(2, 0, 3));
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            expect((await app.inject({ method: 'POST', url: '/v1/artifacts/content/binary', headers: headers(owner.id), payload: {
                id, header: ciphertext, body: ciphertext, dataEncryptionKey: encryptedKey,
                blob: { blobId, content: { t: 'encrypted', c: encoded } },
            } })).statusCode).toBe(200);
            // The predecessor producer sends only these body/CAS fields. Ciphertext is intentionally opaque at this owner.
            const legacy = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(owner.id),
                payload: { body: ciphertext, expectedBodyVersion: 1 } });
            expect(legacy.statusCode).toBe(409);
            expect(legacy.json()).toEqual({ error: 'artifact_binary_content_requires_explicit_update' });
            expect(await db.artifact.findUnique({ where: { id } })).toMatchObject({ currentBlobId: blobId, bodyVersion: 1 });
            expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(owner.id),
                payload: { header: ciphertext, expectedHeaderVersion: 1 } })).statusCode).toBe(200);
            expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}/content/binary`, headers: headers(owner.id),
                payload: { body: ciphertext, expectedHeaderVersion: 2, expectedBodyVersion: 1, blob: null } })).statusCode).toBe(200);
            expect(await db.artifact.findUnique({ where: { id } })).toMatchObject({ currentBlobId: null, bodyVersion: 2 });
            expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}/blobs/${blobId}`, headers: headers(owner.id) })).json())
                .toEqual({ blobId, content: { t: 'encrypted', c: encoded } });
        });
    });

    it('admits same-size binary replacement at the retention-zero cap and retries cleanup after the deleted file loses its acknowledgement', async () => {
        process.env.HAPPIER_ARTIFACT_REVISION_RETENTION_COUNT = '0';
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const firstId = crypto.randomUUID();
        const nextId = crypto.randomUUID();
        const bytes = Uint8Array.of(1, 0, 255, 0);
        const header = encodePlainArtifactStoredContent({ title: 'Quota replacement' });
        const binaryBody = (blobId: string) => encodePlainArtifactStoredContent({ body: { blobId, mime: 'application/octet-stream',
            sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            expect((await app.inject({ method: 'POST', url: '/v1/artifacts/content/binary', headers: headers(owner.id), payload: {
                id, header, body: binaryBody(firstId), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                blob: { blobId: firstId, content: { t: 'plain', v: privacyKit.encodeBase64(bytes) } },
            } })).statusCode).toBe(200);
            const initial = await db.artifact.findUniqueOrThrow({ where: { id } });
            const originalBlob = await db.artifactBlob.findUniqueOrThrow({ where: { id: firstId } });
            const usage = () => app.inject({ method: 'GET', url: '/v1/artifacts/storage/usage', headers: headers(owner.id) });
            const initialBytes = (await usage()).json().usedBytes;
            process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES = String(initialBytes);
            const deletePrivateFile = privateFiles.deletePrivateFile;
            const deletion = vi.spyOn(privateFiles, 'deletePrivateFile').mockImplementationOnce(async key => {
                await deletePrivateFile(key);
                throw new Error('Lost storage deletion acknowledgement');
            });
            try {
                // Admission must not demand steady-state old+new replacement headroom.
                const replacement = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}/content/binary`, headers: headers(owner.id), payload: {
                    body: binaryBody(nextId), expectedBodyVersion: 1,
                    blob: { blobId: nextId, content: { t: 'plain', v: privacyKit.encodeBase64(bytes) } },
                } });
                // The committed head keeps its acknowledgement; the existing
                // orphan row owns retryable physical cleanup after commit.
                expect(replacement.statusCode).toBe(200);
                expect(replacement.json()).toMatchObject({ success: true });
                expect((await db.artifact.findUniqueOrThrow({ where: { id } })).currentBlobId).toBe(nextId);
                expect(await db.artifactBlob.findUnique({ where: { id: firstId } })).not.toBeNull();
                expect((await usage()).json().usedBytes).toBe(initialBytes + Number(originalBlob.storedSizeBytes));
                expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}/blobs/${firstId}`, headers: headers(owner.id) })).statusCode).toBe(404);
                await expect(readPrivateFile(originalBlob.storageKey)).rejects.toThrow();
                const retainedFile = () => app.inject({ method: 'GET', url: `/v1/artifacts/${id}/blobs/${nextId}`, headers: headers(owner.id) });
                expect((await retainedFile()).json()).toEqual({ blobId: nextId, content: { t: 'plain', v: privacyKit.encodeBase64(bytes) } });
                // The next authorized mutation reconciles the retained cleanup row.
                expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(owner.id), payload: {
                    header, expectedHeaderVersion: initial.headerVersion,
                } })).statusCode).toBe(200);
                expect(await db.artifactBlob.findUnique({ where: { id: firstId } })).toBeNull();
                await expect(readPrivateFile(originalBlob.storageKey)).rejects.toThrow();
                expect((await usage()).json().usedBytes).toBe(initialBytes);
                expect((await retainedFile()).json()).toEqual({ blobId: nextId, content: { t: 'plain', v: privacyKit.encodeBase64(bytes) } });
            } finally { deletion.mockRestore(); }
        });
    });

    it('reports byte counters outside the wire integer range as typed unavailable, never a rounded success', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        await db.artifact.create({ data: { id, accountId: owner.id, header: new Uint8Array(), body: new Uint8Array(),
            dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER) } });
        // The persistent metadata boundary can represent a remote object's size without allocating its bytes.
        await db.artifactBlob.create({ data: { id: crypto.randomUUID(), artifactId: id, storageKey: `artifacts/${id}/large`,
            encryptionMode: 'plain', storedSizeBytes: BigInt(Number.MAX_SAFE_INTEGER) + 1n } });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const response = await app.inject({ method: 'GET', url: '/v1/artifacts/storage/usage', headers: headers(owner.id) });
            expect(response.statusCode).toBe(503);
            expect(response.json()).toEqual({ error: 'storage_size_out_of_range' });
        });
    });

    it('hides a deleting artifact and retains private cleanup coordinates when deletion fails, then retries successfully', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const blobId = crypto.randomUUID();
        const bytes = Uint8Array.of(0, 255, 12);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            expect((await app.inject({ method: 'POST', url: '/v1/artifacts/content/binary', headers: headers(owner.id), payload: {
                id, header: encodePlainArtifactStoredContent({ title: 'Delete retry' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                body: encodePlainArtifactStoredContent({ body: { blobId, mime: 'application/octet-stream', sizeBytes: bytes.length,
                    sha256: createHash('sha256').update(bytes).digest('hex') } }),
                blob: { blobId, content: { t: 'plain', v: privacyKit.encodeBase64(bytes) } },
            } })).statusCode).toBe(200);
            const original = await db.artifactBlob.findUniqueOrThrow({ where: { id: blobId } });
            const usage = () => app.inject({ method: 'GET', url: '/v1/artifacts/storage/usage', headers: headers(owner.id) });
            const originalBytes = (await usage()).json().usedBytes;
            const deletion = vi.spyOn(privateFiles, 'deletePrivateFile').mockRejectedValueOnce(new Error('Storage unavailable'));
            try {
                expect((await app.inject({ method: 'DELETE', url: `/v1/artifacts/${id}`, headers: headers(owner.id) })).statusCode).toBe(500);
                expect(await db.artifactBlob.findUnique({ where: { id: blobId } })).toMatchObject({ storageKey: original.storageKey });
                expect((await usage()).json().usedBytes).toBe(originalBytes);
                expect((await app.inject({ method: 'GET', url: '/v1/artifacts', headers: headers(owner.id) })).json()).toEqual([]);
                expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: headers(owner.id) })).statusCode).toBe(404);
                expect((await app.inject({ method: 'GET', url: `/v1/artifacts/${id}/blobs/${blobId}`, headers: headers(owner.id) })).statusCode).toBe(404);
                expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers: headers(owner.id), payload: {
                    body: body('resurrect'), expectedBodyVersion: 1,
                } })).statusCode).toBe(404);
                expect((await app.inject({ method: 'DELETE', url: `/v1/artifacts/${id}`, headers: headers(owner.id) })).statusCode).toBe(200);
                expect(await db.artifact.findUnique({ where: { id } })).toBeNull();
                expect((await usage()).json().usedBytes).toBe(0);
                await expect(readPrivateFile(original.storageKey)).rejects.toThrow();
            } finally { deletion.mockRestore(); }
        });
    });

    it('charges only remaining physical bytes after partial retired-artifact cleanup and resumes the exact remaining objects', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const bytes = Uint8Array.of(0, 255, 12);
        const referenceBody = (blobId: string) => encodePlainArtifactStoredContent({ body: { blobId,
            mime: 'application/octet-stream', sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } });
        const firstId = crypto.randomUUID();
        const secondId = crypto.randomUUID();
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            expect((await app.inject({ method: 'POST', url: '/v1/artifacts/content/binary', headers: headers(owner.id), payload: {
                id, header: encodePlainArtifactStoredContent({ title: 'Partial cleanup' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                body: referenceBody(firstId), blob: { blobId: firstId, content: { t: 'plain', v: privacyKit.encodeBase64(bytes) } },
            } })).statusCode).toBe(200);
            expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}/content/binary`, headers: headers(owner.id), payload: {
                body: referenceBody(secondId), expectedBodyVersion: 1,
                blob: { blobId: secondId, content: { t: 'plain', v: privacyKit.encodeBase64(bytes) } },
            } })).statusCode).toBe(200);
            const blobs = await db.artifactBlob.findMany({ where: { artifactId: id }, orderBy: { id: 'asc' } });
            expect(blobs).toHaveLength(2);
            const usage = () => app.inject({ method: 'GET', url: '/v1/artifacts/storage/usage', headers: headers(owner.id) });
            const initialBytes = (await usage()).json().usedBytes;
            const realDelete = privateFiles.deletePrivateFile;
            const deletion = vi.spyOn(privateFiles, 'deletePrivateFile')
                .mockImplementationOnce(realDelete).mockRejectedValueOnce(new Error('Storage unavailable'));
            try {
                expect((await app.inject({ method: 'DELETE', url: `/v1/artifacts/${id}`, headers: headers(owner.id) })).statusCode).toBe(500);
                expect(await db.artifactBlob.findMany({ where: { artifactId: id }, select: { id: true } })).toEqual([{ id: blobs[1]!.id }]);
                expect((await usage()).json().usedBytes).toBe(initialBytes - Number(blobs[0]!.storedSizeBytes));
                await expect(readPrivateFile(blobs[0]!.storageKey)).rejects.toThrow();
                await expect(readPrivateFile(blobs[1]!.storageKey)).resolves.toBeInstanceOf(Uint8Array);
                expect((await app.inject({ method: 'DELETE', url: `/v1/artifacts/${id}`, headers: headers(owner.id) })).statusCode).toBe(200);
                await expect(readPrivateFile(blobs[1]!.storageKey)).rejects.toThrow();
                expect((await usage()).json().usedBytes).toBe(0);
            } finally { deletion.mockRestore(); }
        });
    });

    it("erases current and retained private artifact objects through physical Account erasure", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const id = crypto.randomUUID();
        const blobId = crypto.randomUUID();
        const bytes = Uint8Array.of(1, 255, 0);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            expect((await app.inject({ method: "POST", url: "/v1/artifacts/content/binary", headers: headers(owner.id), payload: {
                id, header: encodePlainArtifactStoredContent({ title: "Erase" }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                body: encodePlainArtifactStoredContent({ body: { blobId, mime: "application/octet-stream", sizeBytes: bytes.length,
                    sha256: createHash("sha256").update(bytes).digest("hex") } }),
                blob: { blobId, content: { t: "plain", v: privacyKit.encodeBase64(bytes) } },
            } })).statusCode).toBe(200);
            expect((await app.inject({ method: "POST", url: `/v1/artifacts/${id}/content/binary`, headers: headers(owner.id),
                payload: { body: body("text"), expectedBodyVersion: 1, blob: null } })).statusCode).toBe(200);
            const blob = await db.artifactBlob.findUniqueOrThrow({ where: { id: blobId } });
            await expect(readPrivateFile(blob.storageKey)).resolves.toBeInstanceOf(Uint8Array);
            await expect(deleteAccountForErasure({ accountId: owner.id })).resolves.toMatchObject({ status: "deleted" });
            expect(await db.artifactBlob.count({ where: { artifactId: id } })).toBe(0);
            await expect(readPrivateFile(blob.storageKey)).rejects.toThrow();
        });
    });

    it("rejects mode mismatches and counts each retained blob once under the document budget, then removes expired bytes", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const id = crypto.randomUUID();
        const blobId = crypto.randomUUID();
        const bytes = Uint8Array.of(1, 0, 255, 0);
        const reference = { blobId, mime: "application/octet-stream", sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
        const binaryBody = encodePlainArtifactStoredContent({ body: reference });
        const header = encodePlainArtifactStoredContent({ title: "Budget" });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const create = (content: { t: "plain"; v: string } | { t: "encrypted"; c: string }) => app.inject({ method: "POST", url: "/v1/artifacts/content/binary",
                headers: headers(owner.id), payload: { id, header, body: binaryBody, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, blob: { blobId, content } } });
            expect((await create({ t: "encrypted", c: privacyKit.encodeBase64(bytes) })).statusCode).toBe(400);
            expect(await db.artifact.count({ where: { id } })).toBe(0);
            expect((await create({ t: "plain", v: privacyKit.encodeBase64(bytes) })).statusCode).toBe(200);
            const original = await db.artifact.findUniqueOrThrow({ where: { id } });
            const blob = await db.artifactBlob.findUniqueOrThrow({ where: { id: blobId } });
            const usage = () => app.inject({ method: "GET", url: "/v1/artifacts/storage/usage", headers: headers(owner.id) });
            const initialBytes = (await usage()).json().usedBytes;
            expect(initialBytes).toBe(original.header.byteLength + original.body.byteLength + Number(blob.storedSizeBytes));
            // Reusing a blob retains another body reference, never another physical byte charge.
            expect((await app.inject({ method: "POST", url: `/v1/artifacts/${id}/content/binary`, headers: headers(owner.id), payload: {
                body: binaryBody, expectedBodyVersion: 1, blob: { blobId },
            } })).statusCode).toBe(200);
            expect((await usage()).json().usedBytes).toBe(initialBytes + original.body.byteLength);
            process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES = String(initialBytes + original.body.byteLength);
            const deniedId = crypto.randomUUID();
            expect((await app.inject({ method: "POST", url: `/v1/artifacts/${id}/content/binary`, headers: headers(owner.id), payload: {
                body: encodePlainArtifactStoredContent({ body: { ...reference, blobId: deniedId } }), expectedBodyVersion: 2,
                blob: { blobId: deniedId, content: { t: "plain", v: privacyKit.encodeBase64(bytes) } },
            } })).statusCode).toBe(413);
            expect(await db.artifactBlob.count({ where: { artifactId: id } })).toBe(1);
            expect((await db.artifact.findUniqueOrThrow({ where: { id } })).bodyVersion).toBe(2);
            delete process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES;
            process.env.HAPPIER_ARTIFACT_REVISION_RETENTION_COUNT = "0";
            expect((await app.inject({ method: "POST", url: `/v1/artifacts/${id}/content/binary`, headers: headers(owner.id), payload: {
                body: body("text"), expectedBodyVersion: 2, blob: null,
            } })).statusCode).toBe(200);
            expect(await db.artifactBlob.count({ where: { artifactId: id } })).toBe(0);
            await expect(readPrivateFile(blob.storageKey)).rejects.toThrow();
        });
    });

    it.each(["plain", "e2ee"] as const)("round trips private %s blobs with current grants, retains and restores bytes, and physically deletes them", async mode => {
        const owner = await db.account.create({ data: { encryptionMode: mode, ...(mode === "e2ee" ? createSignedAccountContentBinding() : {}) } });
        const stranger = await db.account.create({ data: { encryptionMode: "plain" } });
        const id = crypto.randomUUID();
        const blobId = crypto.randomUUID();
        const bytes = Uint8Array.of(0, 255, 0, 12, 33);
        const encoded = privacyKit.encodeBase64(bytes);
        const content = mode === "plain" ? { t: "plain", v: encoded } : { t: "encrypted", c: encoded };
        const key = mode === "plain" ? ARTIFACT_PLAIN_DATA_KEY_MARKER : privacyKit.encodeBase64(new Uint8Array(sealEncryptedDataKeyEnvelopeV1({
            purpose: 'artifact',
            suite: 'legacy',
            dataKey: tweetnacl.randomBytes(32), recipientPublicKey: owner.contentPublicKey!, randomBytes: tweetnacl.randomBytes,
        })));
        const reference = { blobId, mime: "application/octet-stream", sizeBytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") };
        const header = mode === "plain" ? encodePlainArtifactStoredContent({ title: "File" }) : privacyKit.encodeBase64(Uint8Array.of(1));
        const binaryBody = mode === "plain" ? encodePlainArtifactStoredContent({ body: reference }) : privacyKit.encodeBase64(Uint8Array.of(2));
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const create = await app.inject({ method: "POST", url: "/v1/artifacts/content/binary", headers: headers(owner.id),
                payload: { id, header, body: binaryBody, dataEncryptionKey: key, blob: { blobId, content } } });
            expect(create.statusCode).toBe(200);
            const get = () => app.inject({ method: "GET", url: `/v1/artifacts/${id}/blobs/${blobId}`, headers: headers(owner.id) });
            expect((await get()).json()).toEqual({ blobId, content });
            expect((await app.inject({ method: "GET", url: `/v1/artifacts/${id}/blobs/${blobId}`, headers: headers(stranger.id) })).statusCode).toBe(404);
            const blob = await db.artifactBlob.findUniqueOrThrow({ where: { id: blobId } });
            const persisted = await readPrivateFile(blob.storageKey);
            if (mode === "plain") expect(new Uint8Array(persisted)).not.toEqual(bytes);
            else expect(new Uint8Array(persisted)).toEqual(bytes);
            const artifact = await db.artifact.findUniqueOrThrow({ where: { id } });
            const usedBytes = artifact.header.byteLength + artifact.body.byteLength + Number(blob.storedSizeBytes);
            expect((await app.inject({ method: "GET", url: "/v1/artifacts/storage/usage", headers: headers(owner.id) })).json().usedBytes).toBe(usedBytes);
            const replacementBody = mode === "plain" ? body("text") : privacyKit.encodeBase64(Uint8Array.of(3));
            expect((await app.inject({ method: "POST", url: `/v1/artifacts/${id}/content/binary`, headers: headers(owner.id),
                payload: { body: replacementBody, expectedHeaderVersion: 1, expectedBodyVersion: 1, blob: null } })).statusCode).toBe(200);
            expect((await get()).json()).toEqual({ blobId, content });
            const restoredBody = mode === "plain" ? encodePlainArtifactStoredContent({ body: reference })
                : privacyKit.encodeBase64(Uint8Array.of(4, 5));
            const restore = (overrides: Readonly<Record<string, unknown>> = {}) => app.inject({ method: "POST",
                url: `/v1/artifacts/${id}/revisions/1/restore`, headers: headers(owner.id),
                payload: { header, body: restoredBody, expectedHeaderVersion: 1, expectedBodyVersion: 2, ...overrides } });
            const history = `/v1/artifacts/${id}/revisions`;
            const selected = await app.inject({ method: 'GET', url: `${history}/1`, headers: headers(owner.id) });
            expect(selected.statusCode, selected.body).toBe(200);
            const inventory = await app.inject({ method: 'GET', url: history, headers: headers(owner.id) });
            expect(selected.json()).toEqual(inventory.json().revisions[0]);
            expect((await app.inject({ method: 'GET', url: `${history}/1`, headers: headers(stranger.id) })).statusCode).toBe(404);
            expect((await app.inject({ method: 'GET', url: `${history}/100`, headers: headers(owner.id) })).statusCode).toBe(404);
            const beforeRestore = await db.artifact.findUniqueOrThrow({ where: { id } });
            const retainedBeforeRestore = await db.artifactRevision.count({ where: { artifactId: id } });
            const invalidBody = mode === "plain" ? body('different content') : body('plain content');
            expect((await restore({ body: invalidBody })).statusCode).toBe(400);
            expect((await restore({ expectedBodyVersion: 1 })).json()).toMatchObject({ success: false, error: 'version-mismatch' });
            expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}/revisions/100/restore`, headers: headers(owner.id),
                payload: { header, body: restoredBody, expectedHeaderVersion: 1, expectedBodyVersion: 2 } })).statusCode).toBe(404);
            process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES = '1';
            expect((await restore()).statusCode).toBe(413);
            delete process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES;
            expect(await db.artifact.findUniqueOrThrow({ where: { id } })).toEqual(beforeRestore);
            expect(await db.artifactRevision.count({ where: { artifactId: id } })).toBe(retainedBeforeRestore);
            const restored = await restore();
            expect(restored.statusCode, restored.body).toBe(200);
            expect((await db.artifact.findUniqueOrThrow({ where: { id } })).currentBlobId).toBe(blobId);
            const head = (await app.inject({ method: 'GET', url: `/v1/artifacts/${id}`, headers: headers(owner.id) })).json();
            expect(head).toMatchObject({ headerVersion: 2, bodyVersion: 3, body: restoredBody });
            expect(restored.json()).toMatchObject({ success: true, persisted: { seq: head.seq, updatedAt: head.updatedAt } });
            expect((await get()).json()).toEqual({ blobId, content });
            // A reused id must never overwrite the object retained by a prior save.
            expect((await app.inject({ method: "POST", url: `/v1/artifacts/${id}/content/binary`, headers: headers(owner.id), payload: {
                body: binaryBody, expectedHeaderVersion: 2, expectedBodyVersion: 3, blob: { blobId, content: mode === "plain" ? { t: "plain", v: "AA==" } : { t: "encrypted", c: "AA==" } },
            } })).statusCode).toBe(400);
            expect((await get()).json()).toEqual({ blobId, content });
            expect((await app.inject({ method: "DELETE", url: `/v1/artifacts/${id}`, headers: headers(owner.id) })).statusCode).toBe(200);
            expect(await db.artifactBlob.count({ where: { artifactId: id } })).toBe(0);
            await expect(readPrivateFile(blob.storageKey)).rejects.toThrow();
        });
    });

    it.each(['text', 'pdf'] as const)('lists retained %s bodies with their stored sizes and preserves missing-document refusals', async kind => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const stranger = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const content = Uint8Array.of(37, 80, 68, 70, 45, 49);
            const blobId = crypto.randomUUID();
            const initialBody = kind === 'text' ? body('first') : encodePlainArtifactStoredContent({ body: {
                blobId, mime: 'application/pdf', sizeBytes: content.length,
                sha256: createHash('sha256').update(content).digest('hex'),
            } });
            const created = await app.inject({ method: 'POST',
                url: kind === 'text' ? '/v1/artifacts' : '/v1/artifacts/content/binary', headers: headers(owner.id), payload: {
                    id, header: encodePlainArtifactStoredContent({ title: 'Revision inventory' }), body: initialBody,
                    dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    provenance: plainDetails(id, 1, { projectKey: '/private/project' }),
                    ...(kind === 'pdf' ? { blob: { blobId, content: { t: 'plain', v: privacyKit.encodeBase64(content) } } } : {}),
                } });
            expect(created.statusCode, created.body).toBe(200);
            expect((await app.inject({ method: 'POST', url: kind === 'text' ? `/v1/artifacts/${id}` : `/v1/artifacts/${id}/content/binary`, headers: headers(owner.id),
                payload: { body: body('second'), expectedBodyVersion: 1, ...(kind === 'pdf' ? { blob: null } : {}) } })).statusCode).toBe(200);
            expect((await app.inject({ url: `/v1/artifacts/${id}`, headers: headers(owner.id) })).statusCode).toBe(200);
            const stored = await db.artifactRevision.findUniqueOrThrow({ where: { artifactId_bodyVersion: { artifactId: id, bodyVersion: 1 } } });
            const list = await app.inject({ url: `/v1/artifacts/${id}/revisions`, headers: headers(owner.id) });
            expect(list.statusCode, list.body).toBe(200);
            const blobBytes = kind === 'pdf'
                ? Number((await db.artifactBlob.findUniqueOrThrow({ where: { id: blobId } })).storedSizeBytes) : 0;
            const sizeBytes = stored.body.byteLength + blobBytes;
            expect(stored.provenance?.byteLength).toBeGreaterThan(0);
            expect.soft(list.json().revisions).toEqual([expect.objectContaining({ bodyVersion: 1, body: initialBody, sizeBytes })]);
            const inventory = await app.inject({ url: `/v1/artifacts/${id}/revisions?projection=headers`, headers: headers(owner.id) });
            expect.soft(inventory.json().revisions).toEqual([expect.objectContaining({ bodyVersion: 1, sizeBytes })]);
            const retained = await app.inject({ url: `/v1/artifacts/${id}/revisions/1`, headers: headers(owner.id) });
            expect.soft(retained.json()).toMatchObject({ bodyVersion: 1, sizeBytes });
            const head = await app.inject({ url: `/v1/artifacts/${id}/revisions/2`, headers: headers(owner.id) });
            const storedHead = await db.artifact.findUniqueOrThrow({ where: { id }, select: { body: true } });
            expect.soft(head.json()).toMatchObject({ bodyVersion: 2, sizeBytes: storedHead.body.byteLength });
            expect((await app.inject({ url: `/v1/artifacts/${id}/revisions`, headers: headers(stranger.id) })).statusCode).toBe(404);
            expect((await app.inject({ method: 'DELETE', url: `/v1/artifacts/${id}`, headers: headers(owner.id) })).statusCode).toBe(200);
            expect((await app.inject({ url: `/v1/artifacts/${id}/revisions`, headers: headers(owner.id) })).statusCode).toBe(404);
        });
    });

    async function setArtifactSaveTime(id: string, seconds: number) {
        const epoch = Date.UTC(2026, 0, 10);
        return (await db.artifact.update({ where: { id }, data: { updatedAt: new Date(epoch + seconds * 1000) },
            select: { updatedAt: true } })).updatedAt;
    }

    it.each([
        { saves: 30, interval: 5 },
        { saves: 60, interval: 10 },
    ])('restores the hour-old version after $saves saves $interval seconds apart', async ({ saves, interval }) => {
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const id = crypto.randomUUID();
            const url = `/v1/artifacts/${id}`;
            const requestHeaders = headers(owner.id);
            const header = encodePlainArtifactStoredContent({ title: 'Burst history' });
            expect((await app.inject({ method: 'POST', url: '/v1/artifacts', headers: requestHeaders, payload: {
                id, header, body: body('before the burst'), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            } })).statusCode).toBe(200);
            for (let version = 1; version <= saves; version++) {
                await setArtifactSaveTime(id, version === 1 ? -3600 : (version - 2) * interval);
                expect((await app.inject({ method: 'POST', url, headers: requestHeaders, payload: {
                    body: body(String(version + 1)), expectedBodyVersion: version,
                } })).statusCode).toBe(200);
            }
            const list = (await app.inject({ url: `${url}/revisions`, headers: requestHeaders })).json();
            expect(list.revisions).toHaveLength(10);
            expect(list.revisions.slice(0, 3).map((row: { bodyVersion: number }) => row.bodyVersion))
                .toEqual([saves, saves - 1, saves - 2]);
            const restored = await app.inject({ method: 'POST', url: `${url}/revisions/1/restore`, headers: requestHeaders, payload: {
                header, expectedHeaderVersion: 1, expectedBodyVersion: saves + 1,
            } });
            expect(restored.json()).toMatchObject({ success: true, bodyVersion: saves + 2 });
            expect((await app.inject({ url, headers: requestHeaders })).json().body).toBe(body('before the burst'));
        });
    });

    it.each([
        { label: 'a save six seconds before a burst', times: [-259200, -172800, -90000, -3600, -6,
            ...Array.from({ length: 30 }, (_, index) => index * 5)] },
        { label: 'several days of work', times: Array.from({ length: 100 }, (_, index) =>
            Math.floor(index / 20) * 23 * 3600 + (index % 20) * 60) },
    ])('keeps recent and older history after $label', async ({ times }) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const artifactId = crypto.randomUUID();
        const bytes = privacyKit.decodeBase64(body('saved content'));
        expect(await createArtifact({ artifactId, actorUserId: owner.id,
            header: privacyKit.decodeBase64(encodePlainArtifactStoredContent({ title: 'Spaced history' })),
            body: bytes, dataEncryptionKey: privacyKit.decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
        })).toMatchObject({ ok: true });
        for (const [index, time] of times.entries()) {
            await setArtifactSaveTime(artifactId, time);
            expect(await updateArtifact({ artifactId, actorUserId: owner.id,
                body: { expectedVersion: index + 1, bytes } })).toMatchObject({ ok: true });
        }
        const history = await db.artifactRevision.findMany({ where: { artifactId }, orderBy: { bodyVersion: 'desc' },
            select: { bodyVersion: true } });
        const versions = history.map(row => row.bodyVersion);
        expect(versions).toHaveLength(10);
        expect(versions.slice(0, 3)).toEqual([times.length, times.length - 1, times.length - 2]);
        if (times.length === 35) {
            expect(versions).toEqual(expect.arrayContaining([1, 2, 3, 4]));
        } else {
            const age = (version: number) => times[times.length - 1]! - times[version - 1]!;
            expect(versions.some(version => age(version) < 3600)).toBe(true);
            expect(versions.some(version => age(version) >= 3600 && age(version) < 86400)).toBe(true);
            expect(versions.some(version => age(version) >= 86400)).toBe(true);
        }
    });

    it('forecasts the bytes of thinned binary history and cleans up the discarded file', async () => {
        process.env.HAPPIER_ARTIFACT_REVISION_RETENTION_COUNT = '4';
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = crypto.randomUUID();
        const keptBlobId = crypto.randomUUID();
        const droppedBlobId = crypto.randomUUID();
        const blob = (blobId: string, bytes: Uint8Array) => ({
            body: encodePlainArtifactStoredContent({ body: { blobId, mime: 'application/octet-stream',
                sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') } }),
            blob: { blobId, content: { t: 'plain', v: privacyKit.encodeBase64(bytes) } },
        });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const requestHeaders = headers(owner.id);
            const url = `/v1/artifacts/${id}`;
            const usage = async () => (await app.inject({ url: '/v1/artifacts/storage/usage', headers: requestHeaders })).json().usedBytes;
            expect((await app.inject({ method: 'POST', url: '/v1/artifacts/content/binary', headers: requestHeaders, payload: {
                id, header: encodePlainArtifactStoredContent({ title: 'Thinning' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                ...blob(keptBlobId, Uint8Array.of(1)),
            } })).statusCode).toBe(200);
            const save = (expectedBodyVersion: number, content = { body: body('steady'), blob: null } as
                { body: string; blob: ReturnType<typeof blob>['blob'] | null }) => app.inject({
                method: 'POST', url: `${url}/content/binary`, headers: requestHeaders,
                payload: { expectedBodyVersion, ...content },
            });
            await setArtifactSaveTime(id, -3600);
            expect((await save(1, blob(droppedBlobId, new Uint8Array(1024)))).statusCode).toBe(200);
            for (let version = 2; version <= 4; version++) {
                await setArtifactSaveTime(id, (version - 2) * 5);
                expect((await save(version)).statusCode).toBe(200);
            }
            await setArtifactSaveTime(id, 15);
            const discarded = await db.artifactBlob.findUniqueOrThrow({ where: { id: droppedBlobId } });
            const oldRevision = await db.artifactRevision.findUniqueOrThrow({ where: { artifactId_bodyVersion: { artifactId: id, bodyVersion: 2 } } });
            const head = await db.artifact.findUniqueOrThrow({ where: { id } });
            const projectedBytes = (await usage()) + head.body.byteLength - oldRevision.body.byteLength - Number(discarded.storedSizeBytes);
            process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES = String(projectedBytes - 1);
            const denied = await save(5);
            expect(denied.statusCode, denied.body).toBe(413);
            expect(denied.json()).toMatchObject({ error: 'quota_exceeded', budget: 'document', usedBytes: projectedBytes });
            process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES = String(projectedBytes);
            const saved = await save(5);
            expect(saved.statusCode, saved.body).toBe(200);
            expect(await usage()).toBe(projectedBytes);
            expect((await db.artifactRevision.findMany({ where: { artifactId: id }, orderBy: { bodyVersion: 'desc' } }))
                .map(row => row.bodyVersion)).toEqual([5, 4, 3, 1]);
            await expect(readPrivateFile(discarded.storageKey)).rejects.toThrow();
            expect((await app.inject({ url: `${url}/blobs/${keptBlobId}`, headers: requestHeaders })).statusCode).toBe(200);
        });
    });

    it.each(['plain', 'e2ee'] as const)('names the writer in %s Design history while the Share roster includes them', async mode => {
        const { DESIGN_WORK_ARTIFACT_KIND_V1, deriveArtifactStoredKindV1 } = await import('@happier-dev/protocol/artifacts/artifactKindV1');
        const { ArtifactAccessGrantsListResponseV1Schema } = await import('@happier-dev/protocol/artifacts/artifactAccessV1');
        const { ArtifactRevisionHeadersResponseV1Schema, ArtifactRevisionListResponseV1Schema } =
            await import('@happier-dev/protocol/artifacts/artifactActionsV1');
        const { readArtifactHistoryAuthorV1 } = await import('@happier-dev/protocol/artifacts/artifactSavedByV1');
        const [owner, editor, viewer] = await Promise.all(['Design owner', 'Design editor', 'Design viewer'].map(async name => {
            if (mode === 'plain') return db.account.create({ data: { encryptionMode: mode, name } });
            const { id } = await createEnrolledE2eeFixtureAccount();
            return db.account.update({ where: { id }, data: { name } });
        }));
        await db.userRelationship.createMany({ data: [editor.id, viewer.id].map(toUserId => ({ fromUserId: owner.id, toUserId, status: 'friend' })) });
        const id = crypto.randomUUID();
        const url = `/v1/artifacts/${id}`;
        const artifactHeader = { kind: DESIGN_WORK_ARTIFACT_KIND_V1, title: 'Shared design' };
        const dataKey = tweetnacl.randomBytes(32);
        const ownerEnvelope = mode === 'e2ee' ? await sealEnrolledRecipientKey(owner.id, dataKey, 'artifact') : null;
        const storedBody = (text: string) => ownerEnvelope ? privacyKit.encodeBase64(Buffer.from(text)) : body(text);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: headers(owner.id), payload: {
                id, kind: deriveArtifactStoredKindV1(artifactHeader),
                header: ownerEnvelope ? privacyKit.encodeBase64(Buffer.from(JSON.stringify(artifactHeader))) : encodePlainArtifactStoredContent(artifactHeader),
                body: storedBody('Original'), dataEncryptionKey: ownerEnvelope?.encryptedDataKey ?? ARTIFACT_PLAIN_DATA_KEY_MARKER,
                expectedOwnerContentPublicKeyFingerprint: ownerEnvelope?.recipientContentPublicKeyFingerprint,
            } });
            expect(created.statusCode, created.body).toBe(200);
            const ownerHeaders = headers(owner.id);
            const editorGrant = { artifactId: id, principal: { kind: 'account', accountId: editor.id } };
            const share = async (accountId: string, accessLevel: 'edit' | 'view') => {
                const grant = await app.inject({ method: 'PUT', url: `${url}/access/grants`, headers: ownerHeaders,
                    payload: { artifactId: id, principal: { kind: 'account', accountId }, accessLevel } });
                expect(grant.statusCode, grant.body).toBe(200);
                if (!ownerEnvelope) return;
                const recipient = await sealEnrolledRecipientKey(accountId, dataKey, 'artifact');
                const commit = await app.inject({ method: 'POST', url: `${url}/access/key-envelopes`, headers: ownerHeaders, payload: {
                    artifactId: id, expectedDataEncryptionKey: ownerEnvelope.encryptedDataKey,
                    recipientKeyEnvelopes: [{ recipientAccountId: accountId, ...recipient }],
                } });
                expect(commit.statusCode, commit.body).toBe(200);
            };
            const save = async (accountId: string, expectedBodyVersion: number, text: string) => {
                const saved = await app.inject({ method: 'POST', url, headers: headers(accountId),
                    payload: { expectedBodyVersion, expectedHeaderVersion: 1, body: storedBody(text) } });
                expect(saved.statusCode, saved.body).toBe(200);
                expect(saved.json()).toMatchObject({ bodyVersion: expectedBodyVersion + 1 });
            };
            await share(editor.id, 'edit');
            await share(viewer.id, 'view');
            await save(editor.id, 1, 'Editor changes');
            await save(owner.id, 2, 'Owner changes');
            const revisionHeadersUrl = `${url}/revisions?projection=headers`;
            const authorFromHistory = (history: { historyWriters?: readonly { bodyVersion: number; displayName: string | null }[] }, bodyVersion = 2) =>
                readArtifactHistoryAuthorV1(history.historyWriters?.find(writer => writer.bodyVersion === bodyVersion));
            for (const reader of [owner, viewer]) {
                const roster = await app.inject({ url: `${url}/access/grants`, headers: headers(reader.id) });
                expect(roster.statusCode, roster.body).toBe(200);
                expect(ArtifactAccessGrantsListResponseV1Schema.parse(roster.json()).grants).toContainEqual(expect.objectContaining({
                    principal: editorGrant.principal, display: expect.objectContaining({ name: editor.name }),
                }));
                const history = await app.inject({ url: revisionHeadersUrl, headers: headers(reader.id) });
                expect(history.statusCode, history.body).toBe(200);
                const parsed = ArtifactRevisionHeadersResponseV1Schema.parse(history.json());
                expect(parsed.revisions).toContainEqual(expect.objectContaining({ bodyVersion: 2 }));
                expect.soft(authorFromHistory(parsed), `${reader.name} opens History`).toEqual({ kind: 'member', name: editor.name });
                if (reader === viewer) expect.soft(authorFromHistory(parsed, 1), 'the viewer sees whose Design it is').toEqual({ kind: 'member', name: owner.name });
            }
            const ownHistory = await app.inject({ url: `${url}/revisions`, headers: ownerHeaders });
            expect(ownHistory.statusCode, ownHistory.body).toBe(200);
            const history = ArtifactRevisionListResponseV1Schema.parse(ownHistory.json());
            expect(history.revisions).toContainEqual(expect.objectContaining({ bodyVersion: 2, body: storedBody('Editor changes') }));
            expect.soft(authorFromHistory(history)).toEqual({ kind: 'member', name: editor.name });

            const revoked = await app.inject({ method: 'DELETE', url: `${url}/access/grants`, headers: ownerHeaders, payload: editorGrant });
            expect(revoked.statusCode, revoked.body).toBe(200);
            expect((await app.inject({ url: revisionHeadersUrl, headers: headers(editor.id) })).statusCode).toBe(404);
            const reopened = await app.inject({ url: `${url}/revisions`, headers: { ...ownerHeaders, 'if-none-match': String(ownHistory.headers.etag) } });
            expect.soft(reopened.statusCode, reopened.body).toBe(200);
            if (reopened.statusCode === 200) expect(authorFromHistory(ArtifactRevisionListResponseV1Schema.parse(reopened.json()))).toEqual({ kind: 'user' });
        });
    });

    it('projects recorded writers for the saved body and the current Team audience', async () => {
        const { ArtifactRevisionListResponseV1Schema, ArtifactRevisionHeadersResponseV1Schema } =
            await import('@happier-dev/protocol/artifacts/artifactActionsV1');
        const makeAccount = (name: string) => db.account.create({ data: { encryptionMode: 'plain', name } });
        const [alice, bob, cara, outsider] = await Promise.all(['Alice', 'Bob', 'Cara', 'Outsider'].map(makeAccount));
        const team = await db.team.create({ data: { name: 'Editors', memberships: { create: [
            { accountId: alice.id, role: 'owner' }, { accountId: bob.id, role: 'member' }, { accountId: cara.id, role: 'member' },
        ] } } });
        const id = crypto.randomUUID();
        const url = `/v1/artifacts/${id}`;
        const header = encodePlainArtifactStoredContent({ kind: 'prompt_doc.v2', title: 'History' });
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const save = async (version: number, actor: string) => {
                const response = await app.inject({ method: 'POST', url: version === 1 ? '/v1/artifacts' : url, headers: headers(actor),
                    payload: version === 1 ? { id, header, body: body('First'), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER }
                        : { body: body(String(version)), expectedBodyVersion: version - 1 } });
                expect(response.statusCode, response.body).toBe(200);
                expect(response.json()).toMatchObject({ bodyVersion: version });
            };
            await save(1, alice.id);
            const share = await db.artifactGrant.create({ data: { principalKind: 'team', artifactId: id, teamId: team.id,
                accessLevel: 'edit', createdByAccountId: alice.id } });
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: outsider.id,
                accessLevel: 'view', createdByAccountId: alice.id } });
            await save(2, bob.id);
            await save(3, alice.id);
            const expectWriters = async (accountId: string, writers: unknown, projection?: 'headers') => {
                const read = await app.inject({ url: `${url}/revisions${projection ? '?projection=headers' : ''}`, headers: headers(accountId) });
                expect(read.statusCode, read.body).toBe(200);
                const schema = projection ? ArtifactRevisionHeadersResponseV1Schema : ArtifactRevisionListResponseV1Schema;
                const parsed = schema.parse(read.json());
                expect.soft(Reflect.get(parsed, 'historyWriters')).toEqual(writers);
                return read.headers.etag;
            };
            const member = (bodyVersion: number, displayName: string) => ({ bodyVersion, displayName });
            const self = (bodyVersion: number) => ({ bodyVersion, displayName: null });
            await expectWriters(cara.id, [member(3, 'Alice'), member(2, 'Bob'), member(1, 'Alice')]);
            await expectWriters(cara.id, [member(3, 'Alice'), member(2, 'Bob'), member(1, 'Alice')], 'headers');
            await expectWriters(outsider.id, undefined);
            await expectWriters(alice.id, [self(3), member(2, 'Bob'), self(1)]);
            await db.account.update({ where: { id: cara.id }, data: { encryptionMode: 'e2ee' } });
            await expectWriters(cara.id, [member(3, 'Alice'), member(2, 'Bob'), member(1, 'Alice')]);
            await db.account.update({ where: { id: cara.id }, data: { encryptionMode: 'plain' } });
            expect((await app.inject({ url: `${url}/revisions` })).statusCode).toBe(401);

            const restore = await app.inject({ method: 'POST', url: `${url}/revisions/2/restore`, headers: headers(bob.id),
                payload: { header, expectedHeaderVersion: 1, expectedBodyVersion: 3 } });
            expect(restore.json()).toMatchObject({ success: true, bodyVersion: 4 });
            const beforeRemoval = await expectWriters(cara.id, [member(4, 'Bob'), member(3, 'Alice'), member(2, 'Bob'), member(1, 'Alice')]);
            await db.teamMembership.deleteMany({ where: { teamId: team.id, accountId: bob.id } });
            const removal = await app.inject({ url: `${url}/revisions`, headers: { ...headers(cara.id), 'if-none-match': String(beforeRemoval) } });
            expect.soft(removal.statusCode).toBe(200);
            await expectWriters(cara.id, [member(3, 'Alice'), member(1, 'Alice')]);

            const previous = await db.artifactRevision.delete({ where: { artifactId_bodyVersion: { artifactId: id, bodyVersion: 1 } } });
            await db.artifactRevision.create({ data: { artifactId: id, bodyVersion: 1, body: previous.body, createdAt: previous.createdAt } });
            await expectWriters(cara.id, [member(3, 'Alice')]);
            await db.artifactGrant.delete({ where: { id: share.id } });
            await expectWriters(outsider.id, undefined);
        });
    });

    it("retains ten prior stored bodies, rejects stale restores, and restores through the normal update", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const stranger = await db.account.create({ data: { encryptionMode: "plain" } });
        const id = crypto.randomUUID();
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            expect((await app.inject({ method: "POST", url: "/v1/artifacts", headers: headers(owner.id), payload: {
                id, header: encodePlainArtifactStoredContent({ title: "History" }), body: body("1"),
                dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            } })).statusCode).toBe(200);
            const original = await db.artifact.findUniqueOrThrow({ where: { id } });
            for (let version = 1; version <= 12; version++) {
                const savedAt = await setArtifactSaveTime(id, version <= 3 ? (version - 4) * 3600 : (version - 4) * 5);
                expect((await app.inject({ method: "POST", url: `/v1/artifacts/${id}`, headers: headers(owner.id),
                    payload: { body: body(String(version + 1)), expectedBodyVersion: version,
                        ...(version === 2 || version === 12 ? { provenance: plainDetails(id, version + 1,
                            { projectKey: version === 2 ? '/private/old' : '/private/current' }) } : {}),
                    } })).json())
                    .toEqual({ success: true, bodyVersion: version + 1 });
                if (version === 1) {
                    const revision = await db.artifactRevision.findUniqueOrThrow({ where: { artifactId_bodyVersion: { artifactId: id, bodyVersion: 1 } } });
                    expect(revision.body).toEqual(original.body);
                    // History dates a version by when it was saved, not when a later save replaced it.
                    expect(revision.createdAt).toEqual(savedAt);
                }
            }
            const list = await app.inject({ method: "GET", url: `/v1/artifacts/${id}/revisions`, headers: headers(owner.id) });
            expect(list.statusCode).toBe(200);
            expect(list.json()).toMatchObject({ retentionCount: 10 });
            expect(list.json().revisions.slice(0, 2)).toMatchObject([
                { bodyVersion: 12, body: body("12") }, { bodyVersion: 11, body: body("11") },
            ]);
            expect(list.json().revisions.map((row: { bodyVersion: number }) => row.bodyVersion)).toEqual([12, 11, 10, 9, 8, 7, 6, 3, 2, 1]);
            expect((await app.inject({ method: "GET", url: `/v1/artifacts/${id}/revisions`, headers: headers(stranger.id) })).statusCode).toBe(404);
            const restoredHeader = encodePlainArtifactStoredContent({ title: "History", revision: { headerVersion: 2, bodyVersion: 14 } });
            const stale = await app.inject({ method: "POST", url: `/v1/artifacts/${id}/revisions/3/restore`, headers: headers(owner.id),
                payload: { header: restoredHeader, expectedHeaderVersion: 1, expectedBodyVersion: 12 } });
            expect(stale.json()).toMatchObject({ success: false, error: "version-mismatch", currentBodyVersion: 13 });
            expect((await db.artifact.findUniqueOrThrow({ where: { id } })).bodyVersion).toBe(13);
            const staleHeader = await app.inject({ method: "POST", url: `/v1/artifacts/${id}/revisions/3/restore`, headers: headers(owner.id),
                payload: { header: restoredHeader, expectedHeaderVersion: 2, expectedBodyVersion: 13 } });
            expect(staleHeader.json()).toMatchObject({ success: false, error: "version-mismatch", currentHeaderVersion: 1 });
            expect((await app.inject({ method: "POST", url: `/v1/artifacts/${id}/revisions/3/restore`, headers: headers(owner.id),
                payload: { header: restoredHeader, expectedHeaderVersion: 1, expectedBodyVersion: 13 } })).json()).toMatchObject({ success: true, headerVersion: 2, bodyVersion: 14, persisted: { seq: expect.any(Number), updatedAt: expect.any(Number) } });
            const current = await app.inject({ method: "GET", url: `/v1/artifacts/${id}`, headers: headers(owner.id) });
            expect(current.json()).toMatchObject({ headerVersion: 2, header: restoredHeader, bodyVersion: 14, body: body("3") });
            expect(openPlainArtifactRevisionDetailsV1({ artifactId: id, bodyVersion: 14, provenance: current.json().provenance }))
                .toMatchObject({ projectKey: '/private/current' });
            expect((await app.inject({ method: "POST", url: `/v1/artifacts/${id}/revisions/3/restore`, headers: headers(owner.id),
                payload: { expectedHeaderVersion: 2, expectedBodyVersion: 14 } })).statusCode).toBe(400);
            const restoredList = await app.inject({ method: "GET", url: `/v1/artifacts/${id}/revisions`, headers: headers(owner.id) });
            expect(restoredList.json().revisions[0]).toMatchObject({ bodyVersion: 13, body: body("13") });
            expect(original.body).not.toEqual(privacyKit.decodeBase64(body("1")));
            expect(await db.accountChange.findFirst({ where: { accountId: owner.id, kind: "artifact", entityId: id } })).not.toBeNull();
        });
    });

    it("keeps as many versions as the Home's settings say, and restores the oldest of them", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const id = crypto.randomUUID();
        await db.homeSettings.upsert({ where: { id: "home" }, create: { id: "home", revision: 1, values: { HAPPIER_ARTIFACT_REVISION_RETENTION_COUNT: 20 } },
            update: { values: { HAPPIER_ARTIFACT_REVISION_RETENTION_COUNT: 20 } } });
        try {
            await withAuthenticatedTestApp(artifactsRoutes, async app => {
                const get = async (path: string) => (await app.inject({ method: "GET", url: `/v1/artifacts/${path}`, headers: headers(owner.id) })).json();
                expect((await app.inject({ method: "POST", url: "/v1/artifacts", headers: headers(owner.id), payload: {
                    id, header: encodePlainArtifactStoredContent({ title: "Kept" }), body: body("1"), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                } })).statusCode).toBe(200);
                for (let version = 1; version <= 22; version++) {
                    await setArtifactSaveTime(id, version <= 3 ? (version - 4) * 3600 : (version - 4) * 5);
                    expect((await app.inject({ method: "POST", url: `/v1/artifacts/${id}`, headers: headers(owner.id),
                        payload: { body: body(String(version + 1)), expectedBodyVersion: version } })).statusCode).toBe(200);
                }
                expect((await get("storage/usage")).revisionRetentionCount).toBe(20);
                const list = await get(`${id}/revisions`);
                expect(list.retentionCount).toBe(20);
                expect(list.revisions.map((row: { bodyVersion: number }) => row.bodyVersion)).toEqual([...Array.from({ length: 17 }, (_, index) => 22 - index), 3, 2, 1]);
                const summary = await listArtifactRevisionHeaders({ actorAccountId: owner.id, artifactId: id });
                expect(summary).toMatchObject({ ok: true, retentionCount: 20 });
                expect((await app.inject({ method: "POST", url: `/v1/artifacts/${id}/revisions/1/restore`, headers: headers(owner.id), payload: {
                    header: encodePlainArtifactStoredContent({ title: "Kept", revision: { headerVersion: 2, bodyVersion: 24 } }),
                    expectedHeaderVersion: 1, expectedBodyVersion: 23 } })).json()).toMatchObject({ success: true, bodyVersion: 24 });
                expect((await get(id)).body).toBe(body("1"));
                const head = await db.artifact.findUniqueOrThrow({ where: { id } });
                const kept = await db.artifactRevision.findMany({ where: { artifactId: id } });
                expect(kept).toHaveLength(20);
                expect((await get("storage/usage")).usedBytes).toBe([head.header, head.body, ...kept.map(row => row.body)]
                    .reduce((total, bytes) => total + bytes.byteLength, 0));
            });
        } finally { await db.homeSettings.deleteMany({}); }
    });

    it("reports unlimited storage by default and enforces configured document and account budgets including history atomically", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const id = crypto.randomUUID();
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const create = () => app.inject({ method: "POST", url: "/v1/artifacts", headers: headers(owner.id), payload: {
                id, header: encodePlainArtifactStoredContent({ title: "Budget" }), body: body("current"), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
            } });
            process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES = "1";
            expect((await create()).json()).toMatchObject({ error: "quota_exceeded", budget: "document", limitBytes: 1 });
            expect(await db.artifact.count({ where: { accountId: owner.id } })).toBe(0);
            delete process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES;
            expect((await create()).statusCode).toBe(200);
            const current = await db.artifact.findUniqueOrThrow({ where: { id } });
            const usedBytes = current.header.byteLength + current.body.byteLength;
            expect((await app.inject({ method: "GET", url: "/v1/artifacts/storage/usage", headers: headers(owner.id) })).json())
                .toEqual({ usedBytes, limitBytes: null, documentLimitBytes: null, revisionRetentionCount: 10 });
            process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES = String(usedBytes);
            const deniedByHistory = await app.inject({ method: "POST", url: `/v1/artifacts/${id}`, headers: headers(owner.id),
                payload: { body: body("current"), expectedBodyVersion: 1 } });
            expect(deniedByHistory.statusCode).toBe(413);
            expect(deniedByHistory.json()).toEqual({ error: "quota_exceeded", budget: "document", limitBytes: usedBytes,
                usedBytes: usedBytes + current.body.byteLength });
            expect((await db.artifact.findUniqueOrThrow({ where: { id } })).bodyVersion).toBe(1);
            expect(await db.artifactRevision.count({ where: { artifactId: id } })).toBe(0);
            delete process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES;
            process.env.HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES = String(usedBytes);
            const denied = await app.inject({ method: "POST", url: `/v1/artifacts/${id}`, headers: headers(owner.id),
                payload: { body: body("replacement"), expectedBodyVersion: 1 } });
            expect(denied.statusCode).toBe(413);
            expect(denied.json()).toMatchObject({ error: "quota_exceeded", budget: "account", limitBytes: usedBytes });
            expect((await db.artifact.findUniqueOrThrow({ where: { id } })).bodyVersion).toBe(1);
            delete process.env.HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES;
            expect((await app.inject({ method: "POST", url: `/v1/artifacts/${id}`, headers: headers(owner.id),
                payload: { body: body("replacement"), expectedBodyVersion: 1 } })).statusCode).toBe(200);
            const updated = await db.artifact.findUniqueOrThrow({ where: { id } });
            const usage = await app.inject({ method: "GET", url: "/v1/artifacts/storage/usage", headers: headers(owner.id) });
            expect(usage.json().usedBytes).toBe(updated.header.byteLength + updated.body.byteLength + current.body.byteLength);
            const revisions = await app.inject({ method: "GET", url: `/v1/artifacts/${id}/revisions`, headers: headers(owner.id) });
            expect(revisions.json().revisions).toHaveLength(1);
            const pluginId = crypto.randomUUID();
            await db.artifact.create({ data: { id: pluginId, accountId: owner.id, header: current.header, body: current.body,
                dataEncryptionKey: current.dataEncryptionKey } });
            await db.accountPluginRelease.create({ data: { accountId: owner.id, pluginId: "com.test.assets", version: "1.0.0",
                archiveDigestSha256: "0".repeat(64), normalizedManifest: {}, collectionContracts: {}, uiSlots: [], packageAssetArtifactId: pluginId } });
            expect((await app.inject({ method: "GET", url: "/v1/artifacts/storage/usage", headers: headers(owner.id) })).json().usedBytes)
                .toBe(usage.json().usedBytes);
            expect(await db.artifactRevision.count({ where: { artifactId: id } })).toBe(1);
            expect((await app.inject({ method: "DELETE", url: `/v1/artifacts/${id}`, headers: headers(owner.id) })).statusCode).toBe(200);
            expect(await db.artifactRevision.count({ where: { artifactId: id } })).toBe(0);
            expect((await app.inject({ method: "GET", url: "/v1/artifacts/storage/usage", headers: headers(owner.id) })).json().usedBytes).toBe(0);
        });
    });

    it("serializes concurrent Account budget admissions and releases usage when deleting history", async () => {
        const owner = await db.account.create({ data: { encryptionMode: "plain" } });
        const id = crypto.randomUUID();
        process.env.HAPPIER_FEATURE_ENCRYPTION__PLAIN_ACCOUNT_ARTIFACTS_AT_REST = "none";
        process.env.HAPPIER_ARTIFACT_REVISION_RETENTION_COUNT = "1";
        const header = encodePlainArtifactStoredContent({ title: "Same size" });
        const content = body("same size");
        const oneDocumentBytes = privacyKit.decodeBase64(header).byteLength + privacyKit.decodeBase64(content).byteLength;
        process.env.HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES = String(oneDocumentBytes);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const create = (artifactId: string) => app.inject({ method: "POST", url: "/v1/artifacts", headers: headers(owner.id),
                payload: { id: artifactId, header, body: content, dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER } });
            const results = await Promise.all([create(id), create(crypto.randomUUID())]);
            expect(results.map(response => response.statusCode).sort()).toEqual([200, 413]);
            const stored = await db.artifact.findFirstOrThrow({ where: { accountId: owner.id } });
            process.env.HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES = String(oneDocumentBytes + privacyKit.decodeBase64(content).byteLength);
            process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES = process.env.HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES;
            for (let version = 1; version <= 2; version++) {
                expect((await app.inject({ method: "POST", url: `/v1/artifacts/${stored.id}`, headers: headers(owner.id),
                    payload: { body: content, expectedBodyVersion: version } })).statusCode).toBe(200);
            }
            const revisions = await app.inject({ method: "GET", url: `/v1/artifacts/${stored.id}/revisions`, headers: headers(owner.id) });
            expect(revisions.json()).toMatchObject({ retentionCount: 1, revisions: [{ bodyVersion: 2 }] });
            expect(revisions.json().revisions).toHaveLength(1);
            process.env.HAPPIER_ARTIFACT_REVISION_RETENTION_COUNT = "0";
            process.env.HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES = String(oneDocumentBytes);
            process.env.HAPPIER_ARTIFACT_DOCUMENT_LIMIT_BYTES = String(oneDocumentBytes);
            expect((await app.inject({ method: "POST", url: `/v1/artifacts/${stored.id}`, headers: headers(owner.id),
                payload: { body: content, expectedBodyVersion: 3 } })).statusCode).toBe(200);
            expect(await db.artifactRevision.count({ where: { artifactId: stored.id } })).toBe(0);
            expect((await app.inject({ method: "DELETE", url: `/v1/artifacts/${stored.id}`, headers: headers(owner.id) })).statusCode).toBe(200);
            expect(await db.artifactRevision.count({ where: { artifactId: stored.id } })).toBe(0);
            expect((await app.inject({ method: "GET", url: "/v1/artifacts/storage/usage", headers: headers(owner.id) })).json().usedBytes).toBe(0);
        });
    });

    it("keeps E2EE history opaque and requires a current recipient envelope and edit grant for restore", async () => {
        const owner = await createEnrolledE2eeFixtureAccount();
        const editor = await createEnrolledE2eeFixtureAccount();
        const id = crypto.randomUUID();
        const key = tweetnacl.randomBytes(32);
        const ownerKey = await sealEnrolledRecipientKey(owner.id, key, 'artifact');
        const editorKey = await sealEnrolledRecipientKey(editor.id, key, 'artifact');
        const original = new Uint8Array([1, 2, 3, 4]);
        const replacement = new Uint8Array([5, 6, 7, 8]);
        const restoredHeader = new Uint8Array([9, 10, 11, 12]);
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            expect((await app.inject({ method: "POST", url: "/v1/artifacts", headers: headers(owner.id), payload: {
                id, header: privacyKit.encodeBase64(original), body: privacyKit.encodeBase64(original),
                dataEncryptionKey: ownerKey.encryptedDataKey,
                expectedOwnerContentPublicKeyFingerprint: ownerKey.recipientContentPublicKeyFingerprint,
            } })).statusCode).toBe(200);
            expect((await app.inject({ method: "POST", url: `/v1/artifacts/${id}`, headers: headers(owner.id),
                payload: { body: privacyKit.encodeBase64(replacement), expectedBodyVersion: 1, expectedHeaderVersion: 1 } })).statusCode).toBe(200);
            await db.artifactGrant.create({ data: { principalKind: 'account', artifactId: id, accountId: editor.id, accessLevel: "edit", createdByAccountId: owner.id } });
            expect((await app.inject({ method: "GET", url: `/v1/artifacts/${id}/revisions`, headers: headers(editor.id) })).statusCode).toBe(503);
            expect((await app.inject({ method: 'POST', url: `/v1/artifacts/${id}/revisions/1/restore`, headers: headers(editor.id),
                payload: { header: privacyKit.encodeBase64(restoredHeader), body: privacyKit.encodeBase64(restoredHeader),
                    expectedHeaderVersion: 1, expectedBodyVersion: 2 } })).statusCode).toBe(503);
            expect((await db.artifact.findUniqueOrThrow({ where: { id } })).body).toEqual(replacement);
            const census = await inTx(tx => readArtifactRecipientCensusInTx(tx, { actorAccountId: owner.id, artifactId: id }));
            if (!census.ok) throw new Error(census.error);
            expect(census.value.recipients).toContainEqual(expect.objectContaining({ recipientAccountId: editor.id, encryptedDataKey: null }));
            await db.artifactKeyEnvelope.create({ data: { artifactId: id, recipientAccountId: editor.id,
                encryptedDataKey: privacyKit.decodeBase64(editorKey.encryptedDataKey),
                recipientContentPublicKeyFingerprint: editorKey.recipientContentPublicKeyFingerprint } });
            await db.account.update({ where: { id: owner.id }, data: { name: 'Encrypted author' } });
            const team = await db.team.create({ data: { name: 'Editors', memberships: { create: [
                { accountId: owner.id, role: 'owner' }, { accountId: editor.id, role: 'member' },
            ] } } });
            await db.artifactGrant.create({ data: { principalKind: 'team', teamId: team.id,
                artifactId: id, accessLevel: 'view', createdByAccountId: owner.id } });
            const list = await app.inject({ method: "GET", url: `/v1/artifacts/${id}/revisions`, headers: headers(editor.id) });
            expect(list.statusCode).toBe(200);
            expect(list.json().revisions[0]).toMatchObject({ bodyVersion: 1, body: privacyKit.encodeBase64(original), sizeBytes: 4 });
            expect(list.json().historyWriters).toEqual([
                { bodyVersion: 2, displayName: 'Encrypted author' },
                { bodyVersion: 1, displayName: 'Encrypted author' },
            ]);
            expect((await app.inject({ method: "POST", url: `/v1/artifacts/${id}/revisions/1/restore`, headers: headers(editor.id),
                payload: { header: privacyKit.encodeBase64(restoredHeader), expectedHeaderVersion: 1, expectedBodyVersion: 2 } })).json()).toMatchObject({ success: true, headerVersion: 2, bodyVersion: 3, persisted: { seq: expect.any(Number), updatedAt: expect.any(Number) } });
            const restored = await db.artifact.findUniqueOrThrow({ where: { id } });
            expect(restored.body).toEqual(original);
            expect(restored.header).toEqual(restoredHeader);
            expect((await db.artifactRevision.findUniqueOrThrow({ where: { artifactId_bodyVersion: { artifactId: id, bodyVersion: 2 } } })).body).toEqual(replacement);
            await db.artifactGrant.update({ where: { principalKind: 'account', artifactId_accountId: { artifactId: id, accountId: editor.id } }, data: { accessLevel: "view" } });
            expect((await app.inject({ method: "POST", url: `/v1/artifacts/${id}/revisions/1/restore`, headers: headers(editor.id),
                payload: { header: privacyKit.encodeBase64(restoredHeader), body: privacyKit.encodeBase64(restoredHeader),
                    expectedHeaderVersion: 2, expectedBodyVersion: 3 } })).statusCode).toBe(404);
            expect(await db.artifact.findUniqueOrThrow({ where: { id } })).toEqual(restored);
            await db.account.update({ where: { id: editor.id }, data: createSignedAccountContentBinding() });
            expect((await app.inject({ method: "GET", url: `/v1/artifacts/${id}/revisions`, headers: headers(editor.id) })).statusCode).toBe(503);
        });
    });
});
