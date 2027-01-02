import { installationRecipientAnswerFixture, installationXWingFixture, installationKeyFingerprintsFixture, installationKeyPairFixture } from '../../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import nacl from 'tweetnacl';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, DATABASE_CAPTURE_STATUS_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { bindExternalActionExecutionAuthorizationHttpPathV1, ExternalActionExecutionAuthorizationRequestV1Schema, projectExternalActionContributedActionEnvelopeV1, projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionApi';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { openExternalActionRequestV2, prepareExternalActionResponseV2, projectExternalActionEncryptionBindingV2, type ExternalActionEncryptionBindingV2 } from '@happier-dev/protocol/actions/externalActionEncryption';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { openPluginAccountStoragePrivatePayloadV1, PluginAccountStorageMutationRequestV1Schema, sealPluginAccountStoragePrivatePayloadV1,
    type PluginAccountStorageEntryV1 } from '@happier-dev/protocol/plugins/data/accountKvV1';
import { changeRequestPluginKvV1, changeRequestPluginRowV1, readRequestPluginChangesV1, readRequestPluginKvV1, type RequestPluginDataV1 } from '@happier-dev/protocol/plugins/data/requestPluginDataV1';
import { ExternalActionRequesterInvocationV1Schema, openExternalActionInvocationTransportKeyV1, openExternalActionRequesterAccountContextV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { decodePluginCollectionLogicalRowV1, encodePluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { normalizePluginAccountCollectionContractV1, PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1, PLUGIN_COLLECTION_GET_HTTP_PATH_V1,
    PLUGIN_COLLECTION_FORGET_HTTP_PATH_V1, PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1, PluginCollectionForgetRequestV1Schema, PluginCollectionMutationRequestV1Schema } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1, PluginCollectionSharingListRequestV1Schema } from '@happier-dev/protocol/plugins/data/collectionSharingV1';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { PLUGIN_MANIFEST } from '@happier-dev/plugins-telemetry/manifest';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { buildTargetActionApprovalArtifactHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { TargetActionApprovalRequestV1Schema } from '@happier-dev/protocol/approvals/targetActionApprovalRequestV1';
import { sealSessionOwnerMetadataEnvelopeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { SESSION_OWNER_METADATA_PROJECTION } from '@/sync/domains/session/readSessionOwnerMetadataView';
import type { Session } from '@/sync/domains/state/storageTypes';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';
import { databaseAccessRefusalMessageV1 } from '@happier-dev/protocol/databases/databaseAccessSummaryV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { recordAccountStoredContentServerRequirements } from '@/sync/http/accountStoredContentCompatibility';
import { encodeArtifactKindV1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { projectArtifactStoredKind } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { activate } from '../../../../../../../packages/plugins/telemetry/src/exceptions/accountRuntime';
import { activate as activateDatabase } from '../../../../../../../packages/plugins/database-workbench/src/accountRuntime';
import { DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { buildSessionApprovalConsentsHeaderV1, SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1, serializeSessionApprovalConsentsBodyV1, type SessionApprovalConsentRowV1 } from '@happier-dev/protocol/actions/sessionApprovalConsentsV1';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { executeOriginalAccountActionTransport } = await import('@/sync/api/externalActionAccountTransport');
const { observeSavedDataAsks } = await import('@/sync/ops/actions/answerSavedDataAsks');
const { installPortableAccountPluginReleaseForTest } = await import('@/dev/testkit/harness/portableAccountPlugin');

const secret = new Uint8Array(32).fill(71);
const sealing = { material: { type: 'legacy' as const, secret }, randomBytes: getRandomBytes, writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) };
const installation = installationKeyPairFixture(new Uint8Array(32).fill(23));
const [machineId, installationId, serverIdentityId, accountId] = ['machine-1', 'their-installation', 'srv_home', 'guest'];
const project = { serverId: serverIdentityId, machineId, projectId: 'shop' };
const choice = `capture:${JSON.stringify([serverIdentityId, machineId, 'shop'])}`;
const storagePath = `/v1/account/plugin-storage/${encodeURIComponent(PLUGIN_MANIFEST.id)}`;

describe("an encrypted person's saved Capture choice on another person's computer", () => {
    let account: Awaited<ReturnType<typeof captureLazyActionAccountContext>>;
    let serverId: string;
    let installed: Awaited<ReturnType<typeof installPortableAccountPluginReleaseForTest>>;
    let saved: { revision: number; values: Record<string, PluginAccountStorageEntryV1> };
    /** What the plugin does there, with the data of this one request. */
    let onComputer: (sent: RequestPluginDataV1 | undefined) => ActionExecuteResult;
    /** On whose behalf that computer was asked. */
    let askedBy: unknown;
    let receivingInstallation: typeof installation;

    function answerComputer(actionId: ExternalActionEncryptionBindingV2['actionId'], accountMode: 'plain' | 'e2ee', homeId = serverIdentityId) {
        homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(actionId), { select: body => {
            const { envelope } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (!envelope.requestId) throw new Error('Expected the request identifier');
            const contribution = projectExternalActionContributedActionEnvelopeV1({ actionId, envelope });
            const admittedMachineRole = contribution && formatQualifiedPluginActionId(contribution) === 'happier.machine.services/actions/http/request'
                ? 'manage' : 'use';
            return { body: { v: 1, token: 'home-proof', binding: { ...binding(envelope.requestId, actionId), serverIdentityId: homeId, machineId, installationId, admittedMachineRole,
                accountEncryptionMode: accountMode, custodianAccountId: 'custodian',
                ...(actionId === ACTION_INVOKE_ACTION_ID_V1 ? {
                    contributedActionId: formatQualifiedPluginActionId(projectExternalActionContributedActionEnvelopeV1({ actionId, envelope })!) } : {}),
                ...(envelope.v === 2 && envelope.approvalDecisionAdmission ? { approvalDecisionAdmission: envelope.approvalDecisionAdmission } : {}),
                requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
                ...(envelope.v === 2 && envelope.machineRuntimeDemand ? { machineRuntimeDemand: envelope.machineRuntimeDemand } : {}) },
                installationRecipient: installationRecipientAnswerFixture(receivingInstallation, installationId) } };
        } });
        homes.answer(serverId, `/v1/actions/${actionId}`, { select: body => {
            const { envelope, executionAuthorization } = ExternalActionExecutionAuthorizationRequestV1Schema.parse(body);
            if (!executionAuthorization) throw new Error('Expected the signed request');
            const recipient = { authorization: executionAuthorization, machineId, installationId, serverIdentityId: homeId, installationXWing: installationXWingFixture(receivingInstallation.secretKey) };
            const context = openExternalActionRequesterAccountContextV1({ ...recipient, includeInvocation: true, purpose: { kind: 'external_action' } });
            if (context) expect(context.credentials).not.toHaveProperty('encryption');
            const sent = context?.invocation?.requesterPolicy?.pluginData ?? [];
            askedBy = context?.invocation?.authority;
            const execution = onComputer(sent[0]);
            if (accountMode === 'plain' && envelope.v === 1) return { body: { v: 1, actionId, requestId: envelope.requestId, execution } };
            if (envelope.v !== 2) throw new Error('Expected the protected request');
            const material = openExternalActionInvocationTransportKeyV1(recipient)!;
            const requestBinding = projectExternalActionEncryptionBindingV2(executionAuthorization.binding);
            expect(openExternalActionRequestV2({ envelope, binding: requestBinding, material, projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1 })).not.toBeNull();
            return { body: prepareExternalActionResponseV2({ request: envelope, binding: requestBinding, executedMachineId: machineId, material,
                randomBytes: getRandomBytes, execution, pluginChanges: readRequestPluginChangesV1(sent) }).response };
        } });
    }

    let captureStorageUnavailable = false;
    beforeEach(async () => {
        await homes.reset();
        captureStorageUnavailable = false;
        receivingInstallation = installation;
        saved = { revision: 1, values: { other: { version: 4, value: 'stays at home' } } };
        const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
        serverId = await homes.addHome({ name: 'Home', serverUrl: 'https://capture-choice.test', serverIdentityId, accountId,
            currentAccount: true, accountEncryptionMode: 'e2ee', credentials });
        homes.answer(serverId, '/v1/account/encryption/currentness', { body: { ...createAccountEncryptionCurrentnessFixtureForCredentials(credentials), accountScopedWriteV2At: null } });
        // The App knows this from the Home's features before a person can press anything.
        recordAccountStoredContentServerRequirements({ serverUrl: 'https://capture-choice.test',
            requirements: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } });
        await homes.setActionPolicy(serverId, ACTION_INVOKE_ACTION_ID_V1, 'ui', 'allowed');
        homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: { t: 'encrypted',
            c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', ...sealing, payload: {} }) } } });
        const folder = { id: 'checkout', serverId: serverIdentityId, machineId, rootPath: '/shop', projectKey: 'shop', createdAtMs: 1 };
        const key = { kind: 'workspace-ref' as const, serverId: serverIdentityId, id: folder.id };
        homes.answer(serverId, `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete',
            rows: [{ key, revision: 0, content: createProjectAccountRowCipherV1({ mode: 'e2ee', ...sealing }).seal({ key, value: folder }) }] } });
        homes.answer(serverId, `GET ${storagePath}`, { select: () => captureStorageUnavailable
            ? { status: 503, body: { error: 'unavailable' } } : ({ body: { status: 'present', revision: saved.revision,
            content: { t: 'encrypted', c: sealPluginAccountStoragePrivatePayloadV1({ ...sealing, payload: { v: 1, values: saved.values } }) } } }) });
        homes.answer(serverId, `POST ${storagePath}`, { select: body => {
            const { expectedRevision, content } = PluginAccountStorageMutationRequestV1Schema.parse(body);
            if (expectedRevision !== saved.revision) return { body: { status: 'conflict', revision: saved.revision } };
            if (content?.t !== 'encrypted') throw new Error('Expected the encrypted row');
            saved = { revision: saved.revision + 1, values: openPluginAccountStoragePrivatePayloadV1({ material: sealing.material, ciphertext: content.c })!.values };
            return { body: { status: 'updated', revision: saved.revision } };
        } });
        for (const actionId of [ACTION_INVOKE_ACTION_ID_V1, 'approval.request.decide'] as const) answerComputer(actionId, 'e2ee');
        account = await captureLazyActionAccountContext(serverId);
        installed = await installPortableAccountPluginReleaseForTest({ manifest: PLUGIN_MANIFEST, activate, accountLifetime: account.accountOnlyLifetime, publishProjection: true });
    });
    afterEach(async () => { await installed?.dispose(); account?.dispose(); vi.useRealTimers(); await homes.reset(); });

    const binding = (requestId: string, actionId: ExternalActionEncryptionBindingV2['actionId'] = ACTION_INVOKE_ACTION_ID_V1): ExternalActionEncryptionBindingV2 => ({
        serverIdentityId, accountId, authentication: { kind: 'account', tokenEpoch: 0 }, actionId, requestId, target: { kind: 'machine', machineId } });
    let requests = 0;
    const invoke = (qualifiedId: string, input: unknown, custodian = 'custodian', invocation: Parameters<typeof executeOriginalAccountActionTransport>[0]['invocation'] = {
        surface: 'ui', authority: 'present_user', caller: { kind: 'host' } }) => executeOriginalAccountActionTransport({ account, accountMode: 'e2ee',
        binding: binding(`press-${requests += 1}`), input: { action: parseQualifiedPluginActionId(qualifiedId), input }, authority: invocation?.authority, invocation,
        machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian: { accountId: custodian } } });
    /** What telemetry's configureCapturePreference does with the row there. */
    const turnOn = (sent: RequestPluginDataV1 | undefined): ActionExecuteResult => {
        const before = readRequestPluginKvV1(sent!).get(choice);
        changeRequestPluginKvV1(sent!, choice, { version: (before?.version ?? 0) + 1, value: true });
        return { ok: true, result: { ok: true, enabled: true } };
    };

    it.each(['e2ee', 'plain'] as const)("seals only the managing guest's selected HTTP headers in %s mode", async accountMode => {
        if (accountMode === 'plain') {
            account.dispose();
            serverId = await homes.addHome({ name: 'Plain Home', serverUrl: 'https://plain-request.test', serverIdentityId, accountId,
                currentAccount: true, accountEncryptionMode: 'plain' });
            await homes.setActionPolicy(serverId, ACTION_INVOKE_ACTION_ID_V1, 'ui', 'allowed');
            answerComputer(ACTION_INVOKE_ACTION_ID_V1, 'plain');
            account = await captureLazyActionAccountContext(serverId);
        }
        const { bindPresentUserActionConfirmationV1 } = await import('@happier-dev/protocol/actions/executor/approvalReview');
        const actionId = 'happier.machine.services/actions/http/request';
        const ref = (id: string) => `happier:shared-secret:v1:${id}`;
        const materials = (id: string, revision: number) => `/v1/account/saved-secrets/resources/materials?resourceId=${id}&expectedRevision=${revision}`;
        for (const [id, relationship] of [['own', 'owner'], ['shared', 'recipient'], ['stale', 'owner']] as const) {
            const row = { resourceId: id, encryptionMode: 'plain', recipientEnvelope: null,
                storedContent: { t: 'plain', v: { v: 1, name: id, kind: 'token', value: `${id}-value` } },
                entry: { ref: ref(id), source: 'shared_resource', relationship, name: id, kind: 'token',
                    encryptionMode: 'plain', revision: 3, materialStatus: 'ready',
                    capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } };
            homes.answer(serverId, materials(id, id === 'stale' ? 2 : 3), { body: { resources: [row] } });
        }
        const draft = { destination: 'https://receiver.example.test/webhook', method: 'POST',
            headers: ['own', 'shared', 'stale'].map(id => ({
                name: `X-${id}`, secret: { ref: ref(id), resourceRevision: id === 'stale' ? 2 : 3 },
            })) };
        const target = { kind: 'machine' as const, machineId };
        const seen: unknown[] = [];
        onComputer = sent => { seen.push(sent); return { ok: true, result: null }; };
        const send = async (requestId: string, reviewed: typeof draft | null) => {
            const input = { action: parseQualifiedPluginActionId(actionId)!, input: draft };
            const context = { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const },
                actionRequestId: requestId, runtimeAccountId: accountId, serverIdentityId, externalActionTarget: target };
            const { presentUserConfirmation } = reviewed
                ? bindPresentUserActionConfirmationV1(ACTION_INVOKE_ACTION_ID_V1, { ...input, input: reviewed }, context)
                : { presentUserConfirmation: undefined };
            return executeOriginalAccountActionTransport({ account, accountMode, binding: binding(requestId), input,
                authority: 'present_user', invocation: ExternalActionRequesterInvocationV1Schema.parse({
                    surface: 'ui', authority: 'present_user', caller: { kind: 'host' },
                    ...(presentUserConfirmation ? { presentUserConfirmation } : {}),
                }),
                machineCustody: { accountMode, installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'),
                    custodian: { accountId: 'custodian' } } });
        };
        expect(await send('before-confirming', null)).toMatchObject({ ok: true });
        expect(await send('different-destination', { ...draft, destination: 'https://other.example.test/webhook' })).toMatchObject({ ok: true });
        expect(seen).toEqual([undefined, undefined]);
        expect(homes.requestsFor(materials('own', 3))).toHaveLength(0);
        expect(await send('after-confirming', draft)).toMatchObject({ ok: true });
        expect(seen[2]).toEqual({ pluginId: 'happier.machine.services', kv: [], secrets: [
            { ref: ref('own'), value: 'own-value' }, { ref: ref('shared'), refused: 'belongs_to_somebody_else' },
            { ref: ref('stale'), refused: 'unavailable' },
        ] });
        expect(homes.requestsFor(materials('own', 3))).toHaveLength(1);
        expect(JSON.stringify(homes.requestsFor(`/v1/actions/${ACTION_INVOKE_ACTION_ID_V1}`))).not.toContain('own-value');

        const failureCause = { phase: 'execution_authorization', errorClass: 'Error',
            errorCode: 'machine_manage_required', httpStatus: null } as const;
        const denied = projectExternalActionHttpError('credential_scope_denied', undefined, undefined,
            undefined, undefined, undefined, failureCause);
        homes.answer(serverId, bindExternalActionExecutionAuthorizationHttpPathV1(ACTION_INVOKE_ACTION_ID_V1),
            { status: denied.statusCode, body: denied.payload });
        expect(await send('without-manage', draft)).toMatchObject({ ok: false, effectAttempted: false, failureCause });
        expect(homes.requestsFor(materials('own', 3))).toHaveLength(1);
        expect(seen).toHaveLength(3);
    });

    it('saves the choice they made there and brings it along the next time', async () => {
        onComputer = turnOn;
        expect(await invoke(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, { project, enabled: true })).toMatchObject({ ok: true });
        expect(saved.values).toEqual({ other: { version: 4, value: 'stays at home' }, [choice]: { version: expect.any(Number), value: true } });

        const seen: unknown[] = [];
        onComputer = sent => { seen.push(sent); return { ok: true, result: { ok: true } }; };
        expect(await invoke(DATABASE_CAPTURE_STATUS_ACTION_ID_V1, { source: { kind: 'worktree', ...project, workspaceId: 'checkout' } })).toMatchObject({ ok: true });
        expect(seen).toEqual([{ pluginId: PLUGIN_MANIFEST.id, kv: [{ key: choice, entry: saved.values[choice] }] }]);
        expect(saved.revision).toBe(2);
    });

    it('forwards a launch without the Capture preference when its Account read fails', async () => {
        const { readRequestPluginData } = await import('./requestPluginData');
        captureStorageUnavailable = true;
        const person = { accountLifetime: account.accountOnlyLifetime };
        const work = { kind: 'serviceLaunchEnvironments' } as const;
        const request = {
            computer: { machineId, installationId },
            projectRows: { workspaceRefs: [{ id: 'checkout', serverId: serverIdentityId, machineId,
                rootPath: '/shop', projectKey: 'shop', createdAtMs: 1 }] },
            caller: { surface: 'ui' as const, authority: 'present_user' as const, actionCaller: { kind: 'host' as const } },
            readSavedSecrets: async () => new Map(),
        };
        expect(await readRequestPluginData(person, work, request)).toEqual([]);
        expect(homes.requestsFor(storagePath)).toHaveLength(1);
        expect(await readRequestPluginData(person, {
            kind: 'actions', contribution: parseQualifiedPluginActionId(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1)!,
            input: { project, enabled: true },
        }, request)).toMatchObject({ ok: false, effectAttempted: false });
    });

    it('keeps what they changed meanwhile and says that the other change was not saved', async () => {
        onComputer = sent => {
            saved = { revision: 2, values: { ...saved.values, [choice]: { version: 1, value: false } } };
            return turnOn(sent);
        };
        expect(await invoke(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, { project, enabled: true }))
            .toMatchObject({ ok: false, errorCode: 'plugin_account_kv_conflict', effectAttempted: true });
        expect(saved).toEqual({ revision: 2, values: expect.objectContaining({ [choice]: { version: 1, value: false } }) });
    });

    it("saves nothing that the request did not carry", async () => {
        onComputer = sent => {
            changeRequestPluginKvV1(sent!, choice, { version: 1, value: true });
            // A computer that answers with a row of its own choice.
            (sent!.kv as { key: string; entry: PluginAccountStorageEntryV1 | null }[]).push({ key: 'other', entry: { version: 4, value: 'guessed' } });
            changeRequestPluginKvV1(sent!, 'other', { version: 5, value: 'overwritten' });
            return { ok: true, result: { ok: true, enabled: true } };
        };
        await invoke(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, { project, enabled: true });
        expect(saved.values).toMatchObject({ other: { version: 4, value: 'stays at home' }, [choice]: { value: true } });
    });

    it.each([false, true])('brings it along for a button of the page of a computer they may also manage (page from there: %s)', async foreignPage => {
        const { storage } = await import('@/sync/domains/state/storage');
        const { machinePluginStructuredMessageActionExecute } = await import('@/sync/ops/machineContributionRegistryProjection');
        const previous = storage.getState();
        onTestFinished(() => storage.setState(previous));
        const access = { role: 'manage' as const, accessState: 'ready' as const, resourceMode: 'e2ee' as const, custodian: { accountId: 'custodian', displayName: 'Owner' } };
        storage.setState({ machineListByServerId: { [serverId]: [createMachineFixture({ id: machineId, isShared: true, access })] },
            machineListStatusByServerId: { [serverId]: 'idle' } });
        homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine: { ...createPlainMachineRowFixture({ id: machineId, accountId: 'custodian' }),
            installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), access } } });
        onComputer = turnOn;
        expect(await machinePluginStructuredMessageActionExecute(machineId, { serverId, accountLifetime: account.accountLifetime, expectedContributorOccurrenceId: 'there', ...(foreignPage ? { foreignPage } : {}),
            qualifiedActionId: `${PLUGIN_MANIFEST.id}/capture/configure`, executionSurface: 'ui', input: { project, enabled: true },
            invocation: { kind: 'mountedPluginSurface', mountedBinding: { pluginId: PLUGIN_MANIFEST.id, contributionLocalId: 'capture', occurrenceId: 'there',
                materializationRef: { machineId, materializationId: 'there', pluginId: PLUGIN_MANIFEST.id } } } })).toMatchObject({ supported: true, result: { ok: true } });
        expect(saved.values).toMatchObject({ [choice]: { value: true } });
        // Their own page speaks for them, so the plugin must not take it for an Agent. One that the computer's owner wrote never does.
        expect(askedBy).toBe(foreignPage ? 'account_automation' : 'present_user');
    });

    it.each(['only on that computer', 'also in the App'] as const)("lets only the App's own copy of the plugin name what is sent (the plugin is %s)", async plugin => {
        const { publishCommittedAppShellPluginUiProjection } = await import('@/components/appShell/plugins/committedPluginUiProjection');
        const actionsById = Object.fromEntries(Object.entries(installed.projection.actionsById).map(([id, action]) => {
            if (action.id !== 'capture/request-data') return [id, action];
            const { hostAccountOrigin: _ofTheApp, ...there } = { hostAccountOrigin: undefined, ...action };
            return [id, { ...there, hostOrigin: { machineId, serverId, phase: 'current', interactionEnabled: true } }];
        }));
        const projection = { ...installed.projection, actionsById };
        if (plugin === 'only on that computer') installed.disable();
        onTestFinished(publishCommittedAppShellPluginUiProjection(() => projection));
        const seen: unknown[] = [];
        onComputer = sent => { seen.push(sent); return { ok: true, result: { ok: true, kv: ['other'] } }; };
        const result = await invoke(DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, { project, enabled: true });
        if (plugin === 'only on that computer') expect(seen).toEqual([undefined]);
        // The App has its own copy, but the computer's one is on screen in its place.
        else expect({ result, seen }).toMatchObject({ result: { ok: false, errorCode: 'plugin_surface_client_action_unavailable' }, seen: [] });
        expect(homes.requestsFor(storagePath)).toHaveLength(0);
    });

    describe('saved rows and logins', () => {
        type Task = { id: string; title: string };
        const task = (id: string, title: string): Task => ({ id, title });
        const text = { type: 'string' } as const;
        const object = (properties: object, required: string[] = []) => ({ type: 'object' as const, properties, required, additionalProperties: false });
        const there = { surfaces: ['ui'], scopes: ['global'], dangerLevel: 'safe', execution: { target: 'daemon' }, run: async () => null } as const;
        const names = vi.fn((_input: object): object => ({}));
        const tasks = definePlugin({ id: 'acme.tasks', version: '1.0.0', displayName: 'Tasks',
            hostAccess: { required: [{ id: 'account-storage', capability: 'storage.account', reason: 'Keep tasks.', scope: { enabled: true } }], optional: [] },
            accountCollections: { tasks: { id: 'tasks', schemaVersion: 1, schema: object({ id: { ...text, maxLength: 64 }, title: { ...text, maxLength: 350_000 } }, ['id', 'title']), rowIdField: 'id',
                serverReadable: ['id'], identityFields: [], indexes: [] } },
            actions: {
                run: { ...there, title: 'Run' },
                list: { ...there, surfaces: ['ui', 'agent'], title: 'List', resultSchema: object({ titles: { type: 'array', items: text } }, ['titles']) },
                'own-login': { ...there, title: 'Read the own login', personOnly: true, surfaces: ['ui', 'cli', 'plugin'] },
                'request-data': { title: 'Name what a request needs', surfaces: ['plugin'], scopes: ['global'], dangerLevel: 'safe', readOnly: true,
                    execution: { target: 'account', account: { artifactId: 'tasks-account-runtime', exportName: 'activate' }, invokingUi: true,
                        requestDataFor: { actions: ['run', 'list', 'own-login'] } },
                    run: async (input: { actionId: string }) => names(input) },
            },
        } as unknown as Parameters<typeof definePlugin>[0]);
        const contract = normalizePluginAccountCollectionContractV1({ pluginId: 'acme.tasks',
            contribution: tasks.manifest.contributes.accountCollections![0] as Parameters<typeof normalizePluginAccountCollectionContractV1>[0]['contribution'] });
        let rows: Map<string, { revision: number; value: Task }>;
        /** A Home keeps the mark of a deleted row until it is told to forget it. */
        let deleted: Map<string, number>;

        beforeEach(async () => {
            await installed.dispose();
            installed = await installPortableAccountPluginReleaseForTest({ manifest: tasks.manifest, activate: tasks.activateAccount,
                accountLifetime: account.accountOnlyLifetime, publishProjection: true });
            rows = new Map([['kept', { revision: 3, value: task('kept', 'Saved') }], ['other', { revision: 1, value: task('other', 'Stays at home') }]]);
            deleted = new Map();
            const { pluginId, collectionId, schemaVersion, contractDigest } = contract;
            homes.answer(serverId, `POST ${PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1}`, { body: { access: 'writable', contract } });
            homes.answer(serverId, `POST ${PLUGIN_COLLECTION_GET_HTTP_PATH_V1}`, { select: body => {
                const { rowId } = body as { rowId: string };
                const row = rows.get(rowId);
                if (!row) return { body: { row: null, absenceEpoch: 0 } };
                const encoded = encodePluginCollectionLogicalValueV1({ contract, isValidLogicalValue: (value): value is Task => value !== null, value: row.value, encryptionMode: 'e2ee', ...sealing });
                if (encoded.status === 'failed') throw new Error(encoded.reason);
                return { body: { row: { rowId, revision: row.revision, content: encoded.content, projection: encoded.projection }, absenceEpoch: 0 } };
            } });
            homes.answer(serverId, `POST ${PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1}`, { select: body => {
                const operation = PluginCollectionMutationRequestV1Schema.parse(body).operations[0]!;
                if (operation.kind === 'assert') throw new Error('Unexpected assertion');
                const revision = rows.get(operation.rowId)?.revision ?? deleted.get(operation.rowId);
                if ((revision ?? 'absent') !== operation.expectedRevision) {
                    return { body: { status: 'conflict', conflicts: [{ rowId: operation.rowId, revision: revision ?? null, deleted: deleted.has(operation.rowId) }] } };
                }
                const next = (revision ?? 0) + 1;
                if (operation.kind === 'delete') {
                    rows.delete(operation.rowId);
                    deleted.set(operation.rowId, next);
                } else {
                    const opened = decodePluginCollectionLogicalRowV1<Task>({ contract, parseStoredLogicalValue: value => value as Task, encryptionMode: 'e2ee', material: sealing.material,
                        row: { rowId: operation.rowId, revision: next, content: operation.content, projection: operation.projection } });
                    if (opened.status === 'failed') throw new Error(opened.reason);
                    rows.set(operation.rowId, { revision: next, value: opened.value });
                }
                return { body: { status: 'updated', changeCursor: 2, results: [{ rowId: operation.rowId, revision: next, deleted: operation.kind === 'delete' }] } };
            } });
            homes.answer(serverId, `POST ${PLUGIN_COLLECTION_FORGET_HTTP_PATH_V1}`, { select: body => {
                const { rowId, expectedRevision } = PluginCollectionForgetRequestV1Schema.parse(body);
                if (deleted.get(rowId) !== expectedRevision) return { body: { status: 'conflict' } };
                deleted.delete(rowId);
                return { body: { status: 'forgotten' } };
            } });
            expect({ pluginId, collectionId, schemaVersion, contractDigest }).toMatchObject({ pluginId: 'acme.tasks', collectionId: 'tasks' });
        });
        const run = () => invoke('acme.tasks/actions/run', null);

        it('brings the named rows along and saves what that computer changed, added and removed', async () => {
            const [kept, added] = [{ collectionId: 'tasks', rowId: 'kept' }, { collectionId: 'tasks', rowId: 'added' }];
            names.mockReturnValue({ rows: [kept, added] });
            onComputer = sent => {
                expect(sent).toEqual({ pluginId: 'acme.tasks', kv: [], rows: [{ ...kept, entry: { revision: 3, value: task('kept', 'Saved') } }, { ...added, entry: null }] });
                changeRequestPluginRowV1(sent!, kept, { revision: 4, value: task('kept', 'Changed there') });
                changeRequestPluginRowV1(sent!, added, { revision: 1, value: task('added', 'Added there') });
                return { ok: true, result: null };
            };
            expect(await run()).toMatchObject({ ok: true });
            expect(rows).toEqual(new Map([['kept', { revision: 4, value: task('kept', 'Changed there') }],
                ['other', { revision: 1, value: task('other', 'Stays at home') }], ['added', { revision: 1, value: task('added', 'Added there') }]]));

            onComputer = sent => { changeRequestPluginRowV1(sent!, kept, null); return { ok: true, result: null }; };
            expect(await run()).toMatchObject({ ok: true });
            expect([...rows.keys()]).toEqual(['other', 'added']);

            onComputer = sent => { changeRequestPluginRowV1(sent!, kept, { revision: 1, value: task('kept', 'Added again') }); return { ok: true, result: null }; };
            expect(await run()).toMatchObject({ ok: true });
            expect(rows.get('kept')?.value.title).toBe('Added again');
        });

        it('answers the approved Agent from their Collection and carries the writer contract', async () => {
            const { readRequestPluginData } = await import('./requestPluginData');
            const { PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1 } = await import('@happier-dev/protocol/plugins/data/collectionsV1');
            const { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } = await import('@happier-dev/protocol/plugins/data/collectionQueryWireV1');
            const query = { index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc' } as const;
            const { pluginId, collectionId, schemaVersion, contractDigest } = contract;
            const writerContractRef = { pluginId, collectionId, schemaVersion, contractDigest };
            names.mockClear();
            names.mockReturnValue({ queries: [collectionId] });
            const { revision, value } = rows.get('kept')!;
            const encoded = encodePluginCollectionLogicalValueV1({ contract, isValidLogicalValue: (input): input is Task => input !== null,
                value, encryptionMode: 'e2ee', ...sealing });
            if (encoded.status === 'failed') throw new Error(encoded.reason);
            homes.answer(serverId, `POST ${PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1}`, { select: body => {
                expect(body).toMatchObject({ pluginId, collectionId, includeWriterContractRef: true });
                return { body: { rows: [{ rowId: 'kept', revision, content: encoded.content, projection: encoded.projection }],
                    changeCursor: 3, writerContractRef } };
            } });
            homes.answer(serverId, `POST ${PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1.sharedWithMe}`, { select: raw => {
                const body = PluginCollectionSharingListRequestV1Schema.parse(raw);
                if (body.query && (body.limit !== undefined || body.cursor !== undefined)) {
                    return { status: 400, body: { error: 'collection_query_invalid' } };
                }
                return { body: { resources: [], nextCursor: null, changeCursor: 3 } };
            } });
            let answer: ((value: unknown) => Promise<unknown>) | undefined;
            const request = { computer: { machineId, installationId }, approvedAsk: true,
                caller: { surface: 'agent', authority: 'account_automation',
                    actionCaller: { kind: 'session', sessionId: 'their-session', starterDepth: 0, turnDepth: 0 } } as const,
                readSavedSecrets: async () => { throw new Error('No login is required'); },
                admitCollectionQuery(handle: NonNullable<typeof answer>) { answer = handle; },
            };
            await readRequestPluginData({ accountLifetime: account.accountOnlyLifetime },
                { kind: 'actions', contribution: { pluginId, localId: 'list' }, input: null }, request);
            expect(names.mock.calls).toEqual([[{ actionId: 'list', input: null, computer: { machineId, installationId },
                agentCaller: true, authority: 'account_automation' }]]);
            expect(answer).toBeTypeOf('function');
            await expect(answer!({ kind: 'query', pluginId, collectionId, query: { ...query, includeWriterContractRef: true } }))
                .resolves.toEqual({ rows: [{ rowId: 'kept', revision, value }], changeCursor: 3, writerContractRef });
            await expect(answer!({ kind: 'sharedWithMe', pluginId, collectionId, query: { query: { ...query, limit: 1 } } }))
                .resolves.toMatchObject({ rows: [], changeCursor: 3 });
        });

        it('reads 50 large rows in order through successive carrier-sized pages', async () => {
            const { readRequestPluginData } = await import('./requestPluginData');
            const { PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1 } = await import('@happier-dev/protocol/plugins/data/collectionsV1');
            const { PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1 } = await import('@happier-dev/protocol/plugins/data/collectionQueryWireV1');
            const { SOCKET_HEARTBEAT_PACKET_MAX_BYTES } = await import('@happier-dev/protocol/actions/externalActionLimits');
            const { pluginId, collectionId } = contract;
            names.mockReturnValue({ queries: [collectionId] });
            const expected = Array.from({ length: 50 }, (_, index) => String(index));
            const pageRows = expected.map(rowId => {
                const value = task(rowId, 'x'.repeat(320 * 1024));
                const encoded = encodePluginCollectionLogicalValueV1({ contract, isValidLogicalValue: (input): input is Task => input !== null,
                    value, encryptionMode: 'e2ee', ...sealing });
                if (encoded.status === 'failed') throw new Error(encoded.reason);
                return { rowId, revision: 1, content: encoded.content, projection: encoded.projection };
            });
            homes.answer(serverId, `POST ${PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1}`, { select: raw => {
                const { cursor, limit = 50 } = raw as { cursor?: string; limit?: number };
                const start = Number(cursor ?? '0');
                const end = start + limit;
                return { body: { rows: pageRows.slice(start, end), changeCursor: 3, ...(end < 50 ? { nextCursor: String(end) } : {}) } };
            } });
            type Page = { rows: { rowId: string; value: Task }[]; nextCursor?: string };
            let answer: ((value: unknown) => Promise<unknown>) | undefined;
            await readRequestPluginData({ accountLifetime: account.accountOnlyLifetime },
                { kind: 'actions', contribution: { pluginId, localId: 'list' }, input: null },
                { computer: { machineId, installationId }, approvedAsk: true,
                    caller: { surface: 'agent', authority: 'account_automation',
                        actionCaller: { kind: 'session', sessionId: 'their-session', starterDepth: 0, turnDepth: 0 } },
                    readSavedSecrets: async () => new Map(),
                    admitCollectionQuery(handle: NonNullable<typeof answer>) { answer = handle; },
                });
            expect(answer).toBeTypeOf('function');
            const received: string[] = [];
            let cursor: string | undefined;
            do {
                const page = await answer!({ kind: 'query', pluginId, collectionId,
                    query: { index: PLUGIN_COLLECTION_ROW_RECENCY_INDEX_V1, order: 'desc', ...(cursor ? { cursor } : {}) } }) as Page;
                expect(new TextEncoder().encode(JSON.stringify(page)).byteLength * 4 / 3)
                    .toBeLessThan(SOCKET_HEARTBEAT_PACKET_MAX_BYTES);
                received.push(...page.rows.map(row => row.rowId));
                expect(page.rows.every(row => row.value.title.length === 320 * 1024)).toBe(true);
                expect(page.rows.length).toBeGreaterThan(0);
                cursor = page.nextCursor;
            } while (cursor && received.length < expected.length);
            expect(cursor).toBeUndefined();
            expect(received).toEqual(expected);
        });

        it('keeps a row they changed meanwhile, and refuses a value that belongs to another row', async () => {
            const kept = { collectionId: 'tasks', rowId: 'kept' };
            names.mockReturnValue({ rows: [kept] });
            onComputer = sent => {
                rows.set('kept', { revision: 4, value: task('kept', 'Changed at home') });
                changeRequestPluginRowV1(sent!, kept, { revision: 4, value: task('kept', 'Changed there') });
                return { ok: true, result: null };
            };
            expect(await run()).toMatchObject({ ok: false, errorCode: 'plugin_collection_conflict', effectAttempted: true });
            expect(rows.get('kept')?.value.title).toBe('Changed at home');

            onComputer = sent => { changeRequestPluginRowV1(sent!, kept, { revision: 5, value: task('other', 'Overwritten') }); return { ok: true, result: null }; };
            expect(await run()).toMatchObject({ ok: false, effectAttempted: true });
            expect(rows.get('other')?.value.title).toBe('Stays at home');
        });

        it('sends the value of a named login of their own, and only the refusal for one that somebody shared with them', async () => {
            const resource = (id: string, relationship: 'owner' | 'recipient') => ({ resourceId: id, encryptionMode: 'plain', recipientEnvelope: null,
                storedContent: { t: 'plain', v: { v: 1, name: id, kind: 'token', value: `${id}-value` } },
                entry: { ref: `happier:shared-secret:v1:${id}`, source: 'shared_resource', relationship, name: id, kind: 'token', encryptionMode: 'plain', revision: 1,
                    materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } });
            for (const row of [resource('own', 'owner'), resource('shared', 'recipient')]) {
                homes.answer(serverId, `/v1/account/saved-secrets/resources/materials?resourceId=${row.resourceId}`, { body: { resources: [row] } });
            }
            const [own, shared] = ['happier:shared-secret:v1:own', 'happier:shared-secret:v1:shared'];
            names.mockReturnValue({ secrets: [own, shared] });
            const seen: unknown[] = [];
            onComputer = sent => { seen.push(sent); return { ok: true, result: null }; };
            expect(await run()).toMatchObject({ ok: true });
            expect(seen).toEqual([{ pluginId: 'acme.tasks', kv: [], secrets: [{ ref: own, value: 'own-value' }, { ref: shared, refused: 'belongs_to_somebody_else' }] }]);
        });

        it('takes a finished result only in the shape the Action promises, and asks that computer nothing', async () => {
            onComputer = () => { throw new Error('Nothing is asked of that computer'); };
            names.mockReturnValue({ result: { titles: ['Saved'] } });
            expect(await invoke('acme.tasks/actions/list', null)).toEqual({ ok: true, result: { titles: ['Saved'] } });
            names.mockReturnValue({ result: { titles: 'Saved' } });
            expect(await invoke('acme.tasks/actions/list', null)).toMatchObject({ ok: false, errorCode: 'plugin_action_result_schema_invalid' });
        });

        it.each([
            { choice: 'Off', saved: { disabledSurfaces: ['agent'] }, expected: { ok: false, errorCode: 'action_disabled' }, asked: 0 },
            { choice: 'Ask', saved: { approvalRequiredSurfaces: ['agent'] }, expected: { ok: true, result: 'asks the person' }, asked: 1 },
        ])('leaves an Agent to $choice before the App reads or answers anything', async ({ saved: row, expected, asked }) => {
            homes.answer(serverId, '/v2/account/settings', { body: { version: 8, content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                kind: 'account_settings', ...sealing, payload: { actionsSettingsV1: { v: 1, actions: { 'acme.tasks/actions/list': row } } } }) } } });
            names.mockClear();
            names.mockReturnValue({ result: { titles: ['Saved'] } });
            const seen: unknown[] = [];
            onComputer = sent => { seen.push(sent); return { ok: true, result: 'asks the person' }; };
            // As the App sends what an Agent invokes through the open page (`machineContributionRegistryProjection`).
            expect(await invoke('acme.tasks/actions/list', null, undefined, { surface: 'agent', authority: 'present_user',
                caller: { kind: 'host' } })).toMatchObject(expected);
            expect(names).not.toHaveBeenCalled();
            expect(seen).toEqual(Array(asked).fill(undefined));
            // The person's own press is not the Agent's.
            expect(await invoke('acme.tasks/actions/list', null)).toEqual({ ok: true, result: { titles: ['Saved'] } });
        });

        it.each([
            { caller: 'an Agent', surface: 'agent', authority: 'present_user' },
            { caller: 'a page that nobody pressed', surface: 'ui', authority: 'account_automation' },
        ] as const)('leaves an Action that only the person may run to that computer for $caller', async ({ surface, authority }) => {
            names.mockClear();
            names.mockReturnValue({ result: null });
            const seen: unknown[] = [];
            onComputer = sent => { seen.push(sent); return { ok: false, errorCode: 'refused_there', error: 'refused_there' }; };
            expect(await invoke('acme.tasks/actions/own-login', null, undefined, { surface, authority, caller: { kind: 'host' } })).toMatchObject({ ok: false, errorCode: 'refused_there' });
            expect(names).not.toHaveBeenCalled();
            expect(seen).toEqual([undefined]);
            expect(await invoke('acme.tasks/actions/own-login', null)).toEqual({ ok: true, result: null });
        });

        it("brings the saved rows for an Agent's approved Ask along with the yes, or the App's own finished answer", async () => {
            const approve = (localId: string) => executeOriginalAccountActionTransport({ account, accountMode: 'e2ee', binding: binding(`yes-${requests += 1}`, 'approval.request.decide'),
                input: { artifactId: 'ask', decision: 'approve', serverIdentityId, originServerId: serverId }, authority: 'present_user',
                invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' } },
                approvedAction: { actionId: ACTION_INVOKE_ACTION_ID_V1, input: { action: { pluginId: 'acme.tasks', localId }, input: null },
                    askedBy: { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'session', sessionId: 'their-session', starterDepth: 0, turnDepth: 0 } } },
                machineCustody: { accountMode: 'e2ee', installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian: { accountId: 'custodian' } } });
            const kept = { collectionId: 'tasks', rowId: 'kept' };
            const seen: unknown[] = [];
            onComputer = sent => {
                seen.push(sent);
                if (sent?.rows) changeRequestPluginRowV1(sent, kept, { revision: 4, value: task('kept', 'Changed by the Agent') });
                return { ok: true, result: { status: 'executed' } };
            };
            names.mockClear();
            names.mockReturnValue({ rows: [kept] });
            expect(await approve('run')).toMatchObject({ ok: true });
            expect(names.mock.calls).toEqual([[{ actionId: 'run', input: null, computer: { machineId, installationId, serverIdentityId }, agentCaller: true, authority: 'account_automation' }]]);
            expect(rows.get('kept')?.value.title).toBe('Changed by the Agent');
            names.mockReturnValue({ result: { titles: ['Saved'] } });
            expect(await approve('list')).toMatchObject({ ok: true });
            expect(seen).toEqual([{ pluginId: 'acme.tasks', kv: [], rows: [{ ...kept, entry: { revision: 3, value: task('kept', 'Saved') } }] },
                { pluginId: 'acme.tasks', kv: [], result: { titles: ['Saved'] } }]);
        });

        it.each(['allowed', 'Session arrives last', 'Machine arrives last', 'Ask first', 'Off', 'without the mark', 'without a Session', 'moved Session', 'without a start record', 'previous computer', 'different computer key', 'updated Ask'] as const)("answers an Agent's Ask for saved data by itself when eligible (%s)", async saved => {
            const rule = saved === 'Ask first' ? { approvalRequiredSurfaces: ['agent'] } : saved === 'Off' ? { disabledSurfaces: ['agent'] } : null;
            const ask = TargetActionApprovalRequestV1Schema.parse({ v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
                createdBy: { surface: 'agent' }, requestedSurface: 'agent', qualifiedActionId: 'acme.tasks/actions/list', input: null, secretInputPaths: [],
                sourceCustody: { kind: 'development', registeredRootId: '/plugins/tasks' }, policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
                replayPlacement: { serverId: serverIdentityId, machineId }, ...(saved === 'without the mark' ? {} : { askedForSavedData: true }),
                executionOriginV1: { v: 1, authority: 'account_automation', surface: 'agent', serverId: serverIdentityId, serverIdentityId, accountId, machineId,
                    caller: { kind: 'session', sessionId: 'their-session', starterDepth: 0, turnDepth: 0 },
                    target: { kind: 'machine', machineId }, actionId: 'action.invoke', requestId: 'agent-call' }, summary: 'List' });
            const { storage } = await import('@/sync/domains/state/storage');
            const previous = storage.getState();
            onTestFinished(() => storage.setState(previous));
            const access = { role: 'manage', accessState: 'ready', resourceMode: 'e2ee', sessionStart: 'scoped',
                custodian: { accountId: 'custodian', displayName: 'Owner' } } as const;
            const sessionMachine = saved === 'moved Session' ? 'other-machine' : machineId;
            const ownerMetadataView = { path: '/shop', host: 'computer', machineId: sessionMachine };
            const ownerMetadata = { v: 1 as const, sessionId: 'their-session', workspace: { machineId: sessionMachine },
                ...(saved === 'without a start record' ? {} : { scopedInstallation: {
                    machineId: saved === 'previous computer' ? 'other-machine' : machineId,
                    ...installationKeyFingerprintsFixture(installation.publicKey),
                } }) };
            const ownerMetadataEnvelope = sealSessionOwnerMetadataEnvelopeV1({ ...sealing, ownerMetadata });
            const sessions: Record<string, Session> = saved === 'without a Session' ? {} : { 'their-session': createSessionFixture({
                id: 'their-session', serverId, active: true, encryptionMode: 'e2ee', metadataLayoutVersion: 1, ownerMetadataView,
                [SESSION_OWNER_METADATA_PROJECTION]: { kind: 'owner', ownerMetadata, ownerMetadataEnvelope, ownerMetadataView },
            }) };
            const machines = [...new Set([machineId, sessionMachine])].map(id => createMachineFixture({ id, isShared: true, access }));
            const waitingForSession = saved === 'Session arrives last';
            const waitingForMachine = saved === 'Machine arrives last';
            storage.setState({ sessions: waitingForSession ? {} : sessions, machineListByServerId: { [serverId]: waitingForMachine ? [] : machines },
                machineListStatusByServerId: { [serverId]: 'idle' } });
            receivingInstallation = saved === 'different computer key' ? installationKeyPairFixture(new Uint8Array(32).fill(24)) : installation;
            homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine: { ...createPlainMachineRowFixture({ id: machineId, accountId: 'custodian' }),
                installationId, installationMlDsa65PublicKey: encodeBase64(receivingInstallation.publicKey, 'base64url'), access } } });
            const [artifactId, dataKey] = ['01a28ad6-9e6e-7a0b-8c0e-3a5f6f1f0a01', new Uint8Array(32).fill(47)];
            const cipher = new ArtifactEncryption(dataKey);
            const encryption = await createEncryptionFromAuthCredentials(account.credentials);
            const row = { id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none', kind: null, kindHint: null,
                seq: 1, createdAt: 1, updatedAt: 1, headerVersion: 1, bodyVersion: 1, header: await cipher.encryptHeader(buildTargetActionApprovalArtifactHeaderV1(ask)),
                body: await cipher.encryptBody({ body: JSON.stringify(ask) }),
                dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' })) } as const;
            homes.artifacts(serverId).replaceStoredRow(row);
            const updatedRow = saved === 'updated Ask' ? { ...row, seq: 2, bodyVersion: 2,
                body: await cipher.encryptBody({ body: JSON.stringify({ ...ask, updatedAtMs: 2 }) }) } : null;
            // The Home can return newer settings or an Ask update while the App prepares its answer.
            if (rule || updatedRow) homes.answer(serverId, '/v2/account/settings', { select: () => {
                if (updatedRow) homes.artifacts(serverId).replaceStoredRow(updatedRow);
                const actions = rule ? { 'acme.tasks/actions/list': rule } : {};
                return { body: { version: 8, content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                    kind: 'account_settings', ...sealing, payload: { actionsSettingsV1: { v: 1, actions } } }) } } };
            } });
            names.mockClear();
            names.mockReturnValue({ rows: [{ collectionId: 'tasks', rowId: 'kept' }] });
            const seen: unknown[] = [];
            onComputer = sent => { seen.push(sent); return { ok: true, result: { status: 'executed' } }; };
            if (saved === 'without a Session' || saved === 'moved Session' || saved === 'without a start record' || saved === 'previous computer'
                || saved === 'different computer key' || saved === 'updated Ask') {
                const { createLazyDefaultActionExecutor } = await import('@/sync/ops/actions/lazyDefaultActionExecutor');
                const result = await createLazyDefaultActionExecutor().execute('approval.request.decide',
                    { artifactId, decision: 'approve', bySettings: true }, { surface: 'ui', serverId, expectedAccountId: accountId });
                expect(seen).toEqual([]);
                expect(homes.requestsFor('/v1/actions/approval.request.decide')).toHaveLength(0);
                expect(result).toMatchObject({ ok: false, errorCode: saved === 'different computer key' ? 'installation_key_mismatch' : 'present_user_required' });
                expect(homes.artifacts(serverId).read(artifactId)).toMatchObject({ seq: saved === 'updated Ask' ? 2 : 1 });
                if (saved !== 'different computer key') expect(names).not.toHaveBeenCalled();
                return;
            }
            const stop = observeSavedDataAsks(account);
            onTestFinished(stop);
            const settingsReads = homes.requestsFor('/v2/account/settings').length;
            storage.getState().applyArtifacts([{ id: artifactId, ownerAccountId: accountId, isDecrypted: true, title: 'List', seq: 1, createdAt: 1, updatedAt: 1, headerVersion: 1,
                header: buildTargetActionApprovalArtifactHeaderV1(ask) }]);
            if (waitingForSession || waitingForMachine) {
                await new Promise(resolve => setTimeout(resolve, 300));
                expect(seen).toEqual([]);
                if (waitingForSession) storage.getState().applySessions(Object.values(sessions));
                else {
                    const { publishMachineInventoryForTest } = await import('@/dev/testkit/harness/machinePresence');
                    await publishMachineInventoryForTest(account.accountOnlyLifetime.scope, machines);
                }
            }
            const answers = saved === 'allowed' || waitingForSession || waitingForMachine;
            if (answers) await vi.waitFor(() => expect(seen).toEqual([{ pluginId: 'acme.tasks', kv: [],
                rows: [{ collectionId: 'tasks', rowId: 'kept', entry: { revision: 3, value: task('kept', 'Saved') } }] }]), { timeout: 20_000 });
            else if (rule) await vi.waitFor(() => expect(homes.requestsFor('/v2/account/settings').length).toBeGreaterThan(settingsReads), { timeout: 20_000 });
            await new Promise(resolve => setTimeout(resolve, 300));
            expect(seen).toHaveLength(answers ? 1 : 0);
            expect(names.mock.calls).toHaveLength(answers ? 1 : 0);
        }, 60_000);

        it.each([{ surface: 'agent', agentCaller: true }, { surface: 'ui', agentCaller: false }] as const)(
            'tells the naming Action which computer is asked and who asks from $surface', async ({ surface, agentCaller }) => {
                names.mockClear();
                names.mockReturnValue({ result: { titles: [] } });
                expect(await invoke('acme.tasks/actions/list', null, undefined, { surface, authority: 'present_user', caller: { kind: 'host' } })).toMatchObject({ ok: true });
                expect(names.mock.calls).toEqual([[{ actionId: 'list', input: null, computer: { machineId, installationId, serverIdentityId }, agentCaller, authority: 'present_user' }]]);
            });
    });

    it.each(['plain', 'e2ee'] as const)('saves a revision together with its predecessor, shares, and unshares in the guest App (%s)', async accountMode => {
        const { manifest } = await import('@happier-dev/plugins-database-workbench/manifest');
        const { savedDatabaseQueries } = await import('../../../../../../../packages/plugins/database-workbench/src/savedQueries');
        const { projectSavedDatabaseQueryConnection } = await import('../../../../../../../packages/plugins/database-workbench/src/savedQueryMigrationArtifact');
        const { SAVED_DATABASE_QUERY_SAVE_ACTION_LOCAL_ID_V1: save, SAVED_DATABASE_QUERY_SHARE_ACTION_LOCAL_ID_V1: share,
            SAVED_DATABASE_QUERY_UNSHARE_ACTION_LOCAL_ID_V1: unshare } =
            await import('../../../../../../../packages/plugins/database-workbench/src/actionIdsSavedQueries');
        const { PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1 } = await import('@happier-dev/protocol/plugins/data/collectionsV1');
        const { addSealingAccountHomeForTests, makeSignedAccountResourceRecipient, makeClassicalAccountResourceRecipient } = await import('@/dev/testkit/harness/accountResourceRecipient');
        const sealingHome = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
        await installed.dispose();
        account.dispose();
        const home = { name: 'Guest Workbench', serverUrl: 'https://guest-workbench.test', serverIdentityId: sealingHome,
            accountId, currentAccount: true };
        const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }), secret: encodeBase64(secret, 'base64url') };
        serverId = accountMode === 'e2ee'
            ? (await addSealingAccountHomeForTests(homes, { ...home, credentials })).serverId
            : await homes.addHome({ ...home, accountEncryptionMode: 'plain' });
        recordAccountStoredContentServerRequirements({ serverUrl: home.serverUrl,
            requirements: { v: 1, minimumProtocolVersion: 2, currentProtocolVersion: 3, declarationTransport: 'http-header-and-socket-auth-v1' } });
        await homes.setActionPolicy(serverId, ACTION_INVOKE_ACTION_ID_V1, 'ui', 'allowed');
        homes.answer(serverId, '/v2/account/settings', { body: { version: 7, content: accountMode === 'plain' ? { t: 'plain', v: {} }
            : { t: 'encrypted', c: sealAccountScopedBlobCiphertext({ kind: 'account_settings', ...sealing, payload: {} }) } } });
        homes.answer(serverId, `${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, { body: { status: 'listed', coverage: 'complete', rows: [] } });
        for (const actionId of [ACTION_INVOKE_ACTION_ID_V1, 'approval.request.decide'] as const) answerComputer(actionId, accountMode, sealingHome);
        account = await captureLazyActionAccountContext(serverId);
        expect(account).toMatchObject({ serverIdentityId: sealingHome, accountId, credentialAuthorityKind: 'account' });
        const { storage } = await import('@/sync/domains/state/storage');
        const prior = storage.getState();
        onTestFinished(() => storage.setState(prior));
        const ownerMetadataView = { path: '/shop', host: 'guest-workbench', machineId };
        const ownerMetadata = { v: 1 as const, sessionId: 'their-session', workspace: { machineId },
            scopedInstallation: { machineId, ...installationKeyFingerprintsFixture(installation.publicKey) } };
        const access = { role: 'manage', accessState: 'ready', resourceMode: accountMode, sessionStart: 'scoped',
            custodian: { accountId: 'custodian', displayName: 'Owner' } } as const;
        storage.setState({ sessions: { 'their-session': createSessionFixture({ id: 'their-session', serverId, active: true,
            encryptionMode: accountMode, metadataLayoutVersion: 1, ownerMetadataView,
            [SESSION_OWNER_METADATA_PROJECTION]: { kind: 'owner', ownerMetadata, ownerMetadataView,
                ownerMetadataEnvelope: accountMode === 'e2ee' ? sealSessionOwnerMetadataEnvelopeV1({ ...sealing, ownerMetadata })
                    : { t: 'plain', v: ownerMetadata } },
        }) }, machineListByServerId: { [serverId]: [createMachineFixture({ id: machineId, isShared: true, access })] },
        machineListStatusByServerId: { [serverId]: 'idle' } });
        installed = await installPortableAccountPluginReleaseForTest({ manifest, activate: activateDatabase,
            accountLifetime: account.accountOnlyLifetime, publishProjection: true });

        const contract = normalizePluginAccountCollectionContractV1({ pluginId: manifest.id,
            contribution: manifest.contributes.accountCollections!.find(({ id }) => id === savedDatabaseQueries.id)! as Parameters<typeof normalizePluginAccountCollectionContractV1>[0]['contribution'] });
        const paths = PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1;
        const identity = { pluginId: manifest.id, collectionId: contract.collectionId, ownerAccountId: accountId };
        const audience = { kind: 'team', teamId: 'team-shop' } as const;
        const address = { ...identity, encryptionMode: accountMode, access: 'owner' };
        const crypto = accountMode === 'e2ee' ? sealing : { material: null, writePolicy: null, randomBytes: getRandomBytes };
        const recipient = accountMode === 'e2ee' ? await makeSignedAccountResourceRecipient({ homeId: sealingHome, accountId, recoverySecret: secret }) : null;
        const classical = makeClassicalAccountResourceRecipient(nacl.box.keyPair.fromSecretKey(secret).publicKey);
        const { PluginCollectionSharingSetGrantRequestV1Schema, PluginCollectionSharingRevokeTeamGrantsRequestV1Schema } =
            await import('@happier-dev/protocol/plugins/data/collectionSharingV1');
        const rows = new Map<string, import('@happier-dev/protocol/plugins/data/collectionsV1').PluginCollectionRowV1>();
        const grants = new Set<string>();
        let kv: { key: string; value: string; version: number } | undefined;
        homes.answer(serverId, 'POST /v1/kv/bulk', { select: raw => {
            const { keys } = raw as { keys: string[] };
            return { body: { values: kv && keys.includes(kv.key) ? [kv] : [] } };
        } });
        homes.answer(serverId, 'POST /v1/kv', { select: raw => {
            const { mutations: [mutation] } = raw as { mutations: [{ key: string; value: string; version: number }] };
            kv = { ...mutation, version: mutation.version + 1 };
            return { body: { success: true, results: [{ key: kv.key, version: kv.version }] } };
        } });
        homes.answer(serverId, `POST ${PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1}`, { body: { access: 'writable', contract } });
        homes.answer(serverId, `POST ${PLUGIN_COLLECTION_GET_HTTP_PATH_V1}`, { select: raw => ({
            body: { row: rows.get((raw as { rowId: string }).rowId) ?? null, absenceEpoch: 0 },
        }) });
        homes.answer(serverId, `POST ${PLUGIN_COLLECTION_QUERY_HTTP_PATH_V1}`, { select: () => ({
            body: { rows: [...rows.values()], changeCursor: 3 },
        }) });
        homes.answer(serverId, `POST ${PLUGIN_COLLECTION_MUTATION_HTTP_PATH_V1}`, { select: raw => {
            const mutation = PluginCollectionMutationRequestV1Schema.parse(raw);
            const results = mutation.operations.map(operation => {
                if (operation.kind !== 'put') throw new Error('Expected only the query revision writes');
                expect(operation.expectedRevision).toEqual(rows.get(operation.rowId)?.revision ?? 'absent');
                const revision = operation.expectedRevision === 'absent' ? 1 : operation.expectedRevision + 1;
                return { rowId: operation.rowId, content: operation.content, projection: operation.projection, revision };
            });
            expect(results).toHaveLength(2);
            for (const row of results) rows.set(row.rowId, row);
            return { body: { status: 'updated', changeCursor: 4, results: results.map(({ rowId, revision }) => ({ rowId, revision, deleted: false })) } };
        } });
        homes.answer(serverId, `POST ${paths.get}`, { select: raw => {
            const { rowId } = raw as { rowId: string };
            return { body: { ...address, rowId, encryptedDataKey: null, row: rows.get(rowId) } };
        } });
        homes.answer(serverId, `POST ${paths.census}`, { select: raw => ({ body: {
            ...address, rowId: (raw as { rowId: string }).rowId, dataEncryptionKey: null, callerDataEncryptionKey: null,
            recipients: recipient ? [{ recipientAccountId: accountId, ...recipient.projection, contentKey: { status: 'available', accountSigningPublicKey: classical.publicKey,
                    contentPublicKey: encodeBase64(classical.contentPublicKey), contentPublicKeySignature: encodeBase64(classical.contentPublicKeySig) },
                contentPublicKeyFingerprint: recipient.verified.bindingFingerprint, encryptedDataKey: null,
                recipientContentPublicKeyFingerprint: null }] : [],
        } }) });
        homes.answer(serverId, `POST ${paths.setGrant}`, { select: raw => {
            const request = PluginCollectionSharingSetGrantRequestV1Schema.parse(raw);
            expect(request).toMatchObject({ ...identity, principal: audience, accessLevel: 'view' });
            expect(Boolean(request.promotion)).toBe(accountMode === 'e2ee');
            grants.add(request.rowId);
            return { body: { changed: true } };
        } });
        homes.answer(serverId, `POST ${paths.revokeTeamGrants}`, { select: raw => {
            const request = PluginCollectionSharingRevokeTeamGrantsRequestV1Schema.parse(raw);
            expect(request).toMatchObject(identity);
            return { body: { changed: request.rowIds.map(id => grants.delete(id)).some(Boolean) } };
        } });
        for (const byAgent of [false, true]) {
            rows.clear();
            const queryId = byAgent ? 'agent-report' : 'person-report';
            const rowId = `${queryId}:1`;
            const definition = { label: 'Report', connectionRef: { ownerAccountId: accountId, connectionId: 'shop' },
                sql: 'SELECT 1', parameters: [] };
            const value = { ...definition, rowId, ownerAccountId: accountId, queryId, revision: 1, visibility: 'private' as const };
            const encoded = encodePluginCollectionLogicalValueV1({ contract, isValidLogicalValue: (input): input is NonNullable<typeof input> => input !== null,
                value: { rowId, ...projectSavedDatabaseQueryConnection(value), body: value, events: [] }, encryptionMode: accountMode, ...crypto });
            if (encoded.status === 'failed') throw new Error(encoded.reason);
            rows.set(rowId, { rowId, revision: 7, content: encoded.content, projection: encoded.projection });
            const results: unknown[] = [];
            onComputer = sent => {
                expect(byAgent).toBe(true);
                expect(sent?.pluginId).toBe(manifest.id);
                results.push(sent?.result);
                return { ok: true, result: sent?.result ?? null };
            };
            const act = (localId: string, value: unknown) => {
                const action = { action: { pluginId: manifest.id, localId }, input: value };
                const input = byAgent ? { artifactId: 'approved-workbench-query', decision: 'approve', serverIdentityId: sealingHome, originServerId: serverId } : action;
                const actionBinding = { ...binding(`workbench-${requests += 1}`, byAgent ? 'approval.request.decide' : ACTION_INVOKE_ACTION_ID_V1), serverIdentityId: sealingHome };
                return executeOriginalAccountActionTransport({ account, accountMode, binding: actionBinding, input, authority: 'present_user',
                    invocation: { surface: 'ui', authority: 'present_user', caller: { kind: 'host' }, defaultSessionId: 'their-session' },
                    ...(byAgent ? { approvedAction: { actionId: ACTION_INVOKE_ACTION_ID_V1, input: action,
                        askedBy: { surface: 'agent', authority: 'account_automation' as const,
                            actionCaller: { kind: 'session' as const, sessionId: 'their-session', starterDepth: 0, turnDepth: 0 } } } } : {}),
                    machineCustody: { accountMode, installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), custodian: { accountId: 'custodian' } } });
            };
            const assertAction = async (id: string, value: unknown) => {
                const result = await act(id, value);
                if (!result.ok) throw new Error(`${byAgent ? 'Agent' : 'person'} ${id}: ${JSON.stringify(result)}`);
            };
            const nextId = `${queryId}:2`;
            await assertAction(save, { ...definition, sql: 'SELECT 2', previous: { rowId, ownerAccountId: accountId, revision: 1 } });
            expect(rows.get(rowId)?.revision).toBe(8);
            expect(rows.has(nextId)).toBe(true);
            await assertAction(share, { audience, query: { rowId: nextId, ownerAccountId: accountId, revision: 2 } });
            expect([...grants]).toEqual([nextId]);
            await assertAction(unshare, { rowId: nextId, ownerAccountId: accountId, revision: 2 });
            expect([...grants]).toEqual([]);
            expect(results).toHaveLength(byAgent ? 3 : 0);
        }
    }, 60_000);

    describe("their Agent's changes to a saved database there", () => {
        const pluginId = 'happier.database';
        const allow = { approvalWaivedSurfaces: { [DATABASE_STATEMENT_RUN_ACTION_ID_V1]: ['agent'] } };
        const ownAsk = { actions: { [DATABASE_STATEMENT_RUN_ACTION_ID_V1]: { approvalRequiredSurfaces: ['agent'] } } };
        const login = 'happier:shared-secret:v1:shop-login';

        beforeEach(async () => {
            const { manifest } = await import('@happier-dev/plugins-database-workbench/manifest');
            await installed.dispose();
            installed = await installPortableAccountPluginReleaseForTest({ manifest, activate: activateDatabase,
                accountLifetime: account.accountOnlyLifetime, publishProjection: true });
            homes.answer(serverId, '/v1/account/saved-secrets/resources/materials?resourceId=shop-login', { body: { resources: [{ resourceId: 'shop-login',
                encryptionMode: 'plain', recipientEnvelope: null, storedContent: { t: 'plain', v: { v: 1, name: 'Shop', kind: 'token', value: 'postgresql://shop' } },
                entry: { ref: login, source: 'shared_resource', relationship: 'owner', name: 'Shop', kind: 'token', encryptionMode: 'plain', revision: 1,
                    materialStatus: 'ready', capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } } }] } });
        });

        /** Their connection in the encrypted Account, and the questions that computer asks for each change. */
        async function agentAsksFor(statements: readonly string[], { level, rules, ownerAccountId = accountId, inThisSession, chosenByThem = true, shared, surface = 'agent' }: Readonly<{
            level: string | null; rules: object; ownerAccountId?: string; inThisSession?: SessionApprovalConsentRowV1; chosenByThem?: boolean; shared?: true; surface?: 'agent' | 'ui'; }>) {
            const { manifest } = await import('@happier-dev/plugins-database-workbench/manifest');
            const contribution = manifest.contributes.accountCollections!.find(({ id }) => id === 'database-connections')!;
            const contract = normalizePluginAccountCollectionContractV1({ pluginId,
                contribution: contribution as Parameters<typeof normalizePluginAccountCollectionContractV1>[0]['contribution'] });
            const value = { ownerAccountId, connectionId: 'shop', label: 'Shop', engine: 'postgresql', savedSecretRef: login, placement: 'machine', agentAccess: level,
                originScope: { kind: 'machine', serverId: serverIdentityId, accountId: ownerAccountId }, originMachine: { machineId, installationId } };
            homes.answer(serverId, `POST ${PLUGIN_COLLECTION_CONTRACT_HTTP_PATH_V1}`, { body: { access: 'writable', contract } });
            homes.answer(serverId, `POST ${PLUGIN_COLLECTION_GET_HTTP_PATH_V1}`, { select: () => {
                if (level === null) return { status: 503, body: { error: 'unavailable' } };
                const encoded = encodePluginCollectionLogicalValueV1({ contract, isValidLogicalValue: (row): row is typeof value => row !== null, value, encryptionMode: 'e2ee', ...sealing });
                if (encoded.status === 'failed') throw new Error(encoded.reason);
                return { body: { row: { rowId: 'shop', revision: 2, content: encoded.content, projection: encoded.projection }, absenceEpoch: 0 } };
            } });
            homes.answer(serverId, '/v2/account/settings', { body: { version: 8, content: { t: 'encrypted', c: sealAccountScopedBlobCiphertext({
                kind: 'account_settings', ...sealing, payload: { actionsSettingsV1: { v: 1, actions: {}, ...rules } } }) } } });
            if (shared) homes.answer(serverId, `POST ${PLUGIN_COLLECTION_SHARING_HTTP_PATHS_V1.get}`, { select: request => {
                expect(request).toMatchObject({ ownerAccountId, rowId: 'shop' });
                const encoded = encodePluginCollectionLogicalValueV1({ contract, isValidLogicalValue: () => true, value,
                    encryptionMode: 'plain', material: null, writePolicy: null, randomBytes: getRandomBytes });
                if (encoded.status === 'failed') throw new Error(encoded.reason);
                return { body: { pluginId, collectionId: contribution.id, ownerAccountId, rowId: 'shop', access: 'view',
                    encryptionMode: 'plain', encryptedDataKey: null,
                    row: { rowId: 'shop', revision: 2, content: encoded.content, projection: encoded.projection } } };
            } });
            const { storage } = await import('@/sync/domains/state/storage');
            const previous = storage.getState();
            onTestFinished(() => storage.setState(previous));
            const access = { role: 'manage', accessState: 'ready', resourceMode: 'e2ee', sessionStart: 'scoped', custodian: { accountId: 'custodian', displayName: 'Owner' } } as const;
            const ownerMetadataView = { path: '/shop', host: 'computer', machineId };
            const ownerMetadata = { v: 1 as const, sessionId: 'their-session', workspace: { machineId },
                scopedInstallation: { machineId, ...installationKeyFingerprintsFixture(installation.publicKey) } };
            storage.setState({ sessions: { 'their-session': createSessionFixture({ id: 'their-session', serverId, active: true, encryptionMode: 'e2ee',
                metadataLayoutVersion: 1, ownerMetadataView, [SESSION_OWNER_METADATA_PROJECTION]: { kind: 'owner', ownerMetadata, ownerMetadataView,
                    ownerMetadataEnvelope: sealSessionOwnerMetadataEnvelopeV1({ ...sealing, ownerMetadata }) } }) },
            machineListByServerId: { [serverId]: [createMachineFixture({ id: machineId, isShared: true, access })] }, machineListStatusByServerId: { [serverId]: 'idle' } });
            homes.answer(serverId, `/v1/machines/${machineId}`, { body: { machine: { ...createPlainMachineRowFixture({ id: machineId, accountId: 'custodian' }),
                installationId, installationMlDsa65PublicKey: encodeBase64(installation.publicKey, 'base64url'), access } } });
            const encryption = await createEncryptionFromAuthCredentials(account.credentials);
            async function store(index: number, header: Parameters<ArtifactEncryption['encryptHeader']>[0], body: string, served: object = { kind: null, kindHint: null }) {
                const [artifactId, dataKey] = [`01a28ad6-9e6e-7a0b-8c0e-3a5f6f1f0b0${index}`, new Uint8Array(32).fill(50 + index)];
                const cipher = new ArtifactEncryption(dataKey);
                homes.artifacts(serverId).replaceStoredRow({ id: artifactId, ownerAccountId: accountId, access: 'owner', encryptionMode: 'e2ee', publicAudience: 'none',
                    kind: null, ...served, seq: 1, createdAt: 1, updatedAt: 1, headerVersion: 1, bodyVersion: 1,
                    header: await cipher.encryptHeader(header), body: await cipher.encryptBody({ body }),
                    dataEncryptionKey: encodeBase64(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' })) });
                return artifactId;
            }
            if (inThisSession) await store(9, buildSessionApprovalConsentsHeaderV1('their-session'),
                serializeSessionApprovalConsentsBodyV1('their-session', [inThisSession]),
                chosenByThem ? { ...projectArtifactStoredKind(encodeArtifactKindV1({ kind: 'other', kindHint: SESSION_APPROVAL_CONSENTS_ARTIFACT_KIND_V1 })),
                    approvalSessionId: 'their-session' } : {});
            const questions = await Promise.all(statements.map(async (sql, index) => {
                const ask = TargetActionApprovalRequestV1Schema.parse({ v: 1, kind: 'plugin_target_action', status: 'open', createdAtMs: 1, updatedAtMs: 1,
                    createdBy: { surface: 'agent' }, requestedSurface: 'agent', qualifiedActionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1, secretInputPaths: [],
                    input: { operation: 'statement.run', mode: 'write', target: { kind: 'connection', ownerAccountId, connectionId: 'shop' }, statements: [{ sql, parameters: [] }] },
                    sourceCustody: { kind: 'development', registeredRootId: '/plugins/database' }, policyFingerprint: 'a'.repeat(64), subjectFingerprint: 'b'.repeat(64),
                    replayPlacement: { serverId: serverIdentityId, machineId }, askedForSavedData: true,
                    executionOriginV1: { v: 1, authority: 'account_automation', surface, serverId: serverIdentityId, serverIdentityId, accountId, machineId,
                        caller: { kind: 'session', sessionId: 'their-session', starterDepth: 0, turnDepth: 0 },
                        target: { kind: 'machine', machineId }, actionId: 'action.invoke', requestId: `agent-call-${index}` }, summary: 'Run SQL' });
                const artifactId = await store(index, buildTargetActionApprovalArtifactHeaderV1(ask), JSON.stringify(ask));
                return { artifactId, ask };
            }));
            const sent: unknown[] = [];
            onComputer = data => { sent.push(data); return { ok: true, result: { status: 'executed' } }; };
            return { questions, sent, storage };
        }

        async function decideDatabaseAsks(...args: Parameters<typeof agentAsksFor>) {
            const { questions, sent } = await agentAsksFor(...args);
            const { createLazyDefaultActionExecutor } = await import('@/sync/ops/actions/lazyDefaultActionExecutor');
            const results = [];
            for (const { artifactId } of questions) results.push(await createLazyDefaultActionExecutor().execute('approval.request.decide',
                { artifactId, decision: 'approve', bySettings: true }, { surface: 'ui', serverId, expectedAccountId: accountId }));
            return { results, sent };
        }
        const writes = ['update orders set paid = true', 'delete from drafts'];

        it.each([
            { level: 'none', refusal: 'database_agent_access_none', owner: accountId },
            { level: 'read', refusal: 'database_agent_access_read_only', owner: accountId },
            { level: 'readWriteAsk', refusal: null, owner: accountId },
            { level: 'read', refusal: 'database_not_an_editor', owner: 'other-owner' },
        ])('honors $level before asking on the guest Agent’s write (owner $owner)', async ({ level, refusal, owner }) => {
            await agentAsksFor([], { level, rules: allow, ...(owner !== accountId ? { ownerAccountId: owner, shared: true } : {}) });
            const ask = { kind: 'approval_request_created', artifactId: 'database-ask', actionId: ACTION_INVOKE_ACTION_ID_V1 };
            const onMachine = vi.fn((_sent: RequestPluginDataV1 | undefined): ActionExecuteResult => ({ ok: true, result: ask }));
            onComputer = onMachine;

            const result = await invoke(DATABASE_STATEMENT_RUN_ACTION_ID_V1, {
                operation: 'statement.run', mode: 'write', target: { kind: 'connection', ownerAccountId: owner, connectionId: 'shop' },
                statements: [{ sql: writes[0], parameters: [] }],
            }, 'custodian', { surface: 'agent', authority: 'account_automation',
                caller: { kind: 'session', sessionId: 'their-session', starterDepth: 0, turnDepth: 0 } });

            if (refusal) {
                expect(result).toMatchObject({ ok: false, errorCode: refusal });
                expect(onMachine).not.toHaveBeenCalled();
            } else {
                expect(result).toMatchObject({ ok: true, result: ask });
                expect(onMachine.mock.calls).toEqual([[undefined]]);
            }
        }, 60_000);

        it('answers each one by itself with "No approval" and their own Allow', async () => {
            const { results, sent } = await decideDatabaseAsks(writes, { level: 'readWriteNoApproval', rules: allow });
            expect(results, JSON.stringify(results)).toEqual([expect.objectContaining({ ok: true }), expect.objectContaining({ ok: true })]);
            expect(sent).toEqual(writes.map(() => ({ pluginId, kv: [], secrets: [{ ref: login, value: 'postgresql://shop' }],
                rows: [{ collectionId: 'database-connections', rowId: 'shop', entry: { revision: 2, value: expect.objectContaining({ agentAccess: 'readWriteNoApproval' }) } }] })));
        }, 60_000);

        const ownOff = { actions: { [DATABASE_STATEMENT_RUN_ACTION_ID_V1]: { disabledSurfaces: ['agent'] } } };

        it.each([
            { surface: 'agent', mode: 'Off', rules: ownOff, errorCode: 'action_disabled' },
            { surface: 'ui', mode: 'Off', rules: ownOff, errorCode: 'action_disabled' },
            { surface: 'agent', mode: 'Ask', rules: ownAsk, errorCode: 'present_user_required' },
            { surface: 'ui', mode: 'Ask', rules: ownAsk, errorCode: 'present_user_required' },
            { surface: 'ui', mode: 'no rule', rules: {}, errorCode: null },
        ] as const)('uses the Session choice for a saved-data Ask from $surface ($mode)', async ({ surface, rules, errorCode }) => {
            const { results: [result], sent } = await decideDatabaseAsks([writes[0]], { level: 'readWriteNoApproval', rules, surface });
            if (errorCode) {
                expect(result).toMatchObject({ ok: false, errorCode });
                expect(sent).toEqual([]);
            } else {
                expect(result).toMatchObject({ ok: true });
                expect(sent).toMatchObject([{ pluginId, rows: [expect.objectContaining({ rowId: 'shop' })],
                    secrets: [expect.objectContaining({ ref: login })] }]);
            }
        }, 60_000);

        it('answers the person’s own App press with the Agent set to Ask', async () => {
            const { questions: [question], sent } = await agentAsksFor([writes[0]], { level: 'readWriteNoApproval', rules: ownAsk });
            expect(await invoke(DATABASE_STATEMENT_RUN_ACTION_ID_V1, question.ask.input)).toMatchObject({ ok: true });
            expect(sent).toMatchObject([{ pluginId, rows: [expect.objectContaining({ rowId: 'shop' })],
                secrets: [expect.objectContaining({ ref: login })] }]);
        }, 60_000);

        it('keeps the question before an Agent changes who may write or forgets the database', async () => {
            await agentAsksFor([], { level: 'readWriteNoApproval', rules: {} });
            const { readChoiceForCaller } = await import('./requestPluginData');
            const target = { kind: 'connection', ownerAccountId: accountId, connectionId: 'shop' };
            const choose = (qualifiedId: string, input: Record<string, string>) => readChoiceForCaller({ accountLifetime: account.accountOnlyLifetime },
                { kind: 'actions', contribution: parseQualifiedPluginActionId(qualifiedId)!, input: { target, ...input } },
                { surface: 'agent', authority: 'account_automation', actionCaller: { kind: 'session', sessionId: 'their-session', starterDepth: 0, turnDepth: 0 }, serverId });
            expect(await choose('happier.database/actions/access/set', { agentAccess: 'read' })).toBe('ask');
            expect(await choose('happier.database/actions/targets/forget', {})).toBe('ask');
        }, 60_000);

        function observeDatabaseAsk({ artifactId, ask }: Awaited<ReturnType<typeof agentAsksFor>>['questions'][number],
            storage: Awaited<ReturnType<typeof agentAsksFor>>['storage']) {
            onTestFinished(observeSavedDataAsks(account));
            storage.getState().applyArtifacts([{ id: artifactId, ownerAccountId: accountId, isDecrypted: true, title: 'Run SQL',
                seq: 1, createdAt: 1, updatedAt: 1, headerVersion: 1, header: buildTargetActionApprovalArtifactHeaderV1(ask) }]);
        }

        it.each([
            { scenario: 'none', level: 'none', refusal: 'database_agent_access_none', retry: null },
            { scenario: 'read', level: 'read', refusal: 'database_agent_access_read_only', retry: null },
            { scenario: 'Send Again after failed delivery', level: 'none', refusal: 'database_agent_access_none', retry: 'person' },
            { scenario: 'the same settings answer after failed delivery', level: 'none', refusal: 'database_agent_access_none', retry: 'settings' },
        ] as const)('settles an observed database question with the refusal for $scenario', async ({ level, refusal, retry }) => {
            const { questions: [question], sent, storage } = await agentAsksFor([writes[0]], { level, rules: allow });
            const { artifactId } = question;
            const sessionId = 'their-session';
            const { createPlainSessionCurrentProjectionRecordFixture } = await import('@/dev/testkit/fixtures/sessionFixtures');
            const { createSessionReadBatchFetchBoundary } = await import('@/dev/testkit/harness/sessionReadBatchHttpBoundary');
            const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
            const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
            const { PENDING_INPUT_PROTOCOL_VERSION_V4 } = await import('@happier-dev/protocol/clientCompatibility/primitives');
            const defaults = createRootLayoutFeaturesResponse();
            const features = createRootLayoutFeaturesResponse({ capabilities: { ...defaults.capabilities,
                session: { ...defaults.capabilities.session, pendingInput: { protocolVersion: PENDING_INPUT_PROTOCOL_VERSION_V4 } } } });
            homes.answer(serverId, '/v1/features', { body: features });
            homes.answer(serverId, '/v1/features/authenticated', { body: features });
            primeServerFeaturesSnapshot({ serverId, snapshot: { status: 'ready', features } });

            const encryption = await createEncryptionFromAuthCredentials(account.credentials);
            const sessionKey = new Uint8Array(32).fill(53);
            const codec = await encryption.openEncryption(sessionKey);
            const encryptedSessionKey = await encryption.encryptEncryptionKey(sessionKey, { suite: 'legacy', purpose: 'session' });
            const row = createPlainSessionCurrentProjectionRecordFixture({ id: sessionId, active: true,
                metadata: { path: '/shop', host: 'computer', machineId } });
            if (row.ownerMetadata?.t !== 'plain') throw new Error('Expected Session owner metadata');
            const [metadata] = await codec.encrypt([JSON.parse(row.metadata)]);
            const session = { ...row, encryptionMode: 'e2ee', metadata: encodeBase64(metadata!),
                dataEncryptionKey: encodeBase64(encryptedSessionKey, 'base64'),
                ownerMetadata: sealSessionOwnerMetadataEnvelopeV1({ ...sealing, ownerMetadata: row.ownerMetadata.v }) };
            homes.answer(serverId, `/v2/sessions/${sessionId}`, { body: { session } });
            const readBatch = createSessionReadBatchFetchBoundary(async url => new URL(String(url)).pathname === `/v2/sessions/${sessionId}`
                ? Response.json({ session }) : undefined);
            homes.answer(serverId, 'POST /v2/sessions/read-batch', { select: async (_body, request) => {
                const response = await readBatch(request.url, request.init);
                if (!response) throw new Error('Expected a Session read');
                return { status: response.status, body: await response.json() };
            } });
            homes.answer(serverId, '/v1/actions/action.spec.get/execution-authorization', {
                status: 503, body: { error: 'target_unavailable' },
            });
            const told: unknown[] = [];
            const attempted: string[] = [];
            let pendingAvailable = retry === null;
            const pendingPath = `/v2/sessions/${sessionId}/pending`;
            homes.answer(serverId, `POST ${pendingPath}`, { select: async body => {
                const pending = body as { localId: string; ciphertext?: string; content?: { t: string; c?: string } };
                expect(pending.localId).toBe(`approval-result:${artifactId}`);
                attempted.push(pending.localId);
                if (!pendingAvailable) return { status: 503, body: { error: 'unavailable' } };
                const ciphertext = pending.ciphertext ?? pending.content?.c;
                if (!ciphertext) throw new Error('Expected encrypted Session input');
                const [opened] = await codec.decrypt([decodeBase64(ciphertext, 'base64')]);
                told.push(JSON.parse((opened as { content: { text: string } }).content.text));
                return { body: { requestedAction: { v: 1, kind: 'enqueue' }, pending: { localId: pending.localId } } };
            } });
            observeDatabaseAsk(question, storage);

            const execution = { ok: false, effectAttempted: false, errorCode: refusal, error: databaseAccessRefusalMessageV1(refusal) };
            const readQuestion = async () => {
                const artifact = await account.fetchArtifact(artifactId, { fresh: true, prepareRecipientKeys: false });
                return JSON.parse(artifact!.body as string);
            };
            const { createLazyDefaultActionExecutor } = await import('@/sync/ops/actions/lazyDefaultActionExecutor');
            const replay = createLazyDefaultActionExecutor();
            const answer = (bySettings: boolean) => replay.execute('approval.request.decide',
                { artifactId, decision: 'approve', ...(bySettings ? { bySettings } : {}) },
                { surface: 'ui', serverId, expectedAccountId: accountId });
            if (retry) {
                await vi.waitFor(async () => {
                    expect(await readQuestion()).toMatchObject({ status: 'failed', execution,
                        delivery: { status: expect.stringMatching(/^(outcomeUnknown|rejected)$/) } });
                }, { timeout: 10_000 });
                expect(attempted).toHaveLength(1);
                expect(told).toEqual([]);
                pendingAvailable = true;
                const answerResult = await answer(retry === 'settings');
                expect(answerResult).toMatchObject(retry === 'settings' ? execution : {
                    ok: true, result: { status: 'failed', execution, delivery: { status: 'accepted' } },
                });
                expect(told, 'The Agent receives the saved refusal after the repeated answer').toHaveLength(1);
            }

            await vi.waitFor(async () => {
                expect(await readQuestion(), `Pending requests: ${attempted.length}, decrypted replies: ${told.length}`)
                    .toMatchObject({ status: 'failed', execution, delivery: { status: 'accepted' } });
            }, { timeout: 10_000 });
            const settledVersion = homes.artifacts(serverId).read(artifactId)?.seq;
            expect(await readQuestion()).not.toHaveProperty('decision');
            expect(told).toEqual([expect.objectContaining({ artifactId, status: 'failed', execution: expect.objectContaining(execution) })]);

            expect(await answer(true)).toMatchObject(execution);
            expect(homes.artifacts(serverId).read(artifactId)?.seq).toBe(settledVersion);
            expect(attempted).toHaveLength(retry ? 2 : 1);
            expect(told).toHaveLength(1);
            expect(sent).toEqual([]);
        }, 60_000);

        it.each([
            { rule: 'Ask', level: 'readWriteAsk' },
            { rule: 'unreadable', level: null },
        ])('leaves an observed database question open when the rule is $rule', async ({ level }) => {
            const { questions: [question], sent, storage } = await agentAsksFor([writes[0]], { level, rules: allow });
            observeDatabaseAsk(question, storage);
            await vi.waitFor(() => expect(homes.requestsFor(PLUGIN_COLLECTION_GET_HTTP_PATH_V1)).toHaveLength(1), { timeout: 10_000 });
            const { createLazyDefaultActionExecutor } = await import('@/sync/ops/actions/lazyDefaultActionExecutor');
            expect(await createLazyDefaultActionExecutor().execute('approval.request.decide',
                { artifactId: question.artifactId, decision: 'approve', bySettings: true },
                { surface: 'ui', serverId, expectedAccountId: accountId })).toMatchObject({ ok: false, errorCode: 'present_user_required' });
            expect(homes.artifacts(serverId).read(question.artifactId)?.seq).toBe(1);
            expect(sent).toEqual([]);
        }, 60_000);

        it.each([
            { rule: 'a database that asks first', level: 'readWriteAsk', rules: allow },
            { rule: 'their own Ask', level: 'readWriteNoApproval', rules: ownAsk },
            { rule: 'Ask first in this Session', level: 'readWriteNoApproval', rules: allow,
                inThisSession: { actionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1, audience: 'agent', mode: 'ask_first' } as const },
            { rule: "somebody else's database", level: 'readWriteNoApproval', rules: allow, ownerAccountId: 'olivia' },
            { rule: 'Ask, beside an Allow for this Session that another computer wrote', level: 'readWriteNoApproval', rules: ownAsk,
                inThisSession: { actionId: DATABASE_STATEMENT_RUN_ACTION_ID_V1, audience: 'agent', mode: 'allowed' } as const, chosenByThem: false },
        ])('leaves both questions to the person for $rule', async ({ rule: _rule, ...saved }) => {
            const { results, sent } = await decideDatabaseAsks(writes, saved);
            expect(results).toEqual(writes.map(() => expect.objectContaining({ ok: false, errorCode: 'present_user_required' })));
            expect(sent).toEqual([]);
        }, 60_000);
    });

    it('reads nothing for an Action that names no saved data', async () => {
        const seen: unknown[] = [];
        onComputer = sent => { seen.push(sent); return { ok: true, result: { ok: true } }; };
        await invoke('happier.telemetry/actions/capture/clear', { source: { kind: 'worktree', ...project, workspaceId: 'checkout' } });
        expect(seen).toEqual([undefined]);
        expect(homes.requestsFor(storagePath)).toHaveLength(0);
    });
});
