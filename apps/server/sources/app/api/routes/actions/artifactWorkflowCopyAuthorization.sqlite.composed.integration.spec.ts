import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import {
    bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationV1Schema,
    ExternalActionRequestEnvelopeV1Schema,
} from '@happier-dev/protocol/actions/externalActionApi';
import { sealExternalActionRequestV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { FeaturesResponseSchema } from '@happier-dev/protocol/features/payload/featuresResponseSchema';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { openSessionDataKeyBundleV0, sealSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { createMachineDataEncryptionKeyV1, decodePlainMachineStoredContent } from '@happier-dev/protocol/machines/machineStoredContent';
import type { ArtifactPublicLinkActionIdV1, ArtifactPublicLinkIssuedV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { deriveArtifactStoredKindV1, LAUNCH_PROFILE_ARTIFACT_KIND_V1, PROMPT_BUNDLE_ARTIFACT_KIND_V2, PROMPT_DOC_ARTIFACT_KIND_V2, ROLE_ARTIFACT_KIND_V1, WORKFLOW_PUBLICATION_INDEXED_KIND_V1, WORKFLOW_DEFINITION_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { buildWorkBoardArtifactHeaderV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { buildWorkBoardWidgetKeyV1, createWorkBoardV1 } from '@happier-dev/protocol/boards/workBoardV1';
import { artifactPublicCopyIdentityV1 } from '@happier-dev/protocol/actions/executor/workflowPublicLinkCopy';

import { MEMORY_DOC_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/prompts/library/memoryDocV1';
import { openPublicShareDataKeyV1, readPublicPageV1 } from '@happier-dev/protocol/sharing/public-viewer';
import { StoredContentPublicShareReadResponseV1Schema } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { openArtifactSealedHeaderV1 } from '@happier-dev/protocol/artifacts/artifactSealedForV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, decodePlainArtifactStoredContent, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { freezePublishedDesignArtifactV1 } from '@happier-dev/plugins-design/published-content';
import tweetnacl from 'tweetnacl';

import { resolveArtifactQueryHintsFeature } from '@/app/features/artifactQueryHintsFeature';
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

it('shares and refreshes the portable Workflow link through the signed CLI and Home', async () => {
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
        const signed = createAccountArtifactStore({
            accountContent: { accountId: f.account.id, encryption: null, accountE2eeCustody: undefined, accountXWingPublicKey: undefined },
            getAccountEncryptionMode,
        });
        const inHome = <T>(run: () => T) => runWithServerHttpBaseUrl(f.origin, run);
        const showLink = () => {};
        async function runSigned(actionId: ArtifactPublicLinkActionIdV1, input: object, requests: Request[]) {
            const root = await f.root(actionId, input);
            observed.length = 0;
            return inHome(() => signed.publicLinks({ actionId, input }, showLink, async request => {
                requests.push(request);
                return f.headers(root, { ...request, effectActionId: actionId });
            }));
        }
        const expectResponse = (method: string, path: string, status: number, refusal?: string) => {
            expect.soft(observed).toContainEqual({ method, path, status, ...(refusal ? { refusal } : {}) });
        };
        const source = workflow(randomUUID(), 'First version');
        await inHome(() => owner.create(source));
        const sourceMaterial = { ...source, ownerAccountId: f.account.id, access: 'owner' as const,
            encryptionMode: 'plain' as const, dataKey: null, revision };
        const identity = artifactPublicCopyIdentityV1(sourceMaterial, WORKFLOW_PUBLICATION_INDEXED_KIND_V1);
        const sourceInput = { artifactId: source.artifactId };
        const first: Request[] = [];
        const signedCreate = await runSigned('artifact.public_link.create', sourceInput, first).catch(() => undefined);
        expect.soft(signedCreate).toMatchObject({ publicShare: { subject: { id: identity.artifactId } } });
        expectResponse('GET', artifactPath(source.artifactId), 200);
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
        // The Workflow's own id withdraws the link of its copy.
        await expect(runSigned('artifact.public_link.revoke', { ...sourceInput, shareId }, []))
            .resolves.toMatchObject({ ...sourceInput, shareId, revoked: true });
        expectResponse('GET', roster(identity.artifactId), 200);
        expectResponse('DELETE', `${sharePath}/${shareId}`, 200);
        await expect(runSigned('artifact.public_link.revoke', { ...sourceInput, shareId }, [])).rejects
            .toMatchObject({ code: 'public_share_not_found' });
        expect(observed.some(request => request.method === 'DELETE')).toBe(false);
        // The copy's id withdraws it as well.
        const again = ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse(
            await runSigned('artifact.public_link.create', sourceInput, []),
        );
        const againId = again.publicShare.id;
        expect(againId).not.toBe(shareId);
        await expect(runSigned('artifact.public_link.revoke', { artifactId: identity.artifactId, shareId: againId }, []))
            .resolves.toMatchObject({ revoked: true });
        expectResponse('POST', '/v1/artifacts/read', 200);
        expectResponse('GET', roster(identity.artifactId), 200);
        expectResponse('DELETE', `${sharePath}/${againId}`, 200);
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

        // A direct publication row does not make the live Workflow eligible for copy writes.
        const directPublication = await db.publicSessionShare.create({ data: {
            artifactId: plain.artifactId, createdByUserId: f.account.id, keyDerivation: 'fragment_v1',
            tokenHash: createHash('sha256').update(randomUUID()).digest(),
        } });
        const directRoot = await f.root('artifact.public_link.update', { artifactId: plain.artifactId, shareId: directPublication.id, refreshContent: true });
        await refused(directRoot, artifactPath(plain.artifactId), privateUpdate, 'direct live Workflow publication');
        expect(await db.artifact.findUnique({ where: { id: plain.artifactId }, select: { bodyVersion: true } })).toEqual({ bodyVersion: 1 });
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
        const enrollment = await enrollE2eeFixtureAccount(f.account.id, recoverySecret);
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
        const signed = createAccountArtifactStore({
            ...common,
            accountContent: { accountId: f.account.id, encryption, accountE2eeCustody: undefined,
                accountXWingPublicKey: decodeBase64(enrollment.binding.xWingDraft11Pk, 'base64url') },
        });
        await runWithServerHttpBaseUrl(f.origin, async () => {
            await owner.create(source);
            await db.artifact.update({ where: { id: source.artifactId }, data: { kind: null } });
            const material = await owner.readKeyholdingContent(source.artifactId);
            if (!material) throw new Error('Encrypted source is unavailable');
            const identity = artifactPublicCopyIdentityV1(material, WORKFLOW_PUBLICATION_INDEXED_KIND_V1);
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

const privateSource = (artifactId: string, of: string, text: string) => {
    const title = 'Shareable title';
    const sourceSessionRef = { serverId: 'private-home', sessionId: 'private-session' };
    const session = { kind: 'session' as const, qualifiedId: { serverId: 'private-home', id: 'private-session' } };
    const machine = { kind: 'machine' as const, qualifiedId: { serverId: 'private-home', id: 'private-machine' } };
    const task = { kind: 'task' as const, pluginId: 'private-plugin', qualifiedId: { serverId: 'private-home', id: 'private-task' } };
    const facet = (header: Readonly<Record<string, unknown>>, value: unknown, visible: readonly string[], hidden: readonly string[]) => ({
        artifactId, title, header, body: JSON.stringify(value), visible, hidden,
    });
    switch (of) {
        case 'board': {
            const ref = { surface: { serverId: 'private-home', accountId: 'private-account',
                owner: { kind: 'workBoard' as const, boardId: artifactId } }, instanceId: 'private-widget' };
            const board = {
                ...createWorkBoardV1({ id: artifactId, name: title }),
                source: { picked: [session, machine, task] },
                widgets: [{ kind: 'widget' as const, ref, instance: { v: 1 as const, id: ref.instanceId, displayName: text,
                    definition: { kind: 'builtin' as const, id: 'changes' }, bindings: { name: { kind: 'value' as const, value: 'private-widget-input' } } },
                    size: 'full' as const }],
                positionsByItemRef: { [buildWorkBoardWidgetKeyV1(ref)]: { x: 12, y: 24 } },
            };
            return facet(buildWorkBoardArtifactHeaderV1(board), board, [text, '"size":"full"', '"position":{"x":12,"y":24}'],
                ['private-home', 'private-account', 'private-session', 'private-machine', 'private-task', 'private-widget']);
        }
        case 'role': {
            const role = { name: title, instructions: [{ kind: 'inline', id: 'private-instruction', scope: 'session', text }],
                engine: { agentTargetKey: 'agent:claude', modelId: 'private-model' }, runsAs: { kind: 'session' },
                workspaceWrites: 'allow', secondOpinion: 'off', enabled: true };
            return facet({ kind: ROLE_ARTIFACT_KIND_V1, name: title }, role, [text], ['private-instruction', 'private-model', 'agent:claude', 'workspaceWrites']);
        }
        case 'launch_profile':
            return facet({ kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1, profileId: 'private-profile', name: title }, {
                kind: LAUNCH_PROFILE_ARTIFACT_KIND_V1,
                profile: { v: 2, id: 'private-profile', name: title, description: text, createdAt: 1, updatedAt: 1 },
                secretBindings: { TOKEN: 'happier:shared-secret:v1:private-secret' },
            }, [text], ['private-profile', 'private-secret', 'secretBindings']);
        case 'prompt_bundle': {
            const file = (path: string, content: string) => ({ path, contentKind: 'utf8', contentBase64: Buffer.from(content).toString('base64') });
            const second = file('script.sh', 'private-second-file');
            return facet({ kind: PROMPT_BUNDLE_ARTIFACT_KIND_V2, v: 1, title, bundleSchemaId: 'skills.skill_md_v1', folderId: 'private-folder' },
                { v: 1, entries: [file('SKILL.md', `---\nname: qa-skill\nmetadata: private-skill-frontmatter\n---\n${text}`), second], createdAtMs: 17, updatedAtMs: 23 },
                [text, second.path], ['private-folder', 'bundleSchemaId', 'createdAtMs', second.contentBase64,
                    'private-second-file', 'private-skill-frontmatter', 'qa-skill']);
        }
        case 'memory': {
            const fact = (id: string, value: string) => ({ id, text: value, sourceSessionRef, createdAtMs: 17 });
            return facet({ kind: MEMORY_DOC_ARTIFACT_KIND_V1, v: 1, title }, {
                v: 1, index: [], topics: [{ title: 'Topic title', summary: 'Topic summary', facts: [{ ...fact('private-fact', text),
                    supersedes: 'private-archived', decision: { reason: 'private-reason', sourceMessageRef: { kind: 'session', session: sourceSessionRef, messageId: 'private-message' },
                        approvedBy: { accountId: 'private-account', atMs: 10 } } },
                { ...fact('private-expired', 'private-expired-text'), expiresAtMs: 20 }] },
                { title: 'archive', summary: 'private-history', facts: [fact('private-archived', 'private-old-text')] }],
            }, [text, 'Topic title', 'Topic summary'], ['private-home', 'private-session', 'private-account', 'private-fact', 'private-message',
                'private-reason', 'private-history', 'private-expired', 'private-archived', 'private-old-text', 'createdAtMs']);
        }
        case 'other':
            return facet({ kind: 'client-extension.v1', title, description: text, ownerHint: 'private-account' },
                { content: 'private-body' }, [text], ['private-account', 'private-body']);
        default:
            return facet({ v: 1, kind: PROMPT_DOC_ARTIFACT_KIND_V2, title, folderId: 'private-folder', tags: ['private-tag'], favorite: true },
                { v: 1, markdown: text, createdAtMs: 17, updatedAtMs: 23 }, [text], ['private-folder', 'private-tag', 'favorite', 'createdAtMs', 'updatedAtMs']);
    }
};

it.each(['plain', 'e2ee'] as const)('opens only published fields of structured Artifacts on a %s Home', async mode => {
    const f = await createReviewedChildAuthorizationFixture({ artifactReads: true, publicShares: true });
    try {
        const recoverySecret = randomBytes(32);
        const content = tweetnacl.box.keyPair();
        const encryption = mode === 'plain' ? null : { type: 'dataKey' as const, publicKey: content.publicKey,
            machineKey: content.secretKey, contentRoot: deriveAccountContentRootV2(recoverySecret) };
        if (encryption) {
            await db.account.update({ where: { id: f.account.id }, data: { encryptionMode: mode,
                ...createSignedAccountContentBinding(content.publicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret)) } });
            await enrollE2eeFixtureAccount(f.account.id, recoverySecret);
        }
        const headers = { authorization: `Bearer ${f.presentUserToken}` };
        const owner = createAccountArtifactStore({ credentials: { token: f.presentUserToken, encryption },
            resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
                features: FeaturesResponseSchema.parse({ ...resolveArtifactQueryHintsFeature(), capabilities: {} }) }),
            getAccountEncryptionMode: async () => mode, serverIdentityId: await getOrCreateServerIdentityId() });
        await runWithServerHttpBaseUrl(f.origin, async () => {
            for (const kind of ['prompt', 'board', 'role', 'launch_profile', 'prompt_bundle', 'memory', 'other']) {
                const artifactId = randomUUID();
                const source = privateSource(artifactId, kind, 'First public instructions');
                await owner.create({ artifactId, header: source.header, body: source.body });
                const issued: ArtifactPublicLinkIssuedV1[] = [];
                const published = ArtifactActionOutputSchemasV1['artifact.public_link.create'].parse(await owner.publicLinks({
                    actionId: 'artifact.public_link.create', input: { artifactId, commentMode: 'off' },
                }, link => { issued.push(link); }));
                const guestUrl = new URL(issued[0]!.url);
                const openGuest = async () => {
                    const response = await f.app.inject({ url: `${sharePath}/${issued[0]!.lookupId}/content`, headers: { host: guestUrl.host } });
                    expect(response.statusCode, response.body).toBe(200);
                    const wire = StoredContentPublicShareReadResponseV1Schema.parse(response.json());
                    if (wire.content.kind !== 'artifact') throw new Error('Expected Artifact content');
                    const key = wire.encryptionMode === 'e2ee'
                        ? openPublicShareDataKeyV1({ encryptedDataKey: wire.encryptedDataKey!, secret: issued[0]!.secret }) : null;
                    const open = async (value: string) => {
                        if (!key) return decodePlainArtifactStoredContent(value);
                        const decoded = await openSessionDataKeyBundleV0(decodeBase64(value), key);
                        if (decoded.status !== 'authenticated') throw new Error('Guest could not open copy');
                        return decoded.value;
                    };
                    const openedHeader = await open(wire.content.header);
                    const openedSeal = key ? openArtifactSealedHeaderV1(openedHeader, wire.subject.id) : null;
                    if (key && kind === 'memory') {
                        expect.soft(openedSeal?.sealedFor).toEqual({ artifactId: wire.subject.id });
                        expect(openArtifactSealedHeaderV1(openedHeader, artifactId)).toBeNull();
                    }
                    const guestHeader = key ? openedSeal?.header : openedHeader;
                    const value = await open(wire.content.body);
                    if (!value || typeof value !== 'object' || !('body' in value)) throw new Error('Expected Artifact body');
                    return { header: guestHeader, body: value.body, version: wire.content.bodyVersion };
                };
                const opened = await openGuest();
                const projection = readPublicPageV1(opened.header, opened.body);
                expect.soft(projection?.sharedAtMs, kind).toBeGreaterThan(0);
                expect.soft(projection, kind).toMatchObject({ of: kind, title: source.title });
                expect.soft(opened.header, kind).toMatchObject({ kind: 'public-page.v1', v: 1, title: source.title });
                for (const visibleValue of source.visible) expect.soft(JSON.stringify(projection), kind).toContain(visibleValue);
                for (const privateValue of source.hidden) expect.soft(JSON.stringify(opened), kind).not.toContain(privateValue);
                const rawRequest = await f.app.inject({ method: 'POST', url: sharePath, headers, payload: {
                    subject: { kind: 'artifact', id: artifactId }, lookupId: randomUUID(), commentMode: 'off',
                    keyDerivation: 'fragment_v1', ...(mode === 'e2ee' ? { encryptedDataKey: 'YQ==' } : {}),
                } });
                expect.soft(rawRequest.json(), kind).toMatchObject({ error: 'artifact_kind_not_shareable' });
                const shareId = published.publicShare.id;
                const guestPath = `${sharePath}/${issued[0]!.lookupId}/content`;
                await db.publicSessionShare.update({ where: { id: shareId }, data: { artifactId, workflowSourceArtifactId: null } });
                try {
                    expect.soft((await f.app.inject({ url: guestPath, headers: { host: guestUrl.host } })).statusCode, kind).toBe(404);
                } finally {
                    await db.publicSessionShare.update({ where: { id: shareId }, data: {
                        artifactId: published.publicShare.subject.id, workflowSourceArtifactId: artifactId,
                    } });
                }
                const next = privateSource(artifactId, kind, 'Second public instructions');
                expect(await owner.update({ artifactId, header: next.header, body: next.body, expectedRevision: revision }), kind).toMatchObject({ ok: true });
                await expect(owner.publicLinks({ actionId: 'artifact.public_link.update', input: { artifactId, shareId, refreshContent: true } }, () => {}))
                    .resolves.toMatchObject({ publicShare: { id: shareId } });
                const refreshed = await openGuest();
                expect(readPublicPageV1(refreshed.header, refreshed.body)?.sharedAtMs).toBeGreaterThan(projection?.sharedAtMs ?? 0);
                await owner.publicLinks({ actionId: 'artifact.public_link.update', input: { artifactId, shareId, refreshContent: true } }, () => {});
                const unchanged = await openGuest();
                expect(unchanged).toEqual(refreshed);
                const reopened = JSON.stringify(refreshed);
                expect(reopened).toContain('Second public instructions');
                expect(reopened).not.toContain('First public instructions');
                for (const privateValue of next.hidden) expect.soft(reopened, kind).not.toContain(privateValue);
                expect(await owner.delete(artifactId)).toMatchObject({ ok: true });
                expect((await f.app.inject({ url: guestPath, headers: { host: guestUrl.host } })).statusCode).toBe(404);
            }
        });
    } finally {
        await f.app.close();
    }
});

it.each(['workflow', 'design', 'markdown'] as const)('opens the encrypted %s link with the correct item seal', async kind => {
    await withPublicationOwner('e2ee', async ({ f, owner, open }) => {
        const artifactId = randomUUID();
        const designWork = {
            v: 1, kind: 'design_work.v1', roots: ['frame'],
            nodes: { frame: { kind: 'frame', title: 'Review', children: [] } },
            viewports: [], themeModes: [], assets: [],
            frames: { frame: { frameId: 'frame', frameRevision: 1, styles: {}, stylesheet: '',
                layerTree: { roots: [], nodes: {} } } },
        };
        const source = kind === 'workflow' ? workflow(artifactId, 'Workflow link') : kind === 'design' ? {
            artifactId, header: { kind: 'design_preview.v1', title: 'Frozen design', frozenAt: Date.now() },
            body: new TextDecoder().decode(freezePublishedDesignArtifactV1('designTemplate', {
                header: { kind: designWork.kind }, body: JSON.stringify(designWork),
            })),
        } : { artifactId, header: { kind: 'markdown', title: 'Direct link' }, body: 'Direct content' };
        await owner.create(source);
        const wire = await open(artifactId, async (wire, link) => {
            if (wire.content.kind !== 'artifact' || !wire.encryptedDataKey) throw new Error('Expected an encrypted Artifact');
            const key = openPublicShareDataKeyV1({ encryptedDataKey: wire.encryptedDataKey, secret: link.secret });
            if (!key) throw new Error('Expected a guest key');
            const decoded = await openSessionDataKeyBundleV0(decodeBase64(wire.content.header), key);
            if (decoded.status !== 'authenticated') throw new Error('Guest could not open the header');
            expect(openArtifactSealedHeaderV1(decoded.value, randomUUID())).toBeNull();
            expect(openArtifactSealedHeaderV1(decoded.value, wire.subject.id)?.sealedFor)
                .toEqual({ artifactId: wire.subject.id, ...(kind === 'markdown' ? { ownerAccountId: f.account.id } : {}) });
        });
        expect(wire.subject.id === artifactId).toBe(kind !== 'workflow');
    });
});

it.each(['prompt', 'prompt_bundle'] as const)('shares an unclassified encrypted %s through Home', async kind => {
    await withPublicationOwner('e2ee', async ({ owner, open }) => {
        const source = privateSource(randomUUID(), kind, 'Text from an older client');
        await owner.create(source);
        await db.artifact.update({ where: { id: source.artifactId }, data: { kind: null } });
        const link = await open(source.artifactId);
        expect(link.content.kind).toBe('artifact');
    });
});

it.each(['plain', 'e2ee'] as const)('projects the linked copy into the %s delete warning', async mode => {
    await withPublicationOwner(mode, async ({ f, owner, headers, open }) => {
        const source = privateSource(randomUUID(), 'prompt', 'Open link');
        await owner.create(source);
        await open(source.artifactId);
        const read = await f.app.inject({ url: artifactPath(source.artifactId), headers });
        expect(read.statusCode).toBe(200);
        expect(read.json(), 'source marked for the linked-copy delete warning').toMatchObject({ hasOpenLinkedPublication: true });
    });
});

it.each(['plain', 'e2ee'] as const)('removes open and revoked public copies when deleting on a %s Home', async mode => {
    await withPublicationOwner(mode, async ({ owner, open }) => {
        for (const [kind, revoke] of [['prompt', false], ['prompt_bundle', true]] as const) {
            const source = privateSource(randomUUID(), kind, 'Content to delete');
            await owner.create(source);
            const link = await open(source.artifactId);
            if (revoke) {
                const share = await db.publicSessionShare.findUniqueOrThrow({ where: { artifactId: link.subject.id } });
                await owner.publicLinks({ actionId: 'artifact.public_link.revoke', input: {
                    artifactId: link.subject.id, shareId: share.id,
                } }, () => {});
                expect(await db.publicSessionShare.count({ where: { id: share.id } })).toBe(0);
            }
            expect(await owner.delete(source.artifactId)).toMatchObject({ ok: true });
            expect.soft(await db.artifact.count({ where: { id: link.subject.id } }), kind).toBe(0);
            expect(await db.artifact.count({ where: { id: source.artifactId } })).toBe(0);
        }
    });
});

it('preserves the source deletion when physical removal of the public copy fails', async () => {
    await withPublicationOwner('plain', async ({ owner, open }) => {
        const source = privateSource(randomUUID(), 'prompt', 'Content to delete');
        await owner.create(source);
        const link = await open(source.artifactId);
        const copyId = link.subject.id;
        // The derived public copy ID is a UUID. The trigger fails only its physical removal.
        expect(copyId).toMatch(/^[a-f0-9-]+$/);
        await db.$executeRawUnsafe(`
            CREATE TRIGGER fail_public_copy_removal BEFORE DELETE ON "Artifact"
            WHEN OLD.id = '${copyId}'
            BEGIN SELECT RAISE(ABORT, 'fixture public copy removal failure'); END
        `);
        try {
            expect(await owner.delete(source.artifactId)).toMatchObject({ ok: true });
            expect(await db.artifact.count({ where: { id: source.artifactId } })).toBe(0);
            expect(await db.artifact.findUnique({ where: { id: copyId }, select: { deletedAt: true } }),
                'failed physical removal leaves the copy retired').toMatchObject({ deletedAt: expect.any(Date) });
        } finally {
            await db.$executeRawUnsafe('DROP TRIGGER fail_public_copy_removal');
        }
    });
});

it('publishes explicit text for free kinds and excludes unknown structured content', async () => {
    await withPublicationOwner('plain', async ({ owner, open }) => {
        for (const [kind, mime, body, sections] of [
            ['note', 'text/plain', 'Note body', [{ kind: 'text', markdown: 'Note body' }]],
            ['report', 'Text/Markdown; charset=utf-8', '# Report body', [{ kind: 'text', markdown: '# Report body' }]],
            ['extension.v1', 'application/json', '{"owner":"private-owner","input":"private-input"}', []],
        ] as const) {
            const artifactId = randomUUID();
            await owner.create({ artifactId, header: { kind, mime, title: 'Published title', description: 'Public description',
                ownerHint: 'private-header' }, body });
            const { content } = await open(artifactId);
            if (content.kind !== 'artifact') throw new Error('Expected Artifact content');
            const header = decodePlainArtifactStoredContent(content.header);
            const value = decodePlainArtifactStoredContent(content.body);
            if (!value || typeof value !== 'object' || !('body' in value)) throw new Error('Expected Artifact body');
            const page = readPublicPageV1(header, value.body);
            expect.soft(page, kind).toMatchObject({ of: 'other', title: 'Published title', description: 'Public description', sections });
            expect(JSON.stringify({ header, value })).not.toContain('private-');
        }
    });
});

async function withPublicationOwner(
    mode: 'plain' | 'e2ee',
    run: (input: {
        f: Awaited<ReturnType<typeof createReviewedChildAuthorizationFixture>>;
        owner: ReturnType<typeof createAccountArtifactStore>;
        headers: { authorization: string };
        open: (artifactId: string, inspect?: (wire: ReturnType<typeof StoredContentPublicShareReadResponseV1Schema.parse>,
            link: ArtifactPublicLinkIssuedV1) => Promise<void>) => Promise<ReturnType<typeof StoredContentPublicShareReadResponseV1Schema.parse>>;
    }) => Promise<void>,
) {
    const f = await createReviewedChildAuthorizationFixture({ artifactReads: true, publicShares: true });
    try {
        const recoverySecret = randomBytes(32);
        const content = tweetnacl.box.keyPair();
        const encryption = mode === 'plain' ? null : { type: 'dataKey' as const, publicKey: content.publicKey,
            machineKey: content.secretKey, contentRoot: deriveAccountContentRootV2(recoverySecret) };
        if (encryption) {
            await db.account.update({ where: { id: f.account.id }, data: { encryptionMode: mode,
                ...createSignedAccountContentBinding(content.publicKey, tweetnacl.sign.keyPair.fromSeed(recoverySecret)) } });
            await enrollE2eeFixtureAccount(f.account.id, recoverySecret);
        }
        const headers = { authorization: `Bearer ${f.presentUserToken}` };
        const owner = createAccountArtifactStore({ credentials: { token: f.presentUserToken, encryption },
            resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated',
                features: FeaturesResponseSchema.parse({ ...resolveArtifactQueryHintsFeature(), capabilities: {} }) }),
            getAccountEncryptionMode: async () => mode, serverIdentityId: await getOrCreateServerIdentityId() });
        const open: Parameters<typeof run>[0]['open'] = async (artifactId, inspect) => {
            const issued: ArtifactPublicLinkIssuedV1[] = [];
            await owner.publicLinks({ actionId: 'artifact.public_link.create', input: { artifactId, commentMode: 'off' } }, link => { issued.push(link); });
            const link = issued[0]!;
            const response = await f.app.inject({ url: `${sharePath}/${link.lookupId}/content`, headers: { host: new URL(link.url).host } });
            expect(response.statusCode, response.body).toBe(200);
            const wire = StoredContentPublicShareReadResponseV1Schema.parse(response.json());
            await inspect?.(wire, link);
            return wire;
        };
        await runWithServerHttpBaseUrl(f.origin, () => run({ f, owner, headers, open }));
    } finally {
        await f.app.close();
    }
}
