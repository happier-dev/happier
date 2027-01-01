import axios from 'axios';
import type { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { afterEach, beforeEach, describe, expect, it, vi, onTestFinished } from 'vitest';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { addSealingAccountHomeForTests, makeSignedAccountResourceRecipient } from '@/dev/testkit/harness/accountResourceRecipient';
import { createArtifactReadBatchHttpResponse } from '@/dev/testkit/harness/artifactStoreBoundary';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { PROJECT_SOURCE_SETUP_REQUIREMENTS_ACTION_ID_V1 } from '@happier-dev/protocol/actions/specs/projectSourcesActionIdsV1';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1,
    AccountApiTokensCreateHttpInputV1Schema, AccountApiTokensRevokeActionInputV1Schema,
    AccountApiTokenSummaryV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1, createDeploymentReceiptDetailV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1, createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createDeploymentSecretVariableBindingV1 } from '@happier-dev/deployment-protocol/testing/v1';
import { DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1 } from '@happier-dev/deployment-protocol/v1';
import { encodeBase64, decodeBase64 } from '@/encryption/base64';
import { AES256Encryption } from '@/sync/encryption/encryptor';
import { createMachineMetadataFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { openMachineOwnerShareStatementV1 } from '@happier-dev/protocol/machines/machineOwnerShareStatementV1';
import { MachinePublishedMetadataV1Schema } from '@happier-dev/protocol/machines/machinePublishedContentV1';
import { deriveAccountContentRootV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { projectPrivateLabelForRecipientV1, sealPrivateLabelV1 } from '@happier-dev/protocol/crypto/privateLabelV1';
import { PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH, PrivateLabelRecipientCensusRequestV1Schema, PrivateLabelRecipientCensusResponseV1Schema } from '@happier-dev/protocol/crypto/privateLabelRecipientCensusV1';
import { ArtifactRecipientKeyEnvelopeCommitInputV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { sealLegacySessionDataKeyEnvelopeFixtureV1 as encryptDataKeyForRecipientV0 } from '@happier-dev/protocol/testing/legacySessionDataKeyEnvelopeFixture';
import { MachineAccessGrantSetInputV1Schema, MachineAccessGrantsListResponseV1Schema } from '@happier-dev/protocol/machines/machineAccessV1';
import { ProjectDeploymentDefaultsOutputV1Schema } from '@happier-dev/protocol/projects/projectDeploymentDefaultsV1';
import { createWorkflowAutomationDetailFixture, createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { AutomationDefinitionDetailSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { WorkflowApprovedOperationV1Schema } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { WorkflowTriggerListResultV1Schema } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { WorkflowDefinitionV1Schema } from '@happier-dev/protocol/workflows/workflowV1';
import { AutomationStoredWorkflowDefinitionV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { SharedSavedSecretCreateInputV1Schema, SharedSavedSecretListOutputV1Schema, SavedSecretResourceEnvelopeRepairInputV1Schema,
    SHARED_SAVED_SECRET_ACTION_PATHS_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { DeploymentOwnServerContentV1Schema } from '@happier-dev/protocol/deployments/deploymentReceiptContentV1';
import { DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1, DeploymentVersionListInputV1Schema, DeploymentVersionListResultV1Schema } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { DeploymentBindingsSetInputV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import { buildItemSharesKvKeyV1 } from '@happier-dev/protocol/teams/itemShareRecordV1';
import { createAccountKvHttpFixture } from '@/dev/testkit/fixtures/accountKvHttpFixture';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { ActionsSettingsV1Schema, setScopedActionApprovalPreference } from '@happier-dev/protocol/actions/actionSettings';
import { ProjectSourcesUpdateInputV1Schema, ProjectSourceV1Schema } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { APPROVAL_ARTIFACT_KINDS_V1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { createUiApprovalRequest, decideApprovalAsInbox } from '@/dev/testkit/harness/approvalInbox';
import nacl from 'tweetnacl';

// Only the network, device credential store and disconnected socket boundary
// are replaced. Account capture, settings, admission and Source dispatch stay real.
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');
const { createEncryptionFromAuthCredentials } = await import('@/auth/encryption/createEncryptionFromAuthCredentials');
const { ArtifactEncryption } = await import('@/sync/encryption/artifactEncryption');
const { openArtifactPrivateRevisionMetadata } = await import('@/sync/domains/artifacts/accountArtifactEnvelope');
let restoreScopedMovePolicy: (() => void) | undefined;

function accountTokenLabel(tokenId: string, value: string, accountId: string,
    encryption: Awaited<ReturnType<typeof createEncryptionFromAuthCredentials>> | null = null,
) {
    const binding = { entity: 'account_api_token', field: 'label', id: tokenId };
    if (!encryption) return projectPrivateLabelForRecipientV1({ recipientAccountId: accountId,
        stored: sealPrivateLabelV1({ mode: 'plain', binding, value }) });
    const dataKey = nacl.randomBytes(32);
    const stored = sealPrivateLabelV1({ mode: 'e2ee', binding, value, dataKey, randomBytes: nacl.randomBytes,
        recipients: [{ accountId, envelope: {
            encryptedDataKey: encryptDataKeyForRecipientV0(dataKey, encodeBase64(encryption.contentDataKey, 'base64')),
            recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey),
        } }] });
    return projectPrivateLabelForRecipientV1({ stored, recipientAccountId: accountId });
}

/** Drive the mounted UI's native review through the real Account Action host. */
function executeReviewedMove(input: unknown,
    review: NonNullable<NonNullable<Parameters<typeof createDefaultActionExecutor>[0]>['presentUserActionConfirmation']>,
    options?: Readonly<{
        presentReissuedApiToken?: NonNullable<Parameters<typeof createDefaultActionExecutor>[0]>['presentReissuedApiToken'];
    }>,
) {
    return createDefaultActionExecutor({
        presentUserActionConfirmation: review,
        ...(options?.presentReissuedApiToken ? { presentReissuedApiToken: options.presentReissuedApiToken } : {}),
    })
        .execute('projects.sources.moveToTeam', input, { surface: 'ui', authority: 'present_user' });
}

beforeEach(async () => { await homes.reset(); await loadSyncSingletonForTests(); });
afterEach(async () => {
    restoreScopedMovePolicy?.();
    restoreScopedMovePolicy = undefined;
    const { resetSavedSecretCatalogEngineForTests } = await import('@/sync/engine/settings/savedSecretCatalogEngine');
    resetSavedSecretCatalogEngineForTests();
    await homes.reset();
});

function answerMoveDefaults(serverId: string, sourceId: string, sourceRevision: number) {
    homes.answer(serverId, `GET /v1/projects/${sourceId}/deployment-defaults`, { body:
        ProjectDeploymentDefaultsOutputV1Schema.parse({ ok: true, projectSourceId: sourceId,
            sourceRevision, revision: 0, content: null }) });
}

function answerNoSavedDeploymentVersions(serverId: string, projectSourceId: string) {
    homes.answer(serverId, `POST ${DEPLOYMENT_VERSION_LIST_HTTP_PATH_V1}`, { select: raw => {
        expect(DeploymentVersionListInputV1Schema.parse(raw).projectSourceId).toBe(projectSourceId);
        return { body: DeploymentVersionListResultV1Schema.parse({ items: [] }) };
    } });
}

function answerMoveMachine(serverId: string, machineId: string) {
    homes.answer(serverId, `GET /v1/machines/${machineId}/access`, { body: MachineAccessGrantsListResponseV1Schema.parse({
        machineId, custodian: { accountId: 'account-owner', displayName: 'Owner' },
        access: { custodian: { accountId: 'account-owner', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
        canManage: true, grants: [], ownDirectGrant: false, ownAccessSources: [],
    }) });
}

async function requireMoveReview(serverId: string, secret?: Uint8Array) {
    await homes.requireUiApproval(serverId, 'projects.sources.moveToTeam');
    if (secret) homes.answer(serverId, '/v2/account/settings', { body: { version: 2, content: { t: 'encrypted',
        c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings', material: { type: 'legacy', secret },
            payload: { actionsSettingsV1: ActionsSettingsV1Schema.parse({ v: 1, actions: {
                'projects.sources.moveToTeam': { approvalRequiredSurfaces: ['ui'] },
            } }) }, randomBytes: nacl.randomBytes }),
    } } });
}

function requireFixtureContentArtifactId(header: { id: string; contentArtifactId: string | null }): string {
    if (header.contentArtifactId === null) throw new Error(`Fixture ${header.id} has no content artifact`);
    return header.contentArtifactId;
}

async function openMoveScenario(options: Readonly<{ failure?: 'move-documents-unavailable' | 'token-unknown' | 'grant-pending' | 'grant-mixed' | 'secret-preparation-pending' | 'trigger-refused';
    mode?: 'plain' | 'e2ee'; scopedRequire?: boolean; reviewPolicy?: 'default' | 'waived' }> = {}) {
    const mode = options.mode ?? (options.failure === 'secret-preparation-pending' ? 'e2ee' : 'plain');
    const accountSecret = new Uint8Array(32).fill(11);
    const serverIdentityId = 'srv_composed_move';
    const home = { name: 'Composed Move', serverUrl: 'https://composed-source-move.test',
        serverIdentityId, accountId: 'account-owner', currentAccount: true };
    const sealedHome = mode === 'e2ee' ? await addSealingAccountHomeForTests(homes, { ...home, credentials: {
        token: createAccountTokenForTests(home.accountId, { currentAccount: true }), secret: encodeBase64(accountSecret, 'base64url'),
    } }) : null;
    const serverId = sealedHome?.serverId ?? await homes.addHome(home);
    let source = ProjectSourceV1Schema.parse({ id: 'source-app', revision: 4, name: 'App', createdByAccountId: 'account-owner',
        owner: { kind: 'account', accountId: 'account-owner' }, audience: [
            { principal: { kind: 'account', accountId: 'account-owner' }, level: 'view' },
            { principal: { kind: 'account', accountId: 'unrelated-reader' }, level: 'view' },
        ] });
    const detail = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId: serverIdentityId }) });
    const binding = createDeploymentSecretVariableBindingV1({ name: 'PASSWORD', phase: 'runtime', resourceId: 'original', resourceRevision: 2 });
    detail.content.bindings = [binding];
    const encryptedMove = mode === 'e2ee' && options.scopedRequire === true;
    const receiptFixture = createDeploymentReceiptDetailV1();
    const receipt = encryptedMove ? createDeploymentReceiptDetailV1({ deployment: {
        ...receiptFixture.deployment,
        environmentId: detail.environment.id, targetLinkId: detail.targetLinks[0]!.targetLink.id,
    } }) : null;
    if (receipt) detail.targetLinks[0]!.targetLink.activeDeploymentId = receipt.deployment.id;
    answerNoSavedDeploymentVersions(serverId, source.id);
    const effects: string[] = [];
    const preparedArtifactIds = new Set<string>();
    const preparedSecretIds = new Set<string>();
    homes.answer(serverId, '/v1/projects/sources/source-app', { select: () => ({ body: { ok: true, source, canManage: true, canManageOwner: true, canManageSessionDefaults: true } }) });
    homes.answer(serverId, 'PATCH /v1/projects/sources/source-app', { select: raw => {
        const input = ProjectSourcesUpdateInputV1Schema.parse(raw);
        effects.push(input.patch.owner ? 'source-owner' : 'source-audience');
        if (options.failure === 'move-documents-unavailable') return { status: 409, body: { ok: false, error: 'source_move_documents_unavailable', current: source } };
        expect(input.expectedRevision).toBe(source.revision);
        if (input.patch.owner) {
            expect(effects).toContain('bindings');
            const artifactId = requireFixtureContentArtifactId(detail.environment);
            expect(artifactId).not.toBe('artifact-environment');
            expect(homes.artifacts(serverId).readGrants(artifactId)).toContainEqual(expect.objectContaining({
                principal: { kind: 'team', teamId: 'team' }, accessLevel: 'admin',
            }));
            if (mode === 'e2ee') expect(preparedArtifactIds.has(artifactId)).toBe(true);
        } else {
            expect(effects).toContain('token-root-revoke');
            expect(effects).toContain('token-child-revoke');
            expect(effects).toContain('trigger');
        }
        source = ProjectSourceV1Schema.parse({ ...source, ...input.patch, revision: source.revision + 1 });
        detail.environment.owner = source.owner!;
        return { body: { ok: true, source, canManage: true, canManageOwner: true, canManageSessionDefaults: true,
            ...(encryptedMove && input.patch.owner ? { documentRecipientsAwaitingSignIn: [{ accountId: 'late-recipient', displayName: 'Alex' }] } : {}) } };
    } });
    answerMoveDefaults(serverId, source.id, source.revision);
    homes.answer(serverId, '/v1/deployments/environments', { select: (_raw, request) => {
        const query = new URL(request.url).searchParams;
        expect(query.get('projectSourceId')).toBe(source.id);
        // Move inventory includes retained Environments. The later collector read uses the active list.
        if (query.get('includeDeleted') !== 'true') expect(effects).toContain('bindings');
        return { body: { ok: true, items: [detail.environment], nextCursor: null, coverage: 'complete' } };
    } });
    homes.answer(serverId, `/v1/deployments/environments/${detail.environment.id}`, { select: (_raw, request) => {
        // Inventory opts in; the canonical bindings and approval-scope owners also
        // use this same ordinary GET without requesting retained cleanup facts.
        const cleanupRequested = new URL(request.url).searchParams.get('includeRetainedTargetLinkCleanup') === 'true';
        return { body: {
        ok: true, environment: detail.environment, targetLinks: detail.targetLinks.map(item => item.targetLink),
        ...(cleanupRequested ? { retainedTargetLinkCleanupCompleteIds: [] } : {}),
    } }; } });
    homes.answer(serverId, `/v1/deployments/environments/${detail.environment.id}/deployments`, { body: { ok: true, items: receipt ? [receipt.deployment] : [], nextCursor: null } });
    homes.answer(serverId, `/v1/deployments/environments/${detail.environment.id}/domains`, { body: {
        ok: true, environmentId: detail.environment.id, revision: detail.environment.revision, domains: [], nextCursor: null,
    } });
    const custodian = { accountId: encryptedMove ? 'account-owner' : 'other-machine-owner', displayName: 'Machine owner' };
    const machineAccess = MachineAccessGrantsListResponseV1Schema.parse({
        machineId: 'machine-a', custodian, access: { custodian, role: 'manage', resourceMode: encryptedMove ? 'e2ee' : 'plain', accessState: 'ready' },
        canManage: true, grants: encryptedMove ? [] : [{ machineId: 'machine-a', principal: { kind: 'account', accountId: 'account-owner' }, level: 'admin',
            display: { name: 'Owner' }, readiness: 'ready', audience: [{ accountId: 'account-owner', displayName: 'Owner',
                readiness: 'ready', reason: null, canPrepareKeys: false }], removal: { losesAccessAccountIds: ['account-owner'] } }],
        ownDirectGrant: !encryptedMove, ownAccessSources: encryptedMove ? [] : [{ principal: { kind: 'account', accountId: 'account-owner' }, displayName: 'Owner' }],
    });
    let savedTeamGrant: (typeof machineAccess.grants)[number] | undefined;
    const installationId = 'installed-machine-a';
    const machineKey = new Uint8Array(32).fill(13);
    const machineCipher = new AES256Encryption(machineKey);
    let metadata = encodeBase64((await machineCipher.encrypt([createMachineMetadataFixture()]))[0]!);
    let metadataVersion = 1;
    let dataEncryptionKey: string | undefined;
    const answerSharedMachine = (boundary: Awaited<ReturnType<typeof answerExternalActionAccountForHome>>) => {
        homes.answer(serverId, 'GET /v1/machines/machine-a/access', { select: () => ({ body: {
            ...machineAccess, grants: savedTeamGrant ? [...machineAccess.grants, savedTeamGrant] : machineAccess.grants,
        } }) });
        homes.answer(serverId, 'GET /v1/machines/machine-a', { select: () => ({ body: { machine: {
            ...boundary.machine, access: machineAccess.access,
            ...(encryptedMove ? { metadata, metadataVersion, dataEncryptionKey, storageMode: 'e2ee',
                keyBasis: { dataEncryptionKey, metadataVersion, daemonStateVersion: boundary.machine.daemonStateVersion } } : {}),
        } } }) });
    };
    homes.answer(serverId, 'PUT /v1/machines/machine-a/access', { select: raw => {
        const input = MachineAccessGrantSetInputV1Schema.parse({ serverId, machineId: 'machine-a',
            ...(raw && typeof raw === 'object' ? raw : {}) });
        effects.push('machine-team');
        if (!input.level) throw new Error('Expected a whole-Machine grant');
        const grant = { machineId: input.machineId, principal: input.principal, level: input.level };
        const readiness = options.failure === 'grant-pending' ? 'key_pending' : encryptedMove ? 'refused' : 'ready';
        if (encryptedMove) {
            const audience: typeof machineAccess.grants[number]['audience'] = [];
            if (readiness === 'refused') audience.push({
                accountId: 'plaintext-member', displayName: 'Plaintext member', readiness: 'refused',
                reason: 'recipient_encryption_incompatible', canPrepareKeys: false,
            });
            if (options.failure === 'grant-mixed' || readiness === 'key_pending') audience.push({
                accountId: 'pending-member', displayName: 'Pending member', readiness: 'key_pending',
                reason: 'recipient_key_pending', canPrepareKeys: true,
            });
            savedTeamGrant = { ...grant, display: { name: 'Team' }, readiness,
                audience, removal: { losesAccessAccountIds: [] } };
        }
        return { body: { kind: 'saved', grant, readiness, canPrepareKeys: false } };
    } });
    homes.answer(serverId, 'DELETE /v1/machines/machine-a/access', { select: () => {
        effects.push('machine-withdraw');
        expect(effects).toContain('token-root-revoke');
        expect(effects).toContain('token-child-revoke');
        expect(effects).toContain('trigger');
        return { body: { kind: 'removed', effectiveAccess: 'manage' } };
    } });
    const { captureLazyActionAccountContext } = await import('./actionAccountContext');
    const writer = await captureLazyActionAccountContext(serverId);
    const scope = writer.accountLifetime.scope;
    const encryption = mode === 'e2ee' ? await createEncryptionFromAuthCredentials(writer.credentials) : null;
    if (encryptedMove) {
        dataEncryptionKey = encodeBase64(await encryption!.encryptEncryptionKey(machineKey, { suite: 'legacy', purpose: 'machine' }));
        const scopedSocket = await import('@/sync/runtime/orchestration/serverScopedRpc/createEphemeralServerSocketClient');
        const socket = vi.spyOn(scopedSocket, 'createEphemeralServerSocketClient').mockResolvedValue({
            connected: true, emit: vi.fn(), disconnect: vi.fn(),
            emitWithAck: async (event: string, raw: unknown) => {
                expect(event).toBe('machine-update-metadata');
                expect(raw).toMatchObject({ machineId: 'machine-a', expectedDataEncryptionKey: dataEncryptionKey, expectedVersion: metadataVersion });
                const payload = raw as { metadata: string };
                metadata = payload.metadata;
                const [opened] = await machineCipher.decrypt([decodeBase64(metadata)]);
                const share = await openMachineOwnerShareStatementV1(MachinePublishedMetadataV1Schema.parse(opened).ownerShareStatement,
                    { homeId: serverIdentityId, machineId: 'machine-a', installationId, accountId: home.accountId },
                    deriveAccountContentRootV2(accountSecret));
                expect(share?.manage?.teamIds).toEqual(['team']);
                return { result: 'success', version: ++metadataVersion, metadata };
            },
        } as unknown as Awaited<ReturnType<typeof scopedSocket.createEphemeralServerSocketClient>>);
        onTestFinished(() => { socket.mockRestore(); });
    }
    try {
        await writer.createArtifactDocument({ artifactId: requireFixtureContentArtifactId(detail.environment),
            header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name }, body: JSON.stringify(detail.content) });
        for (const link of detail.targetLinks) await writer.createArtifactDocument({ artifactId: requireFixtureContentArtifactId(link.targetLink),
            header: { kind: 'deployment-target-link.v1', title: 'Target' }, body: JSON.stringify(link.content) });
        if (receipt?.deployment.contentArtifactId) await writer.createArtifactDocument({ artifactId: receipt.deployment.contentArtifactId,
            header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'Deployment' }, body: JSON.stringify(receipt.content) });
    } finally { writer.dispose(); }
    const teamAccountId = 'team-member';
    const teamSigningSeed = new Uint8Array(32).fill(53);
    const teamKey = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(54));
    const teamProof = mode === 'e2ee' && options.failure !== 'secret-preparation-pending'
        ? await makeSignedAccountResourceRecipient({ homeId: serverIdentityId, accountId: teamAccountId,
            recoverySecret: new Uint8Array(32).fill(55), incumbentSigningSeed: teamSigningSeed }) : null;
    const teamRecipient = teamProof && await createXWingDraft11Recipient(teamProof.xWingSeed);
    const kem = teamRecipient && await loadXWingDraft11();
    const openTeamKey = (encryptedDataKey: string, purpose: 'artifact' | 'artifact-provenance' | 'saved-secret') => {
        if (!teamRecipient || !kem) throw new Error('Expected the Team member fixture recipient');
        const key = openEncryptedDataKeyEnvelopeV1({ envelope: decodeBase64(encryptedDataKey), purpose, recipient: teamRecipient, kem });
        if (!key) throw new Error(`Expected the Team member to open its ${purpose} key`);
        return key;
    };
    if (teamProof) {
        // This HTTP fixture extends the existing Artifact persistence boundary
        // with a real Team audience and committed recipient envelopes.
        const artifacts = homes.artifacts(serverId);
        const signing = nacl.sign.keyPair.fromSeed(teamSigningSeed);
        const recipient = { ...teamProof.projection, recipientAccountId: teamAccountId, contentKey: { status: 'available' as const,
            accountSigningPublicKey: Buffer.from(signing.publicKey).toString('hex'), contentPublicKey: encodeBase64(teamKey.publicKey),
            contentPublicKeySignature: encodeBase64(signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey,
                contentPublicKey: teamKey.publicKey })) }, contentPublicKeyFingerprint: teamProof.verified.bindingFingerprint };
        const envelopes = new Map<string, ReturnType<typeof ArtifactRecipientKeyEnvelopeCommitInputV1Schema.parse>['recipientKeyEnvelopes'][number]>();
        const serveCommit = (artifactId: string) => homes.answer(serverId, `POST /v1/artifacts/${artifactId}/access/key-envelopes`, { select: async raw => {
            const input = ArtifactRecipientKeyEnvelopeCommitInputV1Schema.parse(raw);
            const envelope = input.recipientKeyEnvelopes[0]!;
            expect(input.recipientKeyEnvelopes).toHaveLength(1);
            expect(envelope.recipientAccountId).toBe('team-member');
            const dataKey = openTeamKey(envelope.encryptedDataKey, 'artifact');
            const artifact = artifacts.read(artifactId)!;
            expect(typeof envelope.encryptedProvenanceDataKey).toBe(artifact.provenanceDataEncryptionKey ? 'string' : 'undefined');
            const managersKey = envelope.encryptedProvenanceDataKey ? openTeamKey(envelope.encryptedProvenanceDataKey, 'artifact-provenance') : null;
            expect(await new ArtifactEncryption(dataKey!).decryptBody(artifact.body!)).toMatchObject({ body: expect.any(String) });
            expect(await openArtifactPrivateRevisionMetadata({ mode: 'e2ee', artifactId, bodyVersion: artifact.bodyVersion!,
                provenance: artifact.provenance, dataKey: managersKey, contentDataKey: dataKey })).toMatchObject({ savedBy: { kind: 'person', accountId: 'account-owner' } });
            envelopes.set(artifactId, envelope);
            preparedArtifactIds.add(artifactId);
            return { body: { appliedRecipientAccountIds: ['team-member'], skippedRecipientAccountIds: [] } };
        } });
        artifacts.list().forEach(artifact => serveCommit(artifact.id));
        homes.answer(serverId, 'POST /v1/artifacts', { select: async (_raw, request) => {
            const response = await artifacts.handle('/v1/artifacts', request.init);
            if (!response) throw new Error('Expected the existing Artifact creation boundary');
            const body: unknown = await response.json();
            if (body && typeof body === 'object' && 'id' in body && typeof body.id === 'string') serveCommit(body.id);
            return { status: response.status, body };
        } });
        homes.answer(serverId, 'POST /v1/artifacts/read', { select: async raw => {
            const response = createArtifactReadBatchHttpResponse(raw, artifactId => {
                const artifact = artifacts.read(artifactId);
                if (!artifact) return { artifactId, ok: false, error: 'artifact_not_found', status: 404, retryable: false };
                const envelope = envelopes.get(artifactId);
                const teamGranted = artifacts.readGrants(artifactId).some(grant => grant.principal.kind === 'team' && grant.principal.teamId === 'team');
                return { artifactId, ok: true, artifact, recipientCensus: { artifactId, ownerAccountId: 'account-owner', access: 'owner',
                    encryptionMode: 'e2ee', dataEncryptionKey: artifact.dataEncryptionKey, callerDataEncryptionKey: artifact.dataEncryptionKey,
                    provenanceDataEncryptionKey: artifact.provenanceDataEncryptionKey ?? null, callerProvenanceDataEncryptionKey: artifact.provenanceDataEncryptionKey ?? null,
                    recipients: teamGranted ? [{ ...recipient, encryptedDataKey: envelope?.encryptedDataKey ?? null,
                        encryptedProvenanceDataKey: envelope?.encryptedProvenanceDataKey ?? null,
                        recipientContentPublicKeyFingerprint: envelope?.recipientContentPublicKeyFingerprint ?? null }] : [] } };
            });
            return { body: await response.json() };
        } });
    }
    const materials = new Map<string, ReturnType<typeof SavedSecretResourceMaterialsResponseV1Schema.parse>['resources'][number]>();
    const material = (resourceId: string, storedContent: unknown, revision: number,
        recipientEnvelope: { encryptedDataKey: string; recipientContentPublicKeyFingerprint: string } | null) =>
        SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [{ resourceId, encryptionMode: mode, storedContent, recipientEnvelope,
        entry: {
            ref: `happier:shared-secret:v1:${resourceId}`, source: 'shared_resource', relationship: 'owner', ownerAccountId: 'account-owner',
            name: 'Password', kind: 'token', revision, materialStatus: 'ready',
            capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true },
        },
    }] }).resources[0]!;
    const content = { v: 1 as const, name: 'Password', kind: 'token' as const, value: 'move-secret-sentinel' };
    const resourceKey = mode === 'e2ee' ? new Uint8Array(32).fill(13) : undefined;
    const original = material('original', mode === 'plain'
        ? sealSavedSecretResourceStoredContentV1({ resourceId: 'original', mode, content })
        : sealSavedSecretResourceStoredContentV1({ resourceId: 'original', mode, resourceDataKey: resourceKey!,
            content, randomBytes: nacl.randomBytes }), 2, resourceKey && encryption ? {
        encryptedDataKey: encodeBase64(await encryption.encryptEncryptionKey(resourceKey, { suite: 'legacy', purpose: 'saved-secret' })),
        recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey),
    } : null);
    materials.set('original', original);
    homes.answer(serverId, 'GET /v1/account/saved-secrets/resources', {
        select: () => ({ body: SharedSavedSecretListOutputV1Schema.parse({
            resources: Array.from(materials.values(), resource => resource.entry),
        }) }),
    });
    homes.answer(serverId, '/v1/account/saved-secrets/resources/materials', { select: (_raw, request) => {
        const id = new URL(request.url).searchParams.get('resourceId');
        return { body: { resources: id && materials.has(id) ? [materials.get(id)] : [] } };
    } });
    homes.answer(serverId, SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create'], { select: raw => {
        const input = SharedSavedSecretCreateInputV1Schema.parse(raw);
        effects.push('secret-copy');
        expect(effects).toContain('machine-team');
        expect(input).toMatchObject({ teamGrants: ['team'], accountGrants: [], groupGrants: [] });
        const envelope = input.keyEnvelopes?.[0];
        if (mode === 'e2ee') expect(envelope?.recipientAccountId).toBe(home.accountId);
        materials.set(input.resourceId, material(input.resourceId, input.storedContent, 1, envelope ? {
            encryptedDataKey: envelope.encryptedDataKey,
            recipientContentPublicKeyFingerprint: envelope.recipientContentPublicKeyFingerprint,
        } : null));
        return { body: { resourceId: input.resourceId, revision: 1 } };
    } });
    if (mode === 'e2ee') {
        const kv = createAccountKvHttpFixture();
        for (const [method, path] of [['GET', `/v1/kv/${encodeURIComponent(buildItemSharesKvKeyV1('saved_secret'))}`], ['POST', '/v1/kv'], ['POST', '/v1/kv/bulk']]) {
            homes.answer(serverId, `${method} ${path}`, { select: async (_raw, request) => {
                const response = await kv.handleFetch(request.url, request.init);
                if (!response) throw new Error('Expected the Account key-value boundary');
                return { status: response.status, body: await response.json() };
            } });
        }
        homes.answer(serverId, '/v1/account/saved-secrets/resources/envelope-census', options.failure === 'secret-preparation-pending'
            ? { status: 503, body: { error: 'temporarily_unavailable' } }
            : { select: (_raw, request) => {
                const resourceId = new URL(request.url).searchParams.get('resourceId');
                return { body: { resourceId, revision: 1, nextCursor: null, recipients: [{
                    account: { kind: 'account', accountId: 'team-member', firstName: 'Team member', lastName: null, username: null, avatarUrl: null },
                    readiness: { status: 'available', contentPublicKey: encodeBase64(teamKey.publicKey),
                        contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(teamKey.publicKey) },
                    ...teamProof?.projection, envelopeStatus: resourceId && preparedSecretIds.has(resourceId) ? 'prepared' : 'missing',
                }] } };
            } });
        homes.answer(serverId, 'POST /v1/account/saved-secrets/resources/envelopes/repair', { select: async raw => {
            const input = SavedSecretResourceEnvelopeRepairInputV1Schema.parse(raw);
            const stored = materials.get(input.resourceId)!;
            if (!('recipientEnvelope' in stored) || !stored.recipientEnvelope) throw new Error('Expected ready E2EE Secret material');
            const ownerKey = await encryption!.decryptEncryptionKey(stored.recipientEnvelope.encryptedDataKey, {
                ...scope, dataKeyPurpose: 'saved-secret', workClass: 'interactive',
            });
            if (!ownerKey) throw new Error('Expected the copied Secret to retain its Account owner envelope');
            expect(input.keyEnvelopes).toHaveLength(1);
            expect(input.keyEnvelopes[0]!.recipientAccountId).toBe('team-member');
            expect(openTeamKey(input.keyEnvelopes[0]!.encryptedDataKey, 'saved-secret')).toEqual(ownerKey);
            preparedSecretIds.add(input.resourceId);
            return { body: { resourceId: input.resourceId, revision: input.expectedRevision } };
        } });
    }
    // The canonical daemon HTTP boundary preserves the Account's plain/E2EE
    // codec; CLI composed tests own preparation beneath that remote boundary.
    answerSharedMachine(await answerExternalActionAccountForHome(homes, serverId, {
        machineId: 'machine-a', ...(encryptedMove ? { installationId } : {}), actionId: 'deployments.bindings.set', tokenEpoch: 0,
        execute: async raw => {
            const input = DeploymentBindingsSetInputV1Schema.parse(raw);
            if (!('set' in input)) throw new Error('Expected authored Move bindings');
            expect(input.set).toHaveLength(1);
            const source = input.set[0]!.source;
            expect(source.kind).toBe('secret');
            if (source.kind !== 'secret') throw new Error('Expected copied Secret');
            expect(source.ref).not.toBe(binding.source.ref);
            const remoteAccount = await captureLazyActionAccountContext(serverId);
            let candidate: Awaited<ReturnType<typeof remoteAccount.createArtifactDocument>>;
            try {
                candidate = await remoteAccount.createArtifactDocument({ header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: detail.content.name },
                    body: JSON.stringify({ ...detail.content, bindings: input.set }) });
            } finally { remoteAccount.dispose(); }
            effects.push('bindings');
            detail.environment = { ...detail.environment, revision: input.expectedRevision + 1,
                contentArtifactId: candidate.artifactId, contentHeaderVersion: candidate.revision.headerVersion,
                contentBodyVersion: candidate.revision.bodyVersion };
            return { ok: true, environmentId: detail.environment.id, revision: detail.environment.revision,
                preparedArtifact: { contentArtifactId: candidate.artifactId, contentHeaderVersion: candidate.revision.headerVersion,
                    contentBodyVersion: candidate.revision.bodyVersion } };
        },
    }));
    const token = (tokenId: string, parentTokenId: string | null) => {
        return AccountApiTokenSummaryV1Schema.parse({ tokenId,
            label: accountTokenLabel(tokenId, parentTokenId ? 'CI child' : 'CI root', 'account-owner', encryption),
            displayPrefix: `hap_v1_${tokenId.slice(0, 8)}`, createdAt: '2026-08-22T12:00:00.000Z', lastUsedAt: null,
            expiresAt: parentTokenId ? '2027-01-01T00:00:00.000Z' : null,
            hasEncryptionAccess: !parentTokenId && mode === 'e2ee', hasUnattendedTeamAccess: false, grant: API_TOKEN_FULL_GRANT_V1,
            parentTokenId, activeChildCount: parentTokenId ? 0 : 1, embedConfig: null });
    };
    const root = token('dd03e74b-4aae-4a0a-81ee-1c23ddc4525d', null);
    const child = token('ee03e74b-4aae-4a0a-81ee-1c23ddc4525d', root.tokenId);
    const activeTokens = new Map<string, ReturnType<typeof token>>([
        [root.tokenId, root],
        [child.tokenId, child],
    ]);
    let failTokenUnknown = options.failure === 'token-unknown';
    let failTriggerRefused = options.failure === 'trigger-refused';
    let createdTokenCount = 0;
    const createdBearers: string[] = [];
    homes.answer(serverId, ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, { select: () => ({ body: { tokens: [...activeTokens.values()] } }) });
    homes.answer(serverId, ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1, { select: raw => {
        const input = AccountApiTokensCreateHttpInputV1Schema.parse(raw);
        const which = createdTokenCount === 0 ? 'root' : 'child';
        createdTokenCount++;
        effects.push(`token-${which}-create`);
        expect(source.owner).toEqual({ kind: 'team', teamId: 'team' });
        expect(input.authorizeUnattendedTeamAccess).toBe(true);
        expect(input.tokenId).not.toBe(root.tokenId);
        expect(input.tokenId).not.toBe(child.tokenId);
        if (failTokenUnknown && which === 'child') return { dispatchThenFail: true };
        const bearer = `hap_v1_${input.tokenId}_${encodeBase64(new Uint8Array(32).fill(7), 'base64url')}`;
        createdBearers.push(bearer);
        const created = AccountApiTokenSummaryV1Schema.parse({
            tokenId: input.tokenId,
            label: projectPrivateLabelForRecipientV1({ recipientAccountId: 'account-owner', stored: input.label }),
            displayPrefix: `hap_v1_${input.tokenId.slice(0, 8)}`,
            createdAt: '2026-08-22T12:05:00.000Z', lastUsedAt: null, expiresAt: input.expiresAt ?? null,
            hasEncryptionAccess: Boolean(input.encryption), hasUnattendedTeamAccess: true,
            grant: input.grant ?? API_TOKEN_FULL_GRANT_V1,
            parentTokenId: input.parentTokenId ?? null, activeChildCount: 0, embedConfig: input.embedConfig ?? null,
        });
        activeTokens.set(created.tokenId, created);
        return { body: { token: bearer, apiToken: created } };
    } });
    homes.answer(serverId, ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1, { select: raw => {
        const input = AccountApiTokensRevokeActionInputV1Schema.parse(raw);
        const which = input.tokenId === child.tokenId ? 'child' : 'root';
        effects.push(`token-${which}-revoke`);
        expect(source.owner).toEqual({ kind: 'team', teamId: 'team' });
        const existed = activeTokens.delete(input.tokenId);
        return { body: { revoked: existed } };
    } });
    homes.answer(serverId, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, { select: () => {
        throw new Error('Move to Team must reissue CI tokens via create+revoke, not update');
    } });
    homes.answer(serverId, `POST ${PRIVATE_LABEL_SEAL_RECIPIENT_CENSUS_PATH}`, { select: raw => {
        expect(PrivateLabelRecipientCensusRequestV1Schema.parse(raw).owner).toEqual({ kind: 'account', accountId: home.accountId });
        const currentness = sealedHome?.currentness;
        return { body: PrivateLabelRecipientCensusResponseV1Schema.parse({ contentEncryptionMode: mode,
            recipients: currentness && encryption ? [{
                account: { kind: 'account', accountId: home.accountId, firstName: 'Owner', lastName: null, username: null, avatarUrl: null },
                readiness: { status: 'available', contentPublicKey: encodeBase64(encryption.contentDataKey, 'base64'),
                    contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey) },
                envelopeStatus: 'missing', recipientEd25519Pk: currentness.recipientEd25519Pk, signedXWingRecipient: currentness.signedXWingRecipient,
            }] : [] }) };
    } });
    const workflow = createWorkflowAutomationHttpBoundary();
    const automationId = '11111111-1111-4111-8111-111111111111';
    const triggerId = '22222222-2222-4222-8222-222222222222';
    const stepInput = { serverId: serverIdentityId, environmentId: detail.environment.id, targetLinkId: detail.environment.runtimeTargetLinkId! };
    const definition = WorkflowDefinitionV1Schema.parse({ version: 1, blocks: [{ kind: 'action', id: 'deploy', actionId: 'deployments.deploy',
        input: Object.fromEntries(Object.entries(stepInput).map(([key, value]) => [key, { kind: 'literal', value }])) }] });
    const fixture = createWorkflowAutomationDetailFixture({ id: automationId, revision: 1, triggerId, definition });
    if (fixture.executionRecipe?.v !== 2 || fixture.executionRecipe.workflow.t !== 'plain') throw new Error('Expected a plain Automation fixture');
    const workflowContext = AutomationStoredWorkflowDefinitionV2Schema.parse({
        ...AutomationStoredWorkflowDefinitionV2Schema.parse(fixture.executionRecipe.workflow.v), actionApprovals: [{ triggerId,
            operation: WorkflowApprovedOperationV1Schema.parse({ parent: { actionId: 'workflow.trigger.add', input: {} },
                approvedBy: { accountId: 'account-owner' }, steps: [{ actionId: 'deployments.deploy', input: stepInput }] }),
        }] });
    workflow.rows.set(automationId, AutomationDefinitionDetailSchema.parse({ ...fixture,
        assignments: fixture.assignments.map(assignment => ({ ...assignment, machineId: 'machine-a' })),
        executionRecipe: { ...fixture.executionRecipe,
        workflow: mode === 'e2ee' ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'automation_template_payload',
            material: { type: 'legacy', secret: accountSecret }, payload: workflowContext, randomBytes: nacl.randomBytes }) }
            : { t: 'plain', v: workflowContext },
    } }));
    for (const [method, path] of [['POST', '/v3/automations/query'], ['GET', `/v3/automations/${automationId}`],
        ['PUT', `/v3/automations/${automationId}`], ['PATCH', `/v3/automations/${automationId}`]] as const) {
        homes.answer(serverId, `${method} ${path}`, { select: async (_raw, request) => {
            if (method === 'PUT' || method === 'PATCH') {
                effects.push('trigger');
                expect(source.owner).toEqual({ kind: 'team', teamId: 'team' });
                if (failTriggerRefused) return { status: 403, body: { error: 'forbidden' } };
            }
            const response = await workflow.handle(new URL(request.url), request.init);
            if (!response) throw new Error('Unrecognized Automation boundary request');
            return { status: response.status, body: await response.json() };
        } });
    }
    if (options.scopedRequire) {
        // The harness retains cleanup custody for this real Account setting.
        await homes.setActionPolicy(serverId, ['deployments.bindings.set', 'projects.sources.moveToTeam'], 'ui', 'allowed');
        const policyAccount = await captureLazyActionAccountContext(serverId);
        try {
            const { loadAccountSettings, saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
            const prior = loadAccountSettings(policyAccount.accountLifetime.scope);
            const settings = await policyAccount.readSettings();
            const actionsSettingsV1 = setScopedActionApprovalPreference({ settings: settings.actionsSettingsV1,
                actionId: 'deployments.bindings.set', scope: { kind: 'environment', environmentId: detail.environment.id }, surface: 'ui', mode: 'required' });
            const scopedSettings = { ...settings, actionsSettingsV1 };
            const scope = policyAccount.accountLifetime.scope;
            if (prior.version === null) throw new Error('Expected the fixture Account policy baseline');
            const priorVersion = prior.version;
            restoreScopedMovePolicy = () => saveAccountSettings(scope, settings, priorVersion);
            saveAccountSettings(scope, scopedSettings, priorVersion + 1);
            homes.answer(serverId, '/v2/account/settings', { body: { version: priorVersion + 1,
                content: mode === 'e2ee' ? { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }), kind: 'account_settings',
                    material: { type: 'legacy', secret: accountSecret }, payload: scopedSettings, randomBytes: nacl.randomBytes }) }
                    : { t: 'plain', v: scopedSettings } } });
            // The host's actual captured Account, not the globally focused
            // storage snapshot, must observe the exact scoped Require row.
            expect((await policyAccount.readSettings()).actionsSettingsV1).toEqual(actionsSettingsV1);
        } finally { policyAccount.dispose(); }
    } else if (options.reviewPolicy === 'waived') await homes.setActionPolicy(serverId, 'projects.sources.moveToTeam', 'ui', 'allowed');
    else if (options.reviewPolicy !== 'default') await requireMoveReview(serverId, mode === 'e2ee' ? accountSecret : undefined);
    return { serverId, answerSharedMachine, detail, binding, effects, materials, original, workflow, preparedArtifactIds, preparedSecretIds, source: () => source,
        activeTokens, createdBearers, rootTokenId: root.tokenId, childTokenId: child.tokenId,
        clearFailures: () => { failTokenUnknown = false; failTriggerRefused = false; },
        originalArtifactIds: [requireFixtureContentArtifactId(detail.environment), ...detail.targetLinks.map(link => requireFixtureContentArtifactId(link.targetLink)),
            ...(receipt?.deployment.contentArtifactId ? [receipt.deployment.contentArtifactId] : [])],
        input: { serverId, sourceId: source.id, expectedRevision: source.revision, teamId: 'team', requestKey: 'composed-move' } };
}

describe('Source admission through the default Account Action host', () => {
    it('reads the exact shared setup Artifact through the member’s admitted Source', async () => {
        const serverId = await homes.addHome({ name: 'Team Home', serverUrl: 'https://source-setup.test', accountId: 'member' });
        const sourceId = 'joined-repo';
        const artifactId = '11111111-1111-4111-8111-111111111111';
        const contentRevision = { headerVersion: 1, bodyVersion: 2 };
        homes.answer(serverId, `/v1/projects/sources/${sourceId}`, { body: { ok: true, canManage: false,
            source: { id: sourceId, revision: 1, name: 'Joined repository', owner: { kind: 'team', teamId: 'joined-team' },
                createdByAccountId: 'author', audience: [], attachments: [{ purpose: 'setup', ref: { kind: 'doc', artifactId }, contentRevision }] },
        } });
        homes.answer(serverId, '/v1/projects/sources/foreign-repo', { status: 404, body: { ok: false, error: 'source_access_denied' } });
        const artifactPath = `/v1/artifacts/${artifactId}`;
        homes.answer(serverId, artifactPath, { status: 404, body: { error: 'not_found' } });
        homes.answer(serverId, `${artifactPath}?projectSourceId=${sourceId}`, { body: {
            id: artifactId, ownerAccountId: 'author', access: 'view', encryptionMode: 'plain', publicAudience: 'none',
            header: encodePlainArtifactStoredContent({ kind: 'project_setup.v1' }),
            body: encodePlainArtifactStoredContent({ body: JSON.stringify({ kind: 'project_setup.v1', manifest: { version: 1,
                environmentVariables: [{ name: 'API_TOKEN', kind: 'secret', required: true }],
            } }) }),
            dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER, ...contentRevision, seq: 2, createdAt: 1, updatedAt: 2,
        } });
        const executor = createDefaultActionExecutor();
        const context = { serverId, expectedAccountId: 'member', surface: 'ui', authority: 'present_user' } as const;
        expect(await executor.execute(PROJECT_SOURCE_SETUP_REQUIREMENTS_ACTION_ID_V1, { serverId, sourceId }, context))
            .toEqual({ ok: true, result: { kind: 'published', names: ['API_TOKEN'],
                provenance: { layer: 'shared', sourceId, contentRevision } } });
        expect(await executor.execute(PROJECT_SOURCE_SETUP_REQUIREMENTS_ACTION_ID_V1, { serverId, sourceId: 'foreign-repo' }, context))
            .toMatchObject({ ok: false });
        expect(await executor.execute('artifact.get', { artifactId }, context))
            .toMatchObject({ ok: true, result: { artifact: null } });
        expect(homes.requestsFor(artifactPath)).toHaveLength(1);
    });
    it.each(['saved', 'retired', 'unknown'] as const)('retains the captured background Account for CI renewal (%s)', async outcome => {
        const serverId = await homes.addHome({ name: 'CI workload Home', serverUrl: 'https://ci-workload.test',
            accountId: 'workload-account', currentAccount: true, active: false });
        await homes.addHome({ name: 'Focused CI Home', serverUrl: 'https://ci-focused.test',
            accountId: 'focused-account', currentAccount: true });
        const tokenId = 'dd03e74b-4aae-4a0a-81ee-1c23ddc4525d';
        const token = AccountApiTokenSummaryV1Schema.parse({ tokenId,
            label: accountTokenLabel(tokenId, 'CI deploy', 'workload-account'),
            displayPrefix: 'hap_v1_dd03e74b', createdAt: '2026-08-22T12:00:00.000Z', lastUsedAt: null, expiresAt: null,
            hasEncryptionAccess: false, hasUnattendedTeamAccess: true, grant: API_TOKEN_FULL_GRANT_V1,
            parentTokenId: null, activeChildCount: 0, embedConfig: null });
        homes.answer(serverId, ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1, outcome === 'unknown'
            ? { dispatchThenFail: true } : { body: { apiToken: token } });
        const { captureLazyActionAccountContext } = await import('./actionAccountContext');
        const { updateCurrentAccountApiToken } = await import('@/sync/api/account/apiTokens');
        const accountContext = await captureLazyActionAccountContext(serverId);
        try {
            if (outcome === 'retired') await homes.switchAccount(serverId, 'replacement-account', { currentAccount: true });
            const options = { accountContext, signal: undefined };
            const write = updateCurrentAccountApiToken({ tokenId: token.tokenId, authorizeUnattendedTeamAccess: true }, options);
            if (outcome === 'retired') await expect(write).rejects.toThrow('account_api_tokens_unavailable');
            else if (outcome === 'unknown') await expect(write).resolves.toMatchObject({ ok: false, errorCode: 'outcome_unknown' });
            else await expect(write).resolves.toEqual({ apiToken: token });
            expect(homes.requestsFor(ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1).map(request => ({ serverId: request.serverId, token: request.token })))
                .toEqual(outcome === 'retired' ? [] : [{ serverId, token: createAccountTokenForTests('workload-account', { currentAccount: true }) }]);
        } finally { accountContext.dispose(); }
    });

    it('moves an encrypted deployment when the Machine grant only owes recipient keys', async () => {
        const scenario = await openMoveScenario({ mode: 'e2ee', scopedRequire: true, failure: 'grant-pending' });
        const result = await executeReviewedMove(scenario.input, async () => true, {
            presentReissuedApiToken: async () => true,
        });
        expect(result).toMatchObject({ ok: true, result: { kind: 'completed',
            source: { owner: { kind: 'team', teamId: 'team' } },
            resourceEffects: {
                machineGrants: [{ machineId: 'machine-a', principal: { kind: 'team', teamId: 'team' }, level: 'admin', readiness: 'key_pending' }],
            },
        } });
        expect(scenario.effects).toContain('source-audience');
        expect(scenario.effects).not.toContain('machine-withdraw');
    });

    it('holds an encrypted transfer when another Team member still needs keys', async () => {
        const scenario = await openMoveScenario({ mode: 'e2ee', scopedRequire: true, failure: 'grant-mixed' });
        const result = await executeReviewedMove(scenario.input, async () => true);
        expect(result).toMatchObject({ ok: true, result: { kind: 'partial',
            source: { owner: { kind: 'account', accountId: 'account-owner' } },
            failure: { errorCode: 'recipient_key_pending' },
        } });
        expect(scenario.effects).toEqual(['machine-team']);
    });

    it('reviews demanded Move effects once and cancels without effects without a persisted Require override', async () => {
        const scenario = await openMoveScenario({ reviewPolicy: 'default' });
        let reviews = 0;
        let preview: unknown;
        const result = await executeReviewedMove(scenario.input, async request => {
            reviews++; preview = request.preview; return false;
        });
        expect(reviews).toBe(1);
        expect(preview).toMatchObject({ moveToTeam: { teamId: 'team', source: scenario.source(),
            artifactIds: scenario.originalArtifactIds, usedSecrets: [{ ref: scenario.binding.source.ref, resourceRevision: 2 }],
            ciTokens: expect.any(Array), triggers: expect.any(Array), previews: [],
        } });
        expect(result).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(scenario.effects).toEqual([]);
    });

    it('keeps demanded Machine sharing review when the parent Move review is waived', async () => {
        const scenario = await openMoveScenario({ reviewPolicy: 'waived' });
        let reviews = 0;
        let preview: unknown;
        const result = await executeReviewedMove(scenario.input, async request => {
            reviews++; preview = request.preview; return false;
        });
        expect(reviews).toBe(1);
        expect(preview).toMatchObject({ moveToTeam: { machines: [expect.objectContaining({ machineId: 'machine-a' })] } });
        expect(result).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(scenario.effects).toEqual([]);
    });

    it.each([['plain', false], ['plain', true], ['e2ee', true]] as const)('completes the five owner steps with one review and no surviving personal workload grant (Account mode: %s, Environment Require: %s)', async (mode, scopedRequire) => {
        const scenario = await openMoveScenario({ mode, scopedRequire });
        let reviews = 0;
        const revealed: Array<{ token: string; label: string; tokenId: string; replacedTokenId: string; hasEncryptionAccess: boolean; parentTokenId: string | null }> = [];
        const result = await executeReviewedMove(scenario.input, async () => { reviews++; return true; }, {
            presentReissuedApiToken: async ({ token, label, apiToken, replacedTokenId }) => {
                // Old token must remain active while its replacement is being revealed.
                expect(scenario.activeTokens.has(replacedTokenId)).toBe(true);
                revealed.push({
                    token, label, tokenId: apiToken.tokenId, replacedTokenId,
                    hasEncryptionAccess: apiToken.hasEncryptionAccess, parentTokenId: apiToken.parentTokenId,
                });
                return true;
            },
        });
        expect(reviews, JSON.stringify({ errorCode: result.ok ? null : result.errorCode,
            kind: result.ok && typeof result.result === 'object' && result.result !== null && 'kind' in result.result ? result.result.kind : null,
            effects: scenario.effects })).toBe(1);
        if (mode === 'e2ee') expect(result, JSON.stringify({ result, effects: scenario.effects })).toMatchObject({
            ok: true, result: { documentRecipientsAwaitingSignIn: [{ accountId: 'late-recipient', displayName: 'Alex' }],
                resourceEffects: { machineGrants: [{ readiness: 'refused' }] } },
        });
        expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { kind: 'completed', source: { owner: { kind: 'team', teamId: 'team' } },
            resourceEffects: { machineGrants: [{ machineId: 'machine-a', principal: { kind: 'team', teamId: 'team' }, readiness: mode === 'e2ee' ? 'refused' : 'ready' }],
                secretCopies: [{ sourceRef: scenario.binding.source.ref, sourceRevision: 2,
                ref: expect.any(String), resourceRevision: 1 }], bindings: [{ environmentId: scenario.detail.environment.id, revision: 2 }],
            bindingArtifacts: [{ environmentId: scenario.detail.environment.id, contentArtifactId: scenario.detail.environment.contentArtifactId,
                contentHeaderVersion: scenario.detail.environment.contentHeaderVersion, contentBodyVersion: scenario.detail.environment.contentBodyVersion }],
            renewedTokenIds: expect.any(Array), renewedTriggers: [{ automationId: expect.any(String), triggerId: expect.any(String), revision: 2 }] },
        } });
        expect(scenario.effects).toEqual(['machine-team', 'secret-copy', 'bindings', 'source-owner',
            'token-root-create', 'token-child-create', 'token-child-revoke', 'token-root-revoke', 'trigger',
            ...(mode === 'e2ee' ? [] : ['machine-withdraw']), 'source-audience']);
        expect(scenario.materials.get('original')).toBe(scenario.original);
        expect(scenario.source().audience).toEqual([{ principal: { kind: 'account', accountId: 'unrelated-reader' }, level: 'view' }]);
        for (const artifactId of scenario.originalArtifactIds) expect(homes.artifacts(scenario.serverId).readGrants(artifactId))
            .toContainEqual(expect.objectContaining({ principal: { kind: 'team', teamId: 'team' }, accessLevel: 'admin' }));
        expect(homes.artifacts(scenario.serverId).list().filter(artifact => artifact.kindHint === APPROVAL_ARTIFACT_KINDS_V1.builtIn)).toHaveLength(0);
        expect(JSON.stringify(result)).not.toContain('move-secret-sentinel');
        for (const bearer of scenario.createdBearers) expect(JSON.stringify(result)).not.toContain(bearer);
        const renewedIds = result.ok && typeof result.result === 'object' && result.result !== null
            && 'resourceEffects' in result.result && result.result.resourceEffects
            ? (result.result.resourceEffects as { renewedTokenIds: string[] }).renewedTokenIds : [];
        expect(renewedIds).toHaveLength(2);
        expect(renewedIds).not.toContain(scenario.rootTokenId);
        expect(renewedIds).not.toContain(scenario.childTokenId);
        expect(scenario.activeTokens.has(scenario.rootTokenId)).toBe(false);
        expect(scenario.activeTokens.has(scenario.childTokenId)).toBe(false);
        for (const id of renewedIds) expect(scenario.activeTokens.get(id)?.hasUnattendedTeamAccess).toBe(true);
        // Verify one-time bearer handoff, encryption access preservation, and parent lineage.
        expect(revealed).toHaveLength(2);
        const [revealedRoot, revealedChild] = revealed;
        expect(revealedRoot).toMatchObject({
            label: 'CI root',
            tokenId: renewedIds[0],
            replacedTokenId: scenario.rootTokenId,
            hasEncryptionAccess: mode === 'e2ee',
            parentTokenId: null,
        });
        expect(revealedRoot!.token.startsWith(mode === 'e2ee' ? 'hapc_v1_' : 'hap_v1_')).toBe(true);
        expect(revealedChild).toMatchObject({
            label: 'CI child',
            tokenId: renewedIds[1],
            replacedTokenId: scenario.childTokenId,
            hasEncryptionAccess: false,
            parentTokenId: renewedIds[0],
        });
        expect(revealedChild!.token.startsWith('hap_v1_')).toBe(true);
        expect(JSON.stringify(result)).not.toContain(revealedRoot!.token);
        expect(JSON.stringify(result)).not.toContain(revealedChild!.token);
        // The native review and its confirmed execution share one invocation's
        // prepared census; no separate Inbox replay re-reads the inventory.
        expect(homes.requestsFor(ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1)).toHaveLength(1);
        expect(homes.requestsFor(ACCOUNT_API_TOKENS_CREATE_HTTP_PATH_V1)).toHaveLength(2);
        expect(homes.requestsFor(ACCOUNT_API_TOKENS_REVOKE_HTTP_PATH_V1)).toHaveLength(2);
        expect(homes.requestsFor(ACCOUNT_API_TOKENS_UPDATE_HTTP_PATH_V1)).toHaveLength(0);
        if (mode === 'e2ee') {
            expect([...scenario.preparedArtifactIds].sort()).toEqual([...scenario.originalArtifactIds, scenario.detail.environment.contentArtifactId].sort());
            expect(scenario.preparedSecretIds.size).toBe(1);
        }
    });

    it('cancels the single Move review with Environment Require before any child effect', async () => {
        const scenario = await openMoveScenario({ scopedRequire: true });
        let reviews = 0;
        const result = await executeReviewedMove(scenario.input, async () => { reviews++; return false; });
        expect(reviews, JSON.stringify({ errorCode: result.ok ? null : result.errorCode,
            kind: result.ok && typeof result.result === 'object' && result.result !== null && 'kind' in result.result ? result.result.kind : null,
            effects: scenario.effects })).toBe(1);
        expect(result).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(scenario.effects).toEqual([]);
    });

    it('refuses an older Environment reader without canonical retained cleanup coverage before review', async () => {
        const scenario = await openMoveScenario();
        homes.answer(scenario.serverId, `/v1/deployments/environments/${scenario.detail.environment.id}`, { body: {
            ok: true, environment: scenario.detail.environment, targetLinks: scenario.detail.targetLinks.map(item => item.targetLink),
        } });
        let reviews = 0;
        const executor = createDefaultActionExecutor({ presentUserActionConfirmation: async () => { reviews++; return true; } });
        expect(await executor.execute('projects.sources.moveToTeam', scenario.input, { surface: 'ui', authority: 'present_user' }))
            .toMatchObject({ ok: false, errorCode: 'deployment_content_unavailable' });
        expect(reviews).toBe(0);
        expect(scenario.effects).toEqual([]);
    });

    it('preserves a known E2EE copy and stops before binding or owner writes when Team envelope preparation is pending', async () => {
        // The persisted waiver isolates the copy's preparation boundary; the
        // separate E2EE review/cancel control still drives native UI confirmation.
        const scenario = await openMoveScenario({ failure: 'secret-preparation-pending', reviewPolicy: 'waived' });
        const result = await executeReviewedMove(scenario.input, async () => true);
        expect(result).toMatchObject({ ok: true, result: { kind: 'partial', source: { owner: { kind: 'account', accountId: 'account-owner' } },
            resourceEffects: { secretCopies: [{ sourceRef: scenario.binding.source.ref, sourceRevision: 2,
                ref: expect.any(String), resourceRevision: 1 }], artifacts: [], bindingArtifacts: [], bindings: [],
            renewedTokenIds: [], renewedTriggers: [] },
        } });
        expect(scenario.effects).toEqual(['machine-team', 'secret-copy']);
        expect(scenario.materials.size).toBe(2);
        expect(homes.requests.filter(request => request.path.split('?')[0] === '/v1/account/saved-secrets/resources/envelope-census')).toHaveLength(1);
        expect(JSON.stringify(result)).not.toContain('move-secret-sentinel');
    });

    it.each([{ cause: 'transient', refusal: { status: 503, body: { error: 'unavailable' } } },
        { cause: 'refused key', refusal: { status: 409, body: { error: 'recipient_key_unavailable', reason: 'plain_account' } } },
    ])('records the applied binding and exact candidate but keeps Account ownership when Team preparation cannot finish ($cause)', async ({ refusal }) => {
        const scenario = await openMoveScenario();
        const artifacts = homes.artifacts(scenario.serverId);
        const afterReview = async () => { artifacts.afterNextCreate(async () => {
            const candidate = artifacts.list().at(-1);
            if (!candidate) throw new Error('Expected P42 candidate Artifact');
            const path = `/v1/artifacts/${candidate.id}/access/grants`;
            homes.answer(scenario.serverId, `PUT ${path}`, { select: async (_raw, request) => {
                const response = await artifacts.handle(path, request.init);
                if (!response) throw new Error('Expected existing Artifact grant boundary');
                // Semantic grant ACK is retained; its required fresh content read
                // fails at the network boundary below the real preparation owner.
                homes.answer(scenario.serverId, `GET /v1/artifacts/${candidate.id}`, refusal);
                return { status: response.status, body: await response.json() };
            } });
        }); return true; };
        const result = await executeReviewedMove(scenario.input, afterReview);
        expect(result, JSON.stringify({ result, paths: homes.requests.map(request => `${request.method} ${request.path.split('?')[0]}`) })).toMatchObject({ ok: true, result: { kind: 'partial', source: { owner: { kind: 'account', accountId: 'account-owner' } },
                resourceEffects: { secretCopies: [{ ref: expect.any(String), resourceRevision: 1 }],
                    bindings: [{ environmentId: scenario.detail.environment.id, revision: 2 }],
                    bindingArtifacts: [{ environmentId: scenario.detail.environment.id, contentArtifactId: scenario.detail.environment.contentArtifactId,
                        contentHeaderVersion: scenario.detail.environment.contentHeaderVersion,
                        contentBodyVersion: scenario.detail.environment.contentBodyVersion }],
                    artifacts: expect.arrayContaining([{ artifactId: expect.any(String), preparation: { status: 'pending' } }]),
                    renewedTokenIds: [], renewedTriggers: [] },
            } });
        expect(scenario.effects).toEqual(['machine-team', 'secret-copy', 'bindings']);
        expect(homes.requestsFor('/v1/actions/deployments.bindings.set')).toHaveLength(1);
    });

    it.each(['move-documents-unavailable', 'token-unknown'] as const)('preserves old grants and the last proved Source after %s', async failure => {
        const scenario = await openMoveScenario({ failure });
        const result = await executeReviewedMove(scenario.input, async () => true, {
            presentReissuedApiToken: async () => true,
        });
        expect(result).toMatchObject({ ok: true, result: { kind: failure === 'token-unknown' ? 'outcome_unknown' : 'partial',
            source: { owner: failure === 'token-unknown' ? { kind: 'team', teamId: 'team' } : { kind: 'account', accountId: 'account-owner' } },
            resourceEffects: { secretCopies: [{ ref: expect.any(String), resourceRevision: 1 }],
                bindings: [{ environmentId: scenario.detail.environment.id, revision: 2 }],
                renewedTokenIds: failure === 'token-unknown' ? [expect.any(String)] : [], renewedTriggers: [] },
        } });
        if (failure === 'move-documents-unavailable') expect(result).toMatchObject({ ok: true, result: {
            failure: { errorCode: 'source_move_documents_unavailable' },
        } });
        expect(scenario.effects).not.toContain('machine-withdraw');
        expect(scenario.effects).not.toContain('source-audience');
        if (failure === 'token-unknown') {
            expect(scenario.effects.filter(effect => effect.startsWith('token-'))).toEqual(['token-root-create', 'token-child-create']);
            expect(scenario.activeTokens.has(scenario.rootTokenId)).toBe(true);
            expect(scenario.activeTokens.has(scenario.childTokenId)).toBe(true);
        }
    });

    it('re-runs the same Move Action after a post-flip refusal to finish remaining effects without repeating source-owner', async () => {
        const scenario = await openMoveScenario({ failure: 'trigger-refused' });
        let reviews = 0;
        const partial = await executeReviewedMove(scenario.input, async () => { reviews++; return true; }, {
            presentReissuedApiToken: async () => true,
        });
        expect(partial).toMatchObject({ ok: true, result: { kind: 'partial',
            source: { owner: { kind: 'team', teamId: 'team' }, revision: 5 },
            resourceEffects: { renewedTokenIds: [expect.any(String), expect.any(String)], renewedTriggers: [] },
        } });
        expect(scenario.effects).toEqual(['machine-team', 'secret-copy', 'bindings', 'source-owner',
            'token-root-create', 'token-child-create', 'token-child-revoke', 'token-root-revoke', 'trigger']);
        expect(scenario.source().audience).toContainEqual({ principal: { kind: 'account', accountId: 'account-owner' }, level: 'view' });

        // Clear the transient trigger refusal and re-run the exact same Action against the new revision.
        scenario.clearFailures();
        answerMoveDefaults(scenario.serverId, scenario.source().id, scenario.source().revision);
        const beforeEffects = scenario.effects.length;
        const completed = await executeReviewedMove({ ...scenario.input, expectedRevision: scenario.source().revision, requestKey: 'composed-move-retry' },
            async () => { reviews++; return true; }, { presentReissuedApiToken: async () => true });
        expect(completed, JSON.stringify(completed)).toMatchObject({ ok: true, result: { kind: 'completed',
            source: { owner: { kind: 'team', teamId: 'team' } },
            resourceEffects: { renewedTokenIds: [], renewedTriggers: [{ automationId: expect.any(String), triggerId: expect.any(String), revision: 2 }] },
        } });
        expect(reviews).toBe(2);
        const rerunEffects = scenario.effects.slice(beforeEffects);
        expect(rerunEffects).not.toContain('source-owner');
        expect(rerunEffects.filter(effect => effect.startsWith('token-'))).toEqual([]);
        expect(rerunEffects).toContain('trigger');
        expect(rerunEffects).toContain('machine-withdraw');
        expect(rerunEffects).toContain('source-audience');
        expect(scenario.source().audience).toEqual([{ principal: { kind: 'account', accountId: 'unrelated-reader' }, level: 'view' }]);
    });

    it('leaves old CI tokens active and ends visibly partial when the replacement bearer cannot be revealed', async () => {
        const scenario = await openMoveScenario({ mode: 'plain', reviewPolicy: 'waived' });
        const result = await executeReviewedMove(scenario.input, async () => true);
        expect(result).toMatchObject({
            ok: true,
            result: {
                kind: 'partial',
                source: { owner: { kind: 'team', teamId: 'team' } },
                resourceEffects: { renewedTokenIds: [] },
            },
        });
        expect(scenario.activeTokens.has(scenario.rootTokenId)).toBe(true);
        expect(scenario.activeTokens.has(scenario.childTokenId)).toBe(true);
        expect(scenario.effects).not.toContain('token-root-create');
        expect(scenario.effects).not.toContain('token-root-revoke');
        expect(scenario.effects).not.toContain('token-child-revoke');
        expect(scenario.effects).not.toContain('machine-withdraw');
        expect(scenario.effects).not.toContain('source-audience');
    });

    it('leaves old CI tokens active and ends visibly partial when reveal does not complete', async () => {
        const scenario = await openMoveScenario({ mode: 'plain', reviewPolicy: 'waived' });
        const result = await executeReviewedMove(scenario.input, async () => true, {
            presentReissuedApiToken: async () => false,
        });
        expect(result).toMatchObject({
            ok: true,
            result: {
                kind: 'partial',
                source: { owner: { kind: 'team', teamId: 'team' } },
                resourceEffects: { renewedTokenIds: [expect.any(String)] },
            },
        });
        expect(scenario.activeTokens.has(scenario.rootTokenId)).toBe(true);
        expect(scenario.activeTokens.has(scenario.childTokenId)).toBe(true);
        expect(scenario.effects).not.toContain('token-root-revoke');
        expect(scenario.effects).not.toContain('token-child-revoke');
        expect(scenario.effects).not.toContain('machine-withdraw');
        expect(scenario.effects).not.toContain('source-audience');
    });

    it.each(['plain', 'e2ee'] as const)('prepares populated Move review for %s and cancels without effects through the default executor', async mode => {
        const secret = new Uint8Array(32).fill(11);
        const home = { name: 'Move Home', serverUrl: 'https://source-move.test', serverIdentityId: 'srv_source_move', accountId: 'account-owner' };
        const serverId = mode === 'e2ee' ? (await addSealingAccountHomeForTests(homes, { ...home, credentials: {
            token: createAccountTokenForTests(home.accountId), secret: encodeBase64(secret, 'base64url') } })).serverId
            : await homes.addHome({ ...home, accountEncryptionMode: mode });
        const source = { id: 'source-app', revision: 4, name: 'App', createdByAccountId: 'account-owner',
            owner: { kind: 'account', accountId: 'account-owner' }, audience: [] } as const;
        answerMoveDefaults(serverId, source.id, source.revision);
        homes.answer(serverId, '/v1/projects/sources/source-app', { body: { ok: true, source, canManage: true } });
        const detail = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId,
            controllerMachineId: 'controller', buildMachineId: 'builder', telemetryMachineId: 'collector', ingress: { kind: 'edgeCaddy', edgeMachineId: 'edge' } }) });
        const binding = createDeploymentSecretVariableBindingV1({ name: 'DATABASE_PASSWORD', phase: 'runtime', resourceId: 'used-secret', resourceRevision: 2 });
        detail.content.bindings = [binding, createDeploymentSecretVariableBindingV1({ name: 'BUILD_PASSWORD', phase: 'build', resourceId: 'used-secret', resourceRevision: 2 })];
        const retained = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId, id: 'retained-env',
            deletedAtMs: 2000, contentArtifactId: 'retained-content', runtimeTargetLinkId: 'retained-link',
            controllerMachineId: 'decommissioned-controller', buildMachineId: 'decommissioned-builder' }), targetLinks: [{
                targetLink: createDeploymentTargetLinkHeaderV1({ id: 'retained-link', environmentId: 'retained-env', contentArtifactId: 'retained-link-content',
                    deletedAtMs: 2000, machines: ['cleanup-machine'], members: [{ machineId: 'cleanup-machine', installationId: 'cleanup-installation', state: 'active' }] }), content: {},
            }, { targetLink: createDeploymentTargetLinkHeaderV1({ id: 'cleaned-link', environmentId: 'retained-env', contentArtifactId: 'cleaned-link-content',
                deletedAtMs: 2000, machines: ['decommissioned-cleaned'], members: [{ machineId: 'decommissioned-cleaned', installationId: 'cleaned-installation', state: 'active' }] }), content: {} }] });
        retained.content.bindings = [createDeploymentSecretVariableBindingV1({ name: 'HISTORICAL', phase: 'runtime', resourceId: 'retired-secret', resourceRevision: 1 })];
        detail.targetLinks.push({
            targetLink: createDeploymentTargetLinkHeaderV1({ id: 'prior-template-link', environmentId: detail.environment.id,
                contentArtifactId: 'prior-template-content', deletedAtMs: 2000, machines: ['decommissioned-template'],
                members: [{ machineId: 'decommissioned-template', installationId: 'prior-installation', state: 'active' }] }),
            content: {},
        });
        const previewDetail = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId, id: 'preview-env', purpose: 'preview',
            contentArtifactId: 'preview-content', controllerMachineId: 'controller', buildMachineId: 'builder', runtimeTargetLinkId: 'preview-link',
            previewTemplateEnvironmentId: detail.environment.id, previewRepositoryId: 'repository', previewPullRequestId: '1', previewTargetLinkId: 'prior-template-link' }),
            targetLinks: [{ targetLink: createDeploymentTargetLinkHeaderV1({ id: 'preview-link', environmentId: 'preview-env', contentArtifactId: 'preview-link-content' }), content: {} }] });
        const fullyCleaned = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId, id: 'fully-cleaned-env',
            deletedAtMs: 2000, contentArtifactId: 'fully-cleaned-content', runtimeTargetLinkId: 'fully-cleaned-link',
            controllerMachineId: 'decommissioned-cleaned' }), targetLinks: [{
                targetLink: createDeploymentTargetLinkHeaderV1({ id: 'fully-cleaned-link', environmentId: 'fully-cleaned-env',
                    contentArtifactId: 'fully-cleaned-link-content', deletedAtMs: 2000, machines: ['decommissioned-cleaned'],
                    members: [{ machineId: 'decommissioned-cleaned', installationId: 'fully-cleaned-installation', state: 'active' }] }), content: {},
            }] });
        const historyBase = createDeploymentReceiptDetailV1();
        const history = createDeploymentReceiptDetailV1({ deployment: { ...historyBase.deployment, id: 'history', environmentId: retained.environment.id,
            targetLinkId: 'retained-link', contentArtifactId: 'history-content', state: 'succeeded' },
            content: DeploymentOwnServerContentV1Schema.parse({ ...historyBase.content,
                machines: ['decommissioned-history'], buildMachineId: 'decommissioned-builder',
                machineResults: [{ ...historyBase.content.machineResults[0]!, machineId: 'decommissioned-history' }] }) });
        const cleanedHistory = createDeploymentReceiptHeaderV1({ id: 'cleaned-history', environmentId: fullyCleaned.environment.id,
            targetLinkId: 'fully-cleaned-link', contentArtifactId: 'cleaned-history-content', state: 'skipped' });
        const serving = createDeploymentReceiptHeaderV1({ id: 'serving', environmentId: detail.environment.id,
            targetLinkId: detail.targetLinks[0]!.targetLink.id, state: 'running_unverified', contentArtifactId: 'serving-content' });
        detail.targetLinks[0]!.targetLink.activeDeploymentId = serving.id;
        const all = [detail, retained, fullyCleaned, previewDetail];
        await requireMoveReview(serverId, mode === 'e2ee' ? secret : undefined);
        homes.answer(serverId, '/v1/deployments/environments', { body: { ok: true, items: all.map(item => item.environment), nextCursor: null } });
        homes.answer(serverId, `/v1/deployments/environments/${detail.environment.id}/deployments`, { body: { ok: true, items: [serving], nextCursor: null } });
        for (const item of all) {
            const environmentId = item.environment.id;
            homes.answer(serverId, `/v1/deployments/environments/${environmentId}/domains`, { body: { ok: true, environmentId,
                revision: item.environment.revision, nextCursor: null, domains: item === detail || item === retained ? [{
                    v: 1, id: item === detail ? 'domain' : 'retained-domain', environmentId,
                    targetLinkId: item === detail ? serving.targetLinkId : 'retained-link', revision: 1, state: 'active',
                    createdByAccountId: 'account-owner', createdAtMs: 1, updatedAtMs: 1, contentArtifactId: item === detail ? 'domain-content' : 'retained-domain-content',
                    contentHeaderVersion: 1, contentBodyVersion: 1,
                }] : [],
            } });
        }
        for (const item of [retained, fullyCleaned, previewDetail]) {
            homes.answer(serverId, `/v1/deployments/environments/${item.environment.id}`, { body: { ok: true, environment: item.environment,
                targetLinks: item.targetLinks.map(link => link.targetLink), retainedTargetLinkCleanupCompleteIds: item === retained ? ['cleaned-link'] : item === fullyCleaned ? ['fully-cleaned-link'] : [] } });
            homes.answer(serverId, `/v1/deployments/environments/${item.environment.id}/deployments`, { body: { ok: true,
                items: item === retained ? [history.deployment] : item === fullyCleaned ? [cleanedHistory] : [], nextCursor: null } });
        }
        homes.answer(serverId, `/v1/deployments/environments/${detail.environment.id}`, { body: { ok: true, environment: detail.environment,
            targetLinks: detail.targetLinks.map(link => link.targetLink), retainedTargetLinkCleanupCompleteIds: ['prior-template-link'] } });
        homes.answer(serverId, `GET /v1/projects/${source.id}/deployment-defaults`, { body: ProjectDeploymentDefaultsOutputV1Schema.parse({
            ok: true, projectSourceId: source.id, sourceRevision: source.revision, revision: 1,
            content: { contentArtifactId: 'defaults-content', contentHeaderVersion: 1, contentBodyVersion: 1 },
        }) });
        for (const machineId of ['machine-a', 'controller', 'builder', 'edge', 'collector', 'cleanup-machine']) answerMoveMachine(serverId, machineId);
        const { captureLazyActionAccountContext } = await import('./actionAccountContext');
        const writer = await captureLazyActionAccountContext(serverId);
        const encryption = mode === 'e2ee' ? await createEncryptionFromAuthCredentials(writer.credentials) : null;
        try {
            for (const item of all) {
                await writer.createArtifactDocument({ artifactId: requireFixtureContentArtifactId(item.environment),
                    header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: item.content.name }, body: JSON.stringify(item.content) });
                for (const link of item.targetLinks) await writer.createArtifactDocument({ artifactId: requireFixtureContentArtifactId(link.targetLink),
                    header: { kind: 'deployment-target-link.v1', title: 'Target' }, body: JSON.stringify(link.content) });
            }
            await writer.createArtifactDocument({ artifactId: history.deployment.contentArtifactId,
                header: { kind: 'deployment-receipt.v1', title: 'History' }, body: JSON.stringify(history.content) });
            await writer.createArtifactDocument({ artifactId: 'defaults-content', header: { kind: 'project-deployment-defaults.v1', title: 'Defaults' },
                body: JSON.stringify({ projectSourceId: source.id, deploymentDefaults: {} }) });
        } finally { writer.dispose(); }
        const tokenId = 'dd03e74b-4aae-4a0a-81ee-1c23ddc4525d';
        const token = AccountApiTokenSummaryV1Schema.parse({ tokenId,
            label: accountTokenLabel(tokenId, 'CI deploy', 'account-owner', encryption),
            displayPrefix: 'hap_v1_dd03e74b', createdAt: '2026-08-22T12:00:00.000Z', lastUsedAt: null, expiresAt: null,
            hasEncryptionAccess: false, hasUnattendedTeamAccess: false, grant: API_TOKEN_FULL_GRANT_V1,
            parentTokenId: null, activeChildCount: 1, embedConfig: null });
        homes.answer(serverId, ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, { body: { tokens: [token] } });
        let preview: unknown;
        let reviews = 0;
        const review = async (request: Readonly<{ preview?: unknown }>) => {
            reviews++;
            preview = request.preview;
            return false;
        };
        const before = homes.requests.length;
        const result = await executeReviewedMove({ serverId, sourceId: source.id,
            expectedRevision: source.revision, teamId: 'team', requestKey: 'move-a' }, review);
        expect(result).toMatchObject({ ok: false, errorCode: 'approval_canceled' });
        expect(preview).toMatchObject({ moveToTeam: { teamId: 'team', source,
            environments: expect.arrayContaining([expect.objectContaining({ environmentId: detail.environment.id, revision: detail.environment.revision }),
                expect.objectContaining({ environmentId: retained.environment.id, name: retained.content.name, deletedAtMs: 2000, receiptIds: ['history'] }),
                expect.objectContaining({ environmentId: fullyCleaned.environment.id, name: fullyCleaned.content.name, deletedAtMs: 2000,
                    receiptIds: ['cleaned-history'] })]),
            machines: expect.arrayContaining([
                { machineId: 'machine-a', roles: ['runtime'], encrypted: false },
                { machineId: 'builder', roles: ['build'], encrypted: false },
                { machineId: 'controller', roles: ['controller'], encrypted: false },
                { machineId: 'edge', roles: ['edge'], encrypted: false },
                { machineId: 'collector', roles: ['telemetry'], encrypted: false },
                { machineId: 'cleanup-machine', roles: ['runtime', 'cleanup'], encrypted: false },
            ]),
            usedSecrets: [{ ref: binding.source.ref, resourceRevision: 2 }],
            artifactIds: expect.arrayContaining([
                'retained-content', 'retained-link-content', 'cleaned-link-content', 'history-content', 'prior-template-content',
                'serving-content', 'domain-content', 'defaults-content', 'preview-content', 'retained-domain-content',
                'fully-cleaned-content', 'fully-cleaned-link-content', 'cleaned-history-content',
            ]),
            previews: [{ environmentId: 'preview-env', previewTemplateEnvironmentId: detail.environment.id, previewTargetLinkId: 'prior-template-link' }],
            ciTokens: [{ tokenId: token.tokenId, label: token.label, hasUnattendedTeamAccess: false, activeChildCount: 1 }],
        } });
        expect(reviews).toBe(1);
        const requests = homes.requests.slice(before);
        expect(requests.filter(request => request.path.startsWith('/v1/projects/sources/') && request.method !== 'GET')).toEqual([]);
        expect(requests.filter(request => request.path.includes('/grants') && request.method !== 'GET')).toEqual([]);
        expect(requests.filter(request => request.path.endsWith('/bindings') || request.path.endsWith('/create') || request.path.endsWith('/revoke'))).toEqual([]);
        // Cancel ends this invocation at review. No second inventory or effect
        // is issued, and no retained preview becomes child execution authority.
        expect(requests.filter(request => request.path === ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1)).toHaveLength(1);
        expect(requests.some(request => request.path.includes('/v1/machines/decommissioned-'))).toBe(false);

        homes.answer(serverId, `/v1/deployments/environments/${fullyCleaned.environment.id}`, {
            status: 409, body: { ok: false, error: 'deployment_conflict' },
        });
        expect(await executeReviewedMove({ serverId, sourceId: source.id,
            expectedRevision: source.revision, teamId: 'team', requestKey: 'move-stale' }, review))
            .toMatchObject({ ok: false, errorCode: 'deployment_conflict' });
        expect(reviews).toBe(1);
    });

    it('recovers all 1,000 settled receipt grants in a 20-Environment Move after a midway refusal', async () => {
        const serverId = await homes.addHome({ name: 'Large Move Home', serverUrl: 'https://large-source-move.test',
            accountId: 'account-owner', currentAccount: true });
        let source = ProjectSourceV1Schema.parse({ id: 'source-app', revision: 4, name: 'App',
            createdByAccountId: 'account-owner', owner: { kind: 'account', accountId: 'account-owner' }, audience: [] });
        answerMoveDefaults(serverId, source.id, source.revision);
        await requireMoveReview(serverId);
        answerNoSavedDeploymentVersions(serverId, source.id);
        homes.answer(serverId, '/v1/projects/sources/source-app', { select: () => ({ body: { ok: true, source, canManage: true, canManageOwner: true, canManageSessionDefaults: true } }) });
        homes.answer(serverId, 'PATCH /v1/projects/sources/source-app', { select: raw => {
            const input = ProjectSourcesUpdateInputV1Schema.parse(raw);
            expect(input.expectedRevision).toBe(source.revision);
            source = ProjectSourceV1Schema.parse({ ...source, ...input.patch, revision: source.revision + 1 });
            return { body: { ok: true, source, canManage: true } };
        } });
        answerMoveMachine(serverId, 'machine-a');
        homes.answer(serverId, 'GET /v1/machines/machine-a', { body: { machine: createPlainMachineRowFixture({
            id: 'machine-a', accountId: 'account-owner',
        }) } });
        homes.answer(serverId, 'PUT /v1/machines/machine-a/access', { select: raw => {
            const input = MachineAccessGrantSetInputV1Schema.parse({ serverId, machineId: 'machine-a',
                ...(raw && typeof raw === 'object' ? raw : {}) });
            return { body: { kind: 'saved', grant: { machineId: input.machineId, principal: input.principal, level: input.level },
                readiness: 'ready', canPrepareKeys: false } };
        } });
        homes.answer(serverId, ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, { body: { tokens: [] } });
        const workflow = createWorkflowAutomationHttpBoundary();
        homes.answer(serverId, 'POST /v3/automations/query', { select: async (_raw, request) => {
            const response = await workflow.handle(new URL(request.url), request.init);
            if (!response) throw new Error('Unrecognized Automation boundary request');
            return { status: response.status, body: await response.json() };
        } });
        const environments = Array.from({ length: 20 }, (_, index) =>
            createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({
                serverId, id: `env-${index}`, contentArtifactId: `environment-content-${index}`, runtimeTargetLinkId: undefined,
            }), targetLinks: [] }));
        homes.answer(serverId, '/v1/deployments/environments', {
            body: { ok: true, items: environments.map(detail => detail.environment), nextCursor: null },
        });
        const receipts = environments.flatMap(({ environment }) => {
            const items = Array.from({ length: 50 }, (_, index) => {
                const id = `${environment.id}-receipt-${index}`;
                return createDeploymentReceiptHeaderV1({ id, environmentId: environment.id, actionOperationId: id,
                    contentArtifactId: `${id}-content`, state: 'succeeded' });
            });
            homes.answer(serverId, `/v1/deployments/environments/${environment.id}`, {
                body: { ok: true, environment, targetLinks: [], retainedTargetLinkCleanupCompleteIds: [] },
            });
            homes.answer(serverId, `/v1/deployments/environments/${environment.id}/deployments`, {
                body: { ok: true, items, nextCursor: null },
            });
            homes.answer(serverId, `/v1/deployments/environments/${environment.id}/domains`, { body: {
                ok: true, environmentId: environment.id, revision: environment.revision, domains: [], nextCursor: null,
            } });
            return items.map(item => item.contentArtifactId!);
        });
        const artifacts = homes.artifacts(serverId);
        const { captureLazyActionAccountContext } = await import('./actionAccountContext');
        const writer = await captureLazyActionAccountContext(serverId);
        try {
            for (const { environment, content } of environments) await writer.createArtifactDocument({
                artifactId: requireFixtureContentArtifactId(environment), header: { kind: DEPLOYMENT_ENVIRONMENT_ARTIFACT_KIND_V1, title: content.name },
                body: JSON.stringify(content),
            });
            const receiptBody = JSON.stringify(createDeploymentReceiptDetailV1().content);
            for (const artifactId of receipts) await writer.createArtifactDocument({ artifactId,
                header: { kind: DEPLOYMENT_RECEIPT_ARTIFACT_KIND_V1, title: 'History' }, body: receiptBody });
        } finally { writer.dispose(); }
        const failingGrant = `/v1/artifacts/${receipts[500]}/access/grants`;
        let fail = true;
        homes.answer(serverId, `PUT ${failingGrant}`, { select: async (_raw, request) => {
            if (fail) return { status: 403, body: { error: 'artifact_access_forbidden' } };
            const response = await artifacts.handle(failingGrant, request.init);
            if (!response) throw new Error('Expected the Artifact grant route');
            return { status: response.status, body: await response.json() };
        } });
        const allGrantRequests = () => homes.requests.filter(request =>
            request.method === 'PUT' && /^\/v1\/artifacts\/[^/]+\/access\/grants$/.test(request.path));
        let reviews = 0;
        const move = () => executeReviewedMove({ serverId, sourceId: source.id, expectedRevision: source.revision,
            teamId: 'team', requestKey: 'move-large-inventory' }, async () => { reviews++; return true; });
        const before = allGrantRequests().length;
        const partial = await move();
        expect(partial, JSON.stringify(partial).slice(0, 250)).toMatchObject({ ok: true, result: { kind: 'partial',
            source: { owner: { kind: 'account', accountId: 'account-owner' } } } });
        expect(source.owner).toEqual({ kind: 'account', accountId: 'account-owner' });
        expect(reviews).toBe(1);
        const firstAttempts = allGrantRequests().slice(before);
        expect(firstAttempts.filter(request => request.path.includes('-receipt-')),
            `Last attempted grant: ${firstAttempts.at(-1)?.path}`).toHaveLength(501);
        const teamGrant = { principal: { kind: 'team', teamId: 'team' }, accessLevel: 'admin' };
        const granted = () => receipts.filter(id => artifacts.readGrants(id).some(grant =>
            grant.principal.kind === 'team' && grant.principal.teamId === 'team' && grant.accessLevel === 'admin'));
        expect(granted()).toHaveLength(500);

        fail = false;
        const completed = await move();
        expect(completed, JSON.stringify(completed).slice(0, 250)).toMatchObject({ ok: true, result: { kind: 'completed',
            source: { owner: teamGrant.principal } } });
        expect(reviews).toBe(2);
        const retryAttempts = allGrantRequests().slice(before + firstAttempts.length);
        expect(retryAttempts.filter(request => request.path.includes('-receipt-'))).toHaveLength(1000);
        expect(granted()).toEqual(receipts);
    });

    it('settles unavailable Move inventory before confirmation without effects', async () => {
        const serverId = await homes.addHome({ name: 'Unavailable Move inventory',
            serverUrl: 'https://source-move-unavailable.test', accountId: 'account-owner' });
        const source = { id: 'source-app', revision: 4, name: 'App', createdByAccountId: 'account-owner',
            owner: { kind: 'account', accountId: 'account-owner' }, audience: [] } as const;
        homes.answer(serverId, '/v1/projects/sources/source-app', { body: { ok: true, source, canManage: true } });
        homes.answer(serverId, '/v1/deployments/environments', { body: { ok: false, error: 'deployment_access_denied' } });
        let reviews = 0;
        const executor = createDefaultActionExecutor({ presentUserActionConfirmation: async () => { reviews++; return false; } });
        const before = homes.requests.length;
        expect(await executor.execute('projects.sources.moveToTeam', { serverId, sourceId: source.id,
            expectedRevision: source.revision, teamId: 'team', requestKey: 'unavailable-move' },
        { surface: 'ui', authority: 'present_user' }))
            .toMatchObject({ ok: false, errorCode: 'deployment_access_denied' });
        expect(reviews).toBe(0);
        expect(homes.requests.slice(before).filter(request => request.method !== 'GET'
            && request.path !== ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1)).toEqual([]);
    });

    it('re-admits the Source after Move review and refuses a changed owner revision before effects', async () => {
        const serverId = await homes.addHome({ name: 'Move currentness', serverUrl: 'https://source-move-current.test', accountId: 'account-owner' });
        let source = { id: 'source-app', revision: 4, name: 'App', createdByAccountId: 'account-owner',
            owner: { kind: 'account' as const, accountId: 'account-owner' }, audience: [] };
        answerMoveDefaults(serverId, source.id, source.revision);
        homes.answer(serverId, '/v1/projects/sources/source-app', { select: () => ({ body: { ok: true, source, canManage: true, canManageOwner: true, canManageSessionDefaults: true } }) });
        homes.answer(serverId, '/v1/deployments/environments', { body: { ok: true, items: [], nextCursor: null } });
        homes.answer(serverId, ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1, { body: { tokens: [] } });
        const executor = createDefaultActionExecutor({ presentUserActionConfirmation: async () => {
            source = { ...source, revision: 5 };
            return true;
        } });
        const result = await executor.execute('projects.sources.moveToTeam', { serverId, sourceId: source.id,
            expectedRevision: 4, teamId: 'team', requestKey: 'same-move' }, { surface: 'ui', authority: 'present_user' });
        expect(result).toMatchObject({ ok: true, result: { ok: false, error: 'source_conflict', current: { revision: 5 } } });
        expect(homes.requestsFor(ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1)).toHaveLength(0);
        expect(homes.requestsFor('/v3/automations/query')).toHaveLength(0);
    });

    it.each([{ kind: 'team', teamId: 'team' }, { kind: 'account', accountId: 'different-owner' }] as const)(
        'does not lend creator or audience manage rights to Move a Source owned by $kind', async owner => {
            const serverId = await homes.addHome({ name: 'Move owner', serverUrl: 'https://source-move-owner.test', accountId: 'creator' });
            const source = { id: 'source', revision: 1, name: 'App', createdByAccountId: 'creator', owner, audience: [] };
            homes.answer(serverId, '/v1/projects/sources/source', { body: { ok: true, source, canManage: true } });
            const executor = createDefaultActionExecutor({ presentUserActionConfirmation: async () => true });
            expect(await executor.execute('projects.sources.moveToTeam', { serverId, sourceId: source.id,
                expectedRevision: 1, teamId: 'destination', requestKey: 'move-owner' }, { surface: 'ui', authority: 'present_user' }))
                .toMatchObject({ ok: false, errorCode: 'source_access_denied' });
            expect(homes.requestsFor('/v1/deployments/environments')).toHaveLength(0);
            expect(homes.requestsFor(ACCOUNT_API_TOKENS_LIST_HTTP_PATH_V1)).toHaveLength(0);
        });

    it('uses the Source input Home and its actual credential across all admitted surfaces when focus is elsewhere', async () => {
        const serverId = await homes.addHome({ name: 'Named Source Home', serverUrl: 'https://named-source-actions.test', accountId: 'named-account', active: false });
        await homes.addHome({ name: 'Focused Home', serverUrl: 'https://focused-source-actions.test', accountId: 'focused-account' });
        const path = `/v1/projects/sources?serverId=${encodeURIComponent(serverId)}`;
        homes.answer(serverId, path, { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
        const executor = createDefaultActionExecutor();
        for (const surface of ['ui', 'voice', 'agent', 'mcp', 'cli'] as const) {
            expect(await executor.execute('projects.sources.list', { serverId }, { surface })).toMatchObject({
                ok: true, result: { ok: true, sources: [] },
            });
        }
        expect(homes.requestsFor(path).map(request => ({ serverId: request.serverId, token: request.token })))
            .toEqual(Array.from({ length: 5 }, () => ({ serverId, token: createAccountTokenForTests('named-account') })));
        expect(homes.requests.some(request => request.path.startsWith('/v1/projects/sources') && request.serverId !== serverId)).toBe(false);
    });

    it('captures actual Home credentials and refuses another Account or Home before Source disclosure', async () => {
        const serverId = await homes.addHome({ name: 'Source Home', serverUrl: 'https://source-actions.test', accountId: 'account-a' });
        const path = `/v1/projects/sources?serverId=${encodeURIComponent(serverId)}`;
        homes.answer(serverId, path, { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
        const executor = createDefaultActionExecutor();
        expect(await executor.execute('projects.sources.list', { serverId }, { serverId, surface: 'ui', expectedAccountId: 'account-a' }))
            .toMatchObject({ ok: true, result: { ok: true, sources: [] } });
        const before = homes.requestsFor(path).length;
        expect(await executor.execute('projects.sources.list', { serverId }, { serverId, surface: 'ui', expectedAccountId: 'account-b' }))
            .toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
        expect(await executor.execute('projects.sources.list', { serverId: 'another-home' }, { serverId, surface: 'cli' }))
            .toMatchObject({ ok: false, errorCode: 'action_account_scope_changed' });
        expect(homes.requestsFor(path)).toHaveLength(before);
    });

    it('does not let external provenance from another Account borrow this Home bearer', async () => {
        const serverId = await homes.addHome({ name: 'Source Home', serverUrl: 'https://source-external-actions.test', accountId: 'account-a' });
        const path = `/v1/projects/sources?serverId=${encodeURIComponent(serverId)}`;
        homes.answer(serverId, path, { body: { ok: true, sources: [], coverage: { complete: true, nextCursor: null } } });
        const executor = createDefaultActionExecutor();
        const context = {
            serverId, surface: 'cli', externalActionCredential: { accountId: 'account-b', principalId: 'principal-b',
                credentialId: 'credential-b', grant: API_TOKEN_FULL_GRANT_V1 },
        } as const;
        const result = await executor.execute('projects.sources.list', { serverId }, context);
        expect(result.ok).toBe(false);
        expect(await executor.prepare('projects.sources.list', { serverId }, context)).toMatchObject({
            kind: 'settled', result: { ok: false, errorCode: 'action_account_scope_changed' },
        });
        expect(homes.requestsFor(path)).toEqual([]);
    });
});


it.each([false, true])('settles a Source tombstone through the UI Inbox with producer effect evidence (%s)', async producerAttempted => {
    const serverId = await homes.addHome({ name: 'Source replay', serverUrl: 'https://source-replay.test',
        accountId: 'source-owner', currentAccount: true, accountEncryptionMode: 'plain' });
    await homes.requireUiApproval(serverId, 'projects.sources.delete');
    homes.answer(serverId, 'DELETE /v1/projects/sources/deleted-source', { status: 404,
        body: { ok: false, error: 'source_unavailable', ...(producerAttempted ? { effectAttempted: true } : {}) } });
    const artifactId = await createUiApprovalRequest({ serverId, actionId: 'projects.sources.delete',
        actionInput: { serverId, sourceId: 'deleted-source', expectedRevision: 1 }, actionRequestId: 'review-source-delete' });
    const expected = { ok: true, result: { status: 'failed', execution: {
        ok: false, errorCode: 'source_unavailable', effectAttempted: producerAttempted,
    } } };
    expect(await decideApprovalAsInbox(serverId, artifactId, 'approve')).toMatchObject(expected);
    expect(await decideApprovalAsInbox(serverId, artifactId, 'approve')).toMatchObject(expected);
    expect(homes.requestsFor('/v1/projects/sources/deleted-source').filter(request => request.method === 'DELETE')).toHaveLength(1);
});


it.each(['same-home', 'other-home', 'other-account'] as const)(
    'replays a producer-created Source move from an independent device only for the same Home and Account (%s)', async decisionScope => {
        const scenario = await openMoveScenario();
        const triggerRead = await createDefaultActionExecutor().execute('workflow.trigger.list', { scope: 'account_all' }, {
            surface: 'ui', authority: 'present_user', serverId: scenario.serverId,
        });
        if (!triggerRead.ok) throw new Error(`Expected the real Workflow inventory: ${JSON.stringify(triggerRead)}`);
        const triggerInventory = WorkflowTriggerListResultV1Schema.parse(triggerRead.result);
        // The agent's inventory read crosses its installed host boundary. Reuse
        // the real Account owner's opened result beneath Home minting and crypto.
        scenario.answerSharedMachine(await answerExternalActionAccountForHome(homes, scenario.serverId, {
            machineId: 'machine-a', actionId: 'workflow.trigger.list', tokenEpoch: 0,
            execute: raw => {
                expect(raw).toEqual({ scope: 'account_all' });
                return triggerInventory;
            },
        }));
        await homes.requireActionApproval(scenario.serverId, 'projects.sources.moveToTeam', 'agent');
        const { getServerProfileById, listServerProfiles } = await import('@/sync/domains/server/serverProfiles');
        const { seedPersistedHomeProfilesForTests } = await import('@/dev/testkit/fixtures/persistedHomeProfiles');
        const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
        const receiverProfile = getServerProfileById(scenario.serverId);
        if (!receiverProfile) throw new Error('Expected the browser Home profile');
        const receiverProfiles = listServerProfiles();
        // Device persistence is the boundary: the real producer sees its own
        // local id, and the browser later has only its independently saved id.
        const creatorServerId = 'stack_agent-qa-servers-deploy__id_default';
        const creatorInput = { ...scenario.input, serverId: creatorServerId };
        try {
            await seedPersistedHomeProfilesForTests({ activeServerId: creatorServerId,
                profiles: receiverProfiles.map(profile => profile.id === receiverProfile.id
                    ? { ...profile, id: creatorServerId, legacyServerIds: [] } : profile) });
            expect(getServerProfileById(creatorServerId)?.serverIdentityId).toBe(receiverProfile.serverIdentityId);
            const produced = await createDefaultActionExecutor().execute('projects.sources.moveToTeam', creatorInput, {
                surface: 'agent', authority: 'account_automation', serverId: creatorServerId,
                actionCaller: { kind: 'host' },
                actionRequestId: 'independent-device-source-move',
                externalActionTarget: { kind: 'machine', machineId: 'machine-a' },
            });
            expect(produced, JSON.stringify(produced)).toMatchObject({ ok: true, result: {
                kind: 'approval_request_created', artifactId: expect.any(String),
            } });
            if (!produced.ok || typeof produced.result !== 'object' || produced.result === null
                || !('artifactId' in produced.result) || typeof produced.result.artifactId !== 'string') {
                throw new Error('Expected the real producer to persist a Source move review');
            }
            const artifactId = produced.result.artifactId;
            const readApproval = () => ApprovalRequestV2Schema.parse(JSON.parse(homes.artifacts(scenario.serverId).readPlainBody(artifactId) ?? 'null'));
            const pending = readApproval();
            expect(pending).toMatchObject({ status: 'open', actionArgs: creatorInput,
                executionOriginV1: { serverId: creatorServerId, serverIdentityId: receiverProfile.serverIdentityId,
                    accountId: 'account-owner' },
                preview: { hostReviewedChildren: { children: expect.arrayContaining([
                    expect.objectContaining({ action: 'projects.sources.update', role: 'source-owner',
                        input: expect.objectContaining({ serverId: creatorServerId }) }),
                    expect.objectContaining({ action: 'deployments.bindings.set',
                        scopeInput: expect.objectContaining({ serverId: creatorServerId }) }),
                ]) } },
            });
            expect(scenario.effects).toEqual([]);
            const browserProfiles = receiverProfiles.map(profile => decisionScope === 'other-home' && profile.id === receiverProfile.id
                ? { ...profile, serverIdentityId: 'srv_reinstalled_source_home', legacyServerIds: [],
                    homeConnectionDescriptor: undefined } : profile);
            await seedPersistedHomeProfilesForTests({ profiles: browserProfiles, activeServerId: receiverProfile.id });
            expect(getServerProfileById(creatorServerId)).toBeNull();
            if (decisionScope === 'other-account') await homes.switchAccount(scenario.serverId, 'another-account', { currentAccount: true });
            if (decisionScope === 'other-home') {
                await expect(decideApprovalAsInbox(receiverProfile.id, artifactId, 'approve'))
                    .resolves.toMatchObject({ ok: false, errorCode: 'action_home_signed_out' });
                expect(scenario.effects).toEqual([]);
                expect(scenario.source().owner).toEqual({ kind: 'account', accountId: 'account-owner' });
                return;
            }
            const { Modal } = await import('@/modal');
            const unregisterModal = Modal.registerProvider({
                showModal: (config) => {
                    if (config.type === 'custom') {
                        const props = config.props as { controller?: { acknowledgeReveal(): void } } | undefined;
                        props?.controller?.acknowledgeReveal();
                        void Promise.resolve(config.onDismissRequest?.('action')).then((allowed) => {
                            if (allowed !== false) config.onHostUnmount?.();
                        });
                    }
                    return 'test-reveal-modal';
                },
                hideModal: () => {},
                hideAllModals: () => {},
                updateCustomModalProps: () => {},
            });
            onTestFinished(() => { unregisterModal(); });
            const decided = await decideApprovalAsInbox(receiverProfile.id, artifactId, 'approve');
            if (decisionScope === 'other-account') {
                expect(decided, JSON.stringify(decided)).toMatchObject({ ok: false, errorCode: 'approval_not_found' });
                expect(scenario.effects).toEqual([]);
                expect(scenario.source().owner).toEqual({ kind: 'account', accountId: 'account-owner' });
                return;
            }
            expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed', execution: {
                ok: true, result: { kind: 'completed', source: { owner: { kind: 'team', teamId: 'team' } } },
            } } });
            expect(scenario.effects).toEqual(['machine-team', 'secret-copy', 'bindings', 'source-owner',
                'token-root-create', 'token-child-create', 'token-child-revoke', 'token-root-revoke',
                'trigger', 'machine-withdraw', 'source-audience']);
            // A settled approval keeps where it came from, not what it carried.
            const settled = readApproval();
            expect(settled).toMatchObject({ status: 'executed', actionArgs: null, executionOriginV1: pending.executionOriginV1 });
            expect(settled).not.toHaveProperty('preview');
            await decideApprovalAsInbox(receiverProfile.id, artifactId, 'approve');
            expect(scenario.effects.filter(effect => effect === 'source-owner')).toHaveLength(1);
        } finally {
            await seedPersistedHomeProfilesForTests({ profiles: receiverProfiles, activeServerId: receiverProfile.id });
        }
    },
);


it.each(['explicit-client', 'changed-child'] as const)('reviews actual CLI Source move children before browser approval (%s)', async scenarioKind => {
    const scenario = await openMoveScenario();
    const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
    const account = await captureLazyActionAccountContext(scenario.serverId);
    const terminalPayload = btoa(JSON.stringify({ sub: account.accountId, tokenEpoch: 0,
        provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
    const credentials = { token: `e30.${terminalPayload}.signature`, encryption: null, credentialProvenance: 'stored_session' as const };
    const serverIdentityId = account.serverIdentityId!;
    const serverUrl = account.endpointUrl;
    account.dispose();
    const adapter = axios.defaults.adapter;
    const nativeFetch = globalThis.fetch;
    // HTTP is the cross-package boundary; both real Account/Artifact owners share the same Home rows.
    globalThis.fetch = (input, init) => homes.request(input, init);
    axios.defaults.adapter = async config => {
        const url = new URL(config.url!, config.baseURL);
        for (const [key, value] of Object.entries(config.params ?? {})) if (value !== undefined) url.searchParams.set(key, String(value));
        const response = await homes.request(url.href, { method: config.method?.toUpperCase(),
            headers: Object.fromEntries(Object.entries(config.headers.toJSON()).map(([key, value]) => [key, String(value)])),
            ...(config.data === undefined ? {} : { body: typeof config.data === 'string' ? config.data : JSON.stringify(config.data) }),
            ...(config.signal ? { signal: config.signal as AbortSignal } : {}) });
        return { status: response.status, statusText: response.statusText, headers: {}, data: await response.json(), config };
    };
    onTestFinished(() => { axios.defaults.adapter = adapter; globalThis.fetch = nativeFetch; });
    // Load the real CLI host without rooting the CLI TypeScript program in the UI compilation.
    const cliHostPath = '../../../../../cli/src/session/actions/createCliActionExecutorFromCredentials';
    const { createCliActionExecutorFromCredentials } = await vi.importActual<{
        createCliActionExecutorFromCredentials(options: Readonly<{
            credentials: typeof credentials; readCredentials(): Promise<typeof credentials>;
            serverId: string; serverIdentityId: string; serverApiUrl: string;
        }>): Pick<ReturnType<typeof createActionExecutor>, 'execute'>;
    }>(cliHostPath);
    await homes.requireActionApproval(scenario.serverId, 'projects.sources.moveToTeam', 'cli');
    const creator = createCliActionExecutorFromCredentials({ credentials, readCredentials: async () => credentials,
        serverId: scenario.serverId, serverIdentityId, serverApiUrl: serverUrl });
    const clientId = 'hvviK5W-fIGQJqRwAAB4';
    if (scenarioKind === 'explicit-client') {
        const { apiSocket } = await import('@/sync/api/session/apiSocket');
        const socketId = vi.spyOn(apiSocket, 'getSocketId').mockReturnValue(clientId);
        onTestFinished(() => { socketId.mockRestore(); });
    }
    const routedInput = scenarioKind === 'explicit-client' ? { ...scenario.input, clientId } : scenario.input;
    const produced = await creator.execute('projects.sources.moveToTeam', routedInput, {
        surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
        serverId: scenario.serverId, serverIdentityId, runtimeAccountId: 'account-owner',
        actionRequestId: 'cli-source-move-review',
        actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: {
            'projects.sources.moveToTeam': { approvalRequiredSurfaces: ['cli'] },
        } }),
    });
    expect(produced, JSON.stringify(produced)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    if (!produced.ok || !produced.result || typeof produced.result !== 'object' || !('artifactId' in produced.result)
        || typeof produced.result.artifactId !== 'string') throw new Error('Expected CLI approval');
    const { ApprovalRequestV2Schema } = await import('@happier-dev/protocol/approvals/approvalRequestV1');
    const pending = ApprovalRequestV2Schema.parse(JSON.parse(homes.artifacts(scenario.serverId)
        .readPlainBody(produced.result.artifactId) ?? 'null'));
    if (scenarioKind === 'explicit-client') expect(pending.actionArgs).toMatchObject({ clientId });
    expect(pending).toMatchObject({ status: 'open', preview: { hostReviewedChildren: { children: expect.arrayContaining([
        expect.objectContaining({ action: 'machines.access.grant.set', role: expect.any(String) }),
        expect.objectContaining({ action: 'artifact.access.grants.set', role: expect.any(String) }),
    ]) } } });
    expect(scenario.effects).toEqual([]);
    if (scenarioKind === 'changed-child') {
        scenario.detail.environment.buildMachineId = 'machine-new';
        answerMoveMachine(scenario.serverId, 'machine-new');
    }
    const { Modal } = await import('@/modal');
    const unregisterModal = Modal.registerProvider({
        showModal: (config) => {
            if (config.type === 'custom') {
                const props = config.props as { controller?: { acknowledgeReveal(): void } } | undefined;
                props?.controller?.acknowledgeReveal();
                void Promise.resolve(config.onDismissRequest?.('action')).then((allowed) => {
                    if (allowed !== false) config.onHostUnmount?.();
                });
            }
            return 'test-reveal-modal';
        },
        hideModal: () => {},
        hideAllModals: () => {},
        updateCustomModalProps: () => {},
    });
    onTestFinished(() => { unregisterModal(); });
    const decided = await decideApprovalAsInbox(scenario.serverId, produced.result.artifactId, 'approve');
    if (scenarioKind === 'changed-child') {
        expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'failed',
            execution: { ok: false, errorCode: 'approval_stale' } } });
        expect(scenario.effects).toEqual([]);
    } else {
        expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true,
            result: { kind: 'completed', source: { owner: { kind: 'team', teamId: 'team' } } } } } });
        expect(scenario.effects).toContain('machine-team');
        expect(scenario.source().owner).toEqual({ kind: 'team', teamId: 'team' });
    }
});
