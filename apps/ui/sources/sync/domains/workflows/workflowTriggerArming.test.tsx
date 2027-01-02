import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { installationKeyPairFixture, installationXWingSeedFixture } from '../../../../../../packages/protocol/src/machines/identity/installationRecipientV1.testkit';
import * as React from 'react';
import type { MachineSetupV1 } from '@happier-dev/protocol/machines/managed/machineSetupV1';
import type { QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { act } from 'react-test-renderer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createAccountRecoveryRotationPossessionSigningInputV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { ArmedWorkflowRunMaterialV1Schema } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { writeAgentConnectedAccountPurposeDefault } from '@happier-dev/protocol/account/settings/connected-services';
import { SHARED_SAVED_SECRET_ACTION_PATHS_V1 } from '@happier-dev/protocol/account/settings/savedSecretResourceActionsV1';
import { AccountProfileSchema } from '@happier-dev/protocol/account/profile';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { sealSavedSecretResourceStoredContentV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { createAccountProviderActionExecuteV1 } from '@happier-dev/protocol/providers/connections/accountProviderActionV1';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1, PROVIDER_CONNECTIONS_ROWS_ROUTE_V1, sealProviderConnectionsContentV1, type ProviderConnectionsCatalogV1 } from '@happier-dev/protocol/providers/connections/connectionRowsV1';
import { parseProviderActionRequestV1 } from '@happier-dev/protocol/providers/providerActionsV1';
import { SessionModelSelectionV2Schema } from '@happier-dev/protocol/providers/selection/v2';
import { AutomationArmingGrantV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { admitAccountWritePolicy, openAccountScopedBlobCiphertext, sealAccountScopedBlobCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { attestTeamControllerArmingKeyV1, type TeamControllerArmingScopeV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { signMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpc/errorIdentity';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { deriveAccountContentRootV2, deriveAccountSigningSeedV2 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient, deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { sealLegacySessionDataKeyEnvelopeFixtureV1 as encryptDataKeyForRecipientV0 } from '@happier-dev/protocol/testing/legacySessionDataKeyEnvelopeFixture';
import { computeContentPublicKeyFingerprint } from '@happier-dev/protocol/machines/identity/contentPublicKeyFingerprint';
import { machinePresetActionEndpointPathV1 } from '@happier-dev/protocol/machines/managed/machinePresetActionsV1';
import { sealManagedMachinePresetContentV1, type ManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { ManagedMachinePresetV1Schema } from '@happier-dev/protocol/machines/managed/managedMachinePresetV1';
import {
    createPrivateProvisionBrokerArmWithdrawalReceiptSigningInputV1, digestPrivateProvisionBrokerSetupV1, openPrivateProvisionBrokerArmV1, PRIVATE_PROVISION_BROKER_ARM_RELAY_HTTP_PATH_V1, PRIVATE_PROVISION_BROKER_ARM_WITHDRAWAL_RELAY_HTTP_PATH_V1,
    PRIVATE_PROVISION_BROKER_KEY_RELAY_HTTP_PATH_V1, PrivateProvisionBrokerArmWithdrawalV1Schema, verifyPrivateProvisionBrokerArmV1,
} from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { resolveVerifiedResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { MachineReadBatchResponseV1Schema } from '@happier-dev/protocol/machines/machineReadBatchV1';
import { PROJECT_ACCOUNT_ROWS_ROUTE_V1, ProjectAccountRowListResponseV1Schema } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';

import { createEncryptionFromAuthCredentials } from '@/auth/encryption/createEncryptionFromAuthCredentials';
import { flushHookEffects, renderHook, renderScreen, waitForTestEvent } from '@/dev/testkit';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAccountEncryptionCurrentnessFixtureForCredentials } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { createMachineFixture, createPlainMachineRowFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { createPlainManagedMachinePresetFixture } from '@/dev/testkit/fixtures/machineProvisionerFixtures';
import { createWorkflowDefinitionFixture } from '@/dev/testkit/fixtures/workflowRunFixtures';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createAccountTokenForTests, createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { configureConnectedServerSocketBoundary, installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { createArtifactStoreBoundary } from '@/dev/testkit/harness/artifactStoreBoundary';
import { createConnectedPurposeCatalogHttpBoundary } from '@/dev/testkit/harness/connectedAccountCatalogBoundary';
import { createWorkflowAutomationHttpBoundary } from '@/dev/testkit/harness/workflowAutomationHttpBoundary';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { getRandomBytes } from '@/platform/cryptoRandom';
import { randomUUID } from '@/platform/randomUUID';
import type { TranslationKeyNoParams } from '@/text/i18n';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

const harness = createHomeGovernanceHarness();
const { prompt } = vi.hoisted(() => ({ prompt: vi.fn<() => Promise<string | null>>() }));
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ spies: { prompt } }).module);
// The controller's installation answers over the Account socket; that transport is the boundary.
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));
installHomeGovernanceBoundaries(harness);
// The Sentence view asks Sync for the Machines it names.
beforeAll(() => loadSyncSingletonForTests());

const { storage } = await import('@/sync/domains/state/storageStore');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { getAppliedActiveServerSnapshot, isAppliedActiveServerRuntimeAvailable, publishAppliedActiveServerSnapshot } =
    await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { retireActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
const { addWorkflowTrigger, listWorkflowTriggerSets, saveUnheldTriggerSet, updateWorkflowTrigger, writeAccountTriggerEnabled } = await import('@/sync/domains/workflows/workflowTriggerActions');
const { createWorkflowDefinition, getWorkflowDefinition, updateWorkflowDefinition } = await import('@/sync/domains/workflows/workflowDefinitionActions');
const { useSavedSecretCatalog } = await import('@/components/secrets/useSavedSecretCatalog');
const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { createUiConnectedAccountContent } = await import('@/sync/ops/connectedAccounts/connectedAccountContent');
const { readAccountProviderDeclarations } = await import('@/providers/catalog/accountProviderDeclarations');
const { renewTriggersAfterKeyChange, renewTriggersAfterWorkflowSave } = await import('@/sync/domains/workflows/renewTriggersAfterKeyChange');
const { TriggerPresetCustodyRow } = await import('@/components/workflows/triggers/TriggerArmCustodyRow');
const { HostedWorkflowCustodySection } = await import('@/components/automations/settings/HostedWorkflowCustodySection');
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { Modal } = await import('@/modal');
const { HAPPIER_CLOUD_ORIGIN } = await import('@happier-dev/cli-common/happierCloud');
const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
const { saveAccountSettings } = await import('@/sync/domains/state/accountSettingsPersistence');
const { resolveServerProfileScopeIdForIdentifier } = await import('@/sync/domains/server/serverProfiles');
const { settingsParse } = await import('@/sync/domains/settings/settings');
const { AccountTriggersSection, NewAccountTriggerPopover } = await import('@/components/workflows/triggers/AccountTriggersSection');
const { WorkflowTriggerSection } = await import('@/components/workflows/triggers/WorkflowTriggerSection');
const { EMPTY_WORKFLOW_TRIGGER_DRAFT } = await import('@/components/workflows/triggers/workflowTriggerDraft');
const { WorkflowSentenceView } = await import('@/components/workflows/sentence/WorkflowSentenceView');
const { useControlledWorkflowEditorDraftStore } = await import('@/components/workflows/editor/workflowEditorDraftStore');
const { t } = await import('@/text');
const { WorkflowActionError } = await import('@/sync/domains/workflows/workflowActionError');
const { resolveWorkflowProblemPresentation } = await import('@/components/workflows/presentation/workflowProblemPresentation');

const accountId = 'arm-owner';
const homeId = 'srv_01jbr9mpvxt8a3h4nq6y7k5w2z';
const presetId = 'hosted-preset';
const sourceKey = new Uint8Array(32).fill(21);
const schedule = { kind: 'schedule', enabled: true,
    schedule: { kind: 'cron', scheduleExpr: '0 9 * * *', everyMs: null, timezone: null } } as const;

let disposeLoader: (() => void) | undefined;
let previous = storage.getState();
let applied = getAppliedActiveServerSnapshot();
let available = isAppliedActiveServerRuntimeAvailable();
beforeEach(() => {
    prompt.mockReset().mockResolvedValue(null);
    previous = storage.getState(); applied = getAppliedActiveServerSnapshot(); available = isAppliedActiveServerRuntimeAvailable();
});
afterEach(async () => {
    vi.restoreAllMocks();
    disposeLoader?.();
    disposeLoader = undefined;
    await standardCleanup();
    retireActiveServerAccountScopeLifetime();
    await harness.reset();
    // Every case signs in to the same Home: one that signed the person out must not hold up the next.
    await resetServerReachabilitySupervisors();
    storage.setState(previous);
    publishAppliedActiveServerSnapshot(applied, available);
});

/** One person's E2EE Home with a verified Account recipient, their own controller-less preset and Automation persistence. */
async function createArmingHome(presetMode: 'e2ee' | 'plain' | 'archived-e2ee' = 'e2ee',
    controller?: Readonly<{ machineId: string; installationId: string }>, accountEncryptionMode: 'e2ee' | 'plain' = 'e2ee',
    serverUrl = 'https://hosted-trigger-arm.example', hostedEscrowEnabled = true, cloudKeyResourceId?: string,
    setupAdditions?: Pick<MachineSetupV1, 'items' | 'secretRefs'>, cloudAccount?: QualifiedConnectedAccountRef) {
    disposeLoader = await installRealActionExecutorModuleLoader();
    const recoverySecret = new Uint8Array(32).fill(17);
    const credentials = {
        token: createAccountTokenForTests(accountId, { currentAccount: true }),
        secret: encodeBase64(recoverySecret, 'base64url'),
    };
    const serverId = await harness.addHome({
        name: 'Hosted trigger Home', serverUrl, hostedEscrowEnabled,
        accountId, serverIdentityId: homeId, currentAccount: true, accountEncryptionMode,
        // A plain Account holds no key material on this device.
        credentials: accountEncryptionMode === 'plain' ? { token: credentials.token } : credentials,
    });
    publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
    storage.setState({ profileScope: { serverId, accountId }, workflowTriggerSetsById: {}, workflowTriggerSetIdsByQuery: {} });
    const currentness = createAccountEncryptionCurrentnessFixtureForCredentials(credentials);
    const encryption = await createEncryptionFromAuthCredentials(credentials);
    const signingSeed = deriveAccountSigningSeedV2(recoverySecret);
    const binding = {
        v: 2 as const, homeId, accountId,
        ed25519Pk: encodeBase64(deriveEd25519KeyPair(recoverySecret).publicKey, 'base64url'),
        mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url'),
        xWingDraft11Pk: encodeBase64(await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(recoverySecret)), 'base64url'),
        previousBindingDigest: encodeBase64(new Uint8Array(32).fill(3), 'base64url'),
        historyDigest: encodeBase64(new Uint8Array(32).fill(4), 'base64url'),
        expectedPasswordRevision: null, passwordEnvelopeDigest: null,
    };
    const signedXWingRecipient = { binding, possessionSignature: encodeBase64(await signAccountMlDsa65(
        createAccountRecoveryRotationPossessionSigningInputV1(binding), signingSeed, getRandomBytes,
    ), 'base64url') };
    // Saving a kept schedule reads the person's Projects; this encrypted Account has none.
    if (accountEncryptionMode === 'e2ee') harness.answer(serverId, `POST ${PROJECT_ACCOUNT_ROWS_ROUTE_V1}/list`, {
        body: ProjectAccountRowListResponseV1Schema.parse({ status: 'listed', coverage: 'complete', rows: [] }),
    });
    if (accountEncryptionMode === 'e2ee') harness.answer(serverId, '/v1/account/encryption/currentness', {
        body: { ...currentness, signedXWingRecipient, recipientEd25519Pk: binding.ed25519Pk },
    });
    const verified = await resolveVerifiedResourceRecipientV1({
        homeId, accountId, recipientEd25519Pk: binding.ed25519Pk, signedXWingRecipient,
    });
    if (!verified || !currentness.contentKeyFingerprint) throw new Error('Expected the Account recipient fixture');

    const content: ManagedMachinePresetContentV1 = { v: 1, name: 'Scoped preset', setup: { scripts: [{ body: 'echo ready', affects: 'none' as const }],
        ...setupAdditions },
        ...(cloudKeyResourceId ? {
            launch: { provider: cloudAccount ? { pluginId: cloudAccount.service.pluginId, localId: 'vercel' } : { pluginId: 'happier.machine.e2b', localId: 'e2b' },
                schemaVersion: 1, name: 'Cloud computer', choices: {}, ...(cloudAccount ? { credentials: [{
                    purpose: { consumer: { pluginId: cloudAccount.service.pluginId, localId: 'vercel' }, purpose: 'cloud' }, account: cloudAccount }] } : {}) },
            hostedProviderSecretRef: { resourceId: cloudKeyResourceId, resourceRevision: 3 },
        } : { funding: { kind: 'home', size: 'small' } }) };
    const sealed = await sealManagedMachinePresetContentV1({
        homeId, presetId, mode: 'e2ee', content, copyDataKey: sourceKey, randomBytes: getRandomBytes,
        actor: { accountId, readXWingPublicKey: async () => deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(recoverySecret)) },
        recipientCensus: [{
            account: { kind: 'account', accountId, firstName: 'Owner', lastName: null, name: null, username: accountId, avatarUrl: null },
            readiness: { status: 'available', contentPublicKey: encodeBase64(encryption.contentDataKey),
                contentPublicKeyFingerprint: computeContentPublicKeyFingerprint(encryption.contentDataKey) },
            envelopeStatus: 'prepared', recipientEd25519Pk: binding.ed25519Pk, signedXWingRecipient,
        }],
    });
    // Home always returns the setup counter (it creates it at 0), and the arm pins it.
    const plainPreset = { ...createPlainManagedMachinePresetFixture({ id: presetId, homeId, revision: 4, name: 'Scoped preset',
        owner: { kind: 'account', accountId }, setup: content.setup, ...(controller ? { controller } : {}) }), setupRevision: 0 };
    const preset = presetMode === 'plain' ? plainPreset
        : ManagedMachinePresetV1Schema.parse({ ...plainPreset, ...sealed, contentEncryptionMode: 'e2ee',
            ...(presetMode === 'archived-e2ee' ? { archivedAt: 2 } : {}) });
    harness.answer(serverId, machinePresetActionEndpointPathV1('machines.presets.get'), { body: { kind: 'found', preset } });
    const ownerWriteRecipient = { kind: 'other' as const, publicKey: encodeBase64(verified.publicKey),
        bindingFingerprint: verified.bindingFingerprint };
    harness.answer(serverId, 'POST /v3/automations/runs/workflow-storage', { select: input => {
        const operation = input as Readonly<{ operation?: unknown; runId?: unknown; visibleTeamId?: unknown }>;
        if (operation.operation !== 'run-key.census') return { status: 404, body: { error: 'route_not_found' } };
        // The Home refuses a Team that is named without the Workflow it sees.
        if (operation.visibleTeamId != null) return { status: 422, body: { error: 'visible_team_not_granted' } };
        return { body: WorkflowRunRecipientCensusResponseV1Schema.parse({ runId: operation.runId, ownerAccountId: accountId,
            access: 'owner', encryptionMode: 'e2ee', dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [],
            visibleTeamId: null, ownerWriteRecipient,
            ownerAccountCurrentness: { mode: 'e2ee', version: currentness.version, contentKeyFingerprint: currentness.contentKeyFingerprint } }) };
    } });

    // The person let this Home hold encrypted Workflows; a case that did not says so.
    answerHostedEscrow(serverId, { body: { enabled: true } });
    const settings = storeAccountSettings(serverId, accountEncryptionMode, recoverySecret, { hostedWorkflowCustodyAllowed: true });

    // Which account each Agent uses when a step names none. This person chose none yet; a case that did says so.
    const defaults = createConnectedPurposeCatalogHttpBoundary({ mode: accountEncryptionMode,
        material: accountEncryptionMode === 'plain' ? null : { type: 'legacy', secret: recoverySecret } });
    harness.answer(serverId, defaults.path, { select: async (_input, request) => {
        const response = await defaults.handle(request.url, request.init);
        return { status: response?.status ?? 404, body: await response?.json() };
    } });

    // This person's own Full Machine keeps requester custody local.
    harness.answer(serverId, 'POST /v1/machines/read-batch', { select: raw => ({ body: MachineReadBatchResponseV1Schema.parse({
        results: (raw as { machineIds: string[] }).machineIds.map(machineId => ({ machineId, status: 'found',
            machine: createPlainMachineRowFixture({ id: machineId, accountId,
                machine: createMachineFixture({ id: machineId, accessClass: 'full', activeAt: Date.now() }) }) })) }) }) });

    // Automation persistence goes through the canonical Automation HTTP boundary; the save's raw bodies are kept.
    const automations = createWorkflowAutomationHttpBoundary();
    const rows = automations.rows;
    const writes: Array<Readonly<{ method: 'POST' | 'PUT'; input: Record<string, unknown> }>> = [];
    const persist = (method: 'POST' | 'PUT') => async (raw: unknown, request: Readonly<{ url: string; init: RequestInit | undefined }>) => {
        writes.push({ method, input: raw as Record<string, unknown> });
        const response = await automations.handle(new URL(request.url), request.init);
        if (!response) throw new Error(`Automation boundary has no answer for ${method} ${request.url}`);
        const body: unknown = await response.json();
        if (method === 'POST' && response.ok) {
            const id = (body as { id: string }).id;
            harness.answer(serverId, `GET /v3/automations/${id}`, { select: () => ({ body: rows.get(id) }) });
            harness.answer(serverId, `PUT /v3/automations/${id}`, { select: persist('PUT') });
        }
        return { status: response.status, body };
    };
    harness.answer(serverId, 'POST /v3/automations', { select: persist('POST') });
    harness.answer(serverId, 'POST /v3/automations/query', { select: async (_raw, request) => {
        const response = await automations.handle(new URL(request.url), request.init);
        return { status: response?.status ?? 404, body: await response?.json() };
    } });
    return { serverId, settings, defaults, automations, persistCreate: persist('POST'), persistUpdate: persist('PUT'), ownerWriteRecipient, content, preset, writes, rows, encryption, credentials, recoverySecret, binding, signedXWingRecipient,
        accountSigningPublicKey: binding.mlDsa65Pk };
}

const accountSettingsPath = '/v2/account/settings';
/** The Account's settings as its Home stores them. On an encrypted Account only its key holders can change what they say. */
function storeAccountSettings(serverId: string, mode: 'e2ee' | 'plain', secret: Uint8Array, initial: Record<string, unknown>) {
    const sealing = { kind: 'account_settings', material: { type: 'legacy', secret } } as const;
    const seal = (raw: Record<string, unknown>) => mode === 'plain' ? { t: 'plain' as const, v: raw }
        : { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({ ...sealing, payload: raw, randomBytes: getRandomBytes,
            writePolicy: admitAccountWritePolicy({ mode, accountScopedWriteV2At: null }) }) };
    const stored: { version: number; content: { t: 'plain'; v: Record<string, unknown> } | { t: 'encrypted'; c: string } } = { version: 1, content: seal(initial) };
    const answerWrites = () => harness.answer(serverId, `POST ${accountSettingsPath}`, { select: input => {
        const write = input as Readonly<{ content: typeof stored.content; expectedVersion: number }>;
        if (write.expectedVersion !== stored.version) {
            return { body: { success: false, error: 'version-mismatch', currentVersion: stored.version, currentContent: stored.content } };
        }
        stored.version += 1; stored.content = write.content;
        return { body: { success: true, version: stored.version } };
    } });
    harness.answer(serverId, `GET ${accountSettingsPath}`, { select: () => ({ body: stored }) });
    answerWrites();
    return {
        /** Another of the person's devices saves their settings. */
        writeElsewhere: (raw: Record<string, unknown>) => { stored.version += 1; stored.content = seal(raw); },
        /** The Home answers with content of its own. */
        replace: (content: typeof stored.content) => { stored.version += 1; stored.content = content; },
        refuseWrites: () => harness.answer(serverId, `POST ${accountSettingsPath}`, { status: 503, body: { error: 'unavailable' } }),
        answerWrites,
        readAllow: (): unknown => {
            const { content } = stored;
            const raw = content.t === 'plain' ? content.v : openAccountScopedBlobCiphertext({ ...sealing, ciphertext: content.c })?.value;
            return (raw as Record<string, unknown> | undefined)?.hostedWorkflowCustodyAllowed;
        },
    };
}

const hostedEscrowPath = '/v3/automations/settings/hosted-escrow';
/** Home's stored choice, changed only by its own PUT and DELETE. */
function storeHostedEscrow(serverId: string, enabled: boolean) {
    const stored = { enabled, writes: [] as string[] };
    answerHostedEscrow(serverId, { select: () => ({ body: { enabled: stored.enabled } }) });
    harness.answer(serverId, `PUT ${hostedEscrowPath}`, { select: input => {
        stored.enabled = (input as { enabled: boolean }).enabled; stored.writes.push('PUT');
        return { body: { enabled: stored.enabled } };
    } });
    harness.answer(serverId, `DELETE ${hostedEscrowPath}`, { select: () => {
        stored.enabled = false; stored.writes.push('DELETE');
        return { status: 204, body: null };
    } });
    return stored;
}
/** The person's Workflow library on this Home, with every version sealed by the App itself. */
function serveSavedWorkflows(serverId: string) {
    const store = createArtifactStoreBoundary({ ownerAccountId: () => accountId, encryptionMode: 'e2ee' });
    const answer = async (_input: unknown, request: Readonly<{ url: string; init: RequestInit | undefined }>) => {
        const { pathname, search } = new URL(request.url);
        const response = await store.handle(`${pathname}${search}`, request.init);
        return { status: response?.status ?? 404, body: await response?.json() };
    };
    harness.answer(serverId, 'POST /v1/artifacts/read', { select: answer });
    harness.answer(serverId, 'POST /v1/artifacts', { select: async (input, request) => {
        const { id } = input as { id: string };
        for (const path of [`GET /v1/artifacts/${id}`, `POST /v1/artifacts/${id}`, `GET /v1/artifacts/${id}/access/grants`,
            `GET /v1/artifacts/${id}/access/recipients`]) harness.answer(serverId, path, { select: answer });
        return answer(input, request);
    } });
    return store;
}
/** The Home stores the share, so a trigger of this Workflow saves which Team sees its Runs. */
async function shareWithMyTeam(definitions: ReturnType<typeof serveSavedWorkflows>, artifactId: string) {
    const response = await definitions.handle(`/v1/artifacts/${artifactId}/access/grants`, { method: 'PUT',
        body: JSON.stringify({ artifactId, principal: { kind: 'team', teamId: 'my-team' }, accessLevel: 'view' }) });
    expect(response?.status).toBe(200);
}
function answerHostedEscrow(serverId: string, answer: Parameters<typeof harness.answer>[2]) {
    harness.answer(serverId, `GET ${hostedEscrowPath}`, answer);
}

type ArmingSettings = ReturnType<typeof storeAccountSettings>;

/** No request carried the arm, the opened preset or the arm's signing seed. */
function expectNoMaterialSent() {
    const sent = JSON.stringify(harness.requests.map(request => request.input));
    for (const marker of ['restrictedArmingGrant', 'hostedMaterial', 'delegateSigningSeed', 'echo ready']) expect(sent).not.toContain(marker);
}

function readHostedArm(input: Record<string, unknown>) {
    const grant = input.restrictedArmingGrant as { issuerMode?: unknown; hostedMaterial?: unknown } | undefined;
    if (!grant || grant.issuerMode !== 'hosted_escrow') throw new Error(`Expected a hosted arm, got ${JSON.stringify(grant)}`);
    return { grant, material: ArmedWorkflowRunMaterialV1Schema.parse(grant.hostedMaterial) };
}

/** The Sentence view with its real When clause. */
function SentenceWithTriggers(props: Readonly<{
    project: React.ComponentProps<typeof WorkflowTriggerSection>['whereTarget'];
    draft: React.ComponentProps<typeof WorkflowTriggerSection>['draft'];
}>) {
    const draftStore = useControlledWorkflowEditorDraftStore(React.useMemo(() => ({
        draftId: 'nightly', name: 'Nightly check', version: 1 as const, defaults: {}, inputs: [], blocks: [] }), []));
    return <WorkflowSentenceView draftStore={draftStore} onChange={vi.fn()} documentEditable selectedBlockId={null} onSelectBlock={vi.fn()}
        renderStepCard={() => null} place={{ target: props.project, machineName: null }} testIDPrefix="workflow"
        whenClause={<WorkflowTriggerSection testIDPrefix="workflow" presentation="sentence" set={null} draft={props.draft} status="ready"
            onChangeDraft={vi.fn()} onRetry={vi.fn()} whereTarget={props.project} whereSummary={null} inputs={[]} />} />;
}

describe('letting this Home read and keep encrypted Workflows', () => {
    const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
    const optIn = (key: string) => t(`workflows.triggers.custody.optIn.${key}` as 'workflows.triggers.custody.optIn.off');

    it('offers nothing to allow on a Home that cannot hold encrypted Workflows, and its save refuses with that cause', async () => {
        const home = await createArmingHome('e2ee', undefined, 'e2ee', undefined, false);
        storeHostedEscrow(home.serverId, false);
        try {
            const row = await renderScreen(<TriggerPresetCustodyRow testID="custody" target={project} />);
            await vi.waitFor(() => expect(row.getTextContent()).toContain(t('workflows.triggers.custody.hostedUnavailableDescription')));
            expect(row.findByTestId('custody-allow')).toBeNull();
            expect(row.getTextContent()).not.toContain(t('workflows.triggers.custody.heldByThisHome'));
            const failure = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule }).then(() => null, (error: unknown) => error);
            expect(failure).toMatchObject({ rawCode: 'automation_hosted_escrow_not_supported' });
            expect(home.writes).toEqual([]);
            expectNoMaterialSent();
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('asks before the save, stores nothing when the person cancels, and lets the save arm once they allow it', async () => {
        const home = await createArmingHome();
        const stored = storeHostedEscrow(home.serverId, false);
        home.settings.writeElsewhere({});
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValueOnce(false).mockResolvedValue(true);
        const show = vi.spyOn(Modal, 'show');
        try {
            const row = await renderScreen(<TriggerPresetCustodyRow testID="custody" target={project} />);
            await vi.waitFor(() => expect(row.getTextContent()).toContain(optIn('offDescriptionHome')));
            expect(row.getTextContent()).not.toContain(t('workflows.triggers.custody.armedState'));
            await row.pressByTestIdAsync('custody-allow');
            expect(confirm).toHaveBeenCalledOnce();
            expect(stored.writes).toEqual([]);
            expect(home.settings.readAllow()).toBeUndefined();
            await row.pressByTestIdAsync('custody-allow');
            await vi.waitFor(() => expect(row.getTextContent()).toContain(optIn('allowed')));
            // The Home's setting and the person's own encrypted Allow are both stored.
            expect(stored.writes).toEqual(['PUT']);
            expect(home.settings.readAllow()).toBe(true);
            expect(row.getTextContent()).not.toMatch(/heldByThisHome(?!Description)/u);
            // Allowing sends no Workflow. The save does, and it arms. This self-hosted Home has no Terms to accept.
            expectNoMaterialSent();
            expect(show).not.toHaveBeenCalled();
            expect(harness.requestsFor('/v1/account/legal/terms-acceptance')).toEqual([]);
            await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule });
            readHostedArm(home.writes[0]!.input);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('names the Copy once folder and source computer at the existing switch-on grant', async () => {
        const home = await createArmingHome();
        storeHostedEscrow(home.serverId, false);
        home.settings.writeElsewhere({});
        await act(async () => {
            storage.getState().applyMachines([createMachineFixture({ id: 'm1' })], true,
                { sourceServerId: home.serverId, sourceAccountId: accountId });
            storage.getState().markMachineListSettled(home.serverId);
        });
        const copyOnceProject = {
            ...project,
            sessionPlacement: {
                ...project.sessionPlacement,
                projectFiles: { kind: 'copy_once' as const },
                projectFilesSource: { target: { serverId: homeId, machineId: 'm1' }, directory: '/source/repo' },
            },
        };
        try {
            const row = await renderScreen(<TriggerPresetCustodyRow testID="custody" target={copyOnceProject} />);
            await vi.waitFor(() => expect(row.getTextContent()).toContain(
                t('workflows.triggers.custody.copyOnceConsent', { folder: '/source/repo', computer: 'tester.local' })));
            await vi.waitFor(() => expect(row.findByTestId('custody-allow')).not.toBeNull());
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('says before the save which step cannot run in what this Home holds, and turns nothing on there', async () => {
        const home = await createArmingHome();
        storeHostedEscrow(home.serverId, true);
        type Section = React.ComponentProps<typeof WorkflowTriggerSection>;
        const definition = (blocks: unknown) => createWorkflowDefinitionFixture({ blocks: blocks as never });
        const draft = (enabled: boolean): Section['draft'] => ({ adds: [{ clientId: 'daily', trigger: { ...schedule, enabled } }], updates: {}, removes: [] });
        const open = async (steps: Section['definition'], enabled: boolean, change = vi.fn(), whereTarget: Section['whereTarget'] = project) => ({ change,
            screen: await renderScreen(<WorkflowTriggerSection testIDPrefix="editor" set={null} draft={draft(enabled)} status="ready"
                onChangeDraft={change} onRetry={vi.fn()} whereTarget={whereTarget} whereSummary={null} inputs={[]} definition={steps} />) });
        const privatePreset = definition([{ kind: 'step', id: 'list', name: 'List my projects', document: { text: 'Review', references: [], attachments: [] },
            input: [], result: { kind: 'text' }, execution: { executionTarget: { kind: 'session' }, profileId: 'private-session-preset' } }]);
        const action = definition([{ kind: 'action', id: 'list', name: 'List my projects', actionId: 'projects.sources.list',
            input: { serverId: { kind: 'literal', value: 'home' } } }]);
        const reason = t('workflows.problem.placementCannotReadPrivateSessionPreset');
        const toggle = 'editor-trigger:new:daily-toggle';
        try {
            const off = await open(privatePreset, false);
            await vi.waitFor(() => expect(off.screen.getTextContent()).toContain(reason));
            expect(off.screen.getTextContent()).toContain(t('workflows.triggers.custody.stepCannotRun', { step: 'List my projects' }));
            expect(off.screen.findByTestId(toggle)?.props.disabled).toBe(true);
            // One that is on stays possible to turn off.
            const on = await open(privatePreset, true);
            await vi.waitFor(() => expect(on.screen.getTextContent()).toContain(reason));
            await act(async () => { on.screen.findByTestId(toggle)!.props.onValueChange(false); });
            expect(on.change).toHaveBeenCalledWith(expect.objectContaining({ adds: [expect.objectContaining({ trigger: expect.objectContaining({ enabled: false }) })] }));
            // Another computer, or steps that can run there, turn on as before.
            const elsewhere = await open(privatePreset, false, vi.fn(), { machineId: 'm1', directory: '/repo' });
            const agentStep = await open(createWorkflowDefinitionFixture(), false);
            await vi.waitFor(() => expect(agentStep.screen.getTextContent()).toContain(t('workflows.triggers.custody.offStateDescription')));
            const actionStep = await open(action, false);
            await vi.waitFor(() => expect(actionStep.screen.getTextContent()).toContain(t('workflows.triggers.custody.offStateDescription')));
            for (const { screen } of [elsewhere, agentStep, actionStep]) {
                expect(screen.getTextContent()).not.toContain(reason);
                expect(screen.findByTestId(toggle)?.props.disabled).toBe(false);
            }
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it.each([['oauth', true], ['token', false]] as const)('says before the save whether the computer’s own %s account can carry a start while the devices are off', async (kind, ends) => {
        const ref = { service: { pluginId: 'happier.machine.vercel', localId: 'vercel-account' }, accountId: 'work' };
        const home = await createArmingHome('e2ee', undefined, 'e2ee', undefined, true, 'cloud-key', undefined, ref);
        storage.setState({ profile: AccountProfileSchema.parse({ id: accountId, connectedAccountsV4: [{ ref, kind, displayName: 'Work',
            revisionSemantics: 'revisioned', credentialRevision: `csr_${'a'.repeat(22)}`, status: 'connected', authenticationModeId: null,
            configurationReady: true, configurationRevision: null, providerIdentity: {}, expiresAt: null }] }) });
        try {
            const screen = await renderScreen(<WorkflowTriggerSection testIDPrefix="editor" set={null} status="ready"
                draft={{ adds: [{ clientId: 'daily', trigger: { ...schedule, enabled: false } }], updates: {}, removes: [] }}
                onChangeDraft={vi.fn()} onRetry={vi.fn()} whereTarget={project} whereSummary={null} inputs={[]} definition={createWorkflowDefinitionFixture()} />);
            const sentence = t('workflows.triggers.custody.computerSignInEnds', { account: 'Vercel Account · Work' });
            const toggle = () => screen.findByTestId('editor-trigger:new:daily-toggle')?.props.disabled;
            if (ends) {
                await vi.waitFor(() => expect(screen.getTextContent()).toContain(sentence));
                expect(toggle()).toBe(true);
            } else {
                await vi.waitFor(() => expect(screen.getTextContent()).toContain(t('workflows.triggers.custody.offStateDescription')));
                await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
                expect(screen.getTextContent()).not.toContain(sentence);
                expect(toggle()).toBe(false);
            }
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it.each([['e2ee', true], ['plain', false], ['deleted', false]] as const)('says that a schedule can’t start on a preset whose cloud runs ended with encryption, and leads there (%s)', async (key, ended) => {
        const home = await createArmingHome('e2ee', undefined, 'e2ee', undefined, true, 'cloud-key');
        const entry = { source: 'shared_resource', ref: formatSharedSavedSecretRefV1('cloud-key'), relationship: 'owner', ownerAccountId: accountId,
            name: 'Cloud', kind: 'token', encryptionMode: key, revision: 4, materialStatus: 'ready', audience: { accounts: [], teams: [], groups: [] },
            capabilities: { use: true, reveal: true, rename: true, rotate: true, manageAccess: true, delete: true } };
        harness.answer(home.serverId, 'GET /v1/account/saved-secrets/resources', { body: { resources: key === 'deleted' ? [] : [entry] } });
        const { router } = await import('expo-router');
        const push = vi.spyOn(router, 'push');
        try {
            const row = await renderScreen(<TriggerPresetCustodyRow testID="custody" target={project} />);
            if (!ended) {
                await vi.waitFor(() => expect(row.getTextContent()).toContain(t('workflows.triggers.custody.optIn.allowed')));
                await act(async () => { await new Promise(resolve => setTimeout(resolve, 50)); });
                expect(row.getTextContent()).not.toContain(t('machinePresets.cloudRunsEndedByEncryption'));
                return;
            }
            await vi.waitFor(() => expect(row.getTextContent()).toContain(t('machinePresets.cloudRunsEndedByEncryption')));
            await row.pressByTestIdAsync('custody-preset');
            expect(push).toHaveBeenCalledWith(`/settings/machines/presets/${presetId}?serverId=${home.serverId}`);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('asks for each AI account a step uses that the Home may not read yet, once, and says before the save which step has none it could use', async () => {
        const home = await createArmingHome();
        storeHostedEscrow(home.serverId, true);
        const claude = { pluginId: 'happier.agent.claude', localId: 'claude' };
        const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
        const subscription = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
        let revision = `csr_${'a'.repeat(22)}`;
        const profileRow = (ref: { service: typeof service; accountId: string }, kind: 'token' | 'oauth', displayName: string) => ({ ref, kind, displayName,
            revisionSemantics: 'revisioned', credentialRevision: revision, status: 'connected', authenticationModeId: null,
            configurationReady: true, configurationRevision: null, providerIdentity: {}, expiresAt: null });
        const publishProfile = () => storage.getState().applyProfile(AccountProfileSchema.parse({ id: accountId, connectedAccountsV4: [
            profileRow({ service, accountId: 'usual' }, 'token', 'Studio key'), profileRow({ service: subscription, accountId: 'plan' }, 'oauth', 'My plan')] }));
        publishProfile();
        home.defaults.replace(writeAgentConnectedAccountPurposeDefault({ consumer: claude, purpose: 'model_upstream_api_key',
            target: { kind: 'account', account: { service, accountId: 'usual' } } }).connectedAccountPurposeBindingsV1);
        const account = await captureLazyActionAccountContext(home.serverId);
        const content = await createUiConnectedAccountContent(account).seal('credential', 'e2ee', { v: 1, values: { token: 'the-key' } });
        account.dispose();
        harness.answer(home.serverId, '/v4/connect/qualified/credential', { select: () => ({ body: { ref: { service, accountId: 'usual' }, credentialRevision: revision,
            revisionSemantics: 'revisioned', configurationRevision: null, authenticationModeId: 'api-key', content, metadata: { kind: 'token', scopes: [] } } }) });
        const allowed: unknown[] = [];
        let allowedRevision: string | undefined;
        harness.answer(home.serverId, SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.hostedCredentials.list'], { select: () => ({
            body: { resources: [], ...(allowedRevision === revision ? { cloudSelection: 'ready' } : {}) } }) });
        harness.answer(home.serverId, `POST ${SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.create']}`, { select: input => {
            allowed.push(input);
            allowedRevision = revision;
            return { body: { resourceId: (input as { resourceId: string }).resourceId, revision: 1 } };
        } });
        type Section = React.ComponentProps<typeof WorkflowTriggerSection>;
        const open = (step: Record<string, unknown>, enabled = true) => renderScreen(<WorkflowTriggerSection testIDPrefix="editor" set={null} status="ready"
            draft={{ adds: [{ clientId: 'daily', trigger: { ...schedule, enabled } }], updates: {}, removes: [] } satisfies Section['draft']}
            onChangeDraft={vi.fn()} onRetry={vi.fn()} whereTarget={project} whereSummary={null} inputs={[]} definition={createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: claude } }, blocks: [{ kind: 'step', id: 'ask', name: 'Write the report', input: [],
                    document: { text: 'Write', references: [], attachments: [] }, result: { kind: 'text' }, ...step }] as never })} />);
        const using = (binding: unknown, of = 'anthropic') => ({ execution: { connectedServices: { v: 2, bindingsByServiceId: { [`happier.agent.claude/${of}`]: binding } } } });
        const allow = 'editor-trigger-custody-allow';
        const toggle = 'editor-trigger:new:daily-toggle';
        try {
            // The person's default counts like an account the step names.
            const asking = await open({});
            await vi.waitFor(() => expect(asking.findByTestId(allow)).not.toBeNull());
            expect(asking.getTextContent()).toContain(t('workflows.triggers.custody.accountAsk', { home: 'Hosted trigger Home', account: 'Anthropic · Studio key' }));
            await asking.pressByTestIdAsync(allow);
            await vi.waitFor(() => expect(asking.findByTestId(allow)).toBeNull());
            expect(allowed).toMatchObject([{ storedContent: { t: 'plain', v: {
                source: { kind: 'qualified-connected-account', ref: { service, accountId: 'usual' } },
                hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_session' }],
                cloudSessionCredential: { credentialRevision: revision, values: { token: 'the-key' } } } } }]);
            expect(asking.getTextContent()).toContain(t('workflows.triggers.custody.optIn.allowed'));
            revision = `csr_${'b'.repeat(22)}`;
            await act(async () => { publishProfile(); });
            await vi.waitFor(() => expect(asking.findByTestId(allow)).not.toBeNull());
            await asking.pressByTestIdAsync(allow);
            await vi.waitFor(() => expect(asking.findByTestId(allow)).toBeNull());
            expect(allowed[1]).toMatchObject({ storedContent: { t: 'plain', v: {
                cloudSessionCredential: { credentialRevision: revision } } } });

            // The Home can't hold a subscription, nor an account of a Team.
            for (const step of [using({ source: 'connected', selection: 'profile', profileId: 'plan' }, 'claude-subscription'),
                using({ source: 'team_resource', resourceId: 'team-key', deliveryMode: 'brokered' })]) {
                const refused = await open(step, false);
                await vi.waitFor(() => expect(refused.getTextContent()).toContain(t('workflows.triggers.custody.accountCannotBeHeld')));
                expect(refused.getTextContent()).toContain(t('workflows.triggers.custody.stepCannotRun', { step: 'Write the report' }));
                expect(refused.findByTestId(toggle)?.props.disabled).toBe(true);
                expect(refused.findByTestId(allow)).toBeNull();
            }
            // Without any account the preset's setup may still sign the Agent in, so this only says it. It asks for no default the step doesn't use.
            home.defaults.replace(writeAgentConnectedAccountPurposeDefault({ consumer: claude, purpose: 'model_upstream_api_key',
                target: { kind: 'account', account: { service, accountId: 'other' } } }).connectedAccountPurposeBindingsV1);
            allowed.length = 0;
            const without = await open(using({ source: 'native' }), true);
            await vi.waitFor(() => expect(without.getTextContent()).toContain(t('workflows.triggers.custody.stepWithoutAccount', { step: 'Write the report' })));
            expect(without.findByTestId(toggle)?.props.disabled).toBe(false);
            await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
            expect(without.findByTestId(allow)).toBeNull();
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it.each<readonly [string, string, TranslationKeyNoParams, Pick<MachineSetupV1, 'items' | 'secretRefs'>]>([
        ['names saved secrets', 'placement_cannot_open_setup_secrets', 'workflows.problem.placementCannotOpenSetupSecrets',
            { secretRefs: { v: 1, bindings: { NPM_TOKEN: { ref: 'personal-secret' } } } }],
        // A recipe gets its key as the choice the secret picker saves.
        ['gives a recipe a saved secret', 'placement_cannot_open_setup_secrets', 'workflows.problem.placementCannotOpenSetupSecrets',
            { items: [{ kind: 'setupRecipe', selection: { ref: { pluginId: 'happier.machine-recipes', recipeId: 'tailscale-server', revision: '2' },
                inputs: { distribution: 'debian-bookworm', joinCredential: { ref: 'happier:shared-secret:v1:join-key', resourceRevision: 3 } } } }] }],
        ['installs an app', 'placement_cannot_install_setup_apps', 'workflows.problem.placementCannotInstallSetupApps',
            { items: [{ kind: 'app', definition: { name: 'Notes', project: { kind: 'create' },
                definition: { from: 'compose', document: 'services: {}', profiles: [], services: [] }, bindings: [] } }] }],
    ])('refuses a preset whose setup %s, before the save and at it', async (_name, code, reasonKey, setupAdditions) => {
        const home = await createArmingHome('e2ee', undefined, 'e2ee', undefined, true, undefined, setupAdditions);
        storeHostedEscrow(home.serverId, true);
        const reason = t(reasonKey);
        const definition = createWorkflowDefinitionFixture({
            defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } });
        try {
            const editor = await renderScreen(<WorkflowTriggerSection testIDPrefix="editor" set={null} status="ready"
                draft={{ adds: [{ clientId: 'daily', trigger: { ...schedule, enabled: false } }], updates: {}, removes: [] }}
                onChangeDraft={vi.fn()} onRetry={vi.fn()} whereTarget={project} whereSummary={null} inputs={[]} definition={definition} />);
            await vi.waitFor(() => expect(editor.getTextContent()).toContain(reason));
            expect(editor.findByTestId('editor-trigger:new:daily-toggle')?.props.disabled).toBe(true);

            // An Agent or another screen saves without that row: the same reason, and nothing leaves this device.
            const refused = await addWorkflowTrigger({ target: { kind: 'inline', definition }, project, trigger: schedule })
                .then(() => null, (error: unknown) => error);
            expect(refused).toMatchObject({ rawCode: code });
            expect(resolveWorkflowProblemPresentation(refused)).toMatchObject({ code });
            expect(home.writes).toEqual([]);
            expectNoMaterialSent();
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('asks in the Sentence view only while there is something to choose, under the line that names the computer', async () => {
        const home = await createArmingHome();
        const stored = storeHostedEscrow(home.serverId, false);
        home.settings.writeElsewhere({});
        vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        type Draft = React.ComponentProps<typeof WorkflowTriggerSection>['draft'];
        const added = (enabled: boolean): Draft => ({ adds: [{ clientId: 'daily', trigger: { ...schedule, enabled } }], updates: {}, removes: [] });
        const open = (draft: Draft) => renderScreen(<SentenceWithTriggers project={project} draft={draft} />);
        try {
            const off = await open(added(false));
            const sentence = await open(added(true));
            await vi.waitFor(() => expect(sentence.getTextContent()).toContain(optIn('offDescriptionHome')));
            expect(sentence.getTextContent().indexOf(t('workflows.triggers.custody.rowTitle')))
                .toBeGreaterThan(sentence.getTextContent().indexOf('/repo'));
            // A trigger that is off arms nothing, so it asks nothing.
            expect(off.getTextContent()).not.toContain(t('workflows.triggers.custody.rowTitle'));

            // Only the Home's half is saved: the choice is still open.
            home.settings.refuseWrites();
            await sentence.pressByTestIdAsync('workflow-trigger-custody-allow');
            await vi.waitFor(() => expect(sentence.getTextContent()).toContain(optIn('unfinished')));
            expect(stored.enabled).toBe(true);

            home.settings.answerWrites();
            await sentence.pressByTestIdAsync('workflow-trigger-custody-allow');
            await vi.waitFor(() => expect(home.settings.readAllow()).toBe(true));
            await vi.waitFor(() => expect(sentence.getTextContent()).not.toContain(t('workflows.triggers.custody.rowTitle')));
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it.each([['accepts', true], ['declines', false]] as const)('asks for the Happier Cloud Terms the arm needs, and allows nothing unless the person %s', async (_name, accepts) => {
        const home = await createArmingHome('e2ee', undefined, 'e2ee', HAPPIER_CLOUD_ORIGIN);
        const stored = storeHostedEscrow(home.serverId, false);
        home.settings.writeElsewhere({});
        const recorded: unknown[] = [];
        // Happier Cloud stores no arm before this Account accepted the Terms for it.
        const persist = home.persistCreate;
        harness.answer(home.serverId, 'POST /v3/automations', { select: async (input, request) =>
            recorded.length > 0 ? await persist(input, request) : { status: 403, body: { error: 'terms_acceptance_required' } } });
        harness.answer(home.serverId, 'GET /v1/account/legal/terms-acceptance', { body: { accepted: false } });
        harness.answer(home.serverId, 'POST /v1/account/legal/terms-acceptance', { select: input => {
            recorded.push(input);
            return { body: { accepted: true } };
        } });
        vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        vi.spyOn(Modal, 'show').mockImplementation(config => {
            (config.props as { onDecision: (accepted: boolean) => void }).onDecision(accepts);
            return 'terms';
        });
        try {
            const row = await renderScreen(<TriggerPresetCustodyRow testID="custody" target={project} />);
            await vi.waitFor(() => expect(row.getTextContent()).toContain(optIn('offDescription')));
            await row.pressByTestIdAsync('custody-allow');
            if (accepts) {
                await vi.waitFor(() => expect(row.getTextContent()).toContain(optIn('allowed')));
                expect(recorded).toEqual([expect.objectContaining({ context: 'hosted_secret_delegation' })]);
                expect(stored.writes).toEqual(['PUT']);
                await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                }) }, project, trigger: schedule });
                readHostedArm(home.writes[0]!.input);
            } else {
                expect(row.getTextContent()).toContain(optIn('offDescription'));
                expect(recorded).toEqual([]);
                expect(stored.writes).toEqual([]);
                expect(home.settings.readAllow()).toBeUndefined();
                expectNoMaterialSent();
            }
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    const agentWorkflow = () => createWorkflowDefinitionFixture({ defaults: { agentTarget: { kind: 'agent',
        identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } });
        const triggerSection = (set: WorkflowTriggerSetV1) =>
        <WorkflowTriggerSection testIDPrefix="editor" set={set} draft={EMPTY_WORKFLOW_TRIGGER_DRAFT} status="ready" onChangeDraft={vi.fn()} onRetry={vi.fn()}
            whereTarget={project} whereSummary={null} inputs={[]} definition={agentWorkflow()} />;
    /** The Home answers each saved trigger with who holds its start, as it does after a write that carried one. */
    const readHeld = (home: Awaited<ReturnType<typeof createArmingHome>>) => {
        const write = home.persistUpdate;
        return (id: string) => harness.answer(home.serverId, `PUT /v3/automations/${id}`, { select: async (input, request) => {
            const answer = await write(input, request);
            if (!(input as { restrictedArmingGrant?: unknown }).restrictedArmingGrant) return answer;
            const held = { ...home.rows.get(id)!, arming: { kind: 'hosted' as const, scope: 'own' as const } };
            home.rows.set(id, held);
            return { ...answer, body: held };
        } });
    };

    it('lets the Home hold the schedules saved before the Allow, and keeps saying which one it could not', async () => {
        const home = await createArmingHome();
        serveSavedWorkflows(home.serverId);
        const stored = storeHostedEscrow(home.serverId, false);
        home.settings.writeElsewhere({});
        vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
        const [first, second, off] = [randomUUID(), randomUUID(), randomUUID()];
        try {
            for (const [definitionId, title] of [[first, 'Nightly check'], [second, 'Weekly check'], [off, 'Old check']] as const) {
                await createWorkflowDefinition({ definitionId, definition: agentWorkflow(), metadata: { title },
                    schedule: { project, triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: schedule }] } });
            }
            // The person turned this one's only trigger off by its own switch, so its set still reads as on.
            const [offSet] = await listWorkflowTriggerSets({ workflow: off });
            await updateWorkflowTrigger({ automationId: off, expectedRevision: offSet!.revision, triggerId: offSet!.triggers[0]!.id, patch: { enabled: false } });
            expect(home.rows.get(off)).toMatchObject({ enabled: true, triggers: [{ enabled: false }] });
            const revisionOff = home.rows.get(off)!.templateVersion;
            const answerHeld = readHeld(home);
            answerHeld(first);
            harness.answer(home.serverId, `PUT /v3/automations/${second}`, { status: 503, body: { error: 'unavailable' } });
            const read = async (id: string) => (await listWorkflowTriggerSets({ workflow: id }))[0]!;
            expect((await read(first)).arming).toBeUndefined();

            const page = await renderScreen(triggerSection(await read(second)));
            await vi.waitFor(() => expect(page.getTextContent()).toContain(optIn('offDescriptionHome')));
            await page.pressByTestIdAsync('editor-trigger-custody-allow');
            await vi.waitFor(() => expect(home.settings.readAllow()).toBe(true));
            await vi.waitFor(() => expect(home.rows.get(first)?.arming).toEqual({ kind: 'hosted', scope: 'own' }));
            expect(stored.writes).toEqual(['PUT']);
            // Where the person pressed Allow, the one that failed is named. The one that is off was sent nowhere.
            await vi.waitFor(() => expect(alert).toHaveBeenCalledExactlyOnceWith(t('workflows.triggers.custody.refusals.keyChangedTitle'),
                t('workflows.triggers.custody.refusals.allowedNotAll', { workflows: 'Weekly check' })));
            expect(home.rows.get(off)).toMatchObject({ templateVersion: revisionOff, triggers: [{ enabled: false }] });

            // The one that failed says so on its own page, and its button saves it with nothing else changed.
            const missing = t('workflows.triggers.custody.refusals.rearmRequired');
            await vi.waitFor(() => expect(page.getTextContent()).toContain(missing));
            // It names who would keep the access before the person presses Save.
            expect(page.getTextContent()).toContain(t('workflows.triggers.custody.heldByThisHomeDescription'));
            expect(page.getTextContent()).not.toContain(t('workflows.triggers.custody.armedState'));
            answerHeld(second);
            await page.pressByTestIdAsync('editor-trigger-custody-save');
            await vi.waitFor(() => expect(home.rows.get(second)?.arming).toEqual({ kind: 'hosted', scope: 'own' }));
            await page.update(triggerSection(await read(second)));
            await vi.waitFor(() => expect(page.getTextContent()).toContain(t('workflows.triggers.custody.heldByThisHome')));
            expect(page.getTextContent()).not.toContain(missing);
            expect(Modal.confirm).toHaveBeenCalledTimes(1);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it.each([['armedRolesOutdated', 'roleChanged'], ['armedWorkflowOutdated', 'olderVersion']] as const)('saves a schedule again from its %s notice, with nothing else changed', async (fact, notice) => {
        const home = await createArmingHome();
        serveSavedWorkflows(home.serverId);
        const definitionId = randomUUID();
        try {
            await createWorkflowDefinition({ definitionId, definition: agentWorkflow(), metadata: { title: 'Nightly check' },
                schedule: { project, triggers: [{ triggerId: AutomationTriggerIdSchema.parse(randomUUID()), trigger: schedule }] } });
            readHeld(home)(definitionId);
            home.rows.set(definitionId, { ...home.rows.get(definitionId)!, arming: { kind: 'hosted', scope: 'own' } });
            const [set] = await listWorkflowTriggerSets({ workflow: definitionId });
            const page = await renderScreen(triggerSection({ ...set!, [fact]: true }));
            await vi.waitFor(() => expect(page.getTextContent()).toContain(t(`workflows.triggers.custody.${notice}`)));
            const writes = home.writes.length;
            await page.pressByTestIdAsync('editor-trigger-saved-older-action');
            await vi.waitFor(() => expect(home.writes).toHaveLength(writes + 1));
            expect(home.writes[writes]).toMatchObject({ method: 'PUT', input: { restrictedArmingGrant: expect.anything() } });
            expect(home.rows.get(definitionId)).toMatchObject({ enabled: true, triggers: [{ enabled: true }] });
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('creates a schedule from New Session only once the Home may hold it, and then has it held', async () => {
        const home = await createArmingHome();
        serveSavedWorkflows(home.serverId);
        storeHostedEscrow(home.serverId, false);
        home.settings.writeElsewhere({});
        vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        const [draftId, triggerId] = [randomUUID(), randomUUID()];
        const composed = { text: 'Check the build', references: [], attachments: [], selection: null };
        const { useNewSessionAutomationCreation } = await import('@/components/sessions/new/hooks/screenModel/useNewSessionAutomationCreation');
        const { DEFAULT_NEW_SESSION_AUTOMATION_DRAFT } = await import('@/sync/domains/automations/automationDraft');
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        const answerHeld = readHeld(home);
        harness.answer(home.serverId, 'POST /v3/automations', { select: async (input, request) => {
            const answer = await home.persistCreate(input, request);
            answerHeld(draftId);
            return answer;
        } });
        const { buildNewSessionAuthoringDraftFromTempData } = await import('@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters');
        const authoring = buildNewSessionAuthoringDraftFromTempData({ prompt: '', directory: '/repo',
            agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } });
        const params = {
            availability: 'available', accountLifetime: lifetime, router: { push: vi.fn() },
            draft: { ...DEFAULT_NEW_SESSION_AUTOMATION_DRAFT, enabled: true, creationMode: 'composer', pendingAutomationId: draftId,
                triggers: [{ clientId: triggerId, definition: schedule }] },
            setDraft: vi.fn(), preset: { placement: project.sessionPlacement, record: { ...home.preset, ...home.content } },
            buildAuthoringDraft: () => authoring,
            readComposer: () => composed,
            composerDocument: { isCurrent: () => true, captureSubmissionSnapshot: () => composed, clearAcceptedSnapshot: vi.fn(),
                scopeSignal: new AbortController().signal },
        } as unknown as Parameters<typeof useNewSessionAutomationCreation>[0];
        const hook = await renderHook(() => useNewSessionAutomationCreation(params));
        try {
            await vi.waitFor(() => expect(hook.getCurrent().status).toMatchObject({ kind: 'unattended',
                custody: { description: optIn('offDescriptionHome'), action: { id: 'allow' } } }));
            expect(hook.getCurrent().automationSubmit?.disabled).toBe(true);
            await act(async () => { await hook.getCurrent().automationSubmit?.submit(); });
            expect(home.writes).toEqual([]);

            const { status } = hook.getCurrent();
            await act(async () => { if (status?.kind === 'unattended') status.custody.action?.onPress(); });
            await vi.waitFor(() => expect(hook.getCurrent()).toMatchObject({ status: null, automationSubmit: { disabled: false } }));
            await act(async () => { await hook.getCurrent().automationSubmit?.submit(); });
            await vi.waitFor(() => expect(hook.getCurrent().status).toMatchObject({ kind: 'created' }));
            expect(home.rows.get(draftId)?.arming).toEqual({ kind: 'hosted', scope: 'own' });
        } finally {
            await hook.unmount();
            home.encryption.retireAccountMaterial();
        }
    });

    it('turns it on and off from Run settings, asking each time', async () => {
        const home = await createArmingHome();
        const stored = storeHostedEscrow(home.serverId, false);
        home.settings.writeElsewhere({});
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={home.credentials}>
                <HostedWorkflowCustodySection scope={{ serverId: home.serverId, accountId }} /></InjectedAuthProvider>);
            const toggle = () => screen.findByTestId('automation-settings-hosted-workflows-switch');
            await vi.waitFor(() => expect(toggle()?.props.value).toBe(false));
            await act(async () => { toggle()!.props.onValueChange(true); });
            await vi.waitFor(() => expect(toggle()?.props.value).toBe(true));
            expect(home.settings.readAllow()).toBe(true);
            await act(async () => { toggle()!.props.onValueChange(false); });
            await vi.waitFor(() => expect(toggle()?.props.value).toBe(false));
            expect(stored.writes).toEqual(['PUT', 'DELETE']);
            expect(home.settings.readAllow()).toBe(false);
            expect(confirm).toHaveBeenCalledTimes(2);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('shows what the Home holds after a save it refused, and never shows an unreadable choice as off or on', async () => {
        const home = await createArmingHome();
        storeHostedEscrow(home.serverId, false);
        home.settings.writeElsewhere({});
        harness.answer(home.serverId, `PUT ${hostedEscrowPath}`, { status: 503, body: { error: 'unavailable' } });
        vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={home.credentials}>
                <HostedWorkflowCustodySection scope={{ serverId: home.serverId, accountId }} /></InjectedAuthProvider>);
            const toggle = () => screen.findByTestId('automation-settings-hosted-workflows-switch');
            await vi.waitFor(() => expect(toggle()?.props.value).toBe(false));
            await act(async () => { toggle()!.props.onValueChange(true); });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(optIn('saveFailed')));
            expect(toggle()?.props.value).toBe(false);

            // The reply is lost and the Home can't be read either: the choice is unknown until a retry answers.
            answerHostedEscrow(home.serverId, { status: 503, body: { error: 'unavailable' } });
            await act(async () => { toggle()!.props.onValueChange(true); });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(optIn('unreadable')));
            expect(toggle()).toBeNull();
            answerHostedEscrow(home.serverId, { body: { enabled: true } });
            home.settings.writeElsewhere({ hostedWorkflowCustodyAllowed: true });
            await screen.pressByTestIdAsync('automation-settings-hosted-workflows-retry');
            await vi.waitFor(() => expect(toggle()?.props.value).toBe(true));
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it.each([['allowing', true], ['turning off', false]] as const)('says when %s was only half saved, sends nothing meanwhile, and finishes on a retry', async (_name, enabled) => {
        const home = await createArmingHome();
        const stored = storeHostedEscrow(home.serverId, !enabled);
        if (enabled) { home.settings.writeElsewhere({}); home.settings.refuseWrites(); }
        else harness.answer(home.serverId, `DELETE ${hostedEscrowPath}`, { status: 503, body: { error: 'unavailable' } });
        vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={home.credentials}>
                <HostedWorkflowCustodySection scope={{ serverId: home.serverId, accountId }} /></InjectedAuthProvider>);
            const toggle = () => screen.findByTestId('automation-settings-hosted-workflows-switch');
            await vi.waitFor(() => expect(toggle()?.props.value).toBe(!enabled));
            await act(async () => { toggle()!.props.onValueChange(enabled); });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(optIn('unfinished')));
            expect(toggle()).toBeNull();
            expect(stored.enabled).toBe(true);
            expect(home.settings.readAllow()).not.toBe(true);
            const refused = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule }).then(() => null, (error: unknown) => error);
            expect((refused as InstanceType<typeof WorkflowActionError>).rawCode).toBe('automation_hosted_escrow_not_enabled');
            expectNoMaterialSent();

            home.settings.answerWrites();
            storeHostedEscrow(home.serverId, true);
            await screen.pressByTestIdAsync(`automation-settings-hosted-workflows-${enabled ? 'allow' : 'turn-off'}`);
            await vi.waitFor(() => expect(toggle()?.props.value).toBe(enabled));
            expect(home.settings.readAllow()).toBe(enabled);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    /** The person allows it in Run settings and saves Workflows this Home's private Broker may start. The Broker gives no receipt until `answers`. */
    async function saveSignedWorkflows(count: number) {
        const home = await createArmingHome();
        const readBrokerArms = () => home.writes.flatMap(({ input }) => {
            const grant = input.restrictedArmingGrant === undefined ? undefined : AutomationArmingGrantV1Schema.parse(input.restrictedArmingGrant);
            return grant?.issuerMode === 'private_provision_broker' && grant.brokerArm ? [grant.brokerArm] : [];
        });
        const stored = storeHostedEscrow(home.serverId, false);
        home.settings.writeElsewhere({});
        const brokerKey = await createXWingDraft11Recipient(getRandomBytes(32));
        const broker = { answers: false };
        harness.answer(home.serverId, 'GET /v1/account/legal/terms-acceptance', { body: { accepted: true } });
        harness.answer(home.serverId, `GET ${PRIVATE_PROVISION_BROKER_KEY_RELAY_HTTP_PATH_V1}`, {
            body: { brokerId: 'broker-test', keyId: 'wrap-test', publicKey: encodeBase64(brokerKey.publicKey, 'base64url') } });
        const asked: unknown[] = [];
        harness.answer(home.serverId, `POST ${PRIVATE_PROVISION_BROKER_ARM_WITHDRAWAL_RELAY_HTTP_PATH_V1}`, { select: async input => {
            const { withdrawalSignature: _signature, operation: _operation, issuedAt: _issuedAt, ...scope } = PrivateProvisionBrokerArmWithdrawalV1Schema.parse(input);
            asked.push(scope.armId);
            if (broker.answers) {
                const opened = (await openPrivateProvisionBrokerArmV1({ keyId: 'wrap-test', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey },
                    readBrokerArms().find(arm => arm.armId === scope.armId)!))!;
                const receipt = { ...scope, state: 'withdrawn' as const };
                return { status: 200, body: { ...receipt, receiptSignature: encodeBase64((await signAccountMlDsa65(
                    createPrivateProvisionBrokerArmWithdrawalReceiptSigningInputV1(receipt), decodeBase64(opened.delegateSigningSeed, 'base64url'), getRandomBytes))!, 'base64url') } };
            }
            return { status: 503, body: { ok: false, errorCode: 'broker_unavailable', error: 'broker_unavailable' } };
        } });
        vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        const screen = await renderScreen(<InjectedAuthProvider credentials={home.credentials}>
            <HostedWorkflowCustodySection scope={{ serverId: home.serverId, accountId }} /></InjectedAuthProvider>);
        const toggle = () => screen.findByTestId('automation-settings-hosted-workflows-switch');
        await vi.waitFor(() => expect(toggle()?.props.value).toBe(false));
        await act(async () => { toggle()!.props.onValueChange(true); });
        await vi.waitFor(() => expect(toggle()?.props.value).toBe(true));
        const url = 'https://hosted-trigger-arm.example';
        harness.answer(home.serverId, 'GET /v1/features/authenticated', { body: {
            ...createRootLayoutFeaturesResponse({
                features: { workflows: { enabled: true, hostedEscrow: { enabled: true } } },
                capabilities: { serverIdentity: { serverIdentityId: homeId }, server: { canonicalServerUrl: url } },
            }),
            homeConnectionDescriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: url,
                revision: 1, endpoints: [{ kind: 'https', url }] },
        } });
        const ids: string[] = [];
        for (let index = 0; index < count; index += 1) {
            const added = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule, armingCustody: 'hosted', armingIssuer: 'private_provision_broker' });
            ids.push(added.set.automationId);
        }
        const armIds = readBrokerArms().map(arm => arm.armId);
        const readState = async (id: string) => {
            const set = (await listWorkflowTriggerSets({ scope: 'account_all' })).find(({ automationId }) => automationId === id);
            return { enabled: set?.enabled, turnOffPending: set?.turnOffPending, health: set?.health };
        };
        return { home, stored, screen, toggle, ids, armIds, asked, readState, broker, readBrokerArms };
    }

    it('signs a Workflow for its Broker again when the person turns it back on', async () => {
        const { home, ids: [id], armIds, asked, broker, readBrokerArms } = await saveSignedWorkflows(1);
        try {
            broker.answers = true;
            const press = async (enabled: boolean) => {
                const [set] = await listWorkflowTriggerSets({ scope: 'account_all' });
                await writeAccountTriggerEnabled(set!, set!.triggers[0]!.id, enabled);
            };
            await press(false);
            expect(asked).toEqual(armIds);
            expect(home.rows.get(id!)).toMatchObject({ triggers: [{ enabled: false }] });

            await press(true);
            expect(home.rows.get(id!)).toMatchObject({ enabled: true, triggers: [{ enabled: true }] });
            expect(home.writes).toHaveLength(3);
            expect(readBrokerArms().map(({ templateVersion, trigger }) => ({ templateVersion, trigger }))).toEqual([
                { templateVersion: 1, trigger: schedule }, { templateVersion: 3, trigger: schedule }]);
            expect(asked).toEqual(armIds);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('names the installed App in a browser, which can not sign a Workflow for its Broker again', async () => {
        const { home, ids: [id] } = await saveSignedWorkflows(1);
        const { Platform } = await import('react-native');
        const { TokenStorage } = await import('@/auth/storage/tokenStorage');
        const installed = Platform.OS;
        const signIn = vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue(home.credentials);
        try {
            const [set] = await listWorkflowTriggerSets({ scope: 'account_all' });
            Platform.OS = 'web';
            const failure: unknown = await updateWorkflowTrigger({ automationId: id!, expectedRevision: set!.revision, triggerId: set!.triggers[0]!.id,
                patch: { trigger: { kind: 'schedule', schedule: { ...schedule.schedule, scheduleExpr: '0 10 * * *' } } } }, { confirmed: true })
                .then(() => null, (error: unknown) => error);
            const appRequired = t('workflows.triggers.custody.refusals.installedAppRequired');
            expect(resolveWorkflowProblemPresentation(failure).message).toBe(appRequired);
            expect(home.writes).toHaveLength(1);
            // Where nothing holds its start any more, the editor says so before a Save that can't help here.
            const page = await renderScreen(triggerSection({ ...set!, arming: undefined }));
            await vi.waitFor(() => expect(page.getTextContent()).toContain(appRequired));
            expect(page.getTextContent()).not.toContain(t('workflows.triggers.custody.refusals.rearmRequired'));
            expect(page.findByTestId('editor-trigger-custody-save')).toBeNull();
            expect(page.getTextContent()).not.toContain(t('workflows.triggers.custody.heldByHappierDescription'));
            expect(page.getTextContent()).not.toContain(t('workflows.triggers.custody.heldByThisHomeDescription'));
        } finally {
            Platform.OS = installed;
            signIn.mockRestore();
            home.encryption.retireAccountMaterial();
        }
    });

    it('says a signed Workflow can still run when it could not be saved as off, and turns it off at the next try', async () => {
        const { home, stored, screen, toggle, ids: [id], readState } = await saveSignedWorkflows(1);
        try {
            const path = `PUT /v3/automations/${id!}`;
            harness.answer(home.serverId, path, { status: 503, body: { error: 'unavailable' } });
            await act(async () => { toggle()!.props.onValueChange(false); });
            await vi.waitFor(() => expect(screen.getTextContent()).toContain(optIn('unfinished')));
            expect(toggle()).toBeNull();
            expect(stored.enabled).toBe(true);
            expect(home.settings.readAllow()).toBe(false);
            expect(await readState(id!)).toEqual({ enabled: true, turnOffPending: undefined, health: 'available' });

            harness.answer(home.serverId, path, { select: home.persistUpdate });
            await screen.pressByTestIdAsync('automation-settings-hosted-workflows-turn-off');
            await vi.waitFor(() => expect(toggle()?.props.value).toBe(false));
            expect(await readState(id!)).toEqual({ enabled: false, turnOffPending: true, health: 'available' });
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('turns the Home off although one signed Workflow can never be opened again, and keeps that one marked', async () => {
        const { home, stored, toggle, ids: [lost, normal], armIds, asked, readState } = await saveSignedWorkflows(2);
        try {
            const saved = home.rows.get(lost!)!;
            if (saved.executionRecipe?.v !== 2) throw new Error('Expected the saved Workflow');
            // Its key is gone: what is saved was sealed with one this Account no longer has.
            home.rows.set(lost!, { ...saved, executionRecipe: { ...saved.executionRecipe, workflow: { t: 'encrypted',
                c: sealAccountScopedBlobCiphertext({ kind: 'automation_template_payload', payload: {}, randomBytes: getRandomBytes,
                    material: { type: 'legacy', secret: getRandomBytes(32) },
                    writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }) } } });
            await act(async () => { toggle()!.props.onValueChange(false); });
            await vi.waitFor(() => expect(toggle()?.props.value).toBe(false));
            expect(stored.enabled).toBe(false);
            expect(asked).toEqual([armIds[1]]);
            expect(await readState(lost!)).toEqual({ enabled: false, turnOffPending: true, health: 'source_unavailable' });
            expect(await readState(normal!)).toMatchObject({ enabled: false, health: 'available' });

            // Its row says so.
            const list = await renderScreen(<InjectedAuthProvider credentials={home.credentials}><AccountTriggersSection /></InjectedAuthProvider>);
            const row = `workflows-column:trigger:${lost!}`;
            await vi.waitFor(() => expect(list.findByTestId(row)).not.toBeNull());
            expect(list.getTextContent()).toContain(t('workflows.triggers.custody.turnOffPending.title'));

            // Pressing it asks one question, which says that the Broker can't be told. Then it goes, with no word from the Broker.
            const deleted = vi.fn(() => { home.rows.delete(lost!); return { status: 200, body: { ok: true } }; });
            harness.answer(home.serverId, `DELETE /v3/automations/${lost!}`, { select: deleted });
            const questions: unknown[] = [];
            vi.spyOn(Modal, 'show').mockImplementation(config => {
                questions.push(config.chrome?.kind === 'card' ? config.chrome.subtitle : undefined);
                (config.props as { onAnswer: (confirmed: boolean) => void }).onAnswer(questions.length > 1);
                return 'question';
            });
            await list.pressByTestIdAsync(row);
            await vi.waitFor(() => expect(questions).toHaveLength(1));
            expect(questions[0]).toContain('The service that would run it can’t be told, because this device can’t open the workflow any more.');
            expect(deleted).not.toHaveBeenCalled();
            // The row takes the next press once the declined one has settled.
            await vi.waitFor(async () => { await list.pressByTestIdAsync(row); expect(questions).toHaveLength(2); });
            await vi.waitFor(() => expect(deleted).toHaveBeenCalledOnce());
            await vi.waitFor(() => expect(list.findByTestId(row)).toBeNull());
            expect(asked).toEqual([armIds[1]]);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('offers a plain Account nothing, because its Home already reads what it runs', async () => {
        const home = await createArmingHome('plain', undefined, 'plain');
        try {
            const screen = await renderScreen(<InjectedAuthProvider credentials={{ token: home.credentials.token }}>
                <HostedWorkflowCustodySection scope={{ serverId: home.serverId, accountId }} /></InjectedAuthProvider>);
            await vi.waitFor(() => expect(harness.requestsFor('/v1/account/encryption').length).toBeGreaterThan(0));
            await act(async () => {});
            expect(screen.findByTestId('automation-settings-hosted-workflows')).toBeNull();
            expect(harness.requestsFor(hostedEscrowPath)).toEqual([]);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });
});

describe('saving an unattended trigger held by Happier', () => {
    it('shares one cold Account Settings baseline within Home-sealed trigger preparation', async () => {
        const home = await createArmingHome();
        try {
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const before = harness.requestsFor(accountSettingsPath).length;
            const presetPath = machinePresetActionEndpointPathV1('machines.presets.get');
            const presetReadsBefore = harness.requestsFor(presetPath).length;
            await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule });
            expect(home.writes.map(write => write.method)).toEqual(['POST']);
            expect(readHostedArm(home.writes[0]!.input).grant).toMatchObject({ homeId, templateVersion: 1 });
            // UI preset selection and the trigger Action each have their own admission.
            // Within the trigger Action, feature resolution, consent and arm material share one baseline. The saved
            // Trigger names the person's Action choices from a read of its own.
            expect(harness.requestsFor(accountSettingsPath).slice(before)).toHaveLength(4);
            // The arm reuses the preset the save read; the saved Trigger names its owner from a read of its own.
            expect(harness.requestsFor(presetPath).slice(presetReadsBefore)).toHaveLength(2);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('arms every revision of a set on the person\'s own preset', async () => {
        const home = await createArmingHome();
        try {
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            // Runs on states the custody before the save; this Home is self-hosted, so the Home holds it.
            const row = await renderScreen(<TriggerPresetCustodyRow testID="custody" target={project} />);
            // Allowed earlier, but nothing is held before the save.
            await vi.waitFor(() => expect(row.getTextContent()).toContain(t('workflows.triggers.custody.optIn.allowed')));
            expect(row.getTextContent()).toContain(t('workflows.triggers.custody.heldByThisHomeDescription'));
            expect(row.getTextContent()).not.toMatch(/heldByThisHome(?!Description)/u);
            expect(row.getTextContent()).not.toContain(t('workflows.triggers.custody.armedState'));
            const added = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule });

            // The one create carries the arm.
            expect(home.writes.map(write => write.method)).toEqual(['POST']);
            const created = home.writes[0]!.input;
            const { grant, material } = readHostedArm(created);
            expect(grant).toMatchObject({ homeId, automationId: added.set.automationId, templateVersion: 1 });
            expect(material.scope).toMatchObject({ homeId, presetId, accountId, automationId: added.set.automationId, templateVersion: 1 });
            expect(material.runKeyCensus.ownerWriteRecipient).toEqual(home.ownerWriteRecipient);
            expect(material.scopedPreset).toMatchObject({ homeId, id: presetId, revision: 4, setupRevision: 0, content: home.content });
            expect(material.definition.workspace).toMatchObject({ directory: '/repo', sessionPlacement: project.sessionPlacement });
            expect(JSON.stringify(created)).not.toContain(encodeBase64(sourceKey));

            // A later revision names only its Automation; the saved set's Runs on still selects the arm.
            await updateWorkflowTrigger({ automationId: added.set.automationId, expectedRevision: 1, patch: { enabled: true } });
            expect(home.writes.slice(1).map(write => write.method)).toEqual(['PUT']);
            const updated = home.writes[1]!.input;
            expect(readHostedArm(updated).grant).toMatchObject({ automationId: added.set.automationId, templateVersion: 2 });
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it.each([
        ['off', { body: { enabled: false } }, 'automation_hosted_escrow_not_enabled'],
        ['unreachable', { status: 503, body: { error: 'unavailable' } }, 'automation_hosted_escrow_unavailable'],
        ['malformed', { body: { enabled: 'yes' } }, 'automation_hosted_escrow_unavailable'],
        ['signed out', { status: 401, body: { error: 'not_authenticated' } }, 'not_authenticated'],
    ] as const)('sends this Home nothing to hold and says why while the person\'s opt-in is %s', async (_state, setting, code) => {
        const home = await createArmingHome();
        try {
            answerHostedEscrow(home.serverId, setting);
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const refused = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule }).then(() => null, (error: unknown) => error);
            expectNoMaterialSent();
            expect(home.writes).toEqual([]);
            expect(refused).toBeInstanceOf(WorkflowActionError);
            expect((refused as InstanceType<typeof WorkflowActionError>).rawCode).toBe(code);
            expect(resolveWorkflowProblemPresentation(refused)).toMatchObject({ code });
            expect(harness.requestsFor(hostedEscrowPath).length).toBeGreaterThan(0);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it.each([
        ['nothing in their settings allows it', (settings: ArmingSettings) => settings.writeElsewhere({}), 'automation_hosted_escrow_not_enabled'],
        ['another device turned it off', (settings: ArmingSettings) =>
            settings.writeElsewhere({ hostedWorkflowCustodyAllowed: false }), 'automation_hosted_escrow_not_enabled'],
        ['their settings can\'t be opened', (settings: ArmingSettings) => settings.replace({ t: 'encrypted', c: 'AAAA' }), 'automation_hosted_escrow_unavailable'],
        ['the Home answers with settings it wrote itself', (settings: ArmingSettings) =>
            settings.replace({ t: 'plain', v: { hostedWorkflowCustodyAllowed: true } }), 'automation_hosted_escrow_unavailable'],
    ] as const)('does not take the Home\'s word that the person allowed it when %s', async (_state, arrange, code) => {
        const home = await createArmingHome();
        try {
            // This device still holds the settings it last synced, with the Allow in them.
            saveAccountSettings({ serverId: resolveServerProfileScopeIdForIdentifier(home.serverId), accountId },
                settingsParse({ hostedWorkflowCustodyAllowed: true }), 1);
            arrange(home.settings);
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const refused = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule }).then(() => null, (error: unknown) => error);
            expectNoMaterialSent();
            expect(home.writes).toEqual([]);
            expect((refused as InstanceType<typeof WorkflowActionError>).rawCode).toBe(code);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it.each(['key', 'account'] as const)('saves the triggers that hold a cloud key again when the person replaces the %s, and names the ones it could not', async replaced => {
        const [linkId, keyId] = ['c123456789abcdefghijklmn', 'cabcdefghijklmn123456789'];
        const ref = { service: { pluginId: 'happier.machine.e2b', localId: 'e2b-account' }, accountId: 'selected-login' };
        const home = await createArmingHome('e2ee', undefined, 'e2ee', undefined, true, linkId);
        const scope = { serverId: home.serverId, accountId };
        storage.setState({ settingsScope: scope });
        const account = await captureLazyActionAccountContext(home.serverId);
        // What "Allow cloud runs" leaves on an encrypted Account: a link to the connected account, which names its key.
        const dataKey = getRandomBytes(32);
        const key = { revision: 6, storedContent: sealSavedSecretResourceStoredContentV1({ mode: 'e2ee', resourceId: keyId,
            resourceDataKey: dataKey, randomBytes: getRandomBytes, content: { v: 1, name: 'E2B key', kind: 'apiKey', value: 'first-key' } }) };
        const recipientEnvelope = { encryptedDataKey: await encryptDataKeyForRecipientV0(dataKey, encodeBase64(home.encryption.contentDataKey, 'base64')),
            recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(home.encryption.contentDataKey) };
        const entry = (resourceId: string, name: string, kind: string, encryptionMode: string, revision: number) => ({
            source: 'shared_resource', ref: formatSharedSavedSecretRefV1(resourceId), relationship: 'owner', ownerAccountId: accountId,
            name, kind, encryptionMode, revision, materialStatus: 'ready', audience: { accounts: [], teams: [], groups: [] },
            capabilities: { use: true, reveal: true, rename: true, rotate: true, manageAccess: true, delete: true } });
        const resources = () => [
            { resourceId: linkId, encryptionMode: 'plain', recipientEnvelope: null, entry: entry(linkId, 'E2B', 'token', 'plain', 3),
                storedContent: { t: 'plain', v: { v: 3, name: 'E2B', kind: 'token', source: { kind: 'qualified-connected-account', ref },
                    hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_machine_wake' }] } } },
            { resourceId: keyId, encryptionMode: 'e2ee', recipientEnvelope, entry: entry(keyId, 'E2B key', 'apiKey', 'e2ee', key.revision),
                storedContent: key.storedContent },
        ];
        harness.answer(home.serverId, '/v1/account/saved-secrets/resources/materials', { select: () => ({ body: { resources: resources() } }) });
        harness.answer(home.serverId, 'GET /v1/account/saved-secrets/resources', { select: () => ({ body: { resources: resources().map(row => row.entry) } }) });
        harness.answer(home.serverId, 'POST /v1/account/saved-secrets/resources/update', { select: raw => {
            key.revision += 1;
            key.storedContent = (raw as { storedContent: typeof key.storedContent }).storedContent;
            return { body: { resourceId: keyId, revision: key.revision } };
        } });
        const credential = { revision: 'csr_123456789ABCDEFGHJKMNPQRST' };
        const content = await createUiConnectedAccountContent(account).seal('credential', 'e2ee', {
            v: 1, values: {}, secretRefs: { token: formatSharedSavedSecretRefV1(keyId) } });
        harness.answer(home.serverId, '/v4/connect/qualified/credential', { select: () => ({ body: {
            ref, credentialRevision: credential.revision, revisionSemantics: 'revisioned', configurationRevision: null,
            authenticationModeId: 'token', content, metadata: { scopes: [] },
            health: { v: 1, status: 'connected', reconnectRequired: false },
        } }) });
        // The Home reads each saved trigger back with who holds its arm.
        harness.answer(home.serverId, 'POST /v3/automations/query', { select: async (raw, request) => {
            const answer = await home.automations.handle(new URL(request.url), { method: 'POST', body: JSON.stringify(raw) });
            return { status: answer!.status, body: await answer!.json() };
        } });
        const alert = vi.spyOn(Modal, 'alert').mockImplementation(async () => {});
        try {
            const { set: { automationId } } = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, display: { name: 'Nightly check', description: null },
                project: { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset', homeId, presetId } }, trigger: schedule });
            home.rows.set(automationId, { ...home.rows.get(automationId)!, arming: { kind: 'hosted', scope: 'own' } });
            expect(readHostedArm(home.writes[0]!.input).material.hostedWakeCredential).toMatchObject({ token: 'first-key',
                credentialRevision: credential.revision, sourceSecret: { resourceId: keyId, resourceRevision: 6 } });
            const secrets = await renderHook(() => useSavedSecretCatalog({ scope }));
            const replace = (value: string) => act(async () => {
                if (replaced === 'key') {
                    expect(await secrets.getCurrent().updateResource({ resourceId: keyId, expectedRevision: key.revision, nextValue: value })).toEqual({ ok: true });
                    return;
                }
                credential.revision = value === 'second-key' ? 'csr_223456789ABCDEFGHJKMNPQRST' : 'csr_323456789ABCDEFGHJKMNPQRST';
                await renewTriggersAfterKeyChange(scope, { connectedAccount: ref });
            });

            await replace('second-key');
            expect(home.writes.slice(1).map(write => write.method)).toEqual(['PUT']);
            const renewed = readHostedArm(home.writes[1]!.input);
            expect(renewed.grant).toMatchObject({ automationId, templateVersion: 2 });
            expect(renewed.material.hostedWakeCredential).toMatchObject(replaced === 'key'
                ? { token: 'second-key', sourceSecret: { resourceId: keyId, resourceRevision: 7 } } : { credentialRevision: credential.revision });
            expect(alert).not.toHaveBeenCalled();

            // The Home refuses the next save: the key is replaced all the same, and the person hears which workflow to save.
            harness.answer(home.serverId, `PUT /v3/automations/${automationId}`, { status: 503, body: { error: 'unavailable' } });
            await replace('third-key');
            expect(alert).toHaveBeenCalledExactlyOnceWith(t('workflows.triggers.custody.refusals.keyChangedTitle'),
                t('workflows.triggers.custody.refusals.keyChanged', { workflows: 'Nightly check' }));

            // Another account's key is none of these triggers' business.
            const writes = home.writes.length;
            await renewTriggersAfterKeyChange(scope, { connectedAccount: { ...ref, accountId: 'another-login' } });
            expect(home.writes).toHaveLength(writes);
            expect(alert).toHaveBeenCalledOnce();
        } finally {
            account.dispose();
            home.encryption.retireAccountMaterial();
        }
    });

    it('asks for the key of an own Provider once, names it in the start without holding it, and saves again when the connection changes', async () => {
        const home = await createArmingHome();
        storeHostedEscrow(home.serverId, true);
        const scope = { serverId: home.serverId, accountId };
        const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
        const claude = { pluginId: 'happier.agent.claude', localId: 'claude' };
        // Two connections; the step names the first.
        const rows = { revision: 1, catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 as ProviderConnectionsCatalogV1 };
        const change = createAccountProviderActionExecuteV1({ assertCurrent() {}, now: () => 10,
            readDefinitions: async () => readAccountProviderDeclarations({ kind: 'account' }),
            readCatalog: async () => ({ status: 'ready', revision: rows.revision, catalog: rows.catalog }),
            writeCatalog: async input => { rows.catalog = input.catalog; rows.revision += 1; return { status: 'updated' }; } });
        const create = async (connectionId: string, displayName: string, keyId: string) => expect(await change(parseProviderActionRequestV1('providers.connections.create_contribution', {
            action: 'createContribution', connectionId, contributionKey: 'happier.provider.deepseek/deepseek', displayName,
            savedSecretId: formatSharedSavedSecretRefV1(keyId), enable: true }), {})).toMatchObject({ ok: true });
        const [keyId, otherKeyId] = ['cabcdefghijklmn123456789', 'cabcdefghijklmn987654321'];
        await create('mine', 'My Provider', keyId);
        await create('other', 'Other Provider', otherKeyId);
        const material = { type: 'legacy' as const, secret: home.recoverySecret };
        harness.answer(home.serverId, `GET ${PROVIDER_CONNECTIONS_ROWS_ROUTE_V1}`, { select: () => ({ body: { status: 'present', revision: rows.revision,
            content: sealProviderConnectionsContentV1({ mode: 'e2ee', material, catalog: rows.catalog,
                writePolicy: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null }) }) } }) });

        const dataKey = getRandomBytes(32);
        const recipientEnvelope = { encryptedDataKey: await encryptDataKeyForRecipientV0(dataKey, encodeBase64(home.encryption.contentDataKey, 'base64')),
            recipientContentPublicKeyFingerprint: computeContentPublicKeyFingerprint(home.encryption.contentDataKey) };
        const seal = (resourceId: string) => sealSavedSecretResourceStoredContentV1({ mode: 'e2ee', resourceId, resourceDataKey: dataKey,
            randomBytes: getRandomBytes, content: { v: 1, name: resourceId === keyId ? 'My key' : 'Other key', kind: 'apiKey', value: `value-of-${resourceId}` } });
        const keys = new Map([keyId, otherKeyId].map(resourceId => [resourceId, { revision: 6, storedContent: seal(resourceId) }]));
        const resources = () => [...keys].map(([resourceId, { revision, storedContent }]) => ({ resourceId, storedContent,
            encryptionMode: storedContent.t === 'plain' ? 'plain' : 'e2ee', recipientEnvelope: storedContent.t === 'plain' ? null : recipientEnvelope,
            entry: { source: 'shared_resource', ref: formatSharedSavedSecretRefV1(resourceId), relationship: 'owner', ownerAccountId: accountId,
                name: resourceId === keyId ? 'My key' : 'Other key', kind: 'apiKey', encryptionMode: storedContent.t === 'plain' ? 'plain' : 'e2ee', revision, materialStatus: 'ready',
                audience: { accounts: [], teams: [], groups: [] },
                capabilities: { use: true, reveal: true, rename: true, rotate: true, manageAccess: true, delete: true } } }));
        harness.answer(home.serverId, '/v1/account/saved-secrets/resources/materials', { select: () => ({ body: { resources: resources() } }) });
        harness.answer(home.serverId, 'GET /v1/account/saved-secrets/resources', { select: () => ({ body: { resources: resources().map(row => row.entry) } }) });
        const saved: string[] = [], asked: string[] = [];
        harness.answer(home.serverId, `POST ${SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.update']}`, { select: raw => {
            const { resourceId, storedContent } = raw as { resourceId: string; storedContent: ReturnType<typeof seal> };
            const revision = keys.get(resourceId)!.revision + 1;
            keys.set(resourceId, { revision, storedContent });
            saved.push(resourceId);
            return { body: { resourceId, revision } };
        } });
        const readCopy = (resourceId: string) => {
            const { storedContent } = keys.get(resourceId)!;
            return storedContent.t === 'encrypted' ? storedContent.homeCopy?.value : undefined;
        };
        harness.answer(home.serverId, SHARED_SAVED_SECRET_ACTION_PATHS_V1['secrets.shared.hostedCredentials.list'], { select: raw => {
            const { resourceId } = raw as { resourceId: string };
            asked.push(resourceId);
            // A key the Home keeps itself needs no Allow.
            return readCopy(resourceId) || keys.get(resourceId)!.storedContent.t === 'plain' ? { body: { resources: [{ resourceId, revision: 1, displayName: 'My key', source: 'standalone' }] } }
                : { status: 403, body: { error: 'hosted_worker_use_not_allowed' } };
        } });
        // The Home reads each saved trigger back with who holds its arm.
        harness.answer(home.serverId, 'POST /v3/automations/query', { select: async (raw, request) => {
            const answer = await home.automations.handle(new URL(request.url), { method: 'POST', body: JSON.stringify(raw) });
            return { status: answer!.status, body: await answer!.json() };
        } });

        const enabled = rows.catalog;
        const stepWith = (providerConnectionId: string) => createWorkflowDefinitionFixture({ defaults: { agentTarget: { kind: 'agent', identity: claude },
            modelSelection: SessionModelSelectionV2Schema.parse({ v: 2, updatedAt: 1, ref: { source: 'account_provider_connection', providerConnectionId, modelId: 'deepseek-chat',
                agentTargetKey: buildBackendTargetKeyV2({ kind: 'agent', identity: claude }) } }) },
        blocks: [{ kind: 'step', id: 'ask', name: 'Write the report', input: [], document: { text: 'Write', references: [], attachments: [] }, result: { kind: 'text' } }] as never });
        const definition = stepWith('mine');
        type Section = React.ComponentProps<typeof WorkflowTriggerSection>;
        const open = (steps = definition, whereTarget: Section['whereTarget'] = project) => renderScreen(<WorkflowTriggerSection testIDPrefix="editor" set={null} status="ready"
            draft={{ adds: [{ clientId: 'daily', trigger: schedule }], updates: {}, removes: [] } satisfies Section['draft']}
            onChangeDraft={vi.fn()} onRetry={vi.fn()} whereTarget={whereTarget} whereSummary={null} inputs={[]} definition={steps} />);
        const save = (steps = definition, where: Parameters<typeof addWorkflowTrigger>[0]['project'] = project) => addWorkflowTrigger({
            target: { kind: 'inline', definition: steps }, display: { name: 'Nightly check', description: null }, project: where, trigger: schedule });
        const allow = 'editor-trigger-custody-allow';
        try {
            // It names the one key the step uses, and the Home can read that one from then on.
            const asking = await open();
            await vi.waitFor(() => expect(asking.findByTestId(allow)).not.toBeNull());
            expect(asking.getTextContent()).toContain(t('workflows.triggers.custody.providerKeyAsk', { home: 'Hosted trigger Home', key: 'My key' }));
            await asking.pressByTestIdAsync(allow);
            await vi.waitFor(() => expect(asking.findByTestId(allow)).toBeNull());
            expect(saved).toEqual([keyId]);
            expect([readCopy(keyId), readCopy(otherKeyId)]).toEqual([`value-of-${keyId}`, undefined]);

            const { set: { automationId } } = await save();
            home.rows.set(automationId, { ...home.rows.get(automationId)!, arming: { kind: 'hosted', scope: 'own' } });
            const first = readHostedArm(home.writes[0]!.input);
            // No revision: the Home reads the key as it is when the Run is due.
            expect(first.grant).toMatchObject({ resources: [{ kind: 'savedSecret', ownerAccountId: accountId, resourceId: keyId }] });
            expect(JSON.stringify(first.grant)).not.toContain('resourceRevision');
            expect(first.material.signIns?.providers).toMatchObject([{ connectionId: 'mine', content: { catalog: { connections: [{ id: 'mine' }] } } }]);
            expect(JSON.stringify(home.writes)).not.toMatch(/value-of-|Other Provider/u);

            // Another connection is none of its business. Turned off, this one isn't used as it was saved any more.
            rows.catalog = { ...rows.catalog, accountGrants: rows.catalog.accountGrants.filter(({ connectionId }) => connectionId !== 'other') };
            rows.revision += 1;
            await renewTriggersAfterWorkflowSave(scope);
            expect(home.writes).toHaveLength(1);
            rows.catalog = { ...rows.catalog, accountGrants: [] };
            rows.revision += 1;
            await renewTriggersAfterWorkflowSave(scope);
            expect(home.writes.slice(1).map(({ method }) => method)).toEqual(['PUT']);
            expect(readHostedArm(home.writes[1]!.input).material.signIns?.providers)
                .toEqual([{ connectionId: 'mine', content: { refusal: 'placement_cannot_use_provider', label: 'My Provider' } }]);

            // The person's own save is refused instead, and the editor says so before.
            const refused = await open();
            await vi.waitFor(() => expect(refused.getTextContent()).toContain(t('workflows.triggers.custody.stepCannotRun', { step: 'Write the report' })));
            expect(refused.getTextContent()).toContain(t('workflows.problem.placementCannotUseProvider'));
            expect(refused.findByTestId(allow)).toBeNull();
            await expect(save()).rejects.toMatchObject({ rawCode: 'placement_cannot_use_provider' });
            expect(home.writes).toHaveLength(2);

            // A gateway is on for every computer, but its accounts don't go along to one that is made for the Run. The person reads that reason.
            await expect(change(parseProviderActionRequestV1('providers.connections.create_contribution', { action: 'createContribution', connectionId: 'gateway',
                contributionKey: 'happier.provider.cliproxyapi/cliproxyapi', displayName: 'My gateway', savedSecretId: null, enable: true,
                deployment: { kind: 'managedLocal', purposeBindingDefaults: { 'openai-upstream': { kind: 'group',
                    service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'pool' } } } }), {})).resolves.toMatchObject({ ok: true });
            const throughGateway = stepWith('gateway');
            const gateway = await open(throughGateway);
            await vi.waitFor(() => expect(gateway.getTextContent()).toContain(t('workflows.triggers.custody.stepCannotRun', { step: 'Write the report' })));
            expect(gateway.getTextContent()).toContain(t('workflows.problem.placementCannotUseProvider'));
            await expect(save(throughGateway)).rejects.toMatchObject({ rawCode: 'placement_cannot_use_provider' });
            expect(home.writes).toHaveLength(2);
            // On the person's own computer the same step is saved.
            const ownComputer = { machineId: 'm1', directory: '/repo' };
            const onOwn = await open(throughGateway, ownComputer);
            expect(onOwn.getTextContent()).not.toContain(t('workflows.problem.placementCannotUseProvider'));
            await save(throughGateway, ownComputer);
            expect(home.writes.slice(2).map(({ method }) => method)).toEqual(['POST']);

            // The Home keeps the other key itself, for this person's deployments too: no question, and the key isn't saved again.
            const kept = { t: 'plain' as const, v: { v: 1 as const, name: 'Other key', kind: 'apiKey' as const, value: `value-of-${otherKeyId}`,
                hostedWorkerConsents: [{ service: 'always_on' as const, purpose: 'api_deploy' as const }] } };
            keys.set(otherKeyId, { revision: 7, storedContent: kept });
            rows.catalog = enabled;
            rows.revision += 1;
            const unasked = await open(stepWith('other'));
            await vi.waitFor(() => expect(asked).toContain(otherKeyId));
            await flushHookEffects();
            expect(unasked.findByTestId(allow)).toBeNull();
            expect(unasked.getTextContent()).not.toContain(t('workflows.triggers.custody.stepCannotRun', { step: 'Write the report' }));
            await save(stepWith('other'));
            expect(readHostedArm(home.writes[3]!.input).grant).toMatchObject({ resources: [{ kind: 'savedSecret', ownerAccountId: accountId, resourceId: otherKeyId }] });
            expect([saved, keys.get(otherKeyId)]).toEqual([[keyId], { revision: 7, storedContent: kept }]);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('says after saving a Workflow that its schedule keeps the older version when it could not be renewed', async () => {
        const home = await createArmingHome();
        serveSavedWorkflows(home.serverId);
        const { readPresentationNotices, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
        const definitionId = randomUUID();
        const key = `workflow-schedule-older-version:${definitionId}`;
        const notice = () => readPresentationNotices().find(candidate => candidate.key === key);
        const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
        const asks = (text: string) => createWorkflowDefinitionFixture({ defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            blocks: [{ kind: 'step', id: 'ask', document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' } }] });
        const save = async (bodyVersion: number, text: string) => {
            const { revision } = await getWorkflowDefinition({ definitionId });
            expect(revision.bodyVersion).toBe(bodyVersion);
            await updateWorkflowDefinition({ definitionId, expectedRevision: revision, metadata: { title: 'Nightly check' }, definition: asks(text) });
        };
        try {
            await createWorkflowDefinition({ definitionId, definition: asks('first'), metadata: { title: 'Nightly check' } });
            const added = await addWorkflowTrigger({ target: { kind: 'workflow', ref: definitionId }, project, trigger: schedule });
            const { automationId } = added.set;
            home.rows.set(automationId, { ...home.rows.get(automationId)!, arming: { kind: 'hosted', scope: 'own' } });

            // Renewed: the schedule runs what was saved, so there is nothing to say.
            await save(1, 'second');
            await vi.waitFor(() => expect(home.writes).toHaveLength(2));
            home.rows.set(automationId, { ...home.rows.get(automationId)!, arming: { kind: 'hosted', scope: 'own' } });

            const refused = vi.fn(() => ({ status: 503, body: { error: 'unavailable' } }));
            harness.answer(home.serverId, `PUT /v3/automations/${automationId}`, { select: refused });
            expect(notice()).toBeUndefined();
            await save(2, 'third');
            await vi.waitFor(() => expect(refused).toHaveBeenCalled());
            await vi.waitFor(() => expect(notice()).toMatchObject({ severity: 'warning' }));
            expect(notice()!.message).toContain('refusals.saveForNewest');
        } finally {
            retirePresentationNotice(key);
            home.encryption.retireAccountMaterial();
        }
    });

    it('gives the start the saved Workflows it runs, and renews it by itself only with versions of the owner', async () => {
        const home = await createArmingHome();
        const definitions = serveSavedWorkflows(home.serverId);
        const steps = (text: string) => createWorkflowDefinitionFixture({ defaults: { agentTarget: { kind: 'agent',
            identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } }, blocks: [{ kind: 'step', id: 'ask',
            document: { text, references: [], attachments: [] }, input: [], result: { kind: 'text' } }] });
        const [parentId, childId] = [randomUUID(), randomUUID()];
        const metadata = (title: string) => ({ title });
        const save = async (text: string) => {
            const { bodyVersion, headerVersion } = definitions.read(childId)!;
            await updateWorkflowDefinition({ definitionId: childId, expectedRevision: { bodyVersion: bodyVersion!, headerVersion },
                definition: steps(text), metadata: metadata('Inside') });
        };
        const readTrigger = async () => (await listWorkflowTriggerSets({ scope: 'account_all' }))[0]!;
        let automationId = '';
        const renew = (expectedRevision: number) => updateWorkflowTrigger({ automationId, expectedRevision, armingCustody: 'hosted', patch: {} },
            { confirmed: true, renewal: true });
        const copyIn = (write: number) => readHostedArm(home.writes[write]!.input).material.workflowCopy;
        try {
            await createWorkflowDefinition({ definitionId: childId, definition: steps('first'), metadata: metadata('Inside') });
            await createWorkflowDefinition({ definitionId: parentId, metadata: metadata('Nightly check'), definition: { ...steps('unused'),
                blocks: [{ kind: 'workflow', id: 'child', workflowRef: childId, input: {} }] } });
            await shareWithMyTeam(definitions, parentId);
            const added = await addWorkflowTrigger({ target: { kind: 'workflow', ref: parentId },
                project: { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset', homeId, presetId } }, trigger: schedule });
            automationId = added.set.automationId;
            home.rows.set(automationId, { ...home.rows.get(automationId)!, arming: { kind: 'hosted', scope: 'own' } });
            expect(copyIn(0)).toMatchObject({ target: { ref: parentId, metadata: { title: 'Nightly check' }, savedBy: { accountId } },
                children: { [childId]: { definition: steps('first'), revision: { bodyVersion: 1 }, savedBy: { accountId } } } });
            expect(readHostedArm(home.writes[0]!.input).material.definition.visibleTeamId).toBe('my-team');

            const armedWithFirst = home.rows.get(automationId)!;

            // The person saves the Workflow inside: the trigger follows, and nobody is asked.
            const first = definitions.read(childId)!;
            await save('second');
            await vi.waitFor(() => expect(home.writes).toHaveLength(2));
            expect(copyIn(1)?.children[childId]).toMatchObject({ definition: steps('second'), revision: { bodyVersion: 2 } });
            expect((await readTrigger()).armedWorkflowOutdated).toBeUndefined();
            const armedWithSecond = home.rows.get(automationId)!;
            const second = definitions.read(childId)!;

            // A newer version that isn't surely the owner's: the start keeps the old one, and the trigger says so.
            home.rows.set(automationId, armedWithFirst);
            const dataKey = await home.encryption.decryptEncryptionKey(second.dataEncryptionKey!, {
                dataKeyPurpose: 'library-item', artifactId: childId,
            });
            if (!dataKey) throw new Error('The saved child Workflow did not contain a readable data key');
            // The same key and content, in an envelope the Home could have made too.
            const foreignKey = await encryptDataKeyForRecipientV0(dataKey, encodeBase64(home.encryption.contentDataKey, 'base64'));
            // The last one says the owner saved it, under their own key, but an editor may have written it: the Home names nobody.
            for (const row of [{ ...second, provenance: null, provenanceDataEncryptionKey: null }, { ...second, dataEncryptionKey: foreignKey },
                { ...second, bodyWrittenBy: undefined }]) {
                definitions.replaceStoredRow(row);
                expect(await readTrigger()).toMatchObject({ enabled: true, armedWorkflowOutdated: true });
                await expect(renew(armedWithFirst.templateVersion)).rejects.toMatchObject({ rawCode: 'automation_rearm_required' });
                expect(home.writes).toHaveLength(2);
            }
            // With the owner's own version back, reading the triggers is enough.
            definitions.replaceStoredRow(second);
            await readTrigger();
            await vi.waitFor(() => expect(home.writes).toHaveLength(3));

            // The Home shows an older version than the start holds: it never replaces the newer one.
            home.rows.set(automationId, armedWithSecond);
            definitions.replaceStoredRow(first);
            await expect(renew(armedWithSecond.templateVersion)).rejects.toMatchObject({ rawCode: 'automation_rearm_required' });
            expect(home.writes).toHaveLength(3);

            // The person may save any version themselves. One that isn't surely theirs names nobody in the start.
            definitions.replaceStoredRow({ ...second, dataEncryptionKey: foreignKey });
            await updateWorkflowTrigger({ automationId, expectedRevision: armedWithSecond.templateVersion, armingCustody: 'hosted', patch: {} },
                { confirmed: true });
            expect(copyIn(3)).toMatchObject({ target: { savedBy: { accountId } }, children: { [childId]: { revision: { bodyVersion: 2 }, savedBy: null } } });
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('names the accounts its steps sign in with, the person\'s default among them, and holds none of their sign-ins', async () => {
        const home = await createArmingHome();
        const claude = { pluginId: 'happier.agent.claude', localId: 'claude' };
        const service = { pluginId: 'happier.agent.claude', localId: 'anthropic' };
        home.defaults.replace(writeAgentConnectedAccountPurposeDefault({ consumer: claude, purpose: 'model_upstream_api_key',
            target: { kind: 'account', account: { service, accountId: 'usual' } } }).connectedAccountPurposeBindingsV1);
        const pick = (profileId: string) => ({ v: 2 as const, bindingsByServiceId: {
            'happier.agent.claude/anthropic': { source: 'connected' as const, selection: 'profile' as const, profileId } } });
        const step = (id: string, execution?: { connectedServices: ReturnType<typeof pick> }) => ({ kind: 'step' as const, id, input: [],
            document: { text: id, references: [], attachments: [] }, result: { kind: 'text' as const }, ...(execution ? { execution } : {}) });
        try {
            await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: claude } },
                blocks: [step('usual-account'), step('named-account', { connectedServices: pick('work') })],
            }) }, project: { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset', homeId, presetId } }, trigger: schedule });
            const { grant, material } = readHostedArm(home.writes[0]!.input);
            // No revision: the Home reads each account as it is when the Run is due, so a renewed sign-in needs no new save.
            expect(grant).toMatchObject({ resources: ['work', 'usual'].map(account =>
                ({ kind: 'connectedService', ownerAccountId: accountId, ref: { service, accountId: account } })) });
            expect(JSON.stringify(grant)).not.toContain('credentialRevision');
            expect(material.signIns).toEqual({ defaultsByAgentTargetKey: { 'agent:happier.agent.claude/claude': pick('usual') } });
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('renews a start by itself only on the computer the person saved it for', async () => {
        const controllers = ['a', 'b'].map(name => ({ machineId: `computer-${name}`, installationId: `installation-${name}` }));
        // Its own Home: the connection to another case's computers may still be open.
        const serverUrl = 'https://renewed-trigger-arm.example';
        const home = await createArmingHome('e2ee', controllers[0], 'e2ee', serverUrl);
        serveSavedWorkflows(home.serverId);
        const ownFacts = { signedXWingRecipient: home.signedXWingRecipient, recipientEd25519Pk: home.binding.ed25519Pk };
        const computers = new Map(await Promise.all(controllers.map(async (controller, index) => {
            const signer = installationKeyPairFixture(new Uint8Array(32).fill(49 + index));
            const opener = await createXWingDraft11Recipient(new Uint8Array(32).fill(60 + index));
            const installation = await signMachineInstallationBindingV1({ payload: { v: 1, homeId, accountId, ...controller,
                installationMlDsa65Pk: encodeBase64(signer.publicKey, 'base64url'), installationXWingPk: encodeBase64(opener.publicKey, 'base64url') },
            recoverySecret: home.recoverySecret, accountMlDsa65Pk: home.binding.mlDsa65Pk, randomBytes: getRandomBytes });
            if (!installation) throw new Error('Expected the installation binding fixture');
            const method: string = `${controller.machineId}:${RPC_METHODS.CAPABILITIES_INVOKE}`;
            return [method, { signer, installation, facts: ownFacts }] as const;
        })));
        const socket = installDisconnectedServerSocketBoundary(peer => {
            configureConnectedServerSocketBoundary(peer);
            peer.emitWithAck = vi.fn<typeof peer.emitWithAck>(async (event, packet) => {
                if (event !== SOCKET_RPC_EVENTS.CALL) return {};
                const call = packet as { method: string; params: { method: string; params: TeamControllerArmingScopeV1 } };
                const computer = computers.get(call.method);
                if (!computer) throw new Error(`Unexpected computer ${call.method}`);
                const { signer, installation, facts } = computer;
                return { ok: true, result: { ok: true, result: call.params.method === 'readAutomationArmingInstallation'
                    ? { installation, ...facts }
                    : { installation, ...await attestTeamControllerArmingKeyV1({ scope: call.params.params, installationSecretKey: signer.secretKey,
                        contentRoot: deriveAccountContentRootV2(home.recoverySecret) }) } } };
            });
        }, { serverUrl, token: home.credentials.token });
        const showComputer = (controller: typeof controllers[number]) => harness.answer(home.serverId,
            machinePresetActionEndpointPathV1('machines.presets.get'), { body: { kind: 'found', preset: { ...home.preset, controller } } });
        const definitionId = randomUUID();
        const definition = createWorkflowDefinitionFixture({ defaults: { agentTarget: { kind: 'agent',
            identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } });
        let automationId = '';
        const save = (options: Parameters<typeof updateWorkflowTrigger>[1]) => updateWorkflowTrigger({ automationId,
            expectedRevision: home.rows.get(automationId)!.templateVersion, armingCustody: 'device', patch: {} }, { confirmed: true, ...options });
        try {
            await createWorkflowDefinition({ definitionId, definition, metadata: { title: 'Mine' } });
            automationId = (await addWorkflowTrigger({ target: { kind: 'workflow', ref: definitionId },
                project: { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset', homeId, presetId } }, trigger: schedule })).set.automationId;
            await save({ renewal: true });
            expect(home.writes).toHaveLength(2);

            // The Home answers under the same two ids with a computer of another Account, signed with that Account's own keys.
            const strangerSecret = new Uint8Array(32).fill(99);
            const strangerSeed = deriveAccountSigningSeedV2(strangerSecret);
            const strangerBinding = { ...home.binding, accountId: 'stranger',
                ed25519Pk: encodeBase64(deriveEd25519KeyPair(strangerSecret).publicKey, 'base64url'),
                mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(strangerSeed), 'base64url'),
                xWingDraft11Pk: encodeBase64(await deriveAccountXWingDraft11PublicKey(deriveAccountContentRootV2(strangerSecret)), 'base64url') };
            const strangerSigner = installationKeyPairFixture(new Uint8Array(32).fill(77));
            const strangerOpener = await createXWingDraft11Recipient(new Uint8Array(32).fill(78));
            const strangerInstallation = await signMachineInstallationBindingV1({ payload: { v: 1, homeId, accountId: 'stranger', ...controllers[0]!,
                installationMlDsa65Pk: encodeBase64(strangerSigner.publicKey, 'base64url'),
                installationXWingPk: encodeBase64(strangerOpener.publicKey, 'base64url') },
            recoverySecret: strangerSecret, accountMlDsa65Pk: strangerBinding.mlDsa65Pk, randomBytes: getRandomBytes });
            if (!strangerInstallation) throw new Error('Expected the installation binding fixture');
            const address = `${controllers[0]!.machineId}:${RPC_METHODS.CAPABILITIES_INVOKE}` as const;
            const ownComputer = computers.get(address)!;
            computers.set(address, { signer: strangerSigner, installation: strangerInstallation, facts: {
                signedXWingRecipient: { binding: strangerBinding, possessionSignature: encodeBase64(await signAccountMlDsa65(
                    createAccountRecoveryRotationPossessionSigningInputV1(strangerBinding), strangerSeed, getRandomBytes), 'base64url') },
                recipientEd25519Pk: strangerBinding.ed25519Pk } });
            await expect(save({ renewal: true })).rejects.toMatchObject({ rawCode: 'placement_preset_managed_by_other_member' });
            computers.set(address, ownComputer);

            showComputer(controllers[1]!);
            await expect(save({ renewal: true })).rejects.toMatchObject({ rawCode: 'automation_rearm_required' });
            expect(home.writes).toHaveLength(2);
            // The person's own save moves it.
            await save({});
            expect(home.writes[2]!.input.restrictedArmingGrant).toMatchObject({ armingDelegation: { delegate: controllers[1] } });
        } finally {
            socket.dispose();
            home.encryption.retireAccountMaterial();
        }
    });

    it('reads the opt-in again when a saved set is turned back on', async () => {
        const home = await createArmingHome();
        try {
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const added = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: { ...schedule, enabled: false } });
            answerHostedEscrow(home.serverId, { body: { enabled: false } });
            const refused = await updateWorkflowTrigger({ automationId: added.set.automationId, expectedRevision: 1,
                patch: { enabled: true } }).then(() => null, (error: unknown) => error);
            expectNoMaterialSent();
            expect(home.writes.map(write => write.method)).toEqual(['POST']);
            expect((refused as InstanceType<typeof WorkflowActionError>).rawCode).toBe('automation_hosted_escrow_not_enabled');
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('arms a preset with a controller on that verified computer, which the Account classifies as the person\'s own', async () => {
        const controller = { machineId: 'own-computer', installationId: 'own-installation' };
        const home = await createArmingHome('e2ee', controller);
        const signer = installationKeyPairFixture(new Uint8Array(32).fill(49));
        const opener = await createXWingDraft11Recipient(new Uint8Array(32).fill(50));
        opener.secretKey.fill(0);
        const installation = await signMachineInstallationBindingV1({
            payload: { v: 1, homeId, accountId, ...controller,
                installationMlDsa65Pk: encodeBase64(signer.publicKey, 'base64url'),
                installationXWingPk: encodeBase64(opener.publicKey, 'base64url') },
            recoverySecret: home.recoverySecret, accountMlDsa65Pk: home.binding.mlDsa65Pk, randomBytes: getRandomBytes,
        });
        if (!installation) throw new Error('Expected the installation binding fixture');
        const attested: TeamControllerArmingScopeV1[] = [];
        let hasAccountKeys = false;
        const socket = installDisconnectedServerSocketBoundary(peer => {
            configureConnectedServerSocketBoundary(peer);
            peer.emitWithAck = vi.fn<typeof peer.emitWithAck>(async (event, packet) => {
                if (event !== SOCKET_RPC_EVENTS.CALL) return {};
                expect(packet).toMatchObject({ method: `${controller.machineId}:${RPC_METHODS.CAPABILITIES_INVOKE}` });
                const request = (packet as { params: { method: string; params: TeamControllerArmingScopeV1 } }).params;
                if (request.method === 'readAutomationArmingInstallation') {
                    return { ok: true, result: { ok: true, result: { installation,
                        signedXWingRecipient: home.signedXWingRecipient, recipientEd25519Pk: home.binding.ed25519Pk } } };
                }
                if (!hasAccountKeys) return { ok: true, result: { ok: false, error: { code: 're_link_required', message: 'Pair again' } } };
                attested.push(request.params);
                return { ok: true, result: { ok: true, result: { installation,
                    ...await attestTeamControllerArmingKeyV1({ scope: request.params, installationSecretKey: signer.secretKey,
                        contentRoot: deriveAccountContentRootV2(home.recoverySecret) }) } } };
            });
        }, { serverUrl: 'https://hosted-trigger-arm.example', token: home.credentials.token });
        try {
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const row = await renderScreen(<TriggerPresetCustodyRow testID="custody" target={project} />);
            const add = () => addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule });
            // A computer without the Account's current key can't be chosen until it is paired again.
            const refused = await add().then(() => null, (error: unknown) => error);
            expect(resolveWorkflowProblemPresentation(refused).message).toBe(t('errors.ownMachineKeysOutdated'));
            expect(home.writes).toEqual([]);
            hasAccountKeys = true;
            const added = await add();
            expect(home.writes.map(write => write.method)).toEqual(['POST']);
            const grant = home.writes[0]!.input.restrictedArmingGrant as Record<string, unknown> | undefined;
            expect(grant).toMatchObject({ homeId, automationId: added.set.automationId, templateVersion: 1,
                sealedContent: expect.any(String),
                armingDelegation: { delegate: { kind: 'teamController', accountId, ...controller } } });
            expect(grant).not.toHaveProperty('issuerMode');
            expect(grant).not.toHaveProperty('hostedMaterial');
            expect(attested).toEqual([expect.objectContaining({ homeId, presetId, accountId,
                automationId: added.set.automationId, templateVersion: 1 })]);
            expect(JSON.stringify(home.writes[0]!.input)).not.toContain(home.credentials.secret);
            // Before the save, the row names the preset's computer; own or Team is the Account's call.
            await waitForTestEvent(row.subscribe, () =>
                expect(row.getTextContent()).toContain(t('workflows.triggers.custody.presetComputer')));
            expect(row.getTextContent()).not.toContain(t('workflows.triggers.custody.heldByThisHome'));

            // Reopened, the editor states whose computer the saved arm is on, as the Home reads it back.
            const saved = home.rows.get(added.set.automationId)!;
            type Draft = React.ComponentProps<typeof WorkflowTriggerSection>['draft'];
            const unchanged: Draft = { adds: [], updates: {}, removes: [] };
            const openEditor = async (draft: Draft = unchanged) => renderScreen(<WorkflowTriggerSection testIDPrefix="editor"
                set={(await listWorkflowTriggerSets({ automationId: added.set.automationId }))[0]!} draft={draft} status="ready"
                onChangeDraft={vi.fn()} onRetry={vi.fn()} whereTarget={project} whereSummary={null} inputs={[]} />);
            const states = async (draft: Draft, copy: 'presetComputer' | 'ownComputers' | 'teamComputer' | 'refusals.rearmRequired') => {
                const editor = await openEditor(draft);
                await waitForTestEvent(editor.subscribe, () =>
                    expect(editor.getTextContent()).toContain(t(`workflows.triggers.custody.${copy}`)));
                await editor.unmount();
            };
            // A Home that names no arm holds nothing for it, whatever computer the preset uses.
            await states(unchanged, 'refusals.rearmRequired');
            home.rows.set(saved.id, { ...saved, arming: { kind: 'device', scope: 'own' } });
            await states(unchanged, 'ownComputers');
            home.rows.set(saved.id, { ...saved, arming: { kind: 'device', scope: 'team' } });
            await states(unchanged, 'teamComputer');
            // A pending Runs on change asks for a new arm, so the saved one no longer speaks for the set.
            await states({ ...unchanged, context: { project } }, 'presetComputer');
            // A set that is off says that nothing keeps its access and nothing runs on its own.
            const off = await openEditor({ ...unchanged, updates: { [added.set.triggers[0]!.id]: { enabled: false } } });
            await waitForTestEvent(off.subscribe, () =>
                expect(off.getTextContent()).toContain(t('workflows.triggers.custody.offStateDescription')));
            expect(off.getTextContent()).not.toContain(t('workflows.triggers.custody.presetComputer'));
        } finally {
            socket.dispose();
            home.encryption.retireAccountMaterial();
        }
    });

    it('says the preset\'s computer must be online when it cannot be reached, and saves nothing', async () => {
        const controller = { machineId: 'offline-computer', installationId: 'offline-installation' };
        const home = await createArmingHome('e2ee', controller);
        // The Home answers for a Machine with no connected daemon exactly as it does live.
        const socket = installDisconnectedServerSocketBoundary(peer => {
            configureConnectedServerSocketBoundary(peer);
            peer.emitWithAck = vi.fn<typeof peer.emitWithAck>(async (event) => event !== SOCKET_RPC_EVENTS.CALL ? {}
                : { ok: false, error: 'RPC method not available', errorCode: RPC_ERROR_CODES.METHOD_NOT_AVAILABLE });
        }, { serverUrl: 'https://hosted-trigger-arm.example', token: home.credentials.token });
        try {
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const refused = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule }).then(() => null, (error: unknown) => error);
            expect((refused as InstanceType<typeof WorkflowActionError>).rawCode).toBe('automation_controller_online_required');
            expect(home.writes).toEqual([]);
        } finally {
            socket.dispose();
            home.encryption.retireAccountMaterial();
        }
    });

    it.each(['unconfigured', 'configured', 'removed while editing'] as const)(
        'uses the Home Broker offer when saving a preset schedule: %s', async (broker) => {
        const { FieldSelect } = await import('@/components/workflows/triggers/TriggerPopover');
        const { refreshAccountPlan } = await import('@/sync/domains/plans/accountPlanResource');
        const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } =
            await import('@/sync/domains/scope/serverCredentialAccountScope');
        const home = await createArmingHome();
        await harness.addHome({ name: 'Focused Home', serverUrl: 'https://other-trigger-home.example' });
        const resolution = await resolveServerCredentialAccountScope(home.serverId);
        if (resolution.kind !== 'bound') throw new Error('Expected the schedule Home Account');
        const accountLifetime = captureServerCredentialAccountScopeLifetime(resolution);
        const answerPlan = (configured: boolean) => harness.answer(home.serverId, 'GET /v1/account/plan', {
            status: 404, body: { error: 'not_found', offers: { deploymentCredentialCustody: 'home', privateBrokerConfigured: configured } },
        });
        answerPlan(broker !== 'unconfigured');
        const brokerKey = await createXWingDraft11Recipient(getRandomBytes(32));
        harness.answer(home.serverId, `GET ${PRIVATE_PROVISION_BROKER_KEY_RELAY_HTTP_PATH_V1}`, {
            body: { brokerId: 'broker-test', keyId: 'wrap-test', publicKey: encodeBase64(brokerKey.publicKey, 'base64url') },
        });
        harness.answer(home.serverId, 'GET /v1/account/legal/terms-acceptance', { body: { accepted: true } });
        const url = 'https://hosted-trigger-arm.example';
        harness.answer(home.serverId, 'GET /v1/features/authenticated', { body: {
            ...createRootLayoutFeaturesResponse({
                features: { workflows: { enabled: true, hostedEscrow: { enabled: true } } },
                capabilities: { serverIdentity: { serverIdentityId: homeId }, server: { canonicalServerUrl: url } },
            }),
            homeConnectionDescriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: url,
                revision: 1, endpoints: [{ kind: 'https', url }] },
        } });
        try {
            if (broker === 'unconfigured') await refreshAccountPlan({ serverId: home.serverId });
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const definition = createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            });
            const onRequestClose = vi.fn();
            const screen = await renderScreen(<InjectedAuthProvider credentials={home.credentials}>
                <NewAccountTriggerPopover initialProject={project} accountLifetime={accountLifetime}
                    initialActionTargets={[{ kind: 'inline', definition }]} anchorRef={React.createRef()} onRequestClose={onRequestClose} />
            </InjectedAuthProvider>);
            const fundedChoice = () => screen.findAllByType(FieldSelect)
                .find(field => field.props.testID === 'workflows-column-new-trigger-funded-provisioning');
            if (broker === 'unconfigured') {
                expect(Boolean(fundedChoice())).toBe(false);
            } else {
                await vi.waitFor(() => expect(fundedChoice()?.props.items).toContainEqual(expect.objectContaining({ id: 'funded' })));
                await act(async () => fundedChoice()?.props.onSelect('funded'));
                if (broker === 'removed while editing') {
                    answerPlan(false);
                    await act(async () => refreshAccountPlan({ serverId: home.serverId }));
                }
            }
            await screen.pressByTestIdAsync('workflows-column-new-trigger-popover-submit');
            await vi.waitFor(() => {
                expect(screen.findByTestId('workflows-column-new-trigger-popover-failure'), screen.getTextContent()).toBeNull();
                expect(onRequestClose).toHaveBeenCalledOnce();
            });
            expect(home.rows.size).toBe(1);
            expect(home.writes).toHaveLength(1);
            expect(home.writes[0]?.input.restrictedArmingGrant).toMatchObject({
                issuerMode: broker === 'configured' ? 'private_provision_broker' : 'hosted_escrow',
            });
            if (broker !== 'configured') expect(Boolean(fundedChoice())).toBe(false);
        } finally {
            brokerKey.secretKey.fill(0);
            home.encryption.retireAccountMaterial();
        }
    });

    it.each(['missing offer', 'unsigned entry', 'own provider', 'signed rental'] as const)(
        'shows whether a funded schedule on Happier Cloud is available before saving: %s', async (choice) => {
        const { FieldSelect } = await import('@/components/workflows/triggers/TriggerPopover');
        const { refreshAccountPlan } = await import('@/sync/domains/plans/accountPlanResource');
        const { BROKER_CLOUD_COMPUTER_START_OFFER_PATH_V1 } = await import('@happier-dev/protocol/machines/managed/homeComputeV1');
        const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } =
            await import('@/sync/domains/scope/serverCredentialAccountScope');
        const home = await createArmingHome('e2ee', undefined, 'e2ee', HAPPIER_CLOUD_ORIGIN, true,
            choice === 'own provider' ? 'cloud-key' : undefined);
        await harness.addHome({ name: 'Focused Home', serverUrl: 'https://other-trigger-home.example' });
        try {
            const resolution = await resolveServerCredentialAccountScope(home.serverId);
            if (resolution.kind !== 'bound') throw new Error('Expected the schedule Home Account');
            const accountLifetime = captureServerCredentialAccountScopeLifetime(resolution);
            harness.answer(home.serverId, 'GET /v1/account/plan', {
                status: 404, body: { error: 'not_found', offers: { deploymentCredentialCustody: 'home', privateBrokerConfigured: true } },
            });
            const direct = { providerId: 'home-direct', sizes: ['small'] };
            const signed = { providerId: 'home-signed', sizes: ['small'],
                entryDigest: encodeBase64(new Uint8Array(32).fill(3), 'base64url') };
            const providers = choice === 'unsigned entry' ? [direct, signed] : choice === 'signed rental' ? [signed, direct] : null;
            harness.answer(home.serverId, BROKER_CLOUD_COMPUTER_START_OFFER_PATH_V1, providers
                ? { body: { sizes: ['small'], sources: [], providers } }
                : { status: 404, body: { error: 'not_found' } });
            harness.answer(home.serverId, 'GET /v1/features/authenticated', { body: {
                ...createRootLayoutFeaturesResponse({
                    features: { workflows: { enabled: true, hostedEscrow: { enabled: true } } },
                    capabilities: { serverIdentity: { serverIdentityId: homeId }, server: { canonicalServerUrl: HAPPIER_CLOUD_ORIGIN } },
                }),
                homeConnectionDescriptor: { v: 1, homeServerIdentityId: homeId, canonicalServerUrl: HAPPIER_CLOUD_ORIGIN,
                    revision: 1, endpoints: [{ kind: 'https', url: HAPPIER_CLOUD_ORIGIN }] },
            } });
            await refreshAccountPlan({ serverId: home.serverId });
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const definition = createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            });
            const screen = await renderScreen(<InjectedAuthProvider credentials={home.credentials}>
                <NewAccountTriggerPopover initialProject={project} accountLifetime={accountLifetime}
                    initialActionTargets={[{ kind: 'inline', definition }]}
                    anchorRef={React.createRef()} onRequestClose={vi.fn()} />
            </InjectedAuthProvider>);
            const fundedChoice = () => screen.findAllByType(FieldSelect)
                .find(field => field.props.testID === 'workflows-column-new-trigger-funded-provisioning');
            await vi.waitFor(() => expect(fundedChoice()?.props.items, screen.getTextContent())
                .toContainEqual(expect.objectContaining({ id: 'funded' })));
            if (choice === 'signed rental') {
                await vi.waitFor(() => expect(fundedChoice()?.props.items).not.toContainEqual(expect.objectContaining({ id: 'funded', disabled: true })));
                await act(async () => fundedChoice()?.props.onSelect('funded'));
                expect(fundedChoice()?.props.selectedId).toBe('funded');
                expect(home.writes).toEqual([]);
                return;
            }
            await vi.waitFor(() => {
                expect(fundedChoice()?.props.subtitle ?? '').toContain(t('workflows.triggers.custody.refusals.hostedEscrowNotSupported'));
                expect(fundedChoice()?.props.items).toContainEqual(expect.objectContaining({ id: 'funded', disabled: true }));
            });
            await act(async () => fundedChoice()?.props.onSelect('funded'));
            expect(fundedChoice()?.props.selectedId).toBe('existing');
            expect(home.writes).toEqual([]);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('keeps one-time triggers on ordinary Home escrow without selecting the private Broker', async () => {
        const home = await createArmingHome();
        try {
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const trigger = { kind: 'schedule', enabled: true,
                schedule: { kind: 'once', scheduledAt: Date.now() + 60_000 } } as const;
            await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger });
            expect(prompt).not.toHaveBeenCalled();
            expect(home.writes.map(write => write.method)).toEqual(['POST']);
            expect(readHostedArm(home.writes[0]!.input).grant).toMatchObject({ issuerMode: 'hosted_escrow' });
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('signs two Workflows for the Home\u2019s private Broker after one Allow, keeps the first key it saw, and turns both off when another key appears', async () => {
        const home = await createArmingHome();
        const definitions = serveSavedWorkflows(home.serverId);
        const stored = storeHostedEscrow(home.serverId, false);
        home.settings.writeElsewhere({});
        const brokerKey = await createXWingDraft11Recipient(getRandomBytes(32));
        const published = { brokerId: 'broker-test', keyId: 'wrap-test', publicKey: encodeBase64(brokerKey.publicKey, 'base64url') };
        harness.answer(home.serverId, `GET ${PRIVATE_PROVISION_BROKER_KEY_RELAY_HTTP_PATH_V1}`, { body: published });
        const confirm = vi.spyOn(Modal, 'confirm').mockResolvedValue(true);
        harness.answer(home.serverId, 'GET /v1/account/legal/terms-acceptance', { body: { accepted: true } });
        const withdrawn: unknown[] = [];
        harness.answer(home.serverId, `POST ${PRIVATE_PROVISION_BROKER_ARM_WITHDRAWAL_RELAY_HTTP_PATH_V1}`, { select: input => {
            withdrawn.push(input);
            return { status: 503, body: { ok: false, errorCode: 'broker_unavailable', error: 'broker_unavailable' } };
        } });
        try {
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const definition = createWorkflowDefinitionFixture({ defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } } });
            const sharedId = randomUUID();
            await createWorkflowDefinition({ definitionId: sharedId, definition, metadata: { title: 'Shared check' } });
            await shareWithMyTeam(definitions, sharedId);
            const request = (trigger: Parameters<typeof addWorkflowTrigger>[0]['trigger'], target: Parameters<typeof addWorkflowTrigger>[0]['target'] = { kind: 'inline', definition }) => ({ target, project, trigger, armingCustody: 'hosted' as const, armingIssuer: 'private_provision_broker' as const });
            const once = { kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt: Date.now() + 60_000 } } as const;

            // Without the person's Allow nothing is sealed to them.
            await expect(addWorkflowTrigger(request(once))).rejects.toMatchObject({ rawCode: 'automation_hosted_escrow_not_enabled' });
            expectNoMaterialSent();

            const row = await renderScreen(<TriggerPresetCustodyRow testID="custody" target={project} />);
            await vi.waitFor(() => expect(row.findByTestId('custody-allow')).not.toBeNull());
            await row.pressByTestIdAsync('custody-allow');
            await vi.waitFor(() => expect(home.settings.readAllow()).toBe(true));

            const missing = await addWorkflowTrigger(request(once)).then(() => null, (error: unknown) => error);
            expect(resolveWorkflowProblemPresentation(missing)).toMatchObject({
                code: 'home_sign_in_address_missing', message: t('managedMachines.creation.homeSignInAddressAdministrator'),
            });
            const url = 'https://hosted-trigger-arm.example';
            const features = createRootLayoutFeaturesResponse({
                features: { workflows: { enabled: true, hostedEscrow: { enabled: true } } },
                capabilities: { serverIdentity: { serverIdentityId: homeId }, server: { canonicalServerUrl: url } },
            });
            harness.answer(home.serverId, 'GET /v1/features/authenticated', { body: features });
            // A Home that names a fixed address but does not publish an endpoint has given no reachability result.
            await expect(addWorkflowTrigger(request(once))).rejects.toMatchObject({ rawCode: 'admission_unavailable' });
            const descriptor = { v: 1 as const, homeServerIdentityId: homeId, canonicalServerUrl: url,
                revision: 1, endpoints: [{ kind: 'https' as const, url }] };
            harness.answer(home.serverId, 'GET /v1/features/authenticated', { body: { ...features, homeConnectionDescriptor: descriptor } });
            // Its Broker doesn't take the Workflow. The Home then saves nothing, and the person reads which service it was.
            const refusal = { status: 409, body: { ok: false, errorCode: 'automation_broker_unavailable', error: 'automation_broker_unavailable' } };
            const expectBrokerRefusal = (error: unknown) => expect(resolveWorkflowProblemPresentation(error)).toMatchObject({
                code: 'automation_broker_unavailable', message: t('workflows.triggers.custody.refusals.brokerUnavailable'), repair: 'retry' });
            harness.answer(home.serverId, 'POST /v3/automations', refusal);
            expectBrokerRefusal(await addWorkflowTrigger(request(once)).then(() => null, (error: unknown) => error));
            harness.answer(home.serverId, 'POST /v3/automations', { select: home.persistCreate });
            const added = await addWorkflowTrigger(request(once, { kind: 'workflow', ref: sharedId }));
            const changing = await addWorkflowTrigger(request(schedule));
            // One Allow, and no question for either Workflow.
            expect(confirm).toHaveBeenCalledOnce();
            expect(prompt).not.toHaveBeenCalled();
            expect(home.writes).toHaveLength(2);
            const [first, second] = home.writes.map(({ input }) => {
                const grant = AutomationArmingGrantV1Schema.parse(input.restrictedArmingGrant);
                if (grant.issuerMode !== 'private_provision_broker' || !grant.brokerArm) throw new Error('Expected the broker-signed Run authority');
                return grant.brokerArm;
            });
            expect(first).toMatchObject({ homeId, accountId, presetId, trigger: once, automationId: added.set.automationId, templateVersion: 1,
                accountSigningPublicKey: home.accountSigningPublicKey, home: descriptor,
                // What the person signs: whose computer and how large. Its name and setup stay sealed.
                funding: home.content.funding });
            expect(second).toMatchObject({ trigger: schedule });
            expect(second!.withdrawalPublicKey).not.toBe(first!.withdrawalPublicKey);
            expect(JSON.stringify(home.writes)).not.toContain('Scoped preset');
            expect(await verifyPrivateProvisionBrokerArmV1(first!)).toBe(true);
            const material = (await openPrivateProvisionBrokerArmV1({
                keyId: 'wrap-test', publicKey: brokerKey.publicKey, privateKey: brokerKey.secretKey,
            }, first!))?.material;
            if (!material?.scopedPreset) throw new Error('Expected a private scoped preset');
            expect(first!.setupDigest).toBe(digestPrivateProvisionBrokerSetupV1(material.scopedPreset));
            expect(material.runKeyCensus.ownerWriteRecipient).toEqual(home.ownerWriteRecipient);
            expect(material.definition.visibleTeamId).toBe('my-team');
            expect(material.scopedPreset).toMatchObject({ homeId, id: presetId, revision: 4, setupRevision: 0, content: home.content });
            expect(JSON.stringify(home.writes)).not.toContain(encodeBase64(sourceKey));

            // The Broker doesn't take the changed second Workflow, so its earlier version stays on.
            const offered: unknown[] = [];
            harness.answer(home.serverId, `POST ${PRIVATE_PROVISION_BROKER_ARM_RELAY_HTTP_PATH_V1}`, { select: input => {
                offered.push(input);
                return refusal;
            } });
            expectBrokerRefusal(await updateWorkflowTrigger({ automationId: changing.set.automationId, triggerId: changing.triggerId, expectedRevision: 1,
                patch: { trigger: { kind: 'schedule', schedule: { ...schedule.schedule, scheduleExpr: '0 10 * * *' } } } })
                .then(() => null, (error: unknown) => error));
            expect(offered).toEqual([expect.objectContaining({ automationId: changing.set.automationId, templateVersion: 2 })]);
            expect(withdrawn).toEqual([]);
            expect(home.writes).toHaveLength(2);

            // Whoever controls the Home now names another reader. Nothing goes to it, and the Allow ends.
            const other = await createXWingDraft11Recipient(getRandomBytes(32));
            harness.answer(home.serverId, `GET ${PRIVATE_PROVISION_BROKER_KEY_RELAY_HTTP_PATH_V1}`, {
                body: { ...published, publicKey: encodeBase64(other.publicKey, 'base64url') } });
            await expect(addWorkflowTrigger(request(once))).rejects.toMatchObject({ rawCode: 'automation_broker_changed' });
            expect(home.settings.readAllow()).toBe(false);
            expect(stored.enabled).toBe(false);
            expect(withdrawn.map(input => (input as { armId: string }).armId).sort()).toEqual([first!.armId, second!.armId].sort());
            // This Broker gave no receipt, so both stay marked, and nothing new was signed.
            const sets = await listWorkflowTriggerSets({ scope: 'account_all' });
            expect(sets.map(({ enabled, turnOffPending }) => ({ enabled, turnOffPending }))).toEqual([
                { enabled: false, turnOffPending: true }, { enabled: false, turnOffPending: true }]);
            expect(home.writes.filter(({ input }) => input.restrictedArmingGrant)).toHaveLength(2);
        } finally {
            brokerKey.secretKey.fill(0);
            home.encryption.retireAccountMaterial();
        }
    });

    it('refuses a preset its Home sends without an exact Setup pin, and says this Home cannot hold the Workflow', async () => {
        const home = await createArmingHome();
        try {
            // A Home from before the Setup counter sends the row without it; the arm must not assume one.
            const { setupRevision: _unpinned, ...legacy } = home.preset;
            harness.answer(home.serverId, machinePresetActionEndpointPathV1('machines.presets.get'), { body: { kind: 'found', preset: legacy } });
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const refused = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule }).then(() => null, (error: unknown) => error);
            expect(refused).toBeInstanceOf(WorkflowActionError);
            expect((refused as InstanceType<typeof WorkflowActionError>).rawCode).toBe('automation_hosted_escrow_not_supported');
            expect(resolveWorkflowProblemPresentation(refused)).toMatchObject({ code: 'automation_hosted_escrow_not_supported',
                message: t('workflows.triggers.custody.refusals.hostedEscrowNotSupported') });
            expect(home.writes).toEqual([]);
            expectNoMaterialSent();
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('carries the arm refusal to the person unchanged when the preset can no longer be armed', async () => {
        // The preset was archived before the requested arm could be built.
        const home = await createArmingHome('archived-e2ee');
        try {
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const refused = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, armingCustody: 'hosted', trigger: { kind: 'schedule', enabled: true,
                schedule: { kind: 'once', scheduledAt: Date.now() + 60_000 } } }).then(() => null, (error: unknown) => error);
            expect(refused).toBeInstanceOf(WorkflowActionError);
            expect((refused as InstanceType<typeof WorkflowActionError>).rawCode).toBe('automation_rearm_required');
            expect(resolveWorkflowProblemPresentation(refused)).toMatchObject({ code: 'automation_rearm_required',
                message: t('workflows.triggers.custody.refusals.rearmRequired') });
            expect(home.writes).toEqual([]);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it.each(['e2ee', 'plain'] as const)('states no custody, arms nothing and needs no opt-in for a plain preset, which its Home can already read (%s Account)', async (mode) => {
        const home = await createArmingHome('plain', undefined, mode);
        try {
            answerHostedEscrow(home.serverId, { body: { enabled: false } });
            const project = { machineId: 'm1', directory: '/repo', sessionPlacement: { kind: 'preset' as const, homeId, presetId } };
            const row = await renderScreen(<TriggerPresetCustodyRow testID="custody" target={project} />);
            await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project, trigger: schedule });
            expect(home.writes.map(write => write.method)).toEqual(['POST']);
            expect(home.writes[0]?.input).not.toHaveProperty('restrictedArmingGrant');
            expect(row.getTextContent()).not.toContain(t('workflows.triggers.custody.rowTitle'));
            expect(harness.requestsFor(hostedEscrowPath)).toEqual([]);
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it('saves an add on a Machine with no arm', async () => {
        const home = await createArmingHome();
        try {
            await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project: { machineId: 'm1', directory: '/repo' }, trigger: schedule });
            expect(home.writes.map(write => write.method)).toEqual(['POST']);
            expect(home.writes[0]?.input).not.toHaveProperty('restrictedArmingGrant');
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    function answerOfflineRestrictedMachine(serverId: string) {
        const machineId = 'restricted-computer';
        const installationId = 'restricted-installation';
        const signer = installationKeyPairFixture(new Uint8Array(32).fill(49));
        const machine = createPlainMachineRowFixture({ id: machineId, accountId: 'machine-owner', machine: createMachineFixture({
            id: machineId, active: false, accessClass: 'restricted', installationId, installationMlDsa65PublicKey: encodeBase64(signer.publicKey, 'base64url'),
            access: { custodian: { accountId: 'machine-owner', displayName: 'Machine owner' },
                role: 'use', resourceMode: 'plain', accessState: 'ready', sessionStart: 'scoped' },
        }) });
        harness.answer(serverId, 'POST /v1/machines/read-batch', { body: MachineReadBatchResponseV1Schema.parse({
            results: [{ machineId, status: 'found', machine }],
        }) });
        return { machineId, installationId, installationXWingSeed: installationXWingSeedFixture(signer.publicKey) };
    }

    it.each(['plain', 'e2ee'] as const)('saves a %s Account schedule on an offline Restricted Machine with a kept arm', async mode => {
        const home = await createArmingHome('e2ee', undefined, mode);
        const { machineId, installationId } = answerOfflineRestrictedMachine(home.serverId);
        if (mode === 'plain') harness.answer(home.serverId, 'POST /v3/automations/runs/workflow-storage', { status: 500, body: {} });

        try {
            await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }) }, project: { machineId, directory: '/repo' }, trigger: schedule });
            expect(home.writes).toEqual([{ method: 'POST', input: expect.objectContaining({ restrictedArmingGrant: expect.objectContaining({
                issuerMode: 'kept_start', machineId, installationId, keptMaterial: expect.objectContaining({ mode }),
            }) }) }]);
            expect(home.writes[0]?.input.restrictedArmingGrant).not.toHaveProperty('triggerId');
            const grant = home.writes[0]?.input.restrictedArmingGrant;
            if (mode === 'e2ee') expect(grant).toHaveProperty('conversationRecipient', expect.any(String));
            else expect(grant).not.toHaveProperty('conversationRecipient');
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });

    it.each(['plain', 'e2ee'] as const)('Update gives a %s Account schedule kept on a Restricted Machine its choices of now', async mode => {
        const home = await createArmingHome('e2ee', undefined, mode);
        const { machineId, installationId, installationXWingSeed } = answerOfflineRestrictedMachine(home.serverId);
        if (mode === 'plain') harness.answer(home.serverId, 'POST /v3/automations/runs/workflow-storage', { status: 500, body: {} });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected an Account scope');
        const { PROFILE_RECORD_READ_ROUTE_V1, ProfileRecordV1Schema, sealProfileRecordContentV1 } =
            await import('@happier-dev/protocol/profiles/profileRecordV1');
        const { sealProfileTransferContentV1 } = await import('@happier-dev/protocol/profiles/profileTransferV1');
        const { SESSION_PRESET_BODY_VERSION } = await import('@happier-dev/protocol/profiles/v2/schema');
        const { WorkflowDefinitionV1Schema } = await import('@happier-dev/protocol/workflows/workflowV1');
        const { AutomationKeptStartGrantRequestV1Schema, AutomationKeptStartMaterialV1Schema } =
            await import('@happier-dev/protocol/automations/automationApiV3');
        const { openAutomationKeptStartMaterialV1 } = await import('@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1');
        const profileId = 'schedule-job-preset';
        const first = { coordinationBigWork: 'show_plan_first', coordinationSaveAsTasks: 'only_when_i_ask' } as const;
        const second = { coordinationBigWork: 'start_right_away', coordinationSaveAsTasks: 'always' } as const;
        const writePolicy = admitAccountWritePolicy({ mode, accountScopedWriteV2At: 1 });
        const sealing = { mode, writePolicy, randomBytes: getRandomBytes,
            material: mode === 'e2ee' ? { type: 'contentRoot' as const, contentRoot: deriveAccountContentRootV2(home.recoverySecret) } : null };
        const answerPreset = (revision: number, settings: typeof first | typeof second) => {
            const record = ProfileRecordV1Schema.parse({ v: 1, id: profileId, enabled: true, promptStack: [], secretBindings: {},
                definition: { kind: 'inline', profile: { v: SESSION_PRESET_BODY_VERSION, id: profileId, name: 'Private schedule Preset',
                    createdAt: 1, updatedAt: revision, settings } } });
            harness.answer(home.serverId, 'POST ' + PROFILE_RECORD_READ_ROUTE_V1, { select: raw => {
                expect(raw).toMatchObject({ id: profileId });
                return { body: { row: { status: 'present', revision, content: sealProfileRecordContentV1({ ...sealing, record }) },
                    transferControl: { status: 'present', revision, content: sealProfileTransferContentV1({ ...sealing, record: {
                        v: 1, phase: 'active', sourceSettingsVersion: 0, migratedLogicalRevision: 0,
                        inventory: [{ kind: 'account_row', id: profileId, revision }],
                    } }) } } };
            } });
        };
        const openWrite = async (position: number) => {
            const grant = AutomationKeptStartGrantRequestV1Schema.parse(home.writes[position]?.input.restrictedArmingGrant);
            return openAutomationKeptStartMaterialV1({ keptMaterial: AutomationKeptStartMaterialV1Schema.parse(grant.keptMaterial),
                holder: { accountId, homeId, machineId, installationId, automationId: grant.automationId }, installationXWingSeed });
        };
        const now = vi.spyOn(Date, 'now');
        try {
            const savedAt = Date.now();
            now.mockReturnValue(savedAt);
            answerPreset(1, first);
            const definition = WorkflowDefinitionV1Schema.parse({ version: 1, defaults: { profileId,
                agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                blocks: [{ kind: 'step', id: 'check', document: { text: 'Check the project' },
                    execution: { conversation: { kind: 'fresh' }, profileId: null } }],
            });
            const { set } = await addWorkflowTrigger({ target: { kind: 'inline', definition },
                project: { machineId, directory: '/repo' }, trigger: schedule });
            expect(set.context?.armedWorkflow?.savedWorkSettings?.savedAt).toBe(savedAt);

            expect((await openWrite(0))?.material.jobPresetWorkSettings).toEqual(first);
            const firstVersion = set.context?.armedWorkflow?.launchPresets?.find(preset => preset.profileId === profileId);
            expect(firstVersion).toMatchObject({ profileId, version: expect.any(String), secrets: [] });

            now.mockReturnValue(savedAt + 60_000);
            answerPreset(2, second);
            const updated = await saveUnheldTriggerSet(set, lifetime, 'work-settings');
            expect(updated?.set.context?.armedWorkflow?.savedWorkSettings?.savedAt).toBe(savedAt + 60_000);
            const updatedVersion = updated?.set.context?.armedWorkflow?.launchPresets?.find(preset => preset.profileId === profileId);
            expect(updatedVersion).toMatchObject({ profileId, version: expect.any(String), secrets: [] });
            expect(updatedVersion?.version).not.toEqual(firstVersion?.version);
            expect((await openWrite(1))?.material.jobPresetWorkSettings).toEqual(second);
            expect(home.writes.slice(1)).toEqual([{ method: 'PUT', input: expect.objectContaining({ enabled: true,
                restrictedArmingGrant: expect.objectContaining({ issuerMode: 'kept_start', machineId, installationId }) }) }]);
        } finally {
            now.mockRestore();
            home.encryption.retireAccountMaterial();
        }
    });

    it('Update gives an e2ee Account schedule kept on another person’s Full Machine its choices of now', async () => {
        const home = await createArmingHome();
        const machineId = 'full-computer';
        const ownerId = 'machine-owner';
        const installationId = 'full-installation';
        const signer = installationKeyPairFixture(new Uint8Array(32).fill(49));
        const machine = createPlainMachineRowFixture({ id: machineId, accountId: ownerId, machine: createMachineFixture({
            id: machineId, accessClass: 'full', installationId, installationMlDsa65PublicKey: encodeBase64(signer.publicKey, 'base64url'),
            access: { custodian: { accountId: ownerId, displayName: 'Machine owner' },
                role: 'use', resourceMode: 'plain', accessState: 'ready', sessionStart: 'scoped' },
        }) });
        harness.answer(home.serverId, 'POST /v1/machines/read-batch', { body: MachineReadBatchResponseV1Schema.parse({
            results: [{ machineId, status: 'found', machine }],
        }) });
        const socket = installDisconnectedServerSocketBoundary(peer => {
            configureConnectedServerSocketBoundary(peer);
            peer.emitWithAck = vi.fn<typeof peer.emitWithAck>(async (event, packet) => {
                if (event !== SOCKET_RPC_EVENTS.CALL) return {};
                expect(packet).toMatchObject({ method: `${machineId}:${RPC_METHODS.DAEMON_WORKFLOW_REQUESTER_CUSTODY}` });
                return { ok: true, result: { ok: true } };
            });
        }, { serverUrl: 'https://hosted-trigger-arm.example', token: home.credentials.token });
        const { captureActiveServerAccountScopeLifetime } = await import('@/sync/domains/scope/activeServerAccountScope');
        const lifetime = captureActiveServerAccountScopeLifetime();
        if (!lifetime) throw new Error('Expected an Account scope');
        const now = vi.spyOn(Date, 'now');
        try {
            const savedAt = Date.now();
            now.mockReturnValue(savedAt);
            home.settings.writeElsewhere({ hostedWorkflowCustodyAllowed: true, coordinationHelperQuietReport: { afterMinutes: 2 } });
            const { set } = await addWorkflowTrigger({ target: { kind: 'inline', definition: createWorkflowDefinitionFixture({
                defaults: { profileId: 'settings-only-preset', agentTarget: { kind: 'agent',
                    identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
                blocks: [{ kind: 'step', id: 'check', document: { text: 'Check the project', references: [], attachments: [] },
                    input: [], result: { kind: 'text' },
                    execution: { conversation: { kind: 'fresh' }, profileId: null } }],
            }) }, project: { machineId, directory: '/repo' }, trigger: schedule });

            now.mockReturnValue(savedAt + 60_000);
            const member = { coordinationHelperQuietReport: { afterMinutes: 7 } };
            home.settings.writeElsewhere({ hostedWorkflowCustodyAllowed: true, ...member });
            const updated = await saveUnheldTriggerSet(set, lifetime, 'work-settings');
            expect(home.writes.map(write => write.method)).toEqual(['POST', 'PUT']);
            expect(home.writes[1]?.input).not.toHaveProperty('restrictedArmingGrant');
            const { PROFILE_RECORD_READ_ROUTE_V1 } = await import('@happier-dev/protocol/profiles/profileRecordV1');
            expect(harness.requestsFor(PROFILE_RECORD_READ_ROUTE_V1)
                .filter(request => (request.input as { id?: string } | undefined)?.id === 'settings-only-preset')).toHaveLength(0);
            expect(updated?.set.context?.armedWorkflow?.savedWorkSettings).toMatchObject({
                savedAt: savedAt + 60_000, privateSettings: { member },
            });
            const [reopened] = await listWorkflowTriggerSets({ automationId: set.automationId });
            expect(reopened?.context?.armedWorkflow?.savedWorkSettings).toEqual(updated?.set.context?.armedWorkflow?.savedWorkSettings);
        } finally {
            now.mockRestore();
            socket.dispose();
            home.encryption.retireAccountMaterial();
        }
    });

    it('saves an encrypted conversation Workflow on an offline Restricted Machine with a kept recipient', async () => {
        const home = await createArmingHome();
        const { machineId, installationId } = answerOfflineRestrictedMachine(home.serverId);
        serveSavedWorkflows(home.serverId);
        const definitionId = randomUUID();
        try {
            await createWorkflowDefinition({ definitionId, definition: createWorkflowDefinitionFixture({
                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' } } },
            }), metadata: { title: 'Help desk' }, schedule: { project: { machineId, directory: '/repo' }, triggers: [] } });
            const [set] = await listWorkflowTriggerSets({ workflow: definitionId });
            expect(set).toMatchObject({ automationId: definitionId, enabled: false, triggers: [] });

            await updateWorkflowTrigger({ automationId: definitionId, expectedRevision: set!.revision, patch: { enabled: true } });
            expect(home.writes.at(-1)).toMatchObject({ method: 'PUT', input: {
                enabled: true, triggers: [], restrictedArmingGrant: {
                    issuerMode: 'kept_start', automationId: definitionId, machineId, installationId,
                    keptMaterial: { mode: 'e2ee' }, conversationRecipient: expect.any(String),
                },
            } });
        } finally {
            home.encryption.retireAccountMaterial();
        }
    });
});
