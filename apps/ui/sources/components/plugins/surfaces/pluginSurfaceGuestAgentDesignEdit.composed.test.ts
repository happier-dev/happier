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
import { createSealingLegacyAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { createArtifactReadBatchHttpResponse } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { PluginAvailabilityActionHttpPathsV1 } from '@happier-dev/protocol/plugins/availability';
import { DESIGN_ACTION_IDS } from '../../../../../../packages/plugins/design/src/actions/designActionIds';
import { designWorkDocument, starterWork } from '../../../../../../packages/plugins/design/src/artifacts/designWorkCreation';
import { manifest } from '../../../../../../packages/plugins/design/src/manifest';

/** The running App. What it loaded of a plugin stays loaded, so an App that never opened Design has to start anew. */
async function startApp() {
    const { createHomeGovernanceHarness, installHomeGovernanceBoundaries } = await import('@/dev/testkit/harness/homeGovernanceHarness');
    const homes = createHomeGovernanceHarness();
    installHomeGovernanceBoundaries(homes);
    return { homes, ...await import('@/sync/ops/actions/actionAccountContext'), ...await import('@/dev/testkit/harness/portableAccountPlugin'),
        ...await import('@/components/tools/shell/approvals/useApprovalDecisionHandler'), ...await import('@/dev/testkit/hooks/renderHook'),
        ...await import('@/dev/testkit/fixtures/sessionFixtures'), ...await import('@/sync/domains/session/readSessionOwnerMetadataView'),
        ...await import('@/sync/http/accountStoredContentCompatibility'), ...await import('@/sync/domains/state/storage'),
        ...await import('@/sync/domains/server/serverRuntime'), ...await import('@/sync/domains/scope/activeServerAccountScope'), ...await import('@/sync/runtime/orchestration/appliedActiveServerRuntime'),
        activateAccount: (await import('../../../../../../packages/plugins/design/src/manifest')).activateAccount };
}
let app = await startApp();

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
    /** The Actions that the guest lets their Agent and plugins do without asking, and what they chose for the save itself. */
    allowed?: readonly string[]; saveAllowed?: boolean; saveRule?: Readonly<Record<string, readonly string[]>>;
    /** What that computer writes into its question. */
    surface?: 'agent' | 'ui';
    /** How often the App answers, as two open Apps do. */
    answers?: number;
    /** They press Approve on the same question afterwards. */
    thenApproves?: boolean;
    /** Who asked, when it was not the guest's Agent in their running Session. */
    from?: Readonly<{ accountId?: string; sessionId?: string }>;
}>;

/** The guest's Agent works on another person's computer and asked to edit a Design that a third person owns. */
const approveEdit = (access: 'edit' | 'view' | null, sinceShown: SinceShown = 'nothing') =>
    answerAsk(access, sinceShown);

/** Answers the question for an edit or, with `asked`, for that Action. `settings`: the App does it without the guest. */
async function answerAsk(access: 'edit' | 'view' | null, sinceShown: SinceShown = 'nothing', asked?: Asked, by: 'press' | 'settings' = 'press',
    /** `unopened`: the App came with Design, but nothing there has needed it yet. `unreadable`: and it can't read which plugins that Home has. */
    design: 'opened' | 'unopened' | 'unreadable' = 'opened',
    /** What the App has on screen. It can know this Home by its local id until it learns the published one. */
    shown: 'this Home' | 'this Home by its local id' | 'another Home' = 'this Home',
    /** A page that showed Design for this Home and was closed before the answer. Since then the Home may not answer what the Account has of it. */
    closedPage?: Readonly<{ sinceUnreadable?: 'intents.list' | 'materializations.read' }>) {
    if (design !== 'opened') {
        vi.resetModules();
        app = await startApp();
    }
    const { homes, captureLazyActionAccountContext, installPortableAccountPluginReleaseForTest, prepareUnopenedBundledAccountPluginForTest, answerSourceDeclaredAccountPluginForHome, renderHook,
        readApprovalDecisionFailure, useApprovalDecisionHandler, recordAccountStoredContentServerRequirements, createSessionFixture,
        SESSION_OWNER_METADATA_PROJECTION, activateAccount, storage, getActiveServerSnapshot, getActiveServerAccountScope, publishAppliedActiveServerSnapshot,
        publishAppliedActiveServerRuntimeAvailability } = app;
    const plugin = { manifest, activate: activateAccount, packageName: '@happier-dev/plugins-design' };
    const unopened = design !== 'opened' ? await prepareUnopenedBundledAccountPluginForTest(plugin) : undefined;
    onTestFinished(() => unopened?.dispose());
    await homes.reset();
    onTestFinished(() => homes.reset());
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
    const serverId = await homes.addHome({ name: 'Home', serverUrl, serverIdentityId, accountId, currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
    // The App can also write for this Account, a question of its own as well.
    const currentness = { body: { ...await createSealingLegacyAccountEncryptionCurrentnessFixture({ secret, homeId: serverIdentityId, accountId }), accountScopedWriteV2At: null } };
    homes.answer(serverId, '/v1/account/encryption/currentness', currentness);
    homes.answer(serverId, '/v1/account/encryption/currentness?recipient=seal', currentness);
    recordAccountStoredContentServerRequirements({ serverUrl,
        requirements: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } });
    // No saved Design preferences.
    homes.answer(serverId, `/v1/account/plugin-storage/${manifest.id}`, { body: { status: 'absent' } });
    homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
        c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', ...sealing,
            payload: asked ? { actionsSettingsV1: { v: 1, actions: {
                ...(asked.rule ? { [`${manifest.id}/actions/${asked.localId}`]: asked.rule } : {}), ...(asked.saveRule ? { 'artifact.update': asked.saveRule } : {}) },
                approvalWaivedSurfaces: { ...Object.fromEntries((asked.allowed ?? []).map(localId => [`${manifest.id}/actions/${localId}`, ['agent']])),
                    ...(asked.saveAllowed ? { 'artifact.update': ['plugin'] } : {}) } } } : {} }) } } });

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
    const savedDesign = await seal(designId, 'designer', document.header, document.snapshot);
    const saved: unknown[] = [];
    homes.answer(serverId, 'POST /v1/artifacts/read', { select: async raw => {
        const { artifactIds } = raw as { artifactIds: string[] };
        if (!artifactIds.includes(designId)) return { body: await (await homes.artifacts(serverId)
            .handle('/v1/artifacts/read', { method: 'POST', body: JSON.stringify(raw) }))!.json() };
        const { dataEncryptionKey } = savedDesign.row;
        return { body: await createArtifactReadBatchHttpResponse(raw, artifactId => access === null
            ? { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false }
            : { artifactId, ok: true, artifact: { ...savedDesign.row, access }, recipientCensus: { artifactId, ownerAccountId: 'designer', access,
                encryptionMode: 'e2ee', dataEncryptionKey, callerDataEncryptionKey: dataEncryptionKey, provenanceDataEncryptionKey: null,
                callerProvenanceDataEncryptionKey: null, recipients: ['designer', accountId].map(recipientAccountId => ({ recipientAccountId,
                    contentKey: { status: 'unavailable', reason: 'encryption_setup_required' }, contentPublicKeyFingerprint: null, encryptedDataKey: null,
                    encryptedProvenanceDataKey: null, recipientContentPublicKeyFingerprint: null })) } }).json() };
    } });
    homes.answer(serverId, `GET /v1/artifacts/${designId}`, access === null ? { status: 404, body: { error: 'Artifact not found' } }
        : { body: { ...savedDesign.row, access } });
    homes.answer(serverId, `POST /v1/artifacts/${designId}`, { select: async raw => {
        if (access !== 'edit') return { status: 403, body: { error: 'artifact_view_only' } };
        const { body, expectedBodyVersion } = raw as { body: string; expectedBodyVersion: number };
        const { headerVersion, bodyVersion, header } = savedDesign.row;
        if (expectedBodyVersion !== bodyVersion) return { body: { success: false, error: 'version-mismatch',
            currentHeaderVersion: headerVersion, currentBodyVersion: bodyVersion, currentHeader: header, currentBody: savedDesign.row.body } };
        saved.push(JSON.parse((await savedDesign.cipher.decryptBody(body))?.body as string));
        Object.assign(savedDesign.row, { body, bodyVersion: bodyVersion + 1 });
        return { body: { success: true, headerVersion, bodyVersion: bodyVersion + 1 } };
    } });
    const edit = { ref: { serverId: serverIdentityId, artifactId: designId }, expectedRevision: { headerVersion: 1, bodyVersion: 1 }, mutationId: 'agent-edit',
        edits: [{ frameId: 'page', operations: [{ op: 'set_text', nodeId: 'heading-text', text: 'Saved by my Agent' }] }] };
    const ask = TargetActionApprovalRequestV1Schema.parse({ v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
        createdBy: { surface: 'agent' }, requestedSurface: 'agent', qualifiedActionId: `${manifest.id}/actions/${asked?.localId ?? DESIGN_ACTION_IDS.edit}`,
        input: asked?.input ?? edit, secretInputPaths: [], ...(asked ? { askedForSavedData: true } : {}),
        sourceCustody: { kind: 'development', registeredRootId: '/plugins/design' }, policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
        replayPlacement: { serverId: serverIdentityId, machineId }, summary: 'Edit frame layers',
        executionOriginV1: { v: 1, authority: 'account_automation', surface: asked?.surface ?? 'agent', serverId: serverIdentityId, serverIdentityId, accountId: asked?.from?.accountId ?? accountId, machineId,
            caller: { kind: 'session', sessionId: asked?.from?.sessionId ?? 'their-session', starterDepth: 0, turnDepth: 0 },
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
    const another = shown === 'another Home';
    if (another) await homes.addHome({ name: 'Another Home', serverUrl: 'https://another-home.test', serverIdentityId: 'srv_another', accountId: 'guest-there' });
    // Sign-in stores the name the active Home has at that moment.
    storage.getState().activateProfileScope({ serverId: shown === 'this Home by its local id' ? serverId : getActiveServerSnapshot().serverId,
        accountId: another ? 'guest-there' : accountId });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    onTestFinished(() => { publishAppliedActiveServerRuntimeAvailability(false); });
    const onScreen = getActiveServerAccountScope()!;
    if (shown === 'this Home') expect(onScreen).toEqual(account.accountOnlyLifetime.scope);
    else expect(onScreen).not.toEqual(account.accountOnlyLifetime.scope);
    if (shown !== 'this Home') {
        if (design !== 'unreadable') answerSourceDeclaredAccountPluginForHome(homes, serverId, manifest.id);
        unopened?.showOther(onScreen);
    }
    const installed = unopened ? shown === 'this Home' ? await unopened.install(account.accountOnlyLifetime) : { dispose: async () => {} }
        : await installPortableAccountPluginReleaseForTest({ ...plugin, accountLifetime: account.accountOnlyLifetime, publishProjection: true });
    onTestFinished(async () => { await installed.dispose(); account.dispose(); vi.restoreAllMocks(); });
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
    if (closedPage) {
        const { ensureAddressedPluginAccountAvailability, readPluginAccountAvailability, usePluginAccountUiProjectionInputs } = await import('@/sync/domains/plugins/availability/projection');
        const { scope } = account.accountOnlyLifetime;
        const readExecution = () => readPluginAccountAvailability(scope).readCurrentAccountExecution(manifest.id);
        const pluginIds = [manifest.id];
        await ensureAddressedPluginAccountAvailability(account.accountOnlyLifetime, manifest.id);
        const page = await renderHook(() => usePluginAccountUiProjectionInputs(scope, { enabled: true, pluginIds }));
        await vi.waitFor(() => expect(readExecution()).toMatchObject({ code: 'plugin_ui_declaration_pending' }));
        await page.unmount();
        expect(readExecution()).toMatchObject({ code: 'plugin_account_execution_unavailable' });
        if (closedPage.sinceUnreadable) homes.answer(serverId, `POST ${PluginAvailabilityActionHttpPathsV1[`account.plugins.availability.${closedPage.sinceUnreadable}`]}`,
            { status: 503, body: { error: 'unavailable' } });
    }
    if (by === 'settings') {
        const { createLazyDefaultActionExecutor } = await import('@/sync/ops/actions/lazyDefaultActionExecutor');
        const answer = () => createLazyDefaultActionExecutor().execute(decide, { artifactId: askId, decision: 'approve', bySettings: true },
            { surface: 'ui', serverId, expectedAccountId: accountId });
        const result = await answer();
        const again = asked?.answers === 2 ? await answer() : undefined;
        const press = asked?.thenApproves ? await renderHook(() => useApprovalDecisionHandler({ id: askId, header: null, ownerAccountId: accountId, access: 'owner', sourceServerId: serverId }, ask, 'their-session', serverId)) : undefined;
        const approved = await press?.getCurrent()('approve').catch((error: unknown) => readApprovalDecisionFailure(error) ?? error);
        const otherQuestions = homes.artifacts(serverId).list().filter(row => row.id !== askId).length;
        return { result, again, approved, otherQuestions, saved, arrived };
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

/** The same edit, which the guest lets their Agent make without asking. */
const allowedEdit = { localId: DESIGN_ACTION_IDS.edit, allowed: [DESIGN_ACTION_IDS.edit], saveAllowed: true, input: { ref, expectedRevision: { headerVersion: 1, bodyVersion: 1 },
    mutationId: 'agent-edit', edits: [{ frameId: 'page', operations: [{ op: 'set_text', nodeId: 'heading-text', text: 'Saved by my Agent' }] }] } };
const savedOnce = { saved: [{ frames: { page: { layerTree: { nodes: { 'heading-text': { text: 'Saved by my Agent' } } } } } }],
    arrived: [[{ pluginId: manifest.id, kv: [], result: { verdict: 'committed', mutationId: 'agent-edit', revision: { headerVersion: 1, bodyVersion: 2 } } }]] };

it("saves an allowed edit of the guest's Agent by the guest's own settings", async () => {
    const { result, saved, arrived } = await answerAsk('edit', 'nothing', allowedEdit, 'settings');
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect({ saved, arrived }).toMatchObject(savedOnce);
});

it('does not save an allowed edit again when a second App answers the same question', async () => {
    const { result, again, saved, arrived } = await answerAsk('edit', 'nothing', { ...allowedEdit, answers: 2 }, 'settings');
    expect({ result, again }, JSON.stringify({ result, again })).toMatchObject({ result: { ok: true }, again: { ok: false, errorCode: 'version_mismatch' } });
    expect({ saved, arrived }).toMatchObject(savedOnce);
    expect(saved).toHaveLength(1);
});

it.each([
    { name: 'their own Ask', access: 'edit', asked: { allowed: [], rule: ask }, errorCode: 'present_user_required' },
    { name: 'nothing chosen', access: 'edit', asked: { allowed: [] }, errorCode: 'present_user_required' },
    { name: 'their own Off', access: 'edit', asked: { rule: off }, errorCode: 'action_disabled' },
    { name: 'another edit allowed', access: 'edit', asked: { allowed: [DESIGN_ACTION_IDS.layout] }, errorCode: 'present_user_required' },
    { name: "somebody else's question", access: 'edit', asked: { from: { accountId: 'somebody-else' } }, errorCode: 'present_user_required' },
    { name: 'a question of a Session they have not running there', access: 'edit', asked: { from: { sessionId: 'another-session' } }, errorCode: 'present_user_required' },
    { name: 'a Design they may only view', access: 'view', asked: {}, errorCode: 'artifact_view_only' },
    { name: 'a Design they have no access to', access: null, asked: {}, errorCode: 'design_content_unavailable' },
] as const)('saves no edit by itself with $name', async ({ access, asked, errorCode }) => {
    const { result, saved, arrived } = await answerAsk(access, 'nothing', { ...allowedEdit, ...asked }, 'settings');
    expect({ result, saved, arrived }, JSON.stringify(result)).toMatchObject({ result: { ok: false, errorCode }, saved: [], arrived: [] });
});

it.each([
    { name: 'nothing chosen for the save', asked: {} },
    { name: 'Ask before a plugin saves', asked: { saveRule: { approvalRequiredSurfaces: ['plugin'] } } },
])('leaves an allowed edit with its one question, and saves it once they approve, with ', async ({ asked }) => {
    const waits = { ok: false, errorCode: 'present_user_required' };
    const settings = await answerAsk('edit', 'nothing', { ...allowedEdit, saveAllowed: false, ...asked, answers: 2 }, 'settings');
    expect(settings, JSON.stringify(settings)).toMatchObject({ result: waits, again: waits, otherQuestions: 0, saved: [], arrived: [] });
    const pressed = await answerAsk('edit', 'nothing', { ...allowedEdit, saveAllowed: false, ...asked, thenApproves: true }, 'settings');
    expect(pressed, JSON.stringify(pressed)).toMatchObject({ result: waits, otherQuestions: 0, ...savedOnce });
});

/** Most people answer on the Session page and never opened Design there since the App started. */
const answerUnopened = (...[access, sinceShown, asked, by]: Parameters<typeof answerAsk>) => answerAsk(access, sinceShown, asked, by, 'unopened');

it.each(['this Home', 'this Home by its local id', 'another Home'] as const)('saves the approved edit in an App that shows %s and never opened Design', async shown => {
    const { result, saved, arrived } = await answerAsk('edit', 'nothing', undefined, 'press', 'unopened', shown);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect({ saved, arrived }).toMatchObject({ saved: [{ frames: { page: { layerTree: { nodes: { 'heading-text': { text: 'Saved by my Agent' } } } } } }],
        arrived: [[{ pluginId: manifest.id, kv: [], result: { verdict: 'committed', revision: { headerVersion: 1, bodyVersion: 2 } } }]] });
});

it('saves the approved edit for another Home after the page that showed Design there has closed', async () => {
    const { result, saved, arrived } = await answerAsk('edit', 'nothing', undefined, 'press', 'unopened', 'another Home', {});
    expect({ result, saved, arrived }, JSON.stringify(result)).toMatchObject({ result: { ok: true },
        saved: [{ frames: { page: { layerTree: { nodes: { 'heading-text': { text: 'Saved by my Agent' } } } } } }],
        arrived: [[{ pluginId: manifest.id, kv: [], result: { verdict: 'committed', revision: { headerVersion: 1, bodyVersion: 2 } } }]] });
});

it.each(['intents.list', 'materializations.read'] as const)('sends no yes for the edit when that page has closed and the Home no longer answers $0', async sinceUnreadable => {
    const { result, saved, arrived } = await answerAsk('edit', 'nothing', undefined, 'press', 'unopened', 'another Home', { sinceUnreadable });
    expect({ result, saved, arrived }, JSON.stringify(result)).toMatchObject({
        result: { ok: false, errorCode: 'plugin_surface_client_action_unavailable' }, saved: [], arrived: [] });
});

it('sends no yes for the edit when the App can not read which plugins that Home has', async () => {
    const { result, saved, arrived } = await answerAsk('edit', 'nothing', undefined, 'press', 'unreadable', 'another Home');
    expect({ result, saved, arrived }, JSON.stringify(result)).toMatchObject({
        result: { ok: false, errorCode: 'plugin_surface_client_action_unavailable' }, saved: [], arrived: [] });
});

it.each(['this Home', 'this Home by its local id', 'another Home'] as const)('answers an allowed read by settings in an App that shows %s', async shown => {
    const { result, arrived } = await answerAsk('view', 'nothing', read, 'settings', 'unopened', shown);
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(arrived).toMatchObject([[{ pluginId: manifest.id, kv: [], result: read.result }]]);
});

it.each([
    { name: 'a view-only Design', access: 'view', sinceShown: 'nothing', errorCode: 'artifact_view_only' },
    { name: 'another edit', access: 'edit', sinceShown: 'another edit', errorCode: 'approval_stale' },
    { name: 'another Action', access: 'edit', sinceShown: 'another Action', errorCode: 'approval_stale' },
] as const)('refuses $name in an App where Design was never opened', async ({ access, sinceShown, errorCode }) => {
    const { result, saved, arrived } = await answerUnopened(access, sinceShown);
    expect({ result, saved, arrived }, JSON.stringify(result)).toMatchObject({ result: { ok: false, errorCode }, saved: [], arrived: [] });
});

it.each([...reads.map(asked => ({ ...asked, by: 'settings' as const })), { ...read, rule: ask, by: 'press' as const }])(
    'answers a read where Design was never opened ($localId, by $by)', async ({ result: expected, by, ...asked }) => {
        const { result, arrived } = await answerUnopened('view', 'nothing', asked, by);
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
        expect(arrived).toMatchObject([[{ pluginId: manifest.id, kv: [], result: expected }]]);
    });

it.each([{ rule: ask, errorCode: 'present_user_required' }, { rule: off, errorCode: 'action_disabled' }])(
    "keeps the guest's own choice where Design was never opened ($errorCode)", async ({ rule, errorCode }) => {
        const { result, arrived } = await answerUnopened('view', 'nothing', { ...read, rule }, 'settings');
        expect({ result, arrived }, JSON.stringify(result)).toMatchObject({ result: { ok: false, errorCode }, arrived: [] });
    });

it('saves an allowed edit by settings where Design was never opened', async () => {
    const { result, saved, arrived } = await answerAsk('edit', 'nothing', allowedEdit, 'settings', 'unopened');
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true });
    expect({ saved, arrived }).toMatchObject(savedOnce);
});
