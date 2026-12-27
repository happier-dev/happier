import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import {
    bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionRequestEnvelopeV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { createMachineDataEncryptionKeyV1, decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import type { ArtifactPublicLinkActionIdV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { deriveArtifactStoredKindV1, PROMPT_DOC_ARTIFACT_KIND_V2, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { workflowPublicLinkCopyIdentityV1 } from '@happier-dev/protocol/actions/executor/workflowPublicLinkCopy';

import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import tweetnacl from 'tweetnacl';

import { getOrCreateServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { createSignedAccountContentBinding, enrollE2eeFixtureAccount } from '@/testkit/accountEncryption';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { db } from '@/storage/db';
import { createAccountArtifactStore, type ArtifactRequestAuthorizationHeaders } from '../../../../../../cli/src/api/artifacts/accountArtifactStore';
import { runWithServerHttpBaseUrl } from '../../../../../../cli/src/api/client/serverHttpBaseUrl';
import { projectExternalActionRequesterHttpAuthorization } from '../../../../../../cli/src/api/externalActionExecutionAuthorization';
import { createReviewedChildAuthorizationFixture } from './reviewedChildAuthorization.composed.testkit';

let harness: LightSqliteHarness;
beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-signed-workflow-copy-', initAuth: true, initEncrypt: true, initFiles: true,
        env: {
            AUTH_REQUIRED_LOGIN_PROVIDERS: '',
            HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: 'true',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: 'true',
            HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
            HAPPIER_PUBLIC_SERVER_URL: 'https://home.example.test',
            HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'preview.example.org',
        },
    });
}, 300_000);
afterAll(async () => { await harness?.close(); });

const workflowKind = WORKFLOW_DEFINITION_ARTIFACT_KIND_V1;
const revision = { headerVersion: 1, bodyVersion: 1 };
function workflow(artifactId: string, title: string) {
    return {
        artifactId,
        header: { kind: workflowKind, definitionId: artifactId, revision, metadata: { title } },
        body: JSON.stringify({ kind: workflowKind, definition: { version: 1, inputs: [], defaults: {}, blocks: [{
            kind: 'wait', id: 'check', name: title, document: { text: title, references: [], attachments: [] },
        }] } }),
    };
}

const sharePath = '/v1/public-shares';
const roster = (artifactId: string) => `${sharePath}?subjectKind=artifact&subjectId=${artifactId}`;
const artifactPath = (artifactId: string) => `/v1/artifacts/${artifactId}`;
type Request = Parameters<ArtifactRequestAuthorizationHeaders>[0];
type Observed = Readonly<{ method: string; path: string; status: number; refusal?: string }>;

it('first shares, refreshes and converts Workflow public links through the signed CLI and Home', async () => {
    const observed: Observed[] = [];
    const f = await createReviewedChildAuthorizationFixture({
        artifactReads: true, publicShares: true, allowedActionIds: ['artifact.public_link.update'],
        configureApp: app => app.addHook('onSend', async (request, reply, payload) => {
            if (!/^\/v1\/(artifacts|public-shares)(?:[/?]|$)/u.test(request.url)) return payload;
            const status = reply.statusCode;
            const refusal = status >= 400 && typeof payload === 'string'
                ? JSON.parse(payload).authorizationRefusal : undefined;
            observed.push({ method: request.method, path: request.url, status, ...(refusal ? { refusal } : {}) });
            return payload;
        }),
    });
    try {
        const getAccountEncryptionMode = async () => 'plain' as const;
        const owner = createAccountArtifactStore({ credentials: { token: f.presentUserToken, encryption: null }, getAccountEncryptionMode });
        const signed = createAccountArtifactStore({ accountContent: { accountId: f.account.id, encryption: null }, getAccountEncryptionMode });
        const inHome = <T>(run: () => T) => runWithServerHttpBaseUrl(f.origin, run);
        const showLink = () => {};
        async function runSigned(actionId: ArtifactPublicLinkActionIdV1, input: object, requests: Request[],
            resolveMaterial?: Parameters<typeof signed.publicLinks>[3]) {
            const root = await f.root(actionId, input);
            observed.length = 0;
            return inHome(() => signed.publicLinks({ actionId, input }, showLink, async request => {
                requests.push(request);
                return f.headers(root, { ...request, effectActionId: actionId });
            }, resolveMaterial));
        }
        const expectResponse = (method: string, path: string, status: number, refusal?: string) => {
            expect.soft(observed).toContainEqual({ method, path, status, ...(refusal ? { refusal } : {}) });
        };
        const source = workflow(randomUUID(), 'First version');
        await inHome(() => owner.create(source));
        const sourceMaterial = { ...source, ownerAccountId: f.account.id, access: 'owner' as const,
            encryptionMode: 'plain' as const, dataKey: null, revision };
        const identity = workflowPublicLinkCopyIdentityV1(sourceMaterial);
        const sourceInput = { artifactId: source.artifactId };
        const first: Request[] = [];
        const signedCreate = await runSigned('artifact.public_link.create', sourceInput, first).catch(() => undefined);
        expect.soft(signedCreate).toMatchObject({ publicShare: { subject: { id: identity.artifactId } } });
        expectResponse('GET', artifactPath(source.artifactId), 200);
        expectResponse('GET', roster(source.artifactId), 200);
        expectResponse('GET', artifactPath(identity.artifactId), 404);
        expectResponse('POST', '/v1/artifacts', 200);
        expectResponse('GET', artifactPath(identity.artifactId), 200);
        expectResponse('POST', sharePath, 200);
        expect(first.find(request => request.method === 'POST' && request.path === '/v1/artifacts')?.body)
            .toMatchObject({ id: identity.artifactId, idScope: identity.idScope });

        // On RED, let the owner's bearer supply the copy so the test still exercises refresh.
        const seeded = ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse(signedCreate ?? await inHome(() => owner.publicLinks({
            actionId: 'artifact.public_link.create', input: sourceInput,
        }, showLink)));
        const shareId = seeded.publicShare.id;
        expect(seeded.publicShare.subject).toEqual({ kind: 'artifact', id: identity.artifactId });
        const next = workflow(source.artifactId, 'Second version');
        expect(await inHome(() => owner.update({ ...next,
            header: { ...next.header, revision: { headerVersion: 2, bodyVersion: 2 } }, expectedRevision: revision })))
            .toMatchObject({ ok: true });
        const refresh: Request[] = [];
        const refreshInput = { ...sourceInput, shareId, refreshContent: true };
        const refreshed = await runSigned('artifact.public_link.update', refreshInput, refresh).catch(() => undefined);
        expect.soft(refreshed).toMatchObject({ publicShare: { id: shareId } });
        const refreshedCopy = await inHome(() => owner.readKeyholdingContent(identity.artifactId));
        expect.soft(refreshedCopy).toMatchObject({ header: { metadata: { title: 'Second version' } },
            revision: { headerVersion: 2, bodyVersion: 2 } });
        expectResponse('GET', artifactPath(source.artifactId), 200);
        expectResponse('GET', artifactPath(identity.artifactId), 200);
        expectResponse('GET', roster(identity.artifactId), 200);
        expectResponse('POST', artifactPath(identity.artifactId), 200);
        const copyUpdate = refresh.find(request => request.method === 'POST' && request.path === artifactPath(identity.artifactId));
        expect(copyUpdate?.body).toMatchObject({ expectedHeaderVersion: 1, expectedBodyVersion: 1 });

        // Re-running create with an existing copy uses an inline mutation on the publication route.
        const republish: Request[] = [];
        await expect(runSigned('artifact.public_link.create', sourceInput, republish)).resolves.toMatchObject({
            publicShare: { subject: { id: identity.artifactId } },
        });
        expectResponse('POST', sharePath, 200);
        expect(republish.find(request => request.method === 'POST' && request.path === sharePath)?.body)
            .toMatchObject({ workflowSourceArtifactId: source.artifactId, subject: { id: identity.artifactId },
                workflowCopyMutation: { expectedHeaderVersion: refreshed ? 2 : 1, expectedBodyVersion: refreshed ? 2 : 1 } });
        const listed = ArtifactActionOutputSchemasV1['artifact.public_link.list'].parse(
            await runSigned('artifact.public_link.list', sourceInput, []),
        );
        expect(listed.publicShares).toMatchObject([{ id: shareId, subject: { id: identity.artifactId } }]);
        expectResponse('POST', '/v1/artifacts/read', 200);
        expectResponse('GET', roster(identity.artifactId), 200);
        await expect(runSigned('artifact.public_link.revoke', { ...sourceInput, shareId }, [])).rejects
            .toMatchObject({ code: 'public_share_not_found' });
        expectResponse('GET', roster(source.artifactId), 200);
        expect(observed.some(request => request.method === 'DELETE')).toBe(false);
        await expect(runSigned('artifact.public_link.revoke', { artifactId: identity.artifactId, shareId }, []))
            .resolves.toMatchObject({ revoked: true });
        expectResponse('POST', '/v1/artifacts/read', 200);
        expectResponse('GET', roster(identity.artifactId), 200);
        expectResponse('DELETE', `${sharePath}/${shareId}`, 200);

        // Seed the retained pre-migration row that current publication routes no longer create on a source Workflow.
        const legacySource = workflow(randomUUID(), 'Legacy');
        await inHome(() => owner.create(legacySource));
        const lookupId = randomUUID();
        const legacy = await db.publicSessionShare.create({ data: {
            artifactId: legacySource.artifactId, createdByUserId: f.account.id, keyDerivation: 'fragment_v1',
            tokenHash: createHash('sha256').update(lookupId).digest(),
        } });
        const convertInput = { artifactId: legacySource.artifactId, shareId: legacy.id, convertLegacyWorkflow: true };
        const legacyMaterial = async () => ({ lookupId, secret: 'a'.repeat(43) });
        const legacyIdentity = workflowPublicLinkCopyIdentityV1({ ...sourceMaterial, ...legacySource });
        const conversion: Request[] = [];
        const converted = await runSigned('artifact.public_link.update', convertInput, conversion, legacyMaterial).catch(() => undefined);
        expect.soft(converted).toMatchObject({ publicShare: { id: legacy.id, subject: { id: legacyIdentity.artifactId } } });
        expectResponse('GET', artifactPath(legacyIdentity.artifactId), 404);
        expectResponse('POST', '/v1/artifacts', 200);
        expectResponse('GET', artifactPath(legacyIdentity.artifactId), 200);
        expectResponse('POST', sharePath, 200);
        expect.soft(conversion.find(request => request.method === 'POST' && request.path === sharePath)?.body)
            .toMatchObject({ previousWorkflowLink: { artifactId: legacySource.artifactId, shareId: legacy.id, preserveBearer: true } });
    } finally {
        await f.app.close();
    }
});

it('refuses Artifact writes outside the signed Workflow link purpose', async () => {
    const f = await createReviewedChildAuthorizationFixture({
        artifactReads: true, publicShares: true,
        allowedActionIds: ['artifact.public_link.create', 'artifact.public_link.update', 'artifact.public_link.comments.list'],
    });
    try {
        const owner = createAccountArtifactStore({ credentials: { token: f.presentUserToken, encryption: null },
            getAccountEncryptionMode: async () => 'plain' });
        const plain = workflow(randomUUID(), 'Private Workflow');
        await runWithServerHttpBaseUrl(f.origin, () => owner.create(plain));
        const source = workflow(randomUUID(), 'Published Workflow');
        await runWithServerHttpBaseUrl(f.origin, () => owner.create(source));
        const publication = ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse(await runWithServerHttpBaseUrl(f.origin,
            () => owner.publicLinks({ actionId: 'artifact.public_link.create', input: { artifactId: source.artifactId } }, () => {})));
        const copyId = publication.publicShare.subject.id;
        const shareId = publication.publicShare.id;
        const foreign = await db.account.create({ data: { encryptionMode: 'plain' } });
        const foreignId = randomUUID();
        const { kind } = await db.artifact.findUniqueOrThrow({ where: { id: copyId }, select: { kind: true } });
        expect(kind).toBeTruthy();
        await db.artifact.create({ data: { id: foreignId, accountId: foreign.id, kind, header: new Uint8Array(), body: new Uint8Array(),
            dataEncryptionKey: new Uint8Array() } });
        const draft = workflow(randomUUID(), 'Another Workflow');
        const nextCopy = workflow(copyId, 'Updated Workflow');
        const encodeBody = (text: string) => encodePlainArtifactStoredContent({ body: text });
        const create = { id: draft.artifactId, kind: deriveArtifactStoredKindV1(draft.header),
            header: encodePlainArtifactStoredContent(draft.header), body: encodeBody(draft.body), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER };
        const update = { header: encodePlainArtifactStoredContent({ ...nextCopy.header, publication: true,
            revision: { headerVersion: 2, bodyVersion: 2 } }), kind, body: encodeBody(nextCopy.body),
            expectedHeaderVersion: 1, expectedBodyVersion: 1 };
        const createInput = { artifactId: source.artifactId };
        const updateInput = { ...createInput, shareId, refreshContent: true };
        const createRoot = await f.root('artifact.public_link.create', createInput);
        const updateRoot = await f.root('artifact.public_link.update', updateInput);
        async function send(root: typeof createRoot, path: string, body: object) {
            const headers = await f.headers(root, { effectActionId: root.binding.actionId, method: 'POST', path, body });
            return f.app.inject({ method: 'POST', url: path, headers, payload: body });
        }
        async function refused(root: typeof createRoot, path: string, body: object, reason: string) {
            const response = await send(root, path, body);
            expect.soft(response.statusCode, reason).toBe(401);
            expect.soft(response.json(), reason).toMatchObject({ authorizationRefusal: 'verification_purpose' });
        }
        const otherHeader = { kind: PROMPT_DOC_ARTIFACT_KIND_V2, title: 'Prompt' };
        await refused(createRoot, '/v1/artifacts', { ...create, kind: deriveArtifactStoredKindV1(otherHeader),
            header: encodePlainArtifactStoredContent(otherHeader) }, 'non-Workflow create');
        await refused(createRoot, '/v1/artifacts', { ...create, header: encodePlainArtifactStoredContent(otherHeader) },
            'plain create with a mismatched Workflow hint');
        const reviewMetadata = { projectSourceId: null, workflowId: null, subjectKind: 'repository', sourceKind: 'direct',
            currentRoundOrdinal: 1, state: 'running', startedAt: 1, finishedAt: null };
        for (const fields of [{ approvalState: null }, { reviewMetadata }]) {
            await refused(createRoot, '/v1/artifacts', { ...create, ...fields }, 'special create');
            await refused(updateRoot, artifactPath(copyId), { ...update, ...fields }, 'special update');
        }
        await refused(createRoot, '/v1/artifacts', { ...create, owner: { kind: 'team', teamId: randomUUID() } }, 'Team create');
        await refused(createRoot, '/v1/artifacts', { ...create, owner: { kind: 'account', accountId: foreign.id } }, 'foreign create');
        const nextPrivateWorkflow = workflow(plain.artifactId, 'Updated linked Workflow');
        const privateUpdate = { ...update, header: encodePlainArtifactStoredContent({
            ...nextPrivateWorkflow.header, revision: { headerVersion: 2, bodyVersion: 2 },
        }), kind: deriveArtifactStoredKindV1(nextPrivateWorkflow.header), body: encodeBody(nextPrivateWorkflow.body) };
        await refused(updateRoot, artifactPath(plain.artifactId), privateUpdate, 'unlinked ordinary Workflow');
        await refused(updateRoot, artifactPath(foreignId), update, 'foreign publication');
        await refused(createRoot, artifactPath(copyId), update, 'create root cannot refresh stored content directly');
        await refused(updateRoot, artifactPath(copyId), { ...update, header: encodePlainArtifactStoredContent(otherHeader) },
            'update that changes the stored kind');
        const { expectedBodyVersion: _expectedBodyVersion, ...unversionedUpdate } = update;
        await refused(updateRoot, artifactPath(copyId), unversionedUpdate, 'update without body revision');
        const siblingRoots = [
            await f.root('artifact.public_link.list', createInput),
            await f.root('artifact.public_link.revoke', { ...createInput, shareId }),
            await f.root('artifact.public_link.audit', { ...createInput, shareId }),
            await f.root('artifact.public_link.comments.list', { ...createInput, shareId }),
        ];
        for (const root of siblingRoots) {
            await refused(root, '/v1/artifacts', create, root.binding.actionId);
            await refused(root, artifactPath(copyId), update, root.binding.actionId);
        }
        for (const [actionId, input] of [
            ['artifact.public_link.create', createInput],
            ['artifact.public_link.update', updateInput],
        ] as const) {
            const response = await f.app.inject({
                method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
                headers: { authorization: `Bearer ${f.pat.token}` },
                payload: { v: 1, machineId: f.machine.id, envelope: ExternalActionRequestEnvelopeV1Schema.parse({
                    v: 1, requestId: randomUUID(), target: { kind: 'machine', machineId: f.machine.id }, input,
                }) },
            });
            expect.soft(response.statusCode, actionId).toBe(403);
            expect.soft(response.json(), actionId).toMatchObject({ error: 'credential_scope_denied' });
        }
        const scopedReader = await f.root('artifact.public_link.comments.list', { ...createInput, shareId }, 'api_token');
        const scopedWrite = await send(scopedReader, artifactPath(copyId), update);
        expect.soft(scopedWrite.statusCode).toBe(403);
        expect.soft(scopedWrite.json()).toMatchObject({ error: 'credential_scope_denied' });

        expect(await db.artifact.findUnique({ where: { id: draft.artifactId }, select: { id: true } })).toBe(null);
        expect(await db.artifact.findUnique({ where: { id: copyId }, select: { bodyVersion: true } })).toEqual({ bodyVersion: 1 });
        expect(await db.artifact.findUnique({ where: { id: plain.artifactId }, select: { bodyVersion: true } })).toEqual({ bodyVersion: 1 });

        // A legacy copy may have the definition kind. Its owned publication is enough to authorize a refresh.
        const legacy = await db.publicSessionShare.create({ data: {
            artifactId: plain.artifactId, createdByUserId: f.account.id, keyDerivation: 'fragment_v1',
            tokenHash: createHash('sha256').update(randomUUID()).digest(),
        } });
        const legacyRoot = await f.root('artifact.public_link.update', { artifactId: plain.artifactId, shareId: legacy.id, refreshContent: true });
        const legacyRefresh = await send(legacyRoot, artifactPath(plain.artifactId), privateUpdate);
        expect(legacyRefresh.statusCode).toBe(200);
        expect(legacyRefresh.json()).toMatchObject({ success: true });
        expect(await db.artifact.findUnique({ where: { id: plain.artifactId }, select: { bodyVersion: true } })).toEqual({ bodyVersion: 2 });
    } finally {
        await f.app.close();
    }
});

it('creates and reads back the private Workflow copy on an encrypted Account', async () => {
    const f = await createReviewedChildAuthorizationFixture({ artifactReads: true, publicShares: true });
    try {
        const recoverySecret = randomBytes(32);
        const content = tweetnacl.box.keyPair();
        await db.account.update({ where: { id: f.account.id }, data: { encryptionMode: 'e2ee',
            ...createSignedAccountContentBinding(content.publicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret)) } });
        await enrollE2eeFixtureAccount(f.account.id, recoverySecret);
        const encryption = { type: 'dataKey' as const, publicKey: content.publicKey, machineKey: content.secretKey,
            contentRoot: deriveAccountContentRootV2(recoverySecret) };
        const machineKey = createMachineDataEncryptionKeyV1({
            material: encryption, dataKeyPublicKey: content.publicKey, randomBytes: tweetnacl.randomBytes,
        });
        await db.machine.update({ where: { id: f.machine.id }, data: {
            metadata: encodeBase64(await sealSessionDataKeyBundleV0(decodePlainMachineStoredContent(f.machine.metadata!),
                machineKey.encryptionKey)),
            dataEncryptionKey: new Uint8Array(machineKey.dataEncryptionKey),
        } });
        const source = workflow(randomUUID(), 'Encrypted Workflow');
        const input = { artifactId: source.artifactId };
        const actionId = 'artifact.public_link.create';
        const serverIdentityId = await getOrCreateServerIdentityId();
        const target = { kind: 'machine' as const, machineId: f.machine.id };
        const envelope = sealExternalActionRequestV2({
            binding: { serverIdentityId, accountId: f.account.id, actionId, requestId: randomUUID(), target,
                authentication: { kind: 'account', tokenEpoch: 0 } },
            input, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }),
            material: encryption, randomBytes: tweetnacl.randomBytes,
            projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1,
        });
        const minted = await f.app.inject({
            method: 'POST', url: bindExternalActionExecutionAuthorizationHttpPathV1(actionId),
            headers: { authorization: `Bearer ${f.presentUserToken}` },
            payload: { v: 1, machineId: f.machine.id, envelope },
        });
        if (minted.statusCode !== 200) {
            const refusal = minted.json<{ code?: string; error?: string; failureCause?: { errorCode?: string } }>();
            throw new Error(`Sealed Workflow link issuance failed (${minted.statusCode}, ${refusal.code ?? refusal.error}, ${refusal.failureCause?.errorCode ?? 'no cause'})`);
        }
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse(minted.json());
        const root = await projectExternalActionRequesterHttpAuthorization({ authorization, serverId: serverIdentityId, serverIdentityId,
            serverHttpBaseUrl: f.origin, target, installationId: f.machine.installationId!, privateKey: f.keyPair.secretKey });
        if (!root) throw new Error('Requester HTTP projection is unavailable');
        const common = { getAccountEncryptionMode: async () => 'e2ee' as const, serverIdentityId };
        const owner = createAccountArtifactStore({ ...common, credentials: { token: f.presentUserToken, encryption } });
        const signed = createAccountArtifactStore({ ...common, accountContent: { accountId: f.account.id, encryption } });
        await runWithServerHttpBaseUrl(f.origin, async () => {
            await owner.create(source);
            const material = await owner.readKeyholdingContent(source.artifactId);
            if (!material) throw new Error('Encrypted source is unavailable');
            const identity = workflowPublicLinkCopyIdentityV1(material);
            const result = await signed.publicLinks({ actionId, input }, () => {},
                proof => f.headers(root, { ...proof, effectActionId: actionId }));
            expect(result).toMatchObject({ publicShare: { subject: { id: identity.artifactId } } });
            expect(await owner.readKeyholdingContent(identity.artifactId)).toMatchObject({ encryptionMode: 'e2ee',
                header: { publication: true, metadata: { title: 'Encrypted Workflow' } } });
        });
    } finally {
        await f.app.close();
    }
});
