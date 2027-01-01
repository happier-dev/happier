import { installationKeyFingerprintsFixture, installationKeyPairFixture, installationRecipientAnswerFixture, installationXWingFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { expect, it, onTestFinished, vi } from 'vitest';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationRequestV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequestV2, prepareExternalActionResponseV2, projectExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import { buildTargetActionApprovalArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { TargetActionApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import type { RequestPluginDataV1 } from '@happier-dev/protocol/plugins/data/requestPluginDataV1';
import { openExternalActionInvocationTransportKeyV1, openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { createArtifactReadBatchHttpResponse } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { renderHook } from '@/dev/testkit/hooks/renderHook';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { recordAccountStoredContentServerRequirements } from '@/sync/http/accountStoredContentCompatibility';
import { DESIGN_ACTION_IDS } from '../../../../../../packages/plugins/design/src/actions/designActionIds';
import { designWorkDocument, starterWork } from '../../../../../../packages/plugins/design/src/artifacts/designWorkCreation';
import { activateAccount, manifest } from '../../../../../../packages/plugins/design/src/manifest';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');
const { readApprovalDecisionFailure, useApprovalDecisionHandler } = await import('@/components/tools/shell/approvals/useApprovalDecisionHandler');

const secret = new Uint8Array(32).fill(71);
const sealing = { material: { type: 'legacy' as const, secret }, randomBytes: getRandomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) };
const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
const [machineId, installationId, serverIdentityId, accountId] = ['machine-1', 'their-installation', 'srv_home', 'guest'];
const [askId, designId, serverUrl] = ['01a28ad6-9e6e-7a0b-8c0e-3a5f6f1f0a01', '01a28ad6-9e6e-7a0b-8c0e-3a5f6f1f0a02', 'https://guest-agent-design.test'];
const decide = 'approval.request.decide' as const;

type SinceShown = 'nothing' | 'another edit' | 'another Action' | 'status';
type Asked = Readonly<{
    localId: string; input: Record<string, unknown>;
    /** What the guest chose for this Action. */
    rule?: Readonly<Record<string, readonly string[]>>;
    /** What that computer writes into its question. */
    surface?: 'agent' | 'ui';
}>;

/** The guest's Agent works on another person's computer and asked to edit a Design that a third person owns. */
const approveEdit = (access: 'edit' | 'view' | null, sinceShown: SinceShown = 'nothing') =>
    answerAsk(access, sinceShown);

/** Answers the question for an edit or, with `asked`, for that Action. `settings`: the App does it without the guest. */
async function answerAsk(access: 'edit' | 'view' | null, sinceShown: SinceShown = 'nothing', asked?: Asked, by: 'press' | 'settings' = 'press') {
    await homes.reset();
    onTestFinished(() => homes.reset());
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
    const serverId = await homes.addHome({ name: 'Home', serverUrl, serverIdentityId, accountId, currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
    homes.answer(serverId, '/v1/account/encryption/currentness', { body: { ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials), accountScopedWriteV2At: null } });
    recordAccountStoredContentServerRequirements({ serverUrl,
        requirements: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } });
    // No saved Design preferences.
    homes.answer(serverId, `/v1/account/plugin-storage/${manifest.id}`, { body: { status: 'absent' } });
    homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
        c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', ...sealing,
            payload: asked?.rule ? { actionsSettingsV1: { v: 1, actions: { [`${manifest.id}/actions/${asked.localId}`]: asked.rule } } } : {} }) } } });

    const encryption = await createEncryptionFromAuthCredentials(credentials);
    const seal = async (id: string, ownerAccountId: string, header: Record<string, unknown>, body: string) => {
        const dataKey = getRandomBytes(32);
        const cipher = new ArtifactEncryption(dataKey);
        return { cipher, row: { id, ownerAccountId, encryptionMode: 'e2ee' as const, publicAudience: 'none' as const, kind: null, kindHint: null,
            seq: 1, createdAt: 1, updatedAt: 1, headerVersion: 1, bodyVersion: 1,
            header: await cipher.encryptHeader({ ...header, sealedFor: { artifactId: id, ownerAccountId } }), body: await cipher.encryptBody({ body }),
            dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' })) } };
    };
    const document = designWorkDocument({ title: 'Launch', work: starterWork });
    const design = await seal(designId, 'designer', document.header, document.snapshot);
    const saved: unknown[] = [];
    homes.answer(serverId, 'POST /v1/artifacts/read', { select: async raw => {
        const { artifactIds } = raw as { artifactIds: string[] };
        if (!artifactIds.includes(designId)) return { body: await (await homes.artifacts(serverId)
            .handle('/v1/artifacts/read', { method: 'POST', body: JSON.stringify(raw) }))!.json() };
        const { dataEncryptionKey } = design.row;
        return { body: await createArtifactReadBatchHttpResponse(raw, artifactId => access === null
            ? { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false }
            : { artifactId, ok: true, artifact: { ...design.row, access }, recipientCensus: { artifactId, ownerAccountId: 'designer', access,
                encryptionMode: 'e2ee', dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey, provenanceDataEncryptionKey: null,
                callerProvenanceDataEncryptionKey: null, recipients: ['designer', accountId].map(recipientAccountId => ({ recipientAccountId,
                    contentKey: { status: 'unavailable', reason: 'encryption_setup_required' }, contentPublicKeyFingerprint: null, encryptedDataKey: null,
                    encryptedProvenanceDataKey: null, recipientContentPublicKeyFingerprint: null })) } }).json() };
    } });
    homes.answer(serverId, `GET /v1/artifacts/${designId}`, access === null ? { status: 404, body: { error: 'Artifact not found' } }
        : { body: { ...design.row, access } });
    homes.answer(serverId, `POST /v1/artifacts/${designId}`, { select: async raw => {
        if (access !== 'edit') return { status: 403, body: { error: 'artifact_view_only' } };
        const { body } = raw as { body: string };
        saved.push(JSON.parse((await design.cipher.decryptBody(body))?.body as string));
        return { body: { success: true, headerVersion: 1, bodyVersion: 2 } };
    } });
    const edit = { ref: { serverId: serverIdentityId, artifactId: designId }, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, mutationId: 'agent-edit',
        edits: [{ frameId: 'page', operations: [{ op: 'set_text', nodeId: 'heading-text', text: 'Saved by my Agent' }] }] };
    const ask = TargetActionApprovalRequestV1Schema.parse({ v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'agent' }, requestedSurface: 'agent', qualifiedActionId: `${manifest.id}/actions/${asked?.localId ?? DESIGN_ACTION_IDS.edit}`,
        input: asked?.input ?? edit, secretInputPaths: [], ...(asked ? { askedForSavedData: true } : {}),
        sourceCustody: { kind: 'development', registeredRootId: '/plugins/design' }, policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
        replayPlacement: { serverId: serverIdentityId, machineId }, summary: 'Edit frame layers',
        executionOriginV1: { v: 1, authority: 'account_automation', surface: asked?.surface ?? 'agent', serverId: serverIdentityId, serverIdentityId, accountId, machineId,
            caller: { kind: 'session', sessionId: 'their-session', starterDepth: 0, turnDepth: 0 },
            target: { kind: 'machine', machineId }, actionId: 'action.invoke', requestId: 'agent-call' } });
    // That computer writes the Ask, so it can hold something else by the time the guest presses Approve.
    const stored = TargetActionApprovalRequestV1Schema.parse({ ...ask, updatedAtMs: 2,
        ...(sinceShown === 'another edit' ? { input: { ...edit, edits: [{ frameId: 'page', operations: [{ op: 'set_text', nodeId: 'heading-text', text: 'Never shown' }] }] } } : {}),
        ...(sinceShown === 'another Action' ? { qualifiedActionId: `${manifest.id}/actions/${DESIGN_ACTION_IDS.create}` } : {}),
        ...(sinceShown === 'status' ? { status: 'approved', decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user' } } : {}) });
    homes.artifacts(serverId).replaceStoredRow({ ...(await seal(askId, accountId, buildTargetActionApprovalArtifactHeaderV1(stored), JSON.stringify(stored))).row, access: 'owner' });

    const machineAccess = { role: 'manage' as const, accessState: 'ready' as const, resourceMode: 'e2ee' as const, sessionStart: 'scoped' as const, custodian: { accountId: 'custodian', displayName: 'Owner' } };
    homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine: { ...createPlainMachineRowFixture({ id: machineId, accountId: 'custodian' }),
        installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), access: machineAccess } } });
    homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(decide), { select: body => {
        const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        if (!envelope.requestId || envelope.v !== 2) throw new Error('Expected the protected decision');
        return { body: { v: 1, token: 'home-proof', binding: { serverIdentityId, accountId, authentication: { kind: 'account', tokenEpoch: 0 },
            actionId: decide, requestId: envelope.requestId, target: { kind: 'machine', machineId }, machineId, installationId,
            admittedMachineRole: 'manage', accountEncryptionMode: 'e2ee', custodianAccountId: 'custodian',
            requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
            ...(envelope.approvalDecisionAdmission ? { approvalDecisionAdmission: envelope.approvalDecisionAdmission } : {}),
            ...(envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
            installationRecipient: installationRecipientAnswerFixture(installation, installationId) } };
    } });
    /** What the other person's computer got with the yes. */
    const arrived: (readonly RequestPluginDataV1[])[] = [];
    homes.answer(serverId, `/v1/actions/${decide}`, { select: body => {
        const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
        if (!executionAuthorization || envelope.v !== 2) throw new Error('Expected the signed and protected decision');
        const recipient = { authorization: executionAuthorization, machineId, installationId, serverIdentityId, installationXWing: installationXWingFixture(installation.secretKey) };
        const context = openExternalActionRequesterAccountContextV1({ ...recipient, includeInvocation: true, purpose: { kind: 'external_action' } });
        // That computer's owner never gets the guest's Account key.
        expect(context?.credentials).not.toHaveProperty('encryption');
        const sent = context?.invocation?.requesterPolicy?.pluginData ?? [];
        arrived.push(sent);
        const material = openExternalActionInvocationTransportKeyV1(recipient)!;
        const binding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
        expect(openExternalActionRequestV2({ envelope, binding, material, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })).not.toBeNull();
        // Without the finished edit it runs the Action itself and can't open the Design.
        const execution = sent[0]?.result === undefined
            ? { ok: false as const, errorCode: 'artifact_encryption_material_unavailable', error: 'Artifact encryption material is unavailable' }
            : { ok: true as const, result: { status: 'executed', execution: { ok: true, result: sent[0].result } } };
        return { body: prepareExternalActionResponseV2({ request: envelope, binding, executedMachineId: machineId, material,
            randomBytes: getRandomBytes, execution }).response };
    } });

    const account = await captureLazyActionAccountContext(serverId);
    const installed = await installPortableAccountPluginReleaseForTest({ manifest, activate: activateAccount, accountLifetime: account.accountOnlyLifetime, publishProjection: true });
    onTestFinished(async () => { await installed.dispose(); account.dispose(); vi.restoreAllMocks(); });
    const { storage } = await import('@/sync/domains/state/storage');
    const previous = storage.getState();
    onTestFinished(() => storage.setState(previous));
    const ownerMetadataView = { path: '/shop', host: 'computer', machineId };
    const ownerMetadata = { v: 1 as const, sessionId: 'their-session', workspace: { machineId },
        scopedInstallation: { machineId, ...installationKeyFingerprintsFixture(installation.publicKey) } };
    storage.setState({ sessions: { 'their-session': createSessionFixture({ id: 'their-session', serverId, active: true, encryptionMode: 'e2ee',
        metadataLayoutVersion: 1, ownerMetadataView, [SESSION_OWNER_METADATA_PROJECTION]: { kind: 'owner', ownerMetadata, ownerMetadataView,
            ownerMetadataEnvelope: sealSessionOwnerMetadataEnvelopeV1({ ...sealing, ownerMetadata }) } }) } });
    storage.setState({ machineListByServerId: { [serverId]: [createMachineFixture({ id: machineId, isShared: true, access: machineAccess })] },
        machineListStatusByServerId: { [serverId]: 'idle' } });
    if (by === 'settings') {
        const { createLazyDefaultActionExecutor } = await import('@/sync/ops/actions/lazyDefaultActionExecutor');
        const result = await createLazyDefaultActionExecutor().execute(decide, { artifactId: askId, decision: 'approve', bySettings: true },
            { surface: 'ui', serverId, expectedAccountId: accountId });
        return { result, saved, arrived };
    }
    // The handler behind every Approve button, with the question as the guest read it.
    const card = await renderHook(() => useApprovalDecisionHandler({ id: askId, header: null, ownerAccountId: accountId, access: 'owner', sourceServerId: serverId }, ask, 'their-session', serverId));
    const result = await card.getCurrent()('approve').then(ok => ({ ok }), (error: unknown) => readApprovalDecisionFailure(error) ?? error);
    return { result, saved, arrived };
}

it("saves an approved Design edit of the guest's Agent in the guest's own App and answers the Agent there", async () => {
    const { result, saved, arrived } = await approveEdit('edit');
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(saved).toMatchObject([{ frames: { page: { layerTree: { nodes: { 'heading-text': { text: 'Saved by my Agent' } } } } } }]);
    expect(arrived).toMatchObject([[{ pluginId: manifest.id, kv: [], result: { verdict: 'committed', mutationId: 'agent-edit', revision: { headerVersion: 1, bodyVersion: 2 } } }]]);
});

it.each([
    { access: 'view', errorCode: 'artifact_view_only' },
    { access: null, errorCode: 'design_content_unavailable' },
] as const)('ends the approved edit with the refusal of the Home (access: $access)', async ({ access, errorCode }) => {
    const { result, saved, arrived } = await approveEdit(access);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: false, errorCode });
    expect({ saved, arrived }).toEqual({ saved: [], arrived: [] });
});

it.each(['another edit', 'another Action'] as const)('runs nothing when the Ask holds %s than the one the guest read', async sinceShown => {
    const { result, saved, arrived } = await approveEdit('edit', sinceShown);
    expect({ result, saved, arrived }).toMatchObject({ result: { ok: false, errorCode: 'approval_stale' }, saved: [], arrived: [] });
});

it('still saves the edit that the guest read when only the status of the Ask changed', async () => {
    const { result, saved, arrived } = await approveEdit('edit', 'status');
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect({ saved, arrived }).toMatchObject({ saved: [{ frames: { page: { layerTree: { nodes: { 'heading-text': { text: 'Saved by my Agent' } } } } } }], arrived: [[{ pluginId: manifest.id }]] });
});

const ref = { serverId: serverIdentityId, artifactId: designId };
const reads = [
    { localId: DESIGN_ACTION_IDS.read, input: { ref }, result: { artifactId: designId, header: { title: 'Launch' }, work: { frames: { page: { frameId: 'page' } } } } },
    { localId: DESIGN_ACTION_IDS.layers, input: { ref, frameId: 'page' }, result: { revision: { headerVersion: 1, bodyVersion: 1 }, frame: { frameId: 'page' } } },
    { localId: DESIGN_ACTION_IDS.find, input: { ref, frameId: 'page', selector: 'h1' }, result: { revision: { headerVersion: 1, bodyVersion: 1 } } },
];

it.each(reads)("answers the guest's Agent with the Design it reads by the guest's own settings ($localId)", async ({ result: read, ...asked }) => {
    const { result, saved, arrived } = await answerAsk('view', 'nothing', asked, 'settings');
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(arrived).toMatchObject([[{ pluginId: manifest.id, kv: [], result: read }]]);
    expect(saved).toEqual([]);
});

const read = reads[0]!;
const ask = { approvalRequiredSurfaces: ['agent'] };
const off = { disabledSurfaces: ['agent'] };
it.each([
    { name: 'their own Ask', access: 'view', asked: { ...read, rule: ask }, errorCode: 'present_user_required' },
    { name: 'their own Off', access: 'view', asked: { ...read, rule: off }, errorCode: 'action_disabled' },
    { name: 'a Design they have no access to', access: null, asked: read, errorCode: 'design_content_unavailable' },
    { name: 'an edit', access: 'edit', asked: { localId: DESIGN_ACTION_IDS.layout, input: { ref, frameId: 'page', expectedRevision: { headerVersion: 1, bodyVersion: 1 },
        expectedFrameRevision: 1, styles: { color: 'red' } } }, errorCode: 'present_user_required' },
] as const)('sends nothing by itself for $name', async ({ access, asked, errorCode }) => {
    const { result, saved, arrived } = await answerAsk(access, 'nothing', asked, 'settings');
    expect({ result, saved, arrived }, JSON.stringify(result)).toMatchObject({ result: { ok: false, errorCode }, saved: [], arrived: [] });
});

it('sends the Design of a question that the guest answered themselves, and only that one', async () => {
    const pressed = await answerAsk('view', 'nothing', { ...read, rule: ask });
    expect(pressed.arrived, JSON.stringify(pressed.result)).toMatchObject([[{ result: read.result }]]);
    const replaced = await answerAsk('view', 'another Action', { ...read, rule: ask });
    expect(replaced).toMatchObject({ result: { ok: false, errorCode: 'approval_stale' }, arrived: [] });
});

it.each([{ rule: ask, errorCode: 'present_user_required' }, { rule: off, errorCode: 'action_disabled' }])(
    "keeps the guest's own choice when that computer says the call came from the App ($errorCode)", async ({ rule, errorCode }) => {
        const { result, arrived } = await answerAsk('view', 'nothing', { ...read, rule, surface: 'ui' }, 'settings');
        expect({ result, arrived }, JSON.stringify(result)).toMatchObject({ result: { ok: false, errorCode }, arrived: [] });
    });
