import type { Prisma } from '@prisma/client';
import { CHANNEL_DELIVERIES_COLLECTION, PLUGIN_MANIFEST as CHANNELS_MANIFEST,
    type ConversationOutwardDeliveryObligation } from '@happier-dev/plugins-channels';
import { materializePluginCollectionContractsFromManifestTx,
    preparePluginCollectionWritableContractsTx, readMaterializedPluginCollectionContract } from '@/app/plugins/data/collections/contracts';
import { createPluginCollectionContractValidators, mutatePluginCollectionInTx } from '@/app/plugins/data/collections/mutation';
import { preparePluginCollectionLogicalMutationRequestV1, type PluginCollectionLogicalValueV1 } from '@happier-dev/protocol/plugins/data/collectionLogicalCodecV1';
import { isValidPluginJsonSchemaValue } from '@happier-dev/protocol/plugins/actions/protocol-composable-schema';
import { readPluginsFeatureEnv } from '@/app/features/catalog/readFeatureEnv';
import { TELEGRAM_CHANNEL_PLUGIN_ID } from '@happier-dev/plugins-channel-telegram/hosted';
import { backfillPluginCollectionUsageTotalsInTx } from '@/app/plugins/data/collections/usageTotals';
import { openEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { openPluginCollectionPrivatePayloadV1, PluginCollectionContentEnvelopeV1Schema } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { metricAlertScenarios, metricAlertSeriesFixture } from '../../../../../packages/tests/src/testkit/metricAlertSeriesFixture';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MANAGED_SERVER_ENROLLMENT_IDENTITY_V1 } from '@happier-dev/protocol/machines/managed/enrollmentIdentityV1';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { Readable } from 'node:stream';
import { prismaRuntime } from '@/storage/prisma';
import tweetnacl from 'tweetnacl';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { admitAccountWritePolicy, sealAccountScopedBlobCiphertext, type AdmittedAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { deriveAccountMlDsa65PublicKey, signAccountMlDsa65, signPinnedInitialAccountMlDsa65Proof } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { actionSpecToActionDefinitionV1, freezeWorkflowActionContractV1 } from '@happier-dev/protocol/actions/actionCatalog';
import { ActionIdSchema } from '@happier-dev/protocol/actions/actionIds';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { AccountSettingsSchema } from '@happier-dev/protocol/account/settings/accountSettings';
import { openTeamControllerArmedWorkflowGrantV1, prepareAutomationArmingGrantV1, projectWorkflowMaterializationLaunchFacts, readRestrictedWorkflowRunClaimPlaintext } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { AccountArmedWorkflowGrantV1Schema, AutomationDefinitionDetailSchema, automationRunGrantXWingContextV1,
    createHostedChannelsArmingSigningInputV1, type AutomationArmingGrantV1, type HostedChannelsArmingRequestV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { attestTeamControllerArmingKeyV1, openMachineSecretGrantBoxV1, sealMachineSecretGrantBoxV1, signHostedRestrictedRunGrantOriginV2, signRestrictedArmingDelegationV1,
    type HostedRestrictedRunGrantOriginScopeV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { AutomationStoredWorkflowDefinitionV2ReadSchema, parseAutomationStoredWorkflowDefinitionRecipeV2, serializeAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { sealManagedMachinePresetContentV1 } from '@happier-dev/protocol/machines/managed/managedMachinePresetContentV1';
import { machinesRoutes } from '@/app/api/routes/machines/machinesRoutes';
import { signMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { registerSavedSecretResourceRoutes } from '@/app/api/routes/account/registerSavedSecretResourceRoutes';
import { createSavedSecretResourceInTx, updateSavedSecretResourceInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { homeDomainActionPathForMethod } from '@/app/api/routes/actions/homeDomainActionRoute';
import { registerAutomationV3Routes } from '@/app/api/routes/automations/registerAutomationV3Routes';
import { registerHostedDataViewRoutes } from '@/app/api/routes/automations/registerHostedDataViewRoutes';
import { HOSTED_DATA_VIEW_PUBLISH_PATH_V1, HOSTED_DATA_VIEW_REMOVE_PATH_V1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1, createPrivateBrokerDataViewArmSigningInputV1,
    type PrivateBrokerDataViewArmV1 } from '@happier-dev/protocol/dataViews/privateBrokerDataViewV1';
import { createBrokerTestDatabase } from '@/app/deployments/privateBroker/privateBroker.testFixture';
import { createPrivateDeploymentBroker, registerPrivateBrokerCredential } from '@/app/deployments/privateBroker/privateDeploymentBroker';
import { AUTOMATION_WORKER_CLAIM_HTTP_PATH } from '@/app/api/routes/automations/automationWorkerPublisher';
import { registerWorkflowRunStorageRoutes } from '@/app/api/routes/automations/registerWorkflowRunStorageRoutes';
import { WORKFLOW_RUN_STORAGE_HTTP_PATH } from '@happier-dev/protocol/workflows/workflowRunStorageV1';
import { sealWorkflowAcceptedSnapshotStoredEnvelopeV1, sealWorkflowCheckpointStoredEnvelopeV1,
    sealWorkflowProgressStoredEnvelopeV1, serializeWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows';
import { prepareVerifiedOtherResourceRecipientEnvelopeV1, projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';
import { materializeWorkflowAcceptedSnapshotFixture } from '@/testkit/workflowAcceptedSnapshot';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createSignedPluginInstallationPublisherHeader } from '@/testkit/pluginInstallationPublisherTestkit';
import { PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1 } from '@happier-dev/protocol';
import { createXWingDraft11Recipient, loadXWingDraft11 } from '@happier-dev/protocol/crypto/xWingDraft11';
import { createAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { issueHostedRestrictedInstallationBindingInTx, readArmedWorkflowStartForRunInTx, readCurrentArmedWorkflowGrantForRunInTx } from '@/app/automations/automationArmingGrant';
import { fetchAutomationAccountCurrentnessWitnessTx } from '@/app/automations/automationAccountCurrentness';
import { accountEncryptionCurrentnessSelect, projectAccountEncryptionCurrentnessFromRow } from '@/app/encryption/accountEncryptionCurrentness';
import { mutateQualifiedConnectedServiceCredential, readQualifiedConnectedAccountSourceIdentityInTx } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { setTeamCredentialAudienceInTx } from '@/app/teams/credentials/resourceAudience';
import { admitAutomationRunTx } from '@/app/automations/automationRunAdmissionService';
import { claimNextCloudAutomationRun, readHostedDataViewDeliveryForClaim, settleCloudAutomationRun, startCloudAutomationRun } from '@/app/automations/automationCloudClaimService';
import { acquireHostedChannelsDelivery, mintManagedMachineSecretUseInTx } from '@/app/account/savedSecrets/admittedSecretUse';
import { readRuntimeWorkerWakeSecretInTx, runArmedHostedDataViewAlert, runHostedDataViewDelivery } from './hostedWorkerExecution';
import { openHostedProvider } from './hostedMachineProviderEffectHost';
import { invalidateHostedDataView } from '@/app/dataViews/hostedDataViewInvalidationService';
import { AutomationTriggerIdSchema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { deriveAutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { claimAutomationRun } from '@/app/automations/automationClaimService';
import { supersedeQueuedAutomationRunsTx } from '@/app/automations/automationRunSucceeded';
import { readAutomationRunClaimEligibilityWhereInTx } from '@/app/automations/automationRunClaimEligibility';
import { cancelWorkflowRunTx, resolveAutomationWorkflowAcceptedSnapshot, resumeWorkflowRunBoundary } from '@/app/workflows/workflowRunService';
import { WORKFLOW_RUN_CIPHERTEXT_PREFIX } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { readMachineIdsMadeForOneRunInTx } from '@/app/machines/machineAccess';
import { bindPresetAcquiredMachineToAutomationRunInTx } from '@/app/machines/managed/managedWake';
import { emitHostedPresetWake } from '@/app/automations/automationScheduleWake';
import { encryptString, initEncrypt, readSealedKeyId } from '@/modules/encrypt';
import { db } from '@/storage/db';
import { inTx, type Tx } from '@/storage/inTx';
import { restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { ensurePublicProfileRenderer } from '@/testkit/publicProfileRenderer';
import * as sharpRuntime from '@/storage/blob/sharpRuntime';
import { ManagedMachineError, storeOpaquePresetLaunch } from '@/app/machines/managed/managedRows';
import { MachineRegistrationReplacementError } from '@/app/machines/applyVerifiedMachineRegistrationReplacement';
import {
    admitHostedPresetSandbox,
    enrollHostedPresetSandboxInTx,
    issueHostedPresetControllerJobCapabilityInTx,
    readHostedPresetPlacementPinInTx,
    readHostedPresetReadyPlacementInTx,
    type HostedReadyPlacementV1,
} from '@/app/machines/managed/hostedPresetController';
import { createRotatedE2eeAccount } from '@/testkit/rotatedAccount';
import { readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { acceptHostedTermsOptInInTx } from '@/app/legal/termsAcceptance';
import { readSavedSecretAudienceRecipientEnvelopeCensusInTx } from '@/app/encryption/savedSecretRecipientEnvelopeCensus';
import { openHostedPresetSnapshot } from '@/app/machines/managed/hostedMachineCleanup';
import { openMachineInstallationDataKeyEnvelopeV1 } from '@happier-dev/protocol/machines/identity/machineInstallationDataKeyV1';
import { signMachineInstallationBindingV1, signMachineInstallationBindingV2, signMachineInstallationBindingV3, verifyMachineInstallationBindingV1 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { auth } from '@/app/auth/auth';
import { deriveManagedRestrictedMachineIdV1 } from '@happier-dev/protocol/machines/enrollmentV1';
import { verifyRestrictedMachineProof } from '@/app/machines/installationProof';
import { issueRestrictedControllerEnrollmentInTx, issueRestrictedControllerMachineEnrollmentInTx, readRestrictedControllerEnrollmentInTx } from '@/app/machines/managed/restrictedControllerEnrollment';
import { reportManagedStoppedObservationInTx } from '@/app/machines/managed/managedMutations';
import { createHostedServerProviderWeb, hostedServerProviders } from './hostedServerProviderWeb.testkit';
import { createHostedSshServers } from './hostedServerSsh.testkit';
import { buildMachineProvisionerCloudInit } from '@happier-dev/plugin-sdk/machine-provisioners';
import { deriveHostedServerSshKeys } from './hostedServerSshKeys';
import { createHostedPresetSandboxProvisioner, startHostedPresetWorker } from './hostedPresetWorker';
import { answerPlatformProbe, withPreparedImage } from './hostedPlainGuest.testkit';
import { startGrowthWorker } from './growthWorker';
import { setHomeMonitor } from './homeMonitorPlacement';
import { startHomeMonitorWorker } from './homeMonitorWorker';
import { runAutomationScheduleWorkerPass } from '@/app/automations/automationScheduleWorker';
import { runAutomationNow } from '@/app/automations/automationCrudService';
import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { createProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { HAPPIER_CLOUD_PLANS_CONFIG_V1 } from '@happier-dev/protocol';

const readyPlacementReads = vi.hoisted(() => ({ count: 0 }));
vi.mock(import('@/app/machines/managed/hostedPresetController'), async importOriginal => {
    const actual = await importOriginal();
    return {
        ...actual,
        readHostedPresetReadyPlacementInTx: ((...args: Parameters<typeof actual.readHostedPresetReadyPlacementInTx>) => {
            readyPlacementReads.count += 1;
            return actual.readHostedPresetReadyPlacementInTx(...args);
        }) as typeof actual.readHostedPresetReadyPlacementInTx,
    };
});
const homeId = `srv_${'r'.repeat(32)}`;
const initialEnv = snapshotEnv();
let harness: LightSqliteHarness | undefined;

beforeEach(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'hosted-preset-ready-',
        initAuth: true,
        initEncrypt: true,
        env: { HAPPIER_SERVER_IDENTITY_ID: homeId },
    });
}, 120_000);

afterEach(async () => {

    readyPlacementReads.count = 0;
    try {
        await harness?.close();
    } finally {
        restoreEnv(initialEnv);
    }
});

const hostedSandboxLaunch = {
    provider: { pluginId: 'happier.machine.hosted', localId: 'sandbox' },
    schemaVersion: 1,
    name: 'Hosted Ready Sandbox',
    choices: {},
};

async function createHostedPreset(
    accountId: string, presetId: string, effect: 'stop' | 'delete' | 'keep' = 'stop',
    controller?: Readonly<{ machineId: string; installationId: string }>,
) {
    const app = createAuthenticatedTestApp();
    machinesRoutes(app);
    await app.ready();
    try {
        const saved = await app.inject({
            method: 'POST',
            url: '/v1/machines/presets/create',
            headers: { 'x-test-user-id': accountId },
            payload: {
                homeId,
                id: presetId,
                owner: { kind: 'account', accountId },
                ...(controller ? { controller } : {}),
                contentEncryptionMode: 'plain',
                retention: effect === 'keep' ? { kind: 'until-delete' } : { kind: 'unused', afterMs: 60_000, effect },
                wakeOnAcceptedMessage: true,
                content: {
                    t: 'plain',
                    v: {
                        v: 1,
                        name: 'Hosted Ready Sandbox',
                        // Kept until deleted: at a provider that can turn a computer off.
                        hostedProviderSecretRef: { resourceId: randomUUID(), resourceRevision: 1 }, launch: effect === 'keep' ? { ...hostedSandboxLaunch, provider: { pluginId: 'happier.machine.hetzner', localId: 'hetzner' } } : hostedSandboxLaunch,
                    },
                },
                recipients: [],
            },
        });
        expect(saved.statusCode, saved.body).toBe(200);
    } finally {
        await app.close();
    }
}

function buildWorkflowRecipe(presetId: string, templateVersion: number, controllerMachineId?: string): string {
    const encoded = serializeAutomationStoredWorkflowDefinitionRecipeV2({
        v: 2,
        templateVersion,
        triggerEvidence: null,
        workflow: {
            t: 'plain',
            v: {
                workspace: { directory: '/repo' },
                executionTarget: { kind: 'session' },
                inlineDefinition: {
                    version: 1,
                    blocks: [{
                        kind: 'action',
                        id: 'notice',
                        actionId: 'notifications.notify_me',
                        input: { message: { kind: 'literal', value: `Run v${templateVersion}` } },
                    }],
                },
            },
        },
        presetTarget: { homeId, presetId, ...(controllerMachineId ? { controllerMachineId } : {}) },
    });
    if (encoded.kind !== 'available') throw new Error('Recipe serialization failed');
    return encoded.serialized;
}

function readPlainFixtureWorkflowRecipe(presetId: string, templateVersion: number, controllerMachineId?: string) {
    const parsed = parseAutomationStoredWorkflowDefinitionRecipeV2(buildWorkflowRecipe(presetId, templateVersion, controllerMachineId));
    if (parsed.kind !== 'available' || parsed.recipe.workflow.t !== 'plain') throw new Error('Expected open fixture Workflow');
    return { ...parsed.recipe, workflow: parsed.recipe.workflow };
}

async function readFixtureAccountWritePolicy(accountId: string) {
    const currentness = projectAccountEncryptionCurrentnessFromRow(await db.account.findUniqueOrThrow({
        where: { id: accountId },
        select: accountEncryptionCurrentnessSelect,
    }));
    if (currentness?.mode !== 'e2ee' || currentness.accountScopedWriteV2At === undefined) {
        throw new Error('Expected the current E2EE Account write policy');
    }
    return admitAccountWritePolicy({ mode: currentness.mode, accountScopedWriteV2At: currentness.accountScopedWriteV2At });
}

function sealFixtureWorkflowRecipe(
    recipe: Omit<ReturnType<typeof readPlainFixtureWorkflowRecipe>, 'workflow'> & Readonly<{ workflow: Readonly<{ v: unknown }> }>,
    writePolicy: AdmittedAccountWritePolicy,
    contentRoot: Uint8Array,
) {
    return { ...recipe, workflow: { t: 'encrypted' as const, c: sealAccountScopedBlobCiphertext({
        writePolicy,
        kind: 'automation_template_payload',
        material: { type: 'contentRoot', contentRoot },
        payload: recipe.workflow.v,
        randomBytes,
    }) } };
}

describe('O-MACH Gate 2 Step 2b: ready-only HostedReadyPlacementV1, stopped-Machine reuse, and shared reconciliation', () => {
    it.each(['e2ee', 'plain'] as const)('binds a scheduled Channels arm and active lease to the exact consented destination (%s)', async mode => {
        process.env.HAPPIER_CANONICAL_SERVER_URL = 'https://self-hosted.example.test';

        await initEncrypt('test-only-legacy-key', {
            active: { id: 'channels-arm-fixture', secret: 'test-only-home-escrow-key' }, previous: [],
        }, {});
        const accountSeed = 42;
        const rotated = mode === 'e2ee' ? await createRotatedE2eeAccount({ seed: accountSeed }) : null;
        const accountId = rotated?.accountId ?? (await db.account.create({
            data: { publicKey: randomBytes(32).toString('hex'), encryptionMode: 'plain' },
        })).id;
        if (rotated) await db.account.update({ where: { id: accountId }, data: { accountScopedWriteV2At: new Date() } });
        const binding = rotated && await inTx(tx => readCurrentAccountPqBindingInTx(tx, accountId));

        const artifact = await db.artifact.create({ data: { id: randomUUID(), accountId, kind: 'fixture', bodyVersion: 1,
            header: new Uint8Array(), body: new Uint8Array(), dataEncryptionKey: new Uint8Array() } });
        const view = await db.dataView.create({ data: {
            accountId, viewArtifactId: artifact.id, sourceKind: 'analytics_view',
            sourceRef: { kind: 'analytics_view', operation: 'trend' }, revision: 1,
            hostedSourceCiphertext: Buffer.from('unused-source-fixture'), rowLimit: 1000, outputBytesLimit: 65536,
        } });
        const resourceId = randomUUID();
        const resource = await inTx(tx => createSavedSecretResourceInTx(tx, {
            accountId, resourceId, displayName: 'Fixture Telegram login', kind: 'token', encryptionMode: 'plain',
            storedContent: { t: 'plain', v: { v: 1, name: 'Fixture Telegram login', kind: 'token', value: 'test-only-login',
                hostedWorkerConsents: [{ service: 'always_on', purpose: 'telegram_automation_result' }] } },
        }));
        if (!resource.ok) throw new Error(resource.error);
        let credentialRevision = resource.value.revision;
        const replaceKey = async (value: string, consented = true) => {
            process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = 'optional';
            const replaced = await inTx(tx => updateSavedSecretResourceInTx(tx, {
                accountId, resourceId, expectedRevision: credentialRevision, displayName: 'Fixture Telegram login', kind: 'token',
                ...(mode === 'e2ee' ? { toMode: 'plain' as const } : {}),
                storedContent: { t: 'plain', v: { v: 1, name: 'Fixture Telegram login', kind: 'token', value,
                    ...(consented ? { hostedWorkerConsents: [{ service: 'always_on', purpose: 'telegram_automation_result' }] } : {}) } },
            }));
            if (!replaced.ok) throw new Error(replaced.error);
            credentialRevision = replaced.value.revision;
        };
        const connectionId = 'selected-connection';
        const destination = { connectionId, endpoint: { kind: 'direct', audience: 'direct', id: '12345' } } as const;
        const destinationDigest = computeSha256HexDigest(createCanonicalJsonSigningInput(destination));
        const condition = {
            kind: 'percent_change', series: { kind: 'result', producer: { blockId: 'data-view', scope: { kind: 'current' } }, path: [] },
            cooldownMs: 15 * 60_000, direction: 'increase', percentThreshold: 25, minAbsoluteChange: 1, minPercentChange: 0, seasonality: 'none',
        } as const;
        const connection = {
            v: 1, connectionId, providerConnectionKey: 'telegram-bot:123', providerConfigVersion: 1,
            providerConfig: { botUsername: 'FixtureBot', canReadAllGroupMessages: false },
            credentialRef: { service: { pluginId: TELEGRAM_CHANNEL_PLUGIN_ID, localId: 'telegram-bot' }, accountId: 'bot:123' },
        };
        const refs = await inTx(tx => materializePluginCollectionContractsFromManifestTx({ tx, manifest: CHANNELS_MANIFEST }));
        await db.accountPluginIntent.create({ data: {
            accountId, pluginId: CHANNELS_MANIFEST.id, desiredVersion: CHANNELS_MANIFEST.version, enabled: true,
            offlineUiHosting: 'disabled', writableCollections: [...refs],
        } });
        await db.accountPluginRelease.create({ data: {
            accountId, pluginId: CHANNELS_MANIFEST.id, version: CHANNELS_MANIFEST.version,
            archiveDigestSha256: `sha256:${'a'.repeat(64)}`, normalizedManifest: CHANNELS_MANIFEST,
            collectionContracts: [...refs], uiSlots: [],
        } });
        await inTx(async tx => {
            await preparePluginCollectionWritableContractsTx({ tx, accountId, pluginId: CHANNELS_MANIFEST.id, contracts: refs });
            await backfillPluginCollectionUsageTotalsInTx({ tx, accountId });
        });
        const contract = await db.pluginCollectionContract.findFirstOrThrow({
            where: { pluginId: CHANNELS_MANIFEST.id, collectionId: 'channel-state' },
        });
        const routingIdentityKey = encodeBase64(randomBytes(32), 'base64url');
        if (mode === 'plain') {
            const materialized = readMaterializedPluginCollectionContract(contract);
            const validate = createPluginCollectionContractValidators(materialized).logicalRowValidator();
            const { connectionId: _connectionId, v: _v, ...providerFields } = connection;
            const state = preparePluginCollectionLogicalMutationRequestV1({
                contract: materialized, encryptionMode: 'plain', material: null, writePolicy: null, randomBytes, absenceEpoch: 0,
                isValidLogicalValue: (value: PluginCollectionLogicalValueV1): value is PluginCollectionLogicalValueV1 =>
                    isValidPluginJsonSchemaValue(validate, value),
                operations: [{ kind: 'put', expectedRevision: 'absent', value: {
                    id: connectionId, 'connection-id': connectionId, 'record-kind': 'connection', v: 1,
                    'created-at': 1, 'updated-at': 1,
                    payload: {
                        ...providerFields, providerPluginId: TELEGRAM_CHANNEL_PLUGIN_ID, providerContributionSelection: { contributionId: 'bot' },
                        providerSetupInput: {}, configurationRevision: 1, transportOrigin: { serverIdentityId: homeId, machineId: randomUUID() },
                        transport: { kind: 'checkpointedPull' }, overlapSafety: 'safe', replayContinuity: 'checkpointed',
                        outboundTextLimit: { maximum: 4096, unit: 'unicodeCodePoints' }, routingIdentityKey,
                        integrationPrincipal: { id: 'telegram:fixture' }, authorityEpoch: 1, enabled: true, deletionState: 'none',
                        pendingOldTransportStop: null, historyGap: null, providerReadiness: null, pollFailure: null,
                    },
                } }],
            });
            if (state.status !== 'prepared') throw new Error(`Invalid Channels state fixture: ${state.reason}`);
            const result = await inTx(tx => mutatePluginCollectionInTx({
                tx, accountId, request: state.request, authentication: undefined,
                deployment: readPluginsFeatureEnv(process.env).collectionLimits,
            }));
            expect(result.status).toBe('updated');
        }
        const connectionRow = mode === 'plain'
            ? await db.pluginCollectionRow.findFirstOrThrow({ where: { accountId, contractId: contract.id, rowId: connectionId } })
            : await db.pluginCollectionRow.create({ data: {
            accountId, pluginId: contract.pluginId, collectionId: contract.collectionId, rowId: connectionId,
            schemaVersion: contract.schemaVersion, revision: 1, contractId: contract.id,
            contractDigest: contract.contractDigest, contentEnvelope: { t: 'encrypted', c: 'fixture' },
        } });
        const automationId = randomUUID();
        const buildArm = (templateVersion: number): HostedChannelsArmingRequestV1 => {
            if (!binding) throw new Error('Expected the current Account binding');
            return {
                v: 1 as const, homeId, automationId, templateVersion, armingGrantId: randomUUID(),
                issuerMode: 'hosted_escrow' as const,
                resources: [{ kind: 'savedSecret' as const, ownerAccountId: accountId, resourceId, resourceRevision: credentialRevision }],
                hostedDelivery: { dataViewId: view.id, dataViewRevision: view.revision, connectionId,
                    connectionRevision: connectionRow.revision, destinationDigest },
                hostedMaterial: { connection, destination, condition, custody: { routingIdentityKey } },
            };
        };
        const signArm = async (grant: HostedChannelsArmingRequestV1) => {
            if (!binding) throw new Error('Expected the current Account binding');
            const recoverySecret = new Uint8Array(32).fill(accountSeed + 12);
            try {
                const accountSignature = await signPinnedInitialAccountMlDsa65Proof({
                    message: createHostedChannelsArmingSigningInputV1(accountId, grant),
                    accountMlDsa65Pk: binding.binding.mlDsa65Pk, recoverySecret, randomBytes,
                });
                if (!accountSignature) throw new Error('Expected the installed Account signature');
                return { ...grant, accountSignature };
            } finally {
                recoverySecret.fill(0);
            }
        };
        const unsignedArm = rotated ? buildArm(1) : undefined;
        const restrictedArmingGrant = unsignedArm && await signArm(unsignedArm);
        await withAuthenticatedTestApp(app => {
            registerAutomationV3Routes(app);
            registerHostedDataViewRoutes(app);
        }, async app => {
            const prepare = (selected: unknown, credentialResourceId = resourceId) => app.inject({
                method: 'POST', url: '/v3/data-views/hosted/delivery/prepare',
                headers: { 'x-test-user-id': accountId }, payload: { destination: selected, credentialResourceId },
            });
            const prepared = await prepare(destination);
            expect(prepared.statusCode, prepared.body).toBe(200);
            const { binding: preparedBinding, connectionContract } = prepared.json();
            expect(preparedBinding).toEqual({ connectionId, connectionRevision: connectionRow.revision,
                destinationDigest, credentialResourceId: resourceId, credentialRevision: resource.value.revision });
            expect(connectionContract).toEqual({ pluginId: contract.pluginId, collectionId: contract.collectionId,
                schemaVersion: contract.schemaVersion, contractDigest: contract.contractDigest });
            expect(prepared.body).not.toContain('test-only-login');
            const unavailable = await prepare({ ...destination, connectionId: randomUUID() });
            expect(unavailable.statusCode, unavailable.body).toBe(409);
            expect(unavailable.json()).toEqual({ ok: false, code: 'offline_delivery_destination_mismatch' });
            const unconsented = await prepare(destination, randomUUID());
            expect(unconsented.statusCode, unconsented.body).toBe(409);
            expect(unconsented.json()).toEqual({ ok: false, code: 'offline_delivery_requires_home_custody' });
            const triggerId = randomUUID();
            const arm = (dataViewId = view.id, grant: HostedChannelsArmingRequestV1 | undefined = restrictedArmingGrant) => app.inject({ method: 'POST', url: '/v3/automations',
                headers: { 'x-test-user-id': accountId }, payload: {
                    automationId, name: 'Fixture hosted analytics alert', enabled: true,
                    cloudDataView: { dataViewId, revision: view.revision },
                    observationOnly: { kind: 'observationOnly', templateVersion: 1,
                        ...(rotated ? {} : { hostedDataViewAlert: { destination, condition } }) },
                    triggers: [{ triggerId, trigger: { kind: 'schedule', enabled: true,
                        schedule: { kind: 'interval', everyMs: 15 * 60_000, scheduleExpr: null, timezone: null } } }],
                    ...(grant === undefined ? {} : { restrictedArmingGrant: grant }),
                } });
            const consent = (digest: string) => db.dataView.update({ where: { id: view.id }, data: {
                sourceRef: { kind: 'analytics_view', deliveryBinding: { ...preparedBinding, destinationDigest: digest } },
            } });
            {
                const absent = await arm();
                expect(absent.statusCode, absent.body).toBe(400);
                expect(absent.json()).toEqual({ error: 'automation_resource_consent_required' });
                await consent(computeSha256HexDigest('different-destination'));
                const mismatched = await arm();
                expect(mismatched.statusCode, mismatched.body).toBe(400);
                expect(mismatched.json()).toEqual({ error: 'automation_resource_consent_required' });
                expect(await db.automation.findUnique({ where: { id: automationId } })).toBeNull();
            }
            await consent(destinationDigest);
            const wrongView = await arm(randomUUID());
            expect(wrongView.statusCode, wrongView.body).toBe(400);
            if (unsignedArm) {
                const unsigned = await arm(view.id, unsignedArm);
                expect(unsigned.statusCode, unsigned.body).toBe(400);
                expect(unsigned.json()).toEqual({ error: 'automation_rearm_required' });
                expect(await db.automation.findUnique({ where: { id: automationId } })).toBeNull();
            }
            const armed = await arm();
            expect(armed.statusCode, armed.body).toBe(200);
            const retainedDefinition = await db.automation.findUniqueOrThrow({ where: { id: automationId },
                select: { templateCiphertext: true, armedWorkflowGrant: true },
            });
            const observationOnly = JSON.parse(retainedDefinition.templateCiphertext);
            if (rotated) {
                expect(observationOnly).not.toHaveProperty('hostedDataViewAlert');
                const arm = retainedDefinition.armedWorkflowGrant;
                expect(arm).toMatchObject({ issuerMode: 'hosted_escrow', sealedContent: expect.any(String) });
                expect(arm).not.toHaveProperty('hostedDelivery.expiresAtMs');
                expect(arm).not.toHaveProperty('accountSignature');
                expect(typeof arm === 'object' && arm && 'sealedContent' in arm && typeof arm.sealedContent === 'string'
                    ? readSealedKeyId(decodeBase64(arm.sealedContent)) : undefined).toBe('channels-arm-fixture');
                expect(JSON.stringify(arm)).not.toContain(routingIdentityKey);
                expect(armed.body).not.toContain(routingIdentityKey);
                expect(await db.accountLegalAcceptance.count({ where: { accountId, context: 'hosted_secret_delegation' } })).toBe(0);
            } else {
                expect(observationOnly).toMatchObject({ hostedDataViewAlert: { condition, destination } });
            }
            const rejoined = await arm();
            expect(rejoined.statusCode, rejoined.body).toBe(200);
            expect((await db.automation.findUniqueOrThrow({ where: { id: automationId },
                select: { armedWorkflowGrant: true },
            })).armedWorkflowGrant).toEqual(retainedDefinition.armedWorkflowGrant);
            const headers = { 'x-test-user-id': accountId };
            const reviewDelivery = async (enabled: boolean) => {
                const review = await app.inject({ method: 'GET', url: `/v3/automations/${automationId}?dataViewReview=1`, headers });
                expect(review.statusCode, review.body).toBe(200);
                const detail = AutomationDefinitionDetailSchema.parse(review.json());
                expect(detail.enabled).toBe(enabled);
                expect(detail.hostedDataViewDeliveryReview).toEqual({
                    kind: 'delivery', target: { dataViewId: view.id, revision: view.revision },
                    series: { kind: 'alert', seasonality: condition.seasonality },
                });
                expect(review.body).not.toContain(routingIdentityKey);
                expect(review.body).not.toContain('test-only-login');
                return detail;
            };
            const active = await reviewDelivery(true);
            const paused = await app.inject({ method: 'PUT', url: `/v3/automations/${automationId}`, headers, payload: {
                expectedTemplateVersion: active.templateVersion,
                name: active.name, description: active.description, enabled: false,
                assignments: [], removedTriggers: [],
                triggers: [{ kind: 'existing', triggerId, expectedRevision: active.triggers[0].revision, enabled: false }],
            } });
            expect(paused.statusCode, paused.body).toBe(200);
            const pausedDetail = await reviewDelivery(false);
            const pausedTrigger = pausedDetail.triggers[0];
            if (pausedTrigger?.kind !== 'schedule' || pausedTrigger.schedule.kind !== 'interval') {
                throw new Error('Expected the retained interval schedule');
            }
            const intervalStartsAt = Date.now() + pausedTrigger.schedule.everyMs;
            const resumed = await app.inject({ method: 'PUT', url: `/v3/automations/${automationId}`, headers, payload: {
                expectedTemplateVersion: pausedDetail.templateVersion,
                name: pausedDetail.name, description: pausedDetail.description, enabled: true,
                cloudDataView: { dataViewId: view.id, revision: view.revision },
                assignments: [], removedTriggers: [],
                triggers: [{ kind: 'existing', triggerId, expectedRevision: pausedTrigger.revision,
                    enabled: true, intervalStartsAt, trigger: { kind: 'schedule', advanceRevision: true, schedule: pausedTrigger.schedule } }],
            } });
            expect(resumed.statusCode, resumed.body).toBe(200);
            const resumedDetail = await reviewDelivery(true);
            expect(resumedDetail.triggers[0]).toMatchObject({ enabled: true, revision: pausedTrigger.revision + 1, nextRunAt: intervalStartsAt });
            const sourceOnlyId = randomUUID();
            const sourceOnlyTriggerId = randomUUID();
            const sourceOnly = await app.inject({ method: 'POST', url: '/v3/automations',
                headers: { 'x-test-user-id': accountId }, payload: {
                    automationId: sourceOnlyId, name: 'Source-only automation', enabled: true,
                    cloudDataView: { dataViewId: view.id, revision: view.revision },
                    observationOnly: { kind: 'observationOnly', templateVersion: 1 },
                    triggers: [{ triggerId: sourceOnlyTriggerId, trigger: { kind: 'schedule', enabled: true,
                        schedule: { kind: 'interval', everyMs: 15 * 60_000, scheduleExpr: null, timezone: null } } }],
                } });
            expect(sourceOnly.statusCode, sourceOnly.body).toBe(200);
            const providerRequests: unknown[] = [];
            const providerMethods: string[] = [];
            const providerLogins = new Set<string>();
            const documentRequests: FormData[] = [];
            let retryOnFirstSend = mode === 'plain';
            let retryResponseAt = 0;
            const fetchTelegram: typeof fetch = async (url, init) => {
                const endpoint = new URL(String(url));
                expect(endpoint.origin).toBe('https://api.telegram.org');
                const method = endpoint.pathname.split('/').at(-1) ?? '';
                providerMethods.push(method);
                providerLogins.add(endpoint.pathname.split('/')[1] ?? '');
                if (method === 'getMe') return Response.json({
                    ok: true, result: { id: 123, is_bot: true, first_name: 'Fixture bot', username: 'FixtureBot' },
                });
                if (method === 'sendDocument') {
                    documentRequests.push(await new Response(init?.body, { headers: init?.headers }).formData());
                    return Response.json({ ok: true, result: { message_id: 124 } });
                }
                expect(method).toBe('sendMessage');
                providerRequests.push(await new Response(init?.body).json());
                if (retryOnFirstSend) {
                    retryOnFirstSend = false;
                    retryResponseAt = Date.now();
                    return Response.json({ ok: false, error_code: 429, parameters: { retry_after: 1 } }, { status: 429 });
                }
                return Response.json({ ok: true, result: { message_id: 123 } });
            };
            if (mode === 'plain') {
                await ensurePublicProfileRenderer();
                const bucketMs = 86_400_000;
                const due = Date.now() - 1_000;
                const until = Math.floor(due / bucketMs) * bucketMs;
                const daily = metricAlertSeriesFixture(metricAlertScenarios[0], until);
                const alertCondition = {
                    kind: 'anomaly', series: condition.series, cooldownMs: condition.cooldownMs, ...daily.policy,
                } as const;
                const viewSource = await inTx(tx => createProjectSourceInTx(tx, accountId, {
                    serverId: homeId, requestKey: randomUUID(), name: 'Alert analytics source', audience: [],
                }));
                if (!viewSource.ok) throw new Error(viewSource.error);
                const machine = await db.machine.create({ data: { id: randomUUID(), accountId, metadata: 'offline' } });
                const content = await db.artifact.create({ data: { id: randomUUID(), accountId, kind: 'fixture', bodyVersion: 1,
                    header: decodeBase64(encodePlainArtifactStoredContent({ kind: 'fixture' })),
                    body: decodeBase64(encodePlainArtifactStoredContent({})),
                    dataEncryptionKey: decodeBase64(ARTIFACT_PLAIN_DATA_KEY_MARKER),
                } });
                const environment = await db.deploymentEnvironment.create({ data: {
                    contentArtifactId: content.id, contentHeaderVersion: 1, contentBodyVersion: 1, projectSourceId: viewSource.source.id,
                    createdByAccountId: accountId, controllerMachineId: machine.id, purpose: 'standard', protection: 'nonProduction',
                    deployerMode: 'managers', telemetryEventsEnabled: true,
                } });
                const since = until - 2 * bucketMs;
                const definition = { operation: 'trend' as const, measure: 'events' as const,
                    input: { serverId: homeId, environmentId: environment.id, since, until, bucketMs } };
                await db.dataView.update({ where: { id: view.id }, data: {
                    hostedSourceCiphertext: encryptString(['storage', 'dataViews', accountId, view.id], JSON.stringify(definition)),
                } });
                vi.stubEnv('HAPPIER_HOSTED_ANALYTICS_CLICKHOUSE_URL', 'http://clickhouse.test:8123');
                const brokerOrigin = 'https://private-broker.invalid';
                const submissionToken = randomBytes(32).toString('base64url');
                const brokerBinding = { brokerId: 'data-view-broker', homeId, accountId,
                    tenantId: accountId, projectId: environment.projectSourceId, resourceId: 'broker:analytics', resourceRevision: 1 };
                const signingSeed = randomBytes(32);
                const proofLifetimeMs = 60_000;
                const brokerStorage = await createBrokerTestDatabase();
                let broker: Awaited<ReturnType<typeof createPrivateDeploymentBroker>> | undefined;
                const enrollSchedule = async (id: string, dataViewId: string, series: PrivateBrokerDataViewArmV1['series'],
                    schedule: PrivateBrokerDataViewArmV1['schedule'] = { kind: 'once', scheduledAt: due }, startsAt = due,
                    triggerRevision?: number) => {
                    if (!broker) throw new Error('Expected the private Data View broker');
                    const trigger = await db.automationTrigger.findFirstOrThrow({ where: { automationId: id } });
                    const issuedAt = Date.now();
                    const request: PrivateBrokerDataViewArmV1 = { ...brokerBinding, operation: 'dataView.arm',
                        issuedAt, expiresAt: issuedAt + proofLifetimeMs, automationId: id, triggerId: trigger.id,
                        triggerRevision: triggerRevision ?? trigger.revision, dataViewId, dataViewRevision: 1,
                        schedule, startsAt, series,
                        source: { kind: 'analytics_view', definition } };
                    const signature = encodeBase64(await signAccountMlDsa65(
                        createPrivateBrokerDataViewArmSigningInputV1(request), signingSeed, randomBytes), 'base64url');
                    const reply = await broker.app.inject({ method: 'POST', url: PRIVATE_BROKER_DATA_VIEW_PRIVATE_ARM_HTTP_PATH_V1,
                        headers: { authorization: `Bearer ${submissionToken}` }, payload: { request, signature } });
                    expect(reply.json()).toEqual({ ok: true });
                };
                vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN', brokerOrigin);
                vi.stubEnv('HAPPIER_PRIVATE_DEPLOYMENT_BROKER_SUBMIT_TOKEN', submissionToken);
                vi.stubEnv('HAPPIER_PLANS__CONFIG', JSON.stringify(HAPPIER_CLOUD_PLANS_CONFIG_V1));
                await db.account.update({ where: { id: accountId }, data: { plan: 'pro', planSource: 'manual' } });
                const crawlOwner = await db.account.create({ data: {
                    publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro', planSource: 'manual',
                } });
                const siteId = randomUUID();
                expect(await createHostedGrowthStore(crawlOwner.id).createPlacement(siteId, { kind: 'cloud' })).toMatchObject({ ok: true });
                const crawl = await db.automation.create({ data: { accountId: crawlOwner.id, name: 'Held crawl',
                    templateCiphertext: 'opaque-seo-definition', templateVersion: 1, cloudSiteId: siteId, cloudJobKind: 'seo_crawl',
                    cloudGrowthTarget: { jobKind: 'seo_crawl', siteId, baseUrl: 'http://93.184.216.34', maxPages: 1 },
                } });
                const crawlRun = await runAutomationNow({ accountId: crawlOwner.id, automationId: crawl.id });
                if (!crawlRun) throw new Error('Expected the crawl to be admitted');
                let releaseCrawl!: () => void;
                const heldCrawl = new Promise<void>(resolve => { releaseCrawl = resolve; });
                let crawlEntered = false;
                const crawlNetwork = vi.spyOn(http, 'request').mockImplementation(((options: http.RequestOptions, receive: (result: unknown) => void) =>
                    Object.assign(new EventEmitter(), { end() {
                        crawlEntered = true;
                        void heldCrawl.then(() => receive(Object.assign(Readable.from(
                            options.path === '/' ? [Buffer.from('<title>Held crawl</title>')] : []), {
                            statusCode: options.path === '/' ? 200 : 404, headers: {},
                        })));
                    } })) as typeof http.request);
                let analyticsReads = 0;
                let analyticsRows = daily.rows;
                const undisplayedActorCount = 998_877;
                vi.stubGlobal('fetch', async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
                    const address = new URL(String(url));
                    if (address.origin === brokerOrigin && broker) {
                        const reply = await broker.app.inject({ method: 'POST', url: address.pathname,
                            headers: Object.fromEntries(new Headers(init?.headers)), payload: String(init?.body) });
                        return new Response(reply.body, { status: reply.statusCode });
                    }
                    if (address.origin === 'https://api.telegram.org') return fetchTelegram(url, init);
                    expect(address.origin).toBe('http://clickhouse.test:8123');
                    const sql = String(address.searchParams.get('query') ?? init?.body).trim();
                    if (sql.startsWith('CREATE TABLE') || sql.startsWith('ALTER TABLE')) return new Response();
                    expect(sql).toContain('grouping(bucket)');
                    analyticsReads++;
                    const requestedSince = Number(address.searchParams.get('param_since'));
                    const requestedUntil = Number(address.searchParams.get('param_until'));
                    const rows = analyticsRows.filter(({ period }) => period.to > requestedSince && period.from < requestedUntil);
                    return new Response([
                        { isTotal: 1, bucket: 0, events: rows.reduce((sum, { value }) => sum + value, 0), actors: 0 },
                        ...rows.map(({ period, value }) =>
                            ({ isTotal: 0, bucket: period.from, events: value, actors: undisplayedActorCount })),
                    ].map(row => JSON.stringify(row)).join('\n'));
                });
                const dispatch = startGrowthWorker({ env: { ...process.env, HAPPIER_GROWTH_WORKER_CONCURRENCY: '1' } });
                try {
                    const { publicKey, secretKey: privateKey } = await createXWingDraft11Recipient(randomBytes(32));
                    await registerPrivateBrokerCredential(brokerStorage.url, { binding: brokerBinding, proofLifetimeMs,
                        target: { kind: 'analytics_view', environmentId: environment.id },
                        dataViewSigningPublicKey: encodeBase64(await deriveAccountMlDsa65PublicKey(signingSeed), 'base64url') });
                    broker = await createPrivateDeploymentBroker({ databaseUrl: brokerStorage.url, brokerId: brokerBinding.brokerId,
                        submissionTokens: [{ homeId, token: submissionToken }], key: { keyId: 'test-view-key', publicKey, privateKey },
                        analyticsEnv: process.env });
                    await vi.waitFor(async () => {
                        const held = await db.automationRun.findUniqueOrThrow({ where: { id: crawlRun.id },
                            select: { state: true, errorCode: true, attempt: true } });
                        expect(crawlEntered, JSON.stringify(held)).toBe(true);
                    });
                    const dispatchedId = randomUUID();
                    const scheduled = await app.inject({ method: 'POST', url: '/v3/automations',
                        headers: { 'x-test-user-id': accountId }, payload: {
                            automationId: dispatchedId, name: 'Dispatched alert', enabled: true,
                            cloudDataView: { dataViewId: view.id, revision: view.revision },
                            observationOnly: { kind: 'observationOnly', templateVersion: 1, hostedDataViewAlert: { destination, condition: alertCondition } },
                            triggers: [{ triggerId: randomUUID(), trigger: { kind: 'schedule', enabled: true,
                                schedule: { kind: 'once', scheduledAt: due } } }],
                        } });
                    expect(scheduled.statusCode, scheduled.body).toBe(200);
                    await enrollSchedule(dispatchedId, view.id, { kind: 'alert', seasonality: alertCondition.seasonality });
                    expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
                    const run = await db.automationRun.findFirstOrThrow({ where: { automationId: dispatchedId } });
                    await new Promise(resolve => setTimeout(resolve, 100));
                    expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.id } })).toMatchObject({
                        state: 'queued', claimedByWorkerId: null, attempt: 0,
                        accountId, occurrenceKey: expect.any(String),
                    });
                    expect(analyticsReads).toBe(0);
                    expect(providerMethods).toEqual([]);

                    releaseCrawl();
                    const deferred = await vi.waitFor(async () => {
                        const current = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
                        expect(current.attempt).toBe(1);
                        expect(current.state).toBe('queued');
                        return current;
                    }, { timeout: 3_000 });
                    expect(deferred).toMatchObject({ finishedAt: null, occurrenceKey: run.occurrenceKey });
                    expect(deferred.dueAt.getTime()).toBeGreaterThanOrEqual(retryResponseAt + 1_000);
                    expect(providerMethods).toEqual(['getMe', 'sendMessage']);
                    const settled = await vi.waitFor(async () => {
                        const current = await db.automationRun.findUniqueOrThrow({ where: { id: run.id } });
                        expect(current.finishedAt).not.toBeNull();
                        return current;
                    }, { timeout: 5_000 });
                    expect(settled).toMatchObject({ state: 'succeeded', errorCode: null, attempt: 2,
                        hostedDataViewDeliveryOutcome: 'delivered', dataViewResultRowCount: daily.rows.length,
                    });
                    expect((await db.automationRun.findUniqueOrThrow({ where: { id: crawlRun.id } })).state).toBe('succeeded');
                    await runAutomationScheduleWorkerPass({ now: new Date() });
                    expect(await db.automationRun.count({ where: { automationId: dispatchedId } })).toBe(1);
                    expect(await db.automationRunEvent.count({ where: { runId: run.id, type: 'run_succeeded' } })).toBe(1);
                    expect(analyticsReads).toBe(1);
                    expect(providerMethods.splice(0)).toEqual(['getMe', 'sendMessage', 'getMe', 'sendMessage']);
                    const [firstRequest, retryRequest] = providerRequests.splice(0);
                    expect(firstRequest).toMatchObject({ chat_id: destination.endpoint.id });
                    expect(retryRequest).toEqual(firstRequest);

                    const consentBinding = { connectionId, connectionRevision: connectionRow.revision,
                        destinationDigest, credentialResourceId: resourceId, credentialRevision: resource.value.revision };
                    const reportViewId = randomUUID();
                    const publishDigest = (id: string, cloudMayReadSource: boolean) => app.inject({
                        method: 'POST', url: HOSTED_DATA_VIEW_PUBLISH_PATH_V1,
                        headers: { 'x-test-user-id': accountId }, payload: {
                            id, viewArtifactId: artifact.id, viewRevision: 1, deliveryIntent: 'digest',
                            consent: { cloudMayReadSource, deliveryBinding: consentBinding },
                            sourceJson: JSON.stringify({ kind: 'analytics_view', definition: {
                                operation: 'trend', measure: 'events', input: { serverId: homeId, environmentId: environment.id, since, until, bucketMs },
                            } }),
                        },
                    });
                    const admitted = await publishDigest(reportViewId, true);
                    expect(admitted.statusCode, admitted.body).toBe(200);
                    const ineligibleViewId = randomUUID();
                    const refused = await publishDigest(ineligibleViewId, false);
                    expect(refused.statusCode, refused.body).toBe(403);
                    expect(refused.json()).toEqual({ ok: false, code: 'data_view_consent_required' });
                    const scheduleDigest = (id: string, dataViewId: string,
                        schedule: PrivateBrokerDataViewArmV1['schedule'] = { kind: 'once', scheduledAt: due }) => app.inject({
                        method: 'POST', url: '/v3/automations', headers: { 'x-test-user-id': accountId }, payload: {
                            automationId: id, name: 'Scheduled View digest', enabled: true,
                            cloudDataView: { dataViewId, revision: 1 },
                            observationOnly: { kind: 'observationOnly', templateVersion: 1, hostedDataViewDigest: { destination } },
                            triggers: [{ triggerId: randomUUID(), trigger: { kind: 'schedule', enabled: true,
                                schedule } }],
                        },
                    });
                    const deniedSchedule = await scheduleDigest(randomUUID(), ineligibleViewId);
                    expect(deniedSchedule.statusCode, deniedSchedule.body).toBe(400);
                    const settledIngress = async () => (await db.hostedUsageBucket.aggregate({
                        where: { ownerKind: 'account', ownerId: accountId, metric: 'hosted_ingress_events' },
                        _sum: { settled: true },
                    }))._sum.settled ?? 0;
                    const startingIngress = await settledIngress();
                    const reportAutomationId = randomUUID();
                    const acceptedSchedule = await scheduleDigest(reportAutomationId, reportViewId);
                    expect(acceptedSchedule.statusCode, acceptedSchedule.body).toBe(200);
                    await enrollSchedule(reportAutomationId, reportViewId, { kind: 'digest' });
                    await runAutomationScheduleWorkerPass({ now: new Date() });
                    const reportRun = await vi.waitFor(async () => {
                        const current = await db.automationRun.findFirstOrThrow({ where: { automationId: reportAutomationId } });
                        expect(current.finishedAt, JSON.stringify({
                            state: current.state, error: current.errorCode, reads: analyticsReads, providerMethods,
                        })).not.toBeNull();
                        return current;
                    }, { timeout: 30_000 }); // The first Home report render loads the bundled renderer and Sharp.
                    expect(reportRun, JSON.stringify({ analyticsReads, providerMethods, documents: documentRequests.length })).toMatchObject({
                        state: 'succeeded', hostedDataViewDeliveryOutcome: 'delivered', dataViewResultRowCount: 2, errorCode: null,
                    });
                    await runAutomationScheduleWorkerPass({ now: new Date() });
                    expect(await db.automationRun.count({ where: { automationId: reportAutomationId } })).toBe(1);
                    expect(await db.automationRunEvent.count({ where: { runId: reportRun.id, type: 'run_succeeded' } })).toBe(1);
                    expect(analyticsReads).toBe(2);
                    expect(documentRequests).toHaveLength(1);
                    expect(documentRequests[0]?.get('chat_id')).toBe(destination.endpoint.id);
                    expect(providerMethods).toEqual(['getMe', 'sendDocument']);
                    expect(await settledIngress() - startingIngress).toBe(1);
                    const document = documentRequests[0]?.get('document');
                    expect(document).toBeInstanceOf(Blob);
                    const html = await (document as Blob).text();
                    expect(html).toContain('data:image/png;base64,');
                    expect(html).not.toContain('Unique actors');
                    expect(html).not.toContain(String(undisplayedActorCount));

                    // A report that can't be drawn never reached the chat, so its Run says "not delivered".
                    const brokenDrawing = vi.spyOn(sharpRuntime, 'loadSharp').mockRejectedValue(new Error('No image library'));
                    const undrawnId = randomUUID();
                    const undrawn = await scheduleDigest(undrawnId, reportViewId);
                    expect(undrawn.statusCode, undrawn.body).toBe(200);
                    await enrollSchedule(undrawnId, reportViewId, { kind: 'digest' });
                    await runAutomationScheduleWorkerPass({ now: new Date() });
                    await vi.waitFor(async () => {
                        expect(await db.automationRun.findFirstOrThrow({ where: { automationId: undrawnId } }))
                            .toMatchObject({ state: 'failed', errorCode: 'hosted_data_view_digest_not_delivered' });
                    }, { timeout: 10_000 });
                    brokenDrawing.mockRestore();
                    expect(documentRequests).toHaveLength(1);

                    const intervalId = randomUUID();
                    const intervalSchedule = { kind: 'interval', everyMs: 15 * 60_000, scheduleExpr: null, timezone: null } as const;
                    vi.useFakeTimers({ toFake: ['Date'] });
                    try {
                        vi.setSystemTime(Date.now() - 2 * intervalSchedule.everyMs);
                        const interval = await scheduleDigest(intervalId, reportViewId, intervalSchedule);
                        expect(interval.statusCode, interval.body).toBe(200);
                        const intervalTrigger = await db.automationTrigger.findFirstOrThrow({ where: { automationId: intervalId } });
                        const firstDue = intervalTrigger.nextRunAt?.getTime();
                        if (firstDue === undefined) throw new Error('Expected the first interval cursor');
                        await enrollSchedule(intervalId, reportViewId, { kind: 'digest' }, intervalSchedule, firstDue);
                        // Settle between signed timestamps, so completion-based advancement goes off cadence.
                        vi.setSystemTime(firstDue + 1_000);
                        const runDueInterval = async () => {
                            await runAutomationScheduleWorkerPass({ now: new Date() });
                            return vi.waitFor(async () => {
                                const occurrence = await db.automationRun.findFirstOrThrow({
                                    where: { automationId: intervalId }, orderBy: { causeScheduledFor: 'desc' },
                                });
                                expect(occurrence.finishedAt).not.toBeNull();
                                return occurrence;
                            }, { timeout: 10_000 });
                        };
                        const first = await runDueInterval();
                        expect(first).toMatchObject({ state: 'succeeded', causeScheduledFor: new Date(firstDue) });
                        const advanced = await db.automationTrigger.findUniqueOrThrow({ where: { id: intervalTrigger.id } });
                        if (!advanced.nextRunAt) throw new Error('Expected the second interval cursor');
                        vi.setSystemTime(advanced.nextRunAt);
                        const second = await runDueInterval();
                        expect(second.id).not.toBe(first.id);
                        expect(second).toMatchObject({ state: 'succeeded', errorCode: null,
                            causeScheduledFor: new Date(firstDue + intervalSchedule.everyMs) });
                    } finally {
                        vi.useRealTimers();
                    }
                    // Move through complete source periods while the real worker and HTTP routes stay active.
                    vi.useFakeTimers({ toFake: ['Date'] });
                    try {
                        const alertId = randomUUID();
                        const alertTriggerId = randomUUID();
                        const firstDue = until - 3 * bucketMs;
                        const parkedDue = firstDue + bucketMs;
                        const resumeDue = parkedDue + bucketMs;
                        const crossingDue = resumeDue + bucketMs;
                        const schedule = { kind: 'interval', everyMs: bucketMs, scheduleExpr: null, timezone: null } as const;
                        const cloudDataView = { dataViewId: view.id, revision: view.revision };
                        const threshold = { kind: 'threshold', series: condition.series, seasonality: 'none',
                            direction: 'above', threshold: 15, cooldownMs: condition.cooldownMs } as const;
                        const brokerSeries = { kind: 'alert', seasonality: threshold.seasonality } as const;
                        analyticsRows = [
                            { period: { from: firstDue - bucketMs, to: firstDue }, value: 20 },
                            { period: { from: firstDue, to: parkedDue }, value: 20 },
                            { period: { from: parkedDue, to: resumeDue }, value: 10 },
                            { period: { from: resumeDue, to: crossingDue }, value: 20 },
                        ];
                        const alertRuns = () => db.automationRun.count({ where: { automationId: alertId } });
                        const createAlert = async () => {
                            vi.setSystemTime(firstDue - 1_000);
                            const reply = await app.inject({ method: 'POST', url: '/v3/automations', headers, payload: {
                                automationId: alertId, name: 'Parked alert', enabled: true, cloudDataView,
                                observationOnly: { kind: 'observationOnly', templateVersion: 1,
                                    hostedDataViewAlert: { destination, condition: threshold } },
                                triggers: [{ triggerId: alertTriggerId, intervalStartsAt: firstDue,
                                    trigger: { kind: 'schedule', enabled: true, schedule } }],
                            } });
                            expect(reply.statusCode, reply.body).toBe(200);
                            await enrollSchedule(alertId, view.id, brokerSeries, schedule, firstDue);
                        };
                        const changeAlert = async (enabled: boolean, startsAt?: number) => {
                            const url = `/v3/automations/${alertId}`;
                            const detail = AutomationDefinitionDetailSchema.parse((await app.inject({ method: 'GET', url, headers })).json());
                            const trigger = detail.triggers[0];
                            if (startsAt !== undefined) {
                                await enrollSchedule(alertId, view.id, brokerSeries, schedule, startsAt, trigger.revision + 1);
                            }
                            const reply = await app.inject({ method: 'PUT', url, headers, payload: {
                                expectedTemplateVersion: detail.templateVersion, name: detail.name, description: detail.description, enabled,
                                assignments: [], removedTriggers: [], ...(enabled ? { cloudDataView } : {}),
                                triggers: [{ kind: 'existing', triggerId: alertTriggerId, expectedRevision: trigger.revision, enabled,
                                    ...(startsAt === undefined ? {} : { intervalStartsAt: startsAt, trigger: { kind: 'schedule', schedule, advanceRevision: true } }) }],
                            } });
                            expect(reply.statusCode, reply.body).toBe(200);
                        };
                        const settleAlert = async (scheduledFor: number) => {
                            vi.setSystemTime(scheduledFor);
                            expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
                            await vi.waitFor(async () => {
                                expect(await db.automationRun.findFirst({ where: {
                                    automationId: alertId, causeScheduledFor: new Date(scheduledFor),
                                } })).toMatchObject({ state: 'succeeded', hostedDataViewDeliveryOutcome: 'delivered' });
                            }, { timeout: 10_000 });
                        };
                        providerRequests.length = 0;
                        await createAlert();
                        await settleAlert(firstDue);
                        expect(providerRequests).toHaveLength(1);
                        await changeAlert(false);
                        const readsBeforeParking = analyticsReads;
                        vi.setSystemTime(parkedDue);
                        await runAutomationScheduleWorkerPass({ now: new Date() });
                        expect(await alertRuns()).toBe(1);
                        expect(analyticsReads).toBe(readsBeforeParking);
                        expect(providerRequests).toHaveLength(1);
                        await changeAlert(true, resumeDue);
                        await settleAlert(resumeDue);
                        expect(providerRequests).toHaveLength(2);
                        expect(providerRequests[1]).toMatchObject({ text: expect.stringContaining('Back to normal') });
                        await settleAlert(crossingDue);
                        await runAutomationScheduleWorkerPass({ now: new Date() });
                        expect(await alertRuns()).toBe(3);
                        expect(providerRequests).toHaveLength(3);
                        expect(providerRequests[2]).toMatchObject({ chat_id: destination.endpoint.id,
                            text: expect.stringContaining(new Date(crossingDue).toISOString().slice(0, 16).replace('T', ' ') + ' UTC') });
                    } finally {
                        vi.useRealTimers();
                    }
                    providerMethods.length = 0;
                    providerRequests.length = 0;
                } finally {
                    releaseCrawl();
                    await dispatch.stop();
                    await broker?.close();
                    await brokerStorage.close();
                    signingSeed.fill(0);
                    crawlNetwork.mockRestore();
                    vi.unstubAllGlobals();
                    vi.unstubAllEnvs();
                }
            }

            // The direct custody checks model a single active lease. The dispatched worker
            // above uses wall time, and the explicit expiry and reclaim cases below change the lease.
            vi.useFakeTimers({ toFake: ['Date'] });
            onTestFinished(() => { vi.useRealTimers(); });
            const workerId = randomUUID();
            const startOccurrence = async (scheduledFor: number, target = { automationId, triggerId }) => {
                const { automationId, triggerId } = target;
                const now = new Date();
                const trigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
                const run = await db.automationRun.create({ data: {
                    accountId, linkedAccountId: accountId, automationId: automationId, cloudJobKind: 'data_view_run',
                    cloudDataViewId: view.id, cloudDataViewRevision: view.revision,
                    triggerId, causeKind: 'trigger', causeTriggerKind: 'schedule', causeTriggerRevision: trigger.revision,
                    causeOccurredAt: now, causeScheduledFor: new Date(scheduledFor),
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId, evidence: { v: 1, kind: 'schedule', scheduledFor } }),
                    scheduledAt: new Date(scheduledFor), dueAt: new Date(scheduledFor),
                } });
                const claim = await claimNextCloudAutomationRun({ workerId });
                if (claim?.jobKind !== 'data_view_run') throw new Error('Expected the leased View Run');
                expect(claim.runId).toBe(run.id);
                expect(await startCloudAutomationRun({ runId: run.id, workerId, attempt: claim.attempt })).toBe(true);
                return claim;
            };
            const scheduledFor = Date.now() - 5_000;
            const claim = await startOccurrence(scheduledFor);
            expect(await readHostedDataViewDeliveryForClaim({ claim, workerId })).toMatchObject({ kind: 'ready', templateVersion: expect.any(Number), condition, destination });
            expect(await readHostedDataViewDeliveryForClaim({ claim, workerId: 'other-worker' })).toEqual({
                kind: 'refused', code: 'offline_delivery_requires_home_custody',
            });
            if (!rotated) {
                const ordinaryClaim = await startOccurrence(scheduledFor, { automationId: sourceOnlyId, triggerId: sourceOnlyTriggerId });
                expect(await readHostedDataViewDeliveryForClaim({ claim: ordinaryClaim, workerId })).toEqual({ kind: 'sourceOnly' });
            }
            const request = { destination, resultId: 'fixture-scheduled-result', signal: new AbortController().signal };
            const custodyRequired = { kind: 'refused', code: 'offline_delivery_requires_home_custody' };
            expect(await acquireHostedChannelsDelivery({ claim, workerId: 'other-worker' }, request)).toEqual(custodyRequired);
            expect(await acquireHostedChannelsDelivery({ claim, workerId }, {
                ...request, destination: { connectionId, endpoint: { kind: 'direct', audience: 'direct', id: '67890' } },
            })).toEqual({ kind: 'refused', code: 'offline_delivery_destination_mismatch' });

            const delivery = await acquireHostedChannelsDelivery({ claim, workerId }, request);
            if (delivery.kind !== 'admitted') throw new Error(delivery.code);
            expect(delivery).toMatchObject({ connection, destination, connectionRevision: connectionRow.revision });
            expect(await delivery.openCredential()).toBe('test-only-login');
            const obligation: ConversationOutwardDeliveryObligation = {
                connectionId, endpoint: destination.endpoint, routeAuthority: {},
                source: { kind: 'automationResult', resultDelivery: 'finalResult', automationRunId: claim.runId,
                    automationId: claim.automationId, resultId: request.resultId },
                content: { text: 'Private scheduled message' }, deliveryKey: `automation:${request.resultId}`, linkPreviewPolicy: 'suppress',
            };
            expect(await delivery.store.ensure({
                ...obligation, endpoint: { kind: 'direct', audience: 'direct', id: '67890' },
            })).toEqual({ kind: 'invalid', reason: 'invalidRow' });
            const saved = await delivery.store.ensure(obligation);
            if (saved.kind !== 'created') throw new Error(JSON.stringify(saved));
            const stored = await db.pluginCollectionRow.findFirstOrThrow({ where: {
                accountId, collectionId: CHANNEL_DELIVERIES_COLLECTION.id, rowId: saved.record.custodyId,
            } });
            if (rotated) {
                expect(stored.contentEnvelope).toMatchObject({ t: 'encrypted', k: 'collection' });
                expect(JSON.stringify(stored.contentEnvelope)).not.toContain(obligation.content.text);
            } else {
                expect(stored.contentEnvelope).toMatchObject({ t: 'plain', v: { payload: { content: obligation.content } } });
                expect(await db.pluginCollectionKeyEnvelope.count({ where: { rowDbId: stored.id } })).toBe(0);
            }
            expect(await delivery.store.lookup(obligation)).toMatchObject({ kind: 'rejoined', record: { obligation } });
            expect(await delivery.authority.checkCurrentness({ record: saved.record, signal: request.signal })).toEqual({ kind: 'current' });

            const input = { claim, workerId, ...request, text: obligation.content.text };
            const delivered = { kind: 'settled', custody: { state: 'delivered' } };
            let betweenIdentityAndSend = false;
            const credentialReadsAfterIdentity = new Set<string>();
            const stopObserving = observeSqliteRequests({ before({ model, transactionId }) {
                if (betweenIdentityAndSend && model === 'SavedSecretResource' && transactionId !== undefined) {
                    credentialReadsAfterIdentity.add(transactionId);
                }
            } });
            try {
                expect(await runHostedDataViewDelivery(input, async (url, init) => {
                    betweenIdentityAndSend = new URL(String(url)).pathname.endsWith('/getMe');
                    return fetchTelegram(url, init);
                })).toMatchObject(delivered);
            } finally {
                stopObserving();
            }
            expect(credentialReadsAfterIdentity.size).toBe(0);
            expect(await runHostedDataViewDelivery(input, fetchTelegram)).toMatchObject(delivered);
            expect(providerMethods).toEqual(['getMe', 'sendMessage']);
            expect(providerRequests).toEqual([{
                chat_id: destination.endpoint.id, text: obligation.content.text, link_preview_options: { is_disabled: true },
            }]);

            const observedPeriodEnd = (Math.floor(scheduledFor / 3_600_000) - 3) * 3_600_000;
            const series = {
                provenance: { queryRef: { dataViewId: view.id, revision: view.revision }, completeness: { complete: true } },
                periods: [
                    { period: { from: observedPeriodEnd - 7_200_000, to: observedPeriodEnd - 3_600_000 }, value: 10 },
                    { period: { from: observedPeriodEnd - 3_600_000, to: observedPeriodEnd }, value: 20 },
                ],
            };
            const expectAlert = async (offset: number, period: number, value: number,
                expected: 'delivered' | 'cooldown' | 'failed' | undefined) => {
                const occurrence = await startOccurrence(scheduledFor + offset);
                const alert = await readHostedDataViewDeliveryForClaim({ claim: occurrence, workerId });
                if (alert.kind !== 'ready' || alert.intent !== 'alert') throw new Error('Expected the current leased alert');
                const result = await runArmedHostedDataViewAlert({
                    claim: occurrence, workerId, alert, series: {
                        ...series,
                        periods: series.periods.map((point, index) => ({
                            period: { from: point.period.from + period * 3_600_000, to: point.period.to + period * 3_600_000 },
                            value: index === 1 ? value : point.value,
                        })),
                    }, signal: request.signal,
                }, fetchTelegram);
                if (expected === 'failed') {
                    expect(result).toEqual({ kind: 'failed', errorCode: 'hosted_data_view_alert_not_delivered' });
                } else {
                    expect(result).toMatchObject({ kind: 'succeeded' });
                    expect(result.kind === 'succeeded' && result.deliveryOutcome, `offset ${offset}`).toBe(expected);
                }
                expect(await settleCloudAutomationRun({
                    runId: occurrence.runId, workerId, attempt: occurrence.attempt, outcome: result,
                })).toBe(true);
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: occurrence.runId } }))
                    .toMatchObject(expected === 'failed' ? { state: 'failed', hostedDataViewDeliveryOutcome: null }
                        : { state: 'succeeded', hostedDataViewDeliveryOutcome: expected ?? null });
            };
            for (const [offset, period, value, expected] of [
                [50, -1, 10, undefined],
                [100, 0, 20, 'delivered'],
                [200, 1, 10, 'delivered'],
                [250, 2, 10, undefined],
                [300, 3, 20, 'delivered'],
                [350, 4, 20, 'cooldown'],
                [400, 5, 10, 'delivered'],
                [500, 6, 20, 'delivered'],
                [1_500, 6, 20, undefined],
            ] as const) await expectAlert(offset, period, value, expected);
            expect(providerMethods).toEqual(Array.from({ length: 6 }, () => ['getMe', 'sendMessage']).flat());
            expect(providerRequests).toHaveLength(6);
            const recoveryRequests = providerRequests.filter(request => (request as { text: string }).text.startsWith('Back to normal'));
            expect(recoveryRequests).toEqual([1, 5].map(period => ({
                chat_id: destination.endpoint.id, link_preview_options: { is_disabled: true },
                text: `Back to normal for period ending ${new Date(observedPeriodEnd + period * 3_600_000).toISOString().slice(0, 16).replace('T', ' ')} UTC. Observed value: 10.`,
            })));

            if (mode === 'plain') {
                const independent = { automationId: randomUUID(), triggerId: randomUUID() };
                const second = { automationId: randomUUID(), triggerId: randomUUID() };
                for (const target of [independent, second]) {
                    const scheduled = await app.inject({ method: 'POST', url: '/v3/automations',
                        headers: { 'x-test-user-id': accountId }, payload: {
                            automationId: target.automationId, name: 'Independent schedule', enabled: true,
                            cloudDataView: { dataViewId: view.id, revision: view.revision },
                            observationOnly: { kind: 'observationOnly', templateVersion: 1,
                                hostedDataViewAlert: { destination, condition: { ...condition, cooldownMs: 0 } } },
                            triggers: [{ triggerId: target.triggerId, trigger: { kind: 'schedule',
                                enabled: true, schedule: { kind: 'interval', everyMs: 15 * 60_000, scheduleExpr: null, timezone: null },
                            } }],
                        } });
                    expect(scheduled.statusCode, scheduled.body).toBe(200);
                }
                for (const [offset, target, expected] of [
                    [1_600, independent, 'delivered'], [1_700, independent, undefined], [1_800, second, 'delivered'],
                ] as const) {
                    const occurrence = await startOccurrence(scheduledFor + offset, target);
                    const alert = await readHostedDataViewDeliveryForClaim({ claim: occurrence, workerId });
                    if (alert.kind !== 'ready' || alert.intent !== 'alert') throw new Error('Expected the current leased alert');
                    const outcome = await runArmedHostedDataViewAlert({
                        claim: occurrence, workerId, alert, series, signal: request.signal,
                    }, fetchTelegram);
                    expect(outcome).toMatchObject({ kind: 'succeeded' });
                    expect(outcome.kind === 'succeeded' && outcome.deliveryOutcome).toBe(expected);
                    expect(await settleCloudAutomationRun({
                        runId: occurrence.runId, workerId, attempt: occurrence.attempt, outcome,
                    })).toBe(true);
                }
                expect(providerMethods.splice(12)).toEqual(['getMe', 'sendMessage', 'getMe', 'sendMessage']);
                expect(providerRequests.splice(6)).toHaveLength(2);
            }

            // The published View keeps the revision it was accepted with; the person only replaces the bot's key.
            await replaceKey('replacement-login');
            expect(await delivery.openCredential()).toBe('replacement-login');
            providerLogins.clear();
            retryOnFirstSend = true;
            await expectAlert(1_850, 7, 10, 'failed');
            await expectAlert(1_860, 8, 10, 'delivered');
            await expectAlert(1_865, 9, 20, 'delivered');
            expect([...providerLogins]).toEqual(['botreplacement-login']);
            expect(providerMethods.splice(12)).toEqual(Array.from({ length: 3 }, () => ['getMe', 'sendMessage']).flat());
            expect(providerRequests.splice(6)).toHaveLength(3);
            if (rotated) {
                const readReview = async () => {
                    const review = await app.inject({ method: 'GET', url: `/v3/automations/${automationId}?dataViewReview=1`, headers });
                    return AutomationDefinitionDetailSchema.parse(review.json()).hostedDataViewDeliveryReview;
                };
                const expectFollowed = async () => {
                    expect(await readHostedDataViewDeliveryForClaim({ claim, workerId })).toMatchObject({ kind: 'ready' });
                    expect(await readReview()).toMatchObject({ kind: 'delivery' });
                    expect(await delivery.openCredential()).toBe('replacement-login');
                };
                await expectFollowed();
                // The signature names this key of this person, not the revision. Everything else stays as signed.
                const published = await db.dataView.findUniqueOrThrow({ where: { id: view.id }, select: { sourceRef: true } });
                const otherOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
                const otherResourceId = randomUUID();
                const other = await inTx(tx => createSavedSecretResourceInTx(tx, {
                    accountId, resourceId: otherResourceId, displayName: 'Fixture Telegram login', kind: 'token', encryptionMode: 'plain',
                    storedContent: { t: 'plain', v: { v: 1, name: 'Fixture Telegram login', kind: 'token', value: 'another-login',
                        hostedWorkerConsents: [{ service: 'always_on', purpose: 'telegram_automation_result' }] } },
                }));
                if (!other.ok) throw new Error(other.error);
                const publish = (change: Record<string, unknown>) => {
                    const sourceRef = published.sourceRef as { deliveryBinding: Record<string, unknown> };
                    return db.dataView.update({ where: { id: view.id }, data: {
                        sourceRef: { ...sourceRef, deliveryBinding: { ...sourceRef.deliveryBinding, ...change } } as never } });
                };
                const giveTo = async (ownerAccountId: string) => {
                    await db.savedSecretResource.update({ where: { id: resourceId }, data: { ownerAccountId } });
                    if (ownerAccountId === accountId) await db.savedSecretAccountGrant.deleteMany({ where: { resourceId } });
                    else await db.savedSecretAccountGrant.create({ data: { resourceId, accountId, createdByAccountId: ownerAccountId } });
                };
                let offset = 1_870;
                for (const [name, change, revert] of [
                    ['no consent for the Home', () => replaceKey('replacement-login', false), () => replaceKey('replacement-login')],
                    ['another owner who shares the key', () => giveTo(otherOwner.id), () => giveTo(accountId)],
                ] as const) {
                    await change();
                    const refused = await startOccurrence(scheduledFor + offset++);
                    expect(await delivery.openCredential(), name).toBeNull();
                    expect(await runHostedDataViewDelivery({ ...input, claim: refused, resultId: refused.runId }, fetchTelegram), name)
                        .toEqual(custodyRequired);
                    // What was already delivered stays delivered when its Run is tried again.
                    expect(await readHostedDataViewDeliveryForClaim({ claim, workerId }), name).toMatchObject({ kind: 'ready' });
                    expect(await runHostedDataViewDelivery(input, fetchTelegram), name).toMatchObject(delivered);
                    await revert();
                    await expectFollowed();
                }
                expect(providerMethods).toHaveLength(12);
                for (const [name, change, revert] of [
                    ['another key', () => publish({ credentialResourceId: otherResourceId }), () => publish({})],
                    ['another chat', () => publish({ destinationDigest: 'b'.repeat(64) }), () => publish({})],
                    ['another connection revision', () => publish({ connectionRevision: connectionRow.revision + 1 }), () => publish({})],
                    ['a later token epoch', () => db.account.update({ where: { id: accountId }, data: { tokenEpoch: { increment: 1 } } }),
                        () => db.account.update({ where: { id: accountId }, data: { tokenEpoch: { decrement: 1 } } })],
                ] as const) {
                    await change();
                    expect(await readHostedDataViewDeliveryForClaim({ claim, workerId }), name).toEqual(custodyRequired);
                    expect(await delivery.openCredential().catch(() => null), name).toBeNull();
                    await revert();
                    await expectFollowed();
                }
            } else {
                const later = await startOccurrence(scheduledFor + 1_900);
                expect(await readHostedDataViewDeliveryForClaim({ claim: later, workerId })).toMatchObject({ kind: 'ready' });
                const laterDelivery = await acquireHostedChannelsDelivery({ claim: later, workerId }, request);
                if (laterDelivery.kind !== 'admitted') throw new Error(laterDelivery.code);
                expect(await laterDelivery.openCredential()).toBe('replacement-login');
                await replaceKey('replacement-login', false);
                expect(await laterDelivery.openCredential()).toBeNull();
                await replaceKey('replacement-login');
            }

            await db.pluginCollectionRow.update({ where: { id: connectionRow.id }, data: { revision: { increment: 1 } } });
            expect(await acquireHostedChannelsDelivery({ claim, workerId }, request)).toEqual(custodyRequired);
            await db.pluginCollectionRow.update({ where: { id: connectionRow.id }, data: { revision: connectionRow.revision } });
            let current = { claim, delivery, record: saved.record };
            if (rotated) {
                const ownerKeyFor = async (rowDbId: string) => {
                    const envelope = await db.pluginCollectionKeyEnvelope.findFirstOrThrow({
                        where: { rowDbId, recipientAccountId: accountId },
                    });
                    const key = openEncryptedDataKeyEnvelopeV1({
                        envelope: envelope.encryptedDataKey, recipient: rotated.currentRecipient, purpose: 'collection', kem: await loadXWingDraft11(),
                    });
                    if (!key) throw new Error('Expected the current Account to open its collection row');
                    return key;
                };
                const oldKey = await ownerKeyFor(stored.id);
                const content = PluginCollectionContentEnvelopeV1Schema.parse(stored.contentEnvelope);
                if (content.t !== 'encrypted') throw new Error('Expected encrypted storage');
                expect(openPluginCollectionPrivatePayloadV1({ material: { type: 'dataKey', machineKey: oldKey }, ciphertext: content.c }))
                    .toMatchObject({ payload: { content: obligation.content } });
                const trigger = await db.automationTrigger.findUniqueOrThrow({ where: { id: triggerId } });
                const rearmWith = async (arm: ReturnType<typeof buildArm>) => app.inject({
                    method: 'PUT', url: `/v3/automations/${automationId}`, headers: { 'x-test-user-id': accountId },
                    payload: { expectedTemplateVersion: resumedDetail.templateVersion, name: 'Fixture hosted analytics alert', description: null, enabled: true,
                        observationOnly: { kind: 'observationOnly', templateVersion: resumedDetail.templateVersion + 1 },
                        cloudDataView: { dataViewId: view.id, revision: view.revision },
                        assignments: [], triggers: [{ kind: 'existing', triggerId, expectedRevision: trigger.revision }],
                        removedTriggers: [], restrictedArmingGrant: await signArm(arm) },
                });
                const nextArm = buildArm(resumedDetail.templateVersion + 1);
                const signedBefore = nextArm.resources.map(key => ({ ...key, resourceRevision: resource.value.revision }));
                expect((await rearmWith({ ...nextArm, resources: signedBefore })).statusCode).toBe(400);
                const rearm = await rearmWith(nextArm);
                expect(rearm.statusCode, rearm.body).toBe(200);
                expect(await acquireHostedChannelsDelivery({ claim, workerId }, request)).toEqual(custodyRequired);
                await expect(delivery.openCredential()).rejects.toMatchObject({ code: custodyRequired.code });

                const nextClaim = await startOccurrence(scheduledFor + 1_000);
                const renewed = await acquireHostedChannelsDelivery({ claim: nextClaim, workerId }, request);
                if (renewed.kind !== 'admitted') throw new Error(renewed.code);
                expect(await renewed.openCredential()).toBe('replacement-login');
                expect(await renewed.store.lookup(obligation)).toEqual({ kind: 'invalid', reason: 'invalidRow' });
                const renewedRow = await renewed.store.ensure({
                    ...obligation,
                    source: { kind: 'automationResult', resultDelivery: 'finalResult', automationRunId: nextClaim.runId,
                        automationId: nextClaim.automationId, resultId: request.resultId },
                });
                if (renewedRow.kind !== 'created') throw new Error(JSON.stringify(renewedRow));
                const nextStored = await db.pluginCollectionRow.findFirstOrThrow({
                    where: { accountId, collectionId: CHANNEL_DELIVERIES_COLLECTION.id, rowId: renewedRow.record.custodyId },
                });
                const renewedKey = await ownerKeyFor(nextStored.id);
                expect(renewedKey).not.toEqual(oldKey);
                expect(openPluginCollectionPrivatePayloadV1({ material: { type: 'dataKey', machineKey: renewedKey }, ciphertext: content.c })).toBeNull();
                expect(await ownerKeyFor(stored.id)).toEqual(oldKey);
                current = { claim: nextClaim, delivery: renewed, record: renewedRow.record };
            }
            if (rotated) {
                async function replaceWorker(occurrence: typeof claim) {
                    await db.automationRun.update({
                        where: { id: occurrence.runId }, data: { leaseExpiresAt: new Date(0) },
                    });
                    const replacement = randomUUID();
                    const resumed = await claimNextCloudAutomationRun({ workerId: replacement });
                    if (resumed?.jobKind !== 'data_view_run') throw new Error('Expected the interrupted View Run');
                    expect(resumed.runId).toBe(occurrence.runId);
                    expect(await startCloudAutomationRun({
                        runId: resumed.runId, workerId: replacement, attempt: resumed.attempt,
                    })).toBe(true);
                    return { claim: resumed, workerId: replacement };
                }

                const occurrence = await startOccurrence(scheduledFor + 1_950);
                const alert = await readHostedDataViewDeliveryForClaim({ claim: occurrence, workerId });
                if (alert.kind !== 'ready' || alert.intent !== 'alert') throw new Error('Expected the current leased alert');
                const interruptedAlert = {
                    claim: occurrence, workerId, alert, signal: request.signal, series: {
                        ...series,
                        periods: series.periods.map((point, index) => ({
                            period: { from: point.period.from + 10 * 3_600_000, to: point.period.to + 10 * 3_600_000 },
                            value: index === 1 ? 10 : point.value,
                        })),
                    },
                };
                const sendsBefore = providerRequests.length;
                const methodsBefore = providerMethods.length;
                expect(await runArmedHostedDataViewAlert(interruptedAlert, fetchTelegram))
                    .toMatchObject({ kind: 'succeeded', deliveryOutcome: 'delivered' });
                const resumed = await replaceWorker(occurrence);
                const replay = await readHostedDataViewDeliveryForClaim(resumed);
                if (replay.kind !== 'ready' || replay.intent !== 'alert') throw new Error('Expected the reclaimed alert');
                const replayed = await runArmedHostedDataViewAlert({
                    ...resumed, alert: replay, signal: request.signal,
                }, fetchTelegram);
                expect(replayed).toMatchObject({ kind: 'succeeded', deliveryOutcome: 'delivered' });
                expect(providerRequests).toHaveLength(sendsBefore + 1);
                expect(await settleCloudAutomationRun({
                    runId: resumed.claim.runId, workerId: resumed.workerId, attempt: resumed.claim.attempt, outcome: replayed,
                })).toBe(true);

                for (const [index, phase] of (['ready', 'retryDue', 'attempting'] as const).entries()) {
                    const original = await startOccurrence(scheduledFor + 1_960 + index);
                    const selectedRequest = { ...request, resultId: original.runId };
                    const grant = await acquireHostedChannelsDelivery({ claim: original, workerId }, selectedRequest);
                    if (grant.kind !== 'admitted') throw new Error(grant.code);
                    const prepared = await grant.store.ensure({
                        ...obligation, source: { kind: 'automationResult', resultDelivery: 'finalResult',
                            automationRunId: original.runId, automationId: original.automationId, resultId: original.runId },
                    });
                    if (prepared.kind !== 'created') throw new Error('Expected a retained delivery');
                    if (phase !== 'ready') {
                        expect(await grant.store.compareAndSwap({
                            custodyId: prepared.record.custodyId, expectedRevision: prepared.record.revision,
                            custody: phase === 'retryDue'
                                ? { ...prepared.record.custody, state: phase, attemptCount: 1, retryNotBefore: 1 }
                                : { ...prepared.record.custody, state: phase, attemptCount: 1, attemptId: 'stopped-attempt' },
                        })).toMatchObject({ kind: 'updated' });
                    }
                    const replacement = await replaceWorker(original);
                    const before = providerRequests.length;
                    const settled = await runHostedDataViewDelivery({
                        ...replacement, ...selectedRequest, replay: true, recoverRetained: true,
                    }, fetchTelegram);
                    const attempting = phase === 'attempting';
                    expect(settled).toMatchObject({
                        kind: 'settled', custody: { state: attempting ? 'outcomeUnknown' : 'delivered' },
                    });
                    expect(providerRequests).toHaveLength(before + (attempting ? 0 : 1));
                    expect(await settleCloudAutomationRun({
                        runId: replacement.claim.runId, workerId: replacement.workerId, attempt: replacement.claim.attempt,
                        outcome: attempting ? { kind: 'outcome_uncertain' } : { kind: 'succeeded' },
                    })).toBe(true);
                }
                providerMethods.length = methodsBefore;
                providerRequests.length = sendsBefore;
            }

            const expiredClaim = await startOccurrence(scheduledFor + 2_000);
            const expiredInput = { ...input, claim: expiredClaim, resultId: expiredClaim.runId };
            await expect(runHostedDataViewDelivery({
                ...expiredInput, claim: { ...expiredClaim, requesterAccountId: randomUUID() },
            }, fetchTelegram)).resolves.toEqual(custodyRequired);
            await db.automationRun.update({
                where: { id: expiredClaim.runId }, data: { leaseExpiresAt: new Date(0) },
            });
            const fetchExpired = vi.fn(fetchTelegram);
            await expect(runHostedDataViewDelivery(expiredInput, fetchExpired)).resolves.toEqual(custodyRequired);
            expect(fetchExpired).not.toHaveBeenCalled();

            expect(await invalidateHostedDataView({ requesterAccountId: accountId, hostedDataViewId: view.id, viewRevision: 2 }))
                .toEqual({ ok: true, status: 'invalidated' });
            // The plain schedule shares the row of the alert, so it can't be renewed in place either.
            for (const reviewedId of [automationId, sourceOnlyId]) {
                const review = await app.inject({ method: 'GET', url: `/v3/automations/${reviewedId}?dataViewReview=1`, headers });
                expect(AutomationDefinitionDetailSchema.parse(review.json()).hostedDataViewDeliveryReview).toEqual({ kind: 'view_changed' });
            }
            expect(await acquireHostedChannelsDelivery({ claim: current.claim, workerId }, request)).toEqual(custodyRequired);
            expect(await current.delivery.authority.checkCurrentness({ record: current.record, signal: request.signal }))
                .toEqual({ kind: 'suppressed', reason: 'currentnessUnavailable' });
            await expect(current.delivery.openCredential()).rejects.toMatchObject({ code: custodyRequired.code });
            expect(await runHostedDataViewDelivery({ ...input, claim: current.claim }, fetchTelegram)).toEqual(custodyRequired);
            expect(providerRequests).toHaveLength(6);

            if (rotated) {
                const readArm = () => db.automation.findUniqueOrThrow({
                    where: { id: automationId }, select: { armedWorkflowGrant: true },
                });
                expect((await readArm()).armedWorkflowGrant).toMatchObject({
                    issuerMode: 'hosted_escrow', hostedDelivery: { dataViewId: view.id },
                });
                const remove = await app.inject({
                    method: 'POST', url: HOSTED_DATA_VIEW_REMOVE_PATH_V1,
                    headers: { 'x-test-user-id': accountId }, payload: { viewArtifactId: artifact.id },
                });
                expect(remove.statusCode, remove.body).toBe(200);
                expect(remove.json()).toEqual({ ok: true });
                expect(await db.dataView.findUnique({ where: { id: view.id } })).toBeNull();
                expect(await db.automationTrigger.count({ where: { id: triggerId } })).toBe(1);
                expect((await readArm()).armedWorkflowGrant === null, 'View removal must erase the sealed delivery arm').toBe(true);
            }
        });
    });

    it.each(['sandbox', 'wrong SSH host', 'SSH retirement', 'SSH Broker', 'SSH password'] as const)('arms Home escrow through the existing definition write without a Full controller (%s)', async transport => {

        await initEncrypt('test-only-legacy-key', {
            active: { id: 'home-escrow-fixture', secret: 'test-only-home-escrow-key' }, previous: [],
        }, {});
        const plainAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createHostedPreset(plainAccount.id, presetId);
        const connectFixtureLogin = async (accountId: string) => {
            const service = transport === 'sandbox'
                ? { pluginId: 'happier.machine.e2b', localId: 'e2b-account' }
                : { pluginId: 'happier.machine.hetzner', localId: 'hetzner-account' };
            const ref = { service, accountId };
            const connected = await mutateQualifiedConnectedServiceCredential({
                accountId: plainAccount.id, ref, expectedCredentialRevision: null, authenticationModeId: transport === 'sandbox' ? 'api-key' : 'token',
                content: { t: 'plain', v: { token: 'test-only-provider-login' } }, metadata: { scopes: [] },
            });
            if (connected.status !== 'written') throw new Error('Expected connected login fixture');
            return { kind: 'connectedService' as const, ownerAccountId: plainAccount.id, ref,
                credentialRevision: connected.credentialRevision };
        };
        const namedLogin = await connectFixtureLogin('named-fixture-login');
        const siblingLogin = await connectFixtureLogin('sibling-fixture-login');
        const accountSeed = 41;
        const account = await createRotatedE2eeAccount({ existingAccountId: plainAccount.id, seed: accountSeed });
        await db.account.update({ where: { id: account.accountId },
            data: { accountScopedWriteV2At: new Date(), cloudMachineDefaultAccess: 'restricted' } });
        const legalEnv = { HAPPIER_CANONICAL_SERVER_URL: 'https://api.happier.dev' };
        const termsAcceptance = { version: HAPPIER_CLOUD_TERMS_VERSION } as const;
        const consentId = randomUUID();
        const writeConsent = (acceptance?: typeof termsAcceptance) => inTx(tx => createSavedSecretResourceInTx(tx, {
            env: legalEnv, accountId: account.accountId, resourceId: consentId, termsAcceptance: acceptance,
            displayName: 'Named fixture login', kind: 'token', encryptionMode: 'plain',
            storedContent: { t: 'plain', v: { v: 3, kind: 'token', name: 'Named fixture login',
                source: { kind: 'qualified-connected-account', ref: namedLogin.ref },
                hostedWorkerConsents: [{ service: 'always_on', purpose: 'cloud_machine_wake' }],
            } },
        }));
        expect(await writeConsent()).toEqual({ ok: false, error: 'terms_acceptance_required' });
        const consent = await writeConsent(termsAcceptance);
        if (!consent.ok) throw new Error(`Expected named login assent, got ${consent.error}`);
        await inTx(async tx => {
            for (const context of ['cloud_machine', 'provider_key_attachment'] as const) {
                await acceptHostedTermsOptInInTx(tx, {
                    accountId: account.accountId, context, acceptance: termsAcceptance, env: legalEnv,
                });
            }
        });
        const pin = { kind: 'savedSecret' as const, resourceId: consentId, resourceRevision: consent.value.revision,
            ownerAccountId: account.accountId };
        const resources: AutomationArmingGrantV1['resources'] = [pin, namedLogin];
        const uncoveredResources: AutomationArmingGrantV1['resources'] = [pin, siblingLogin];
        const ownHomeUrl = 'https://own-home.example.test';
        const cloudUrls = ['https://api.happier.dev', 'https://api-alpha.happier.dev'];
        process.env.HAPPIER_CANONICAL_SERVER_URL = ownHomeUrl;
        const accountBinding = await inTx(tx => readCurrentAccountPqBindingInTx(tx, account.accountId));
        if (!accountBinding) throw new Error('Expected current Account signing binding');
        const automationId = randomUUID();
        const scope = { homeId, accountId: account.accountId, automationId, templateVersion: 1, armingGrantId: randomUUID() };
        const hostedProviderSecretRef = { resourceId: pin.resourceId, resourceRevision: pin.resourceRevision };
        const authoredPresetContent = {
            v: 1 as const, name: 'Private armed preset copy',
            launch: transport !== 'sandbox' ? {
                ...hostedServerProviders.hetzner, schemaVersion: 1, name: 'Private armed preset copy',
            } : { provider: { pluginId: 'happier.machine.e2b', localId: 'e2b' },
                schemaVersion: 1, name: 'Private armed preset copy', choices: { templateId: 'base', timeoutSeconds: 300 } },
            ...(transport === 'sandbox' ? { preparation: { enabled: true } } : {}),
            hostedProviderSecretRef,
        };
        const scopedPresetContent = transport !== 'sandbox' ? authoredPresetContent : {
            ...authoredPresetContent,
            ...withPreparedImage(authoredPresetContent.launch,
                { name: 'prepared', templateId: 'kept-image', buildId: 'build-1', launch: { templateId: 'kept-image', size: 'small' } }),
        };
        const enrollmentIdentity = transport === 'SSH password' ? {
            ...MANAGED_SERVER_ENROLLMENT_IDENTITY_V1, adminAccessAtCreation: 'ask' as const, administrator: { username: 'admin' },
        } : undefined;
        const recipientCensus = await inTx(tx => readSavedSecretAudienceRecipientEnvelopeCensusInTx(tx, {
            ownerAccountId: account.accountId, accountIds: [], teamIds: [], groupIds: [], envelopes: [],
        }));
        const original = await sealManagedMachinePresetContentV1({
            homeId, presetId, mode: 'e2ee', content: authoredPresetContent, recipientCensus: recipientCensus.recipients, randomBytes,
            actor: { accountId: account.accountId, readXWingPublicKey: async () => account.currentRecipient.publicKey },
        });
        await db.managedMachinePreset.update({ where: { id: presetId },
            data: { launch: storeOpaquePresetLaunch({ contentEncryptionMode: 'e2ee',
                content: original.content, recipients: [...original.recipients] }) } });
        const accountRecipient = projectVerifiedOtherResourceRecipientV1(accountBinding.binding);
        const accountCurrentness = await inTx(tx => fetchAutomationAccountCurrentnessWitnessTx(tx, account.accountId));
        if (accountCurrentness?.mode !== 'e2ee') throw new Error('Expected the current E2EE Account');
        const writePolicy = await readFixtureAccountWritePolicy(account.accountId);
        const readColdWorkflowRecipe = (templateVersion: number) => {
            const recipe = readPlainFixtureWorkflowRecipe(presetId, templateVersion);
            return { ...recipe, workflow: {
                t: 'plain' as const,
                v: { ...AutomationStoredWorkflowDefinitionV2ReadSchema.parse(recipe.workflow.v), inlineDefinition: {
                    version: 1 as const, blocks: [{ kind: 'finish' as const, id: 'done' }],
                } },
            } };
        };
        const buildEncryptedColdWorkflowRecipe = (templateVersion: number) =>
            sealFixtureWorkflowRecipe(readColdWorkflowRecipe(templateVersion), writePolicy, account.rotatedRoot);
        const makeArm = async (target: typeof scope, selected: AutomationArmingGrantV1['resources']) => {
            const delegateSigningSeed = randomBytes(32);
            const copyDataKey = encodeBase64(randomBytes(32));
            try {
                const armingDelegation = await signRestrictedArmingDelegationV1({
                    scope: { v: 1, ...target, presetId, resources: selected,
                        capability: 'restrictedEnrollmentAndFirstRun',
                        delegate: { kind: 'home', keyId: target.armingGrantId,
                            mlDsa65Pk: encodeBase64(await deriveAccountMlDsa65PublicKey(delegateSigningSeed), 'base64url') } },
                    accountMlDsa65Pk: accountBinding.binding.mlDsa65Pk,
                    recoverySecret: new Uint8Array(32).fill(accountSeed + 12), randomBytes,
                });
                if (!armingDelegation) throw new Error('Expected a signed fixture arm');
                const recipe = readColdWorkflowRecipe(target.templateVersion);
                const hostedMaterial = {
                    v: 1 as const, scope: { ...target, presetId }, definition: recipe.workflow.v,
                    launchFacts: projectWorkflowMaterializationLaunchFacts(AccountSettingsSchema.parse({})),
                    runKeySeed: encodeBase64(randomBytes(32)),
                    runKeyCensus: {
                        ownerAccountId: account.accountId,
                        ownerAccountCurrentness: accountCurrentness,
                        ownerWriteRecipient: { kind: 'other' as const, publicKey: encodeBase64(accountRecipient.publicKey),
                            bindingFingerprint: accountRecipient.bindingFingerprint },
                    },
                    scopedPreset: { homeId, id: presetId, revision: 0, setupRevision: 0, copyDataKey, content: { ...scopedPresetContent, ...(enrollmentIdentity ? { enrollmentIdentity } : {}) } },
                    ...(selected.includes(namedLogin) ? { hostedWakeCredential: {
                        ref: namedLogin.ref, credentialRevision: namedLogin.credentialRevision, token: 'test-only-held-wake-token',
                    } } : {}),
                };
                return { copyDataKey, envelope: {
                    v: 1, homeId, automationId: target.automationId, templateVersion: target.templateVersion, armingGrantId: target.armingGrantId,
                    issuerMode: 'hosted_escrow', armingDelegation, resources: selected, hostedMaterial,
                    delegateSigningSeed: encodeBase64(delegateSigningSeed, 'base64url'),
                } };
            } finally {
                delegateSigningSeed.fill(0);
            }
        };
        const { copyDataKey, envelope: initialArm } = await makeArm(scope, resources);
        const { envelope: uncoveredArm } = await makeArm(scope, uncoveredResources);
        const app = createAuthenticatedTestApp();
        registerAutomationV3Routes(app);
        await app.ready();
        try {
            const scheduledAt = Date.now() - 1_000;
            const payload = {
                automationId, name: 'Home escrow Workflow', enabled: true, termsAcceptance,
                triggers: transport === 'SSH retirement' ? [{ triggerId: randomUUID(), trigger: {
                    kind: 'schedule', enabled: true, schedule: { kind: 'once', scheduledAt },
                } }] : [],
                executionRecipe: buildEncryptedColdWorkflowRecipe(scope.templateVersion),
                restrictedArmingGrant: initialArm,
            };
            const request = () => app.inject({ method: 'POST', url: '/v3/automations',
                headers: { 'x-test-user-id': account.accountId }, payload });

            const settingsRequest = (method: 'GET' | 'PUT' | 'DELETE') => app.inject({ method,
                url: '/v3/automations/settings/hosted-escrow', headers: { 'x-test-user-id': account.accountId },
                ...(method === 'PUT' ? { payload: { enabled: true } } : {}) });
            expect((await settingsRequest('GET')).json()).toEqual({ enabled: false });
            const held = await request();
            expect(held.statusCode, held.body).toBe(400);
            expect(held.json()).toEqual({ error: 'automation_rearm_required' });
            expect(await db.automation.findUnique({ where: { id: automationId } })).toBeNull();

            const optedIn = await settingsRequest('PUT');
            expect(optedIn.statusCode, optedIn.body).toBe(200);
            expect((await settingsRequest('GET')).json()).toEqual({ enabled: true });
            expect(await db.automation.findUnique({ where: { id: automationId } })).toBeNull();

            if (transport === 'sandbox') {
                try {
                    for (const url of cloudUrls) {
                        const cloudScope = { ...scope, automationId: randomUUID(), armingGrantId: randomUUID() };
                        const { envelope } = await makeArm(cloudScope, resources);
                        process.env.HAPPIER_CANONICAL_SERVER_URL = url;
                        const refused = await app.inject({ method: 'POST', url: '/v3/automations',
                            headers: { 'x-test-user-id': account.accountId }, payload: { ...payload,
                                automationId: cloudScope.automationId, restrictedArmingGrant: envelope,
                            } });
                        expect.soft({ status: refused.statusCode, body: refused.json() }, url)
                            .toMatchObject({ status: 400, body: { error: 'broker_operation_unavailable' } });
                        expect.soft(await db.automation.count({ where: { id: cloudScope.automationId } }), url).toBe(0);
                    }
                } finally {
                    process.env.HAPPIER_CANONICAL_SERVER_URL = ownHomeUrl;
                }
            }
            const uncovered = await app.inject({ method: 'POST', url: '/v3/automations',
                headers: { 'x-test-user-id': account.accountId }, payload: { ...payload, restrictedArmingGrant: uncoveredArm } });
            expect(uncovered.statusCode, uncovered.body).toBe(400);
            expect(uncovered.json()).toEqual({ error: 'automation_resource_consent_required' });
            const saved = await request();
            expect(saved.statusCode, saved.body).toBe(200);
            const readArm = async () => (await db.automation.findUniqueOrThrow({ where: { id: automationId },
                select: { armedWorkflowGrant: true } })).armedWorkflowGrant;
            const arm = await readArm();
            expect(arm).toMatchObject({ issuerMode: 'hosted_escrow', armingDelegation: initialArm.armingDelegation, sealedContent: expect.any(String) });
            expect(typeof arm === 'object' && arm && 'sealedContent' in arm && typeof arm.sealedContent === 'string'
                ? readSealedKeyId(decodeBase64(arm.sealedContent)) : undefined).toBe('home-escrow-fixture');
            for (const secret of [initialArm.delegateSigningSeed, copyDataKey, 'test-only-held-wake-token']) {
                expect(saved.body).not.toContain(secret);
                expect(JSON.stringify(arm)).not.toContain(secret);
            }
            expect((await request()).statusCode).toBe(200);
            expect(await readArm()).toEqual(arm);
            expect(await db.accountLegalAcceptance.count({ where: { accountId: account.accountId,
                context: 'hosted_secret_delegation', termsVersion: termsAcceptance.version } })).toBe(1);

            const queueRun = () => inTx(tx => {
                const now = new Date();
                return admitAutomationRunTx({
                    tx, accountId: account.accountId, automationId,
                    cause: { kind: 'manual', invokedAt: now.getTime() }, triggerEvidenceEnvelope: null,
                    manualIdempotencyKey: randomUUID(), now,
                });
            });
            const queued = await queueRun();
            if (queued.kind !== 'admitted') throw new Error(`Expected admitted Run, got ${queued.kind}`);
            const start = (runId: string) => inTx(tx => readArmedWorkflowStartForRunInTx(tx, {
                accountId: account.accountId, runId,
                placedTarget: { homeId, presetId, controllerMachineId: null, controllerInstallationId: null },
            }));
            expect(await start(queued.run.id)).toMatchObject({
                status: 'available', grant: { issuerMode: 'hosted_escrow', armingGrantId: scope.armingGrantId },
            });

            if (transport !== 'sandbox') {
                // Both the provider and the OpenSSH programs are boundaries. Retain the real admission and report path.
                process.env.HAPPIER_PUBLIC_SERVER_URL = legalEnv.HAPPIER_CANONICAL_SERVER_URL;
                if (transport === 'SSH Broker') process.env.HAPPIER_PRIVATE_DEPLOYMENT_BROKER_ORIGIN = 'https://broker.example.test';
                const web = createHostedServerProviderWeb('hetzner', 'test-only-held-wake-token');
                const ssh = await createHostedSshServers(homeId, () => [...web.servers.values()][0]);
                ssh.state.impostor = transport === 'wrong SSH host';
                const archive = Buffer.from('fixture guest CLI');
                const archivePath = join(ssh.directory, 'cli.tar.gz');
                await writeFile(archivePath, archive);
                process.env.HAPPIER_DEV_GUEST_CLI_EXPORT = '1';
                process.env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA = JSON.stringify({ archives: [
                    { target: { os: 'linux', arch: 'x64' }, sha256: createHash('sha256').update(archive).digest('hex'), archivePath },
                ] });
                const requestGuest: typeof fetch = async (url, init) => new URL(url instanceof Request ? url.url : url).hostname === 'api.happier.dev'
                    ? new Response(archive) : await web.fetch(url, init);
                const run = () => db.automationRun.findUniqueOrThrow({ where: { id: queued.run.id },
                    select: { state: true, errorCode: true, assignments: { select: { machineId: true } } } });
                ssh.state.onCommand = step => step === 'authorized_keys' ? { status: 1 } : undefined;
                const worker = startHostedPresetWorker({ redisEnabled: false, fetch: requestGuest });
                try {
                    if (transport !== 'SSH retirement') {
                        await vi.waitFor(async () => {
                            expect(await run()).toMatchObject({ state: 'failed',
                                errorCode: transport === 'wrong SSH host' ? 'ssh_host_key_changed'
                                    : transport === 'SSH Broker' ? 'automation_hosted_escrow_not_supported' : 'admission_unavailable' });
                        }, { timeout: 20_000 });
                        expect(web.creates()).toBe(transport === 'wrong SSH host' ? 1 : 0);
                        expect(ssh.connections.filter(program => program !== 'ssh-keyscan')).toEqual([]);
                        await vi.waitFor(() => expect(web.servers.size).toBe(0));
                        return;
                    }

                    const computer = () => db.managedMachine.findFirstOrThrow({ where: { presetId, homeId } });
                    await vi.waitFor(async () => {
                        expect(await computer()).toMatchObject({ machineSetup: { state: 'failed' } });
                        expect((await run()).assignments).toHaveLength(1);
                    }, { timeout: 20_000 });
                    const allocated = await computer();
                    const [rented] = [...web.servers.values()];
                    if (!rented || !allocated.enrolledMachineId) throw new Error('Expected the Restricted computer');
                    expect(await db.machine.findUniqueOrThrow({ where: { id: allocated.enrolledMachineId } }))
                        .toMatchObject({ accessClass: 'restricted' });
                    expect(ssh.steps.filter(step => step === 'authorized_keys')).toHaveLength(1);
                    expect(ssh.authorizedKeys(rented)).toHaveLength(1);
                    const keys = deriveHostedServerSshKeys(process.env, allocated.id).active;
                    // The private host key's OpenSSH container has random check bytes even for the same key.
                    const { hostKey } = ssh.readCloudInit(rented.userData);
                    const authorizedKey = keys.login.publicKey.split(' ').slice(0, 2).join(' ');
                    const expectedCloudInit = buildMachineProvisionerCloudInit(authorizedKey, {
                        publicKey: keys.host.publicKey, privateKey: hostKey.privateKey,
                    });
                    expect(rented.userData === expectedCloudInit).toBe(true);

                    await worker.settled();
                    ssh.state.onCommand = undefined;
                    emitHostedPresetWake({ kind: 'machine', machineId: allocated.enrolledMachineId });
                    await worker.settled();
                    expect(ssh.steps.filter(step => step === 'authorized_keys')).toHaveLength(2);
                    expect(await computer()).toMatchObject({ machineSetup: { state: 'succeeded' } });
                    expect(ssh.authorizedKeys(rented)).toHaveLength(0);
                    const connections = ssh.connections.length;
                    emitHostedPresetWake({ kind: 'machine', machineId: allocated.enrolledMachineId });
                    await worker.settled();
                    expect(ssh.connections).toHaveLength(connections);
                    expect(await runAutomationScheduleWorkerPass({ now: new Date() })).toMatchObject({ failed: false, progressed: true });
                    const second = await db.automationRun.findFirstOrThrow({ where: { automationId, causeScheduledFor: new Date(scheduledAt) } });
                    const secondStart = await start(second.id);
                    expect(secondStart).toMatchObject({ status: 'available', grant: { armingGrantId: scope.armingGrantId } });
                    await worker.settled();
                    const later = await db.automationRun.findUniqueOrThrow({ where: { id: second.id }, select: {
                        claimedByMachineId: true, assignments: { select: { machineId: true } },
                    } });
                    expect(later.claimedByMachineId).not.toBe(allocated.enrolledMachineId);
                    expect(later.assignments.some(assignment => assignment.machineId === allocated.enrolledMachineId)).toBe(false);
                } finally {
                    await worker.stop();
                    await ssh.close();
                }
                return;
            }

            // A check the Home runs itself, saved as Add check saves it: off, then its trigger, then on with the arm.
            const checked = { ...scope, automationId: randomUUID(), templateVersion: 3, armingGrantId: randomUUID() };
            const { envelope: checkArm } = await makeArm(checked, resources);
            const checkId = AutomationTriggerIdSchema.parse(randomUUID());
            const placeCheck = (triggerId: typeof checkId) => setHomeMonitor({ accountId: account.accountId, input: {
                placement: 'server', automationId: checked.automationId, triggerId, expectedRevision: null,
                definition: { kind: 'http', target: { endpoint: 'https://storefront.example/health', expectStatus: 200 },
                    intervalSeconds: 60, timeoutMs: 1_000, consecutiveFailuresBeforeAlerting: 1 },
            } });
            const checkSaved = await app.inject({ method: 'POST', url: '/v3/automations', headers: { 'x-test-user-id': account.accountId },
                payload: { automationId: checked.automationId, name: 'Home check', enabled: false, triggers: [],
                    executionRecipe: buildEncryptedColdWorkflowRecipe(1) } });
            expect(checkSaved.statusCode, checkSaved.body).toBe(200);
            expect(await placeCheck(checkId)).toMatchObject({ ok: true, placement: 'server', revision: 0 });
            const switchedOn = await app.inject({ method: 'PUT', url: `/v3/automations/${checked.automationId}`,
                headers: { 'x-test-user-id': account.accountId }, payload: { expectedTemplateVersion: 2, name: 'Home check', description: null,
                    enabled: true, assignments: [], triggers: [{ kind: 'existing', triggerId: checkId, expectedRevision: 0 }], removedTriggers: [],
                    executionRecipe: buildEncryptedColdWorkflowRecipe(checked.templateVersion), restrictedArmingGrant: checkArm } });
            expect(switchedOn.statusCode, switchedOn.body).toBe(200);
            // It fails at its first look and again a minute later.
            for (const now of [Date.now(), Date.now() + 61_000]) {
                const checkWorker = startHomeMonitorWorker({ now: () => now, http: async () => 503, arm: () => () => {} });
                try { await checkWorker.settled(); } finally { await checkWorker.stop(); }
            }
            const [failedCheckRun, ...otherCheckRuns] = await db.automationRun.findMany({ where: { automationId: checked.automationId } });
            expect(otherCheckRuns).toEqual([]);
            expect(failedCheckRun).toMatchObject({ state: 'queued', triggerId: checkId });
            expect(await start(failedCheckRun!.id)).toMatchObject({
                status: 'available', grant: { issuerMode: 'hosted_escrow', armingGrantId: checked.armingGrantId },
            });
            // Any later trigger change ends the arm, so a check placed after it would leave its Run nothing to start with.
            expect(await placeCheck(AutomationTriggerIdSchema.parse(randomUUID()))).toMatchObject({ ok: true });
            expect((await db.automation.findUniqueOrThrow({ where: { id: checked.automationId } })).armedWorkflowGrant).toBeNull();

            const issue = (requestId: string) => inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
                homeId, requesterAccountId: account.accountId, requestId, presetId,
            }));
            const job = await issue(queued.run.id);
            expect(job.hostedEscrowArmingGrantId).toBe(scope.armingGrantId);
            try {
                for (const url of cloudUrls) {
                    process.env.HAPPIER_CANONICAL_SERVER_URL = ownHomeUrl;
                    const candidate = await queueRun();
                    if (candidate.kind !== 'admitted') throw new Error(`Expected admitted Run, got ${candidate.kind}`);
                    const candidateJob = await issue(candidate.run.id);
                    process.env.HAPPIER_CANONICAL_SERVER_URL = url;
                    const outcome = await admitHostedPresetSandbox({ job: candidateJob }).then(
                        () => 'admitted', error => error instanceof ManagedMachineError ? error.code : 'unexpected_error',
                    );
                    expect.soft(outcome, url).toBe('broker_operation_unavailable');
                    const where = { homeId, admittedActionRequestId: candidate.run.id };
                    expect.soft(await db.managedMachine.count({ where }), url).toBe(0);
                    if (outcome === 'admitted') await db.managedMachine.deleteMany({ where });
                    await db.automationRun.delete({ where: { id: candidate.run.id } });
                }
            } finally {
                process.env.HAPPIER_CANONICAL_SERVER_URL = ownHomeUrl;
            }
            const admission = await admitHostedPresetSandbox({ job });
            const allocated = await db.managedMachine.findUniqueOrThrow({ where: { id: admission.machine.id } });
            const readWake = () => inTx(async tx => {
                const minted = await mintManagedMachineSecretUseInTx(tx, {
                    managedMachineId: allocated.id, requesterAccountId: account.accountId,
                    resourceId: pin.resourceId, expectedRevision: pin.resourceRevision, jobId: queued.run.id,
                    workerIdentity: 'runtime_worker', expiresAt: new Date(Date.now() + 60_000), hostedPreset: true,
                });
                if (!minted.ok) throw new Error(`Expected admitted wake use, got ${minted.error}`);
                return await readRuntimeWorkerWakeSecretInTx(tx, minted.value);
            });
            const openWake = () => openHostedProvider({
                managedId: allocated.id, requesterAccountId: account.accountId, requestId: queued.run.id,
                ...scopedPresetContent.launch.provider,
                credentialRef: { kind: 'saved_secret', resourceId: pin.resourceId, resourceRevision: pin.resourceRevision },
            });
            expect(await readWake()).toMatchObject({ ok: true, value: {
                resourceId: pin.resourceId, revision: pin.resourceRevision, secretValue: 'test-only-held-wake-token',
            } });
            await expect(openWake()).resolves.toMatchObject({ credential: 'test-only-held-wake-token' });
            expect(JSON.stringify(allocated)).not.toContain('test-only-held-wake-token');
            expect(allocated.admittedInput).toMatchObject({ hostedWakeCredentialSealed: expect.any(String) });
            expect(JSON.stringify(admission)).not.toMatch(/test-only-held-wake-token|hostedWakeCredential/);
            // What stops, starts and deletes a computer that was made.
            const openMade = () => openHostedProvider({
                managedId: allocated.id, requesterAccountId: account.accountId, requestId: queued.run.id, made: true,
                ...scopedPresetContent.launch.provider,
                credentialRef: { kind: 'saved_secret', resourceId: pin.resourceId, resourceRevision: pin.resourceRevision },
            });
            process.env.HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY = 'optional';
            const rewriteConsent = async (name: string, ref: typeof namedLogin.ref, purpose: 'cloud_machine_wake' | 'api_deploy' = 'cloud_machine_wake') => {
                const { revision } = await db.savedSecretResource.findUniqueOrThrow({ where: { id: consentId }, select: { revision: true } });
                expect(await inTx(tx => updateSavedSecretResourceInTx(tx, {
                    env: legalEnv, accountId: account.accountId, resourceId: consentId, expectedRevision: revision, termsAcceptance,
                    displayName: name, kind: 'token', toMode: 'plain',
                    storedContent: { t: 'plain', v: { v: 3, kind: 'token', name, source: { kind: 'qualified-connected-account', ref },
                        hostedWorkerConsents: [{ service: 'always_on', purpose }] } },
                }))).toMatchObject({ ok: true });
            };
            // Another account behind it, or no permission any more, is not what was saved.
            for (const [ref, purpose] of [[siblingLogin.ref, 'cloud_machine_wake'], [namedLogin.ref, 'api_deploy']] as const) {
                await rewriteConsent('Named fixture login', ref, purpose);
                expect(await start(queued.run.id)).toEqual({ status: 'automation_rearm_required' });
                expect(await readWake()).toMatchObject({ ok: false });
                await expect(openWake()).rejects.toMatchObject({ code: expect.stringMatching(/^automation_(rearm|resource_consent)_required$/) });
            }
            // A new name for the same account changes nothing the person approved.
            await rewriteConsent('Renamed fixture login', namedLogin.ref);
            expect(await start(queued.run.id)).toMatchObject({ status: 'available' });
            expect(await readWake()).toMatchObject({ ok: true, value: { secretValue: 'test-only-held-wake-token' } });
            await expect(openWake()).resolves.toMatchObject({ credential: 'test-only-held-wake-token' });
            // A computer made after that records the key as it is now, which tells later whether it was replaced.
            const afterRename = await queueRun();
            if (afterRename.kind !== 'admitted') throw new Error(`Expected admitted Run, got ${afterRename.kind}`);
            const laterMachine = (await admitHostedPresetSandbox({ job: await issue(afterRename.run.id) })).machine;
            const { revision } = await db.savedSecretResource.findUniqueOrThrow({ where: { id: consentId }, select: { revision: true } });
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: laterMachine.id } })).toMatchObject({
                bootstrapCredentialRef: { resourceId: consentId, resourceRevision: revision },
            });
            await db.managedMachine.delete({ where: { id: laterMachine.id } });
            await db.automationRun.delete({ where: { id: afterRename.run.id } });
            await db.automation.update({ where: { id: automationId }, data: { armedWorkflowGrant: prismaRuntime.DbNull } });
            expect(await readWake()).toEqual({ ok: false, error: 'automation_rearm_required' });
            await expect(openWake()).rejects.toMatchObject({ code: 'automation_rearm_required' });
            // Nothing was made yet, so the computer's own copy opens nothing either.
            await expect(openMade()).rejects.toMatchObject({ code: 'automation_rearm_required' });
            if (arm === null) throw new Error('Expected the retained arm');
            await db.automation.update({ where: { id: automationId }, data: { armedWorkflowGrant: arm } });
            expect(admission).toMatchObject({ replayed: false,
                presetContentOverride: { content: { t: 'encrypted' } } });
            expect(allocated.admittedInput).toMatchObject({ hostedTeardownCopyDataKeySealed: expect.any(String) });
            expect(JSON.stringify(allocated)).not.toContain(copyDataKey);
            expect(JSON.stringify(allocated)).not.toContain(scopedPresetContent.name);
            expect(allocated.launch).not.toMatchObject({ content: original.content });
            await expect(openHostedPresetSnapshot(allocated)).resolves.toMatchObject({
                opened: scopedPresetContent,
            });
            expect(await admitHostedPresetSandbox({ job })).toMatchObject({
                replayed: true, machine: { id: allocated.id },
            });
            const replacementJob = { ...job, hostedEscrowArmingGrantId: randomUUID() };
            await expect(admitHostedPresetSandbox({ job: replacementJob })).rejects.toMatchObject({ code: 'request_conflict' });

            const installationSeed = randomBytes(32);
            const installation = await createXWingDraft11Recipient(installationSeed);
            const installationId = randomUUID();
            const guestSigner = tweetnacl.sign.keyPair();
            const verifiedInstallation = {
                machineId: deriveManagedRestrictedMachineIdV1({ homeId, accountId: account.accountId, managedId: allocated.id, installationId }),
                installationId,
                installationEd25519Pk: encodeBase64(guestSigner.publicKey, 'base64url'),
                installationXWingPk: encodeBase64(installation.publicKey, 'base64url'),
            };
            if (!('presetContent' in admission)) throw new Error('Expected the opaque hosted launch');
            const { machine, presetContent } = admission;
            const { machineId, ...guestInstallation } = verifiedInstallation;
            const sandboxId = 'arm-bound-sandbox';
            const frame = (value: unknown, flags = 0) => {
                const bytes = Buffer.from(JSON.stringify(value));
                const header = Buffer.alloc(5);
                header[0] = flags;
                header.writeUInt32BE(bytes.length, 1);
                return Buffer.concat([header, bytes]);
            };
            const fetchE2b = vi.fn<typeof fetch>(async (url, init) => {
                const location = new URL(String(url));
                if (location.origin === 'https://api.e2b.app' && location.pathname === '/v2/sandboxes' && init?.method === 'POST') {
                    expect(new Headers(init.headers).get('x-api-key')).toBe('test-only-held-wake-token');
                    return Response.json({ sandboxID: sandboxId });
                }
                if (location.origin === 'https://api.e2b.app' && location.pathname === `/sandboxes/${sandboxId}`) {
                    return Response.json({ sandboxID: sandboxId, state: 'running', envdAccessToken: 'guest-token',
                        endAt: new Date(Date.now() + 300_000).toISOString(), metadata: { 'happier-managed-id': machine.id } });
                }
                if (location.pathname === '/process.Process/Start') {
                    const command = JSON.parse(new TextDecoder().decode((init?.body as Uint8Array).subarray(5)));
                    const platform = answerPlatformProbe(command.process.args.join(' '));
                    // The private copy keeps the prepared image, so nothing is installed here.
                    if (platform === undefined) expect(command.process.args.join(' ')).toMatch(
                        /\/opt\/happier\/cli-dev\/current\/happier.*machine.*installation-public-key/);
                    const retainedAllocation = await db.managedMachine.findUniqueOrThrow({ where: { id: machine.id } });
                    expect(retainedAllocation).toMatchObject({ allocation: 'bound', resource: null });
                    expect(JSON.stringify(retainedAllocation.launch)).not.toContain(sandboxId);
                    return new Response(Buffer.concat([
                        frame({ event: { start: { pid: 1 } } }),
                        frame({ event: { data: { stdout: encodeBase64(Buffer.from(platform ?? JSON.stringify(guestInstallation))) } } }),
                        frame({ event: { end: { exited: true, exitCode: 0 } } }), frame({}, 2),
                    ]));
                }
                throw new Error(`Unexpected hosted provision request: ${location.href}`);
            });
            const provision = createHostedPresetSandboxProvisioner({ env: {}, fetch: fetchE2b });
            const provisionInput = { managed: machine, presetContent, signal: new AbortController().signal };
            await expect(provision({ ...provisionInput, job: replacementJob })).rejects
                .toMatchObject({ code: 'automation_rearm_required' });
            expect(fetchE2b).not.toHaveBeenCalled();
            const provisioned = await provision({ ...provisionInput, job });
            expect(provisioned.hostedInstallation).toEqual(guestInstallation);
            const { nativeResource } = provisioned;
            expect(await db.managedMachine.findUnique({ where: { id: machine.id } })).toMatchObject({
                allocation: 'bound', resource: null,
            });
            try {
                for (const url of cloudUrls) {
                    process.env.HAPPIER_CANONICAL_SERVER_URL = url;
                    const outcome = await openMade().then(
                        () => 'opened', error => error instanceof ManagedMachineError ? error.code : 'unexpected_error',
                    );
                    expect.soft(outcome, url).toBe('broker_operation_unavailable');
                    expect.soft(await openHostedPresetSnapshot(allocated), url).toBeNull();
                }
            } finally {
                process.env.HAPPIER_CANONICAL_SERVER_URL = ownHomeUrl;
            }
            const enroll = (pinnedJob = job, guest = guestInstallation, resource = nativeResource) => {
                const enrollment = {
                    job: pinnedJob, managedId: machine.id, nativeResource: resource,
                    installationPublicKey: decodeBase64(guest.installationEd25519Pk, 'base64url'),
                    hostedInstallation: guest,
                };
                return inTx(tx => enrollHostedPresetSandboxInTx(tx, enrollment));
            };
            await expect(enroll(replacementJob)).rejects.toMatchObject({ code: 'automation_rearm_required' });
            await expect(enroll(job, guestInstallation, { id: 'foreign-native-resource' }))
                .rejects.toMatchObject({ code: 'resource_mismatch' });
            expect(await db.machine.count({ where: { accountId: account.accountId } })).toBe(0);
            const before = await db.automation.findUniqueOrThrow({ where: { id: automationId } });
            for (const [change, data] of [
                ['turned off', { enabled: false, armedWorkflowGrant: prismaRuntime.DbNull }],
                ['saved again', { templateVersion: before.templateVersion + 1, armedWorkflowGrant: { ...arm as object, armingGrantId: randomUUID() } }],
                ['deleted', { enabled: false, deletedAt: new Date(), armedWorkflowGrant: prismaRuntime.DbNull }],
            ] as const) {
                await db.automation.update({ where: { id: automationId }, data });
                const sent = fetchE2b.mock.calls.length;
                // It makes no computer and starts no Run any more; the one that was made can still be ended.
                await expect(openWake(), change).rejects.toMatchObject({ code: 'automation_rearm_required' });
                await expect(provision({ ...provisionInput, job }), change).rejects.toMatchObject({ code: 'automation_rearm_required' });
                await expect(enroll(), change).rejects.toMatchObject({ code: 'automation_rearm_required' });
                expect(fetchE2b, change).toHaveBeenCalledTimes(sent);
                await expect.soft(openMade(), change).resolves.toMatchObject({ credential: 'test-only-held-wake-token' });
            }
            await db.automation.update({ where: { id: automationId }, data: {
                enabled: before.enabled, deletedAt: before.deletedAt, templateVersion: before.templateVersion, armedWorkflowGrant: arm } });
            const firstEnrollment = await enroll();
            expect(firstEnrollment).toMatchObject({ enrolledMachineId: machineId, installationId,
                nativeRegistration: { kind: 'hosted', installationBinding: { v: 2, installationId }, privateProvisionTrust: { accountMlDsa65Pk: accountBinding.binding.mlDsa65Pk }, token: expect.any(String) } });
            const retryEnrollment = await enroll();
            expect(retryEnrollment).toMatchObject({ enrolledMachineId: machineId, alreadyEnrolled: true,
                nativeRegistration: { kind: 'hosted', installationBinding: { v: 2, installationId }, privateProvisionTrust: { accountMlDsa65Pk: accountBinding.binding.mlDsa65Pk }, token: expect.any(String) } });
            const exactPacket = retryEnrollment.nativeRegistration;
            if (exactPacket?.kind !== 'hosted' || firstEnrollment.nativeRegistration?.kind !== 'hosted') throw new Error('Expected the native sign-in packet');
            expect(Object.keys(exactPacket).sort()).toEqual(['installationBinding', 'kind', 'privateProvisionTrust', 'token']);
            expect(exactPacket.installationBinding).toEqual(firstEnrollment.nativeRegistration.installationBinding);
            expect(await db.automationRunAssignment.count({ where: { runId: queued.run.id } })).toBe(0);
            const installationProof = signMachineInstallationProof({
                privateKey: guestSigner.secretKey,
                payload: { version: 1, installationId, accountId: account.accountId, machineId,
                    installationXWingPublicKey: guestInstallation.installationXWingPk },
            });
            await withAuthenticatedTestApp(machinesRoutes, async machineApp => {
                const headers = { authorization: `Bearer ${exactPacket.token}` };
                const payload = { id: machineId, installationId, installationBinding: exactPacket.installationBinding,
                    installationProof, managedEnrollment: { homeId, managedId: machine.id, requestId: queued.run.id,
                        expectedIntentRevision: retryEnrollment.nativeRegistrationIntentRevision } };
                const register = (body: typeof payload) => machineApp.inject({
                    method: 'POST', url: '/v1/machines', headers, payload: body,
                });
                const receipt = await register(payload);
                expect(receipt.statusCode, receipt.body).toBe(200);
                expect(receipt.json()).toEqual({ machine: { id: machineId } });
                expect((await register({ ...payload, installationId: randomUUID() })).statusCode).toBe(403);
                const reconnect = await machineApp.inject({
                    method: 'GET', url: `/v1/machines/${machineId}/installation-data-key`, headers,
                });
                expect(reconnect.statusCode, reconnect.body).toBe(200);
                expect(reconnect.json()).toMatchObject({ installationDataEncryptionKey: expect.any(String) });
                await db.automation.update({ where: { id: automationId }, data: { armedWorkflowGrant: prismaRuntime.DbNull } });
                try {
                    const stale = await register(payload);
                    expect(stale.statusCode, stale.body).toBe(409);
                    expect(stale.json()).toEqual({ error: 'automation_rearm_required' });
                } finally {
                    await db.automation.update({ where: { id: automationId }, data: { armedWorkflowGrant: arm } });
                }
            }, { authentication: 'real' });
            await expect(enroll(job, { ...guestInstallation, installationId: randomUUID() }))
                .rejects.toMatchObject({ code: 'enrollment_retired' });
            const enrolled = await db.machine.findUniqueOrThrow({ where: { id: machineId } });
            expect(enrolled).toMatchObject({
                accountId: account.accountId, accessClass: 'restricted', installationId,
                installationBinding: { v: 2, installationId }, signInId: expect.any(String), active: false,
            });
            expect(await readMachineIdsMadeForOneRunInTx(db, [machineId])).toEqual(new Set([machineId]));
            if (!enrolled.dataEncryptionKey || !enrolled.installationDataEncryptionKey) throw new Error('Expected both Machine DEK envelopes');
            const accountKey = await openEncryptedDataKeyEnvelopeV1({
                envelope: enrolled.dataEncryptionKey, recipient: account.currentRecipient, purpose: 'machine', kem: await loadXWingDraft11(),
            });
            const guestKey = await openMachineInstallationDataKeyEnvelopeV1({
                envelope: enrolled.installationDataEncryptionKey, recipient: { homeId, accountId: account.accountId, machineId, installationId },
                installationXWing: installation, scope: { purpose: 'machine' },
            });
            installation.secretKey.fill(0);
            expect(guestKey).toHaveLength(32);
            expect(guestKey).toEqual(accountKey);
            accountKey?.fill(0);
            guestKey?.fill(0);

            const placement = {
                homeId, accountId: account.accountId, presetId, managedId: allocated.id, automationId,
                runId: queued.run.id, automationRunId: queued.run.id, templateVersion: scope.templateVersion,
            };
            const issueBinding = (pinnedJob = job) => inTx(async tx => issueHostedRestrictedInstallationBindingInTx(tx, {
                job: pinnedJob, placement, verifiedInstallation,
            }));
            const issuedBinding = (await issueBinding())?.binding;
            const current = await start(queued.run.id);
            if (current.status !== 'available') throw new Error('Expected the current arm for verification');
            const delegated = {
                currentArm: current.grant,
                scope: { ...scope, managedId: allocated.id, runId: queued.run.id, automationRunId: queued.run.id, ...verifiedInstallation },
                presetId,
                delegate: { kind: 'home' as const, keyId: scope.armingGrantId },
            };
            const expected = { v: 1 as const, homeId, accountId: account.accountId, ...verifiedInstallation };
            const verifyBinding = (expectedInstallation: typeof expected) => verifyMachineInstallationBindingV1({
                binding: issuedBinding, expected: expectedInstallation, delegated, accountMlDsa65Pk: accountBinding.binding.mlDsa65Pk,
            });
            await expect(verifyBinding(expected)).resolves.toMatchObject({ v: 2, installationId: verifiedInstallation.installationId });
            await expect(verifyBinding({ ...expected, installationId: randomUUID() })).resolves.toBeNull();
            await expect(issueBinding(replacementJob)).resolves.toBeNull();

            const runGrantScope = { homeId, accountId: account.accountId, automationId,
                templateVersion: scope.templateVersion, armingGrantId: scope.armingGrantId,
                runId: queued.run.id, automationRunId: queued.run.id, managedId: machine.id, machineId, installationId };

            await db.machine.update({ where: { id: machineId }, data: { active: true, lastActiveAt: new Date() } });
            const ready = await inTx(tx => readHostedPresetReadyPlacementInTx(tx, {
                homeId, managedId: machine.id, runId: queued.run.id,
            }));
            if (!ready) throw new Error('Expected the enrolled installation to be ready');
            const { prepareHostedRestrictedWorkflowReadyGrant } = await import('@/app/automations/automationArmingGrant');
            const preparedGrant = await prepareHostedRestrictedWorkflowReadyGrant(ready);
            expect(preparedGrant).toMatchObject({ v: 1, ...runGrantScope, originProof: { v: 2 } });
            if (!preparedGrant) throw new Error('Expected the Home-delegated Run box');
            const receiverSeed = Uint8Array.from(installationSeed);
            try {
                const plaintext = await openMachineSecretGrantBoxV1({ sealedContent: preparedGrant.sealedContent,
                    context: automationRunGrantXWingContextV1(runGrantScope), recipientXWingSeed: installationSeed });
                if (!plaintext) throw new Error('Expected the exact installation to open the box');
                try {
                    const opened = readRestrictedWorkflowRunClaimPlaintext(plaintext, runGrantScope);
                    expect(opened).toMatchObject({ accountId: account.accountId, runId: queued.run.id,
                        accountCurrentness: { mode: 'e2ee', contentKeyFingerprint: accountCurrentness.contentKeyFingerprint },
                        definition: initialArm.hostedMaterial.definition, resources: [],
                        recipientKeyEnvelopes: [{ recipientAccountId: account.accountId }] });
                    opened?.runDataKey.fill(0);
                } finally {
                    plaintext.fill(0);
                }
            } finally {
                installationSeed.fill(0);
            }
            await expect(prepareHostedRestrictedWorkflowReadyGrant({ ...ready, installationId: randomUUID() }))
                .rejects.toMatchObject({ code: 'automation_rearm_required' });
            const runGrant = preparedGrant;
            const verifyRunProof = (grant: typeof runGrant) => verifyRestrictedMachineProof({
                binding: issuedBinding, expected, accountMlDsa65Pk: accountBinding.binding.mlDsa65Pk,
                delegated, run: { grant, scope: runGrantScope },
            });
            await expect(verifyRunProof(runGrant)).resolves.toMatchObject({ v: 2, installationId });
            await expect(verifyRunProof({ ...runGrant, installationId: randomUUID() })).resolves.toBeNull();
            const otherBox = await sealMachineSecretGrantBoxV1({
                plaintext: new TextEncoder().encode('different-box'), recipientXWingPublicKey: installation.publicKey,
                context: automationRunGrantXWingContextV1(runGrantScope), randomBytes,
            });
            await expect(verifyRunProof({ ...runGrant, sealedContent: otherBox })).resolves.toBeNull();
            const bind = (hostedRunGrant?: typeof runGrant) => inTx(tx => {
                const input = { custodianAccountId: account.accountId, homeId, runId: queued.run.id,
                    managedId: machine.id, enrolledMachineId: machineId, hostedRunGrant };
                return bindPresetAcquiredMachineToAutomationRunInTx(tx, input);
            });
            await expect(bind()).rejects.toMatchObject({ code: 'no_trusted_machine_online' });
            await expect(bind({ ...runGrant, installationId: randomUUID() })).rejects.toMatchObject({ code: 'automation_rearm_required' });
            await db.automation.update({ where: { id: automationId }, data: { armedWorkflowGrant: prismaRuntime.DbNull } });
            await expect(bind(runGrant)).rejects.toMatchObject({ code: 'automation_rearm_required' });
            await db.automation.update({ where: { id: automationId }, data: { armedWorkflowGrant: arm } });
            expect(await db.automationRunAssignment.count({ where: { runId: queued.run.id } })).toBe(0);
            let readinessReads = 0;
            const stopReadinessCost = observeSqliteRequests({ before: ({ model, action, args }) => {
                if (model === 'ManagedMachine' && action === 'findUnique' && args && typeof args === 'object'
                    && 'select' in args && args.select && typeof args.select === 'object'
                    && 'creationState' in args.select && 'enrolledMachine' in args.select) readinessReads++;
            } });
            const assignmentErrors: unknown[] = [];
            const assignmentWorker = startHostedPresetWorker({ redisEnabled: false,
                onError: error => { assignmentErrors.push(error); },
                // The Home keeps this computer running while its Run needs it.
                fetch: async url => String(url).endsWith('/timeout') ? new Response(null, { status: 204 })
                    : Response.json({ sandboxID: 'arm-bound-sandbox', state: 'running', endAt: new Date(Date.now() + 3_600_000).toISOString(),
                        envdAccessToken: 'guest-token', metadata: { 'happier-managed-id': machine.id } }),
                onReadyPlacement: async placement => {
                    await prepareHostedRestrictedWorkflowReadyGrant(placement);
                    return runGrant;
                },
            });
            try {
                await assignmentWorker.settled();
                expect(assignmentErrors).toEqual([]);
            } finally {
                await assignmentWorker.stop();
                stopReadinessCost();
            }
            console.log('HOSTED_PERF readinessReads=' + readinessReads);
            expect.soft(readinessReads).toBe(1);
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: queued.run.id },
                select: { state: true, attempt: true, managedCreationId: true, assignments: true } })).toMatchObject({
                state: 'queued', attempt: 0, managedCreationId: machine.id,
                assignments: [{ machineId, admittedMachineInstallationId: installationId, restrictedRunGrant: runGrant }],
            });
            const heldForRevocation = await queueRun();
            if (heldForRevocation.kind !== 'admitted') throw new Error('Expected a separate queued Run for revocation');
            const registration = firstEnrollment.nativeRegistration;
            if (!registration || registration.kind !== 'hosted') throw new Error('Expected a native Restricted credential');
            await withAuthenticatedTestApp(http => {
                registerAutomationV3Routes(http);
                registerWorkflowRunStorageRoutes(http);
            }, async claimApp => {
                const path = AUTOMATION_WORKER_CLAIM_HTTP_PATH;
                const body = { machineId, scope: 'workflow', leaseDurationMs: 30_000 };
                const post = (url: string, payload: Record<string, unknown>, nonce = randomUUID(),
                    requestingInstallationId = installationId) => claimApp.inject({
                    method: 'POST', url, payload, headers: { authorization: `Bearer ${registration.token}`,
                        [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                            keyPair: guestSigner, machineId, installationId: requestingInstallationId, path: url, body: payload, nonce,
                        }),
                    },
                });
                const claim = (nonce = randomUUID(), requestingInstallationId = installationId) =>
                    post(path, body, nonce, requestingInstallationId);
                expect((await claim(randomUUID(), randomUUID())).statusCode).toBe(403);
                await db.automation.update({ where: { id: automationId }, data: { armedWorkflowGrant: prismaRuntime.DbNull } });
                const stale = await claim();
                expect(stale.statusCode, stale.body).toBe(409);
                expect(stale.json()).toEqual({ error: 'automation_rearm_required' });
                await db.automation.update({ where: { id: automationId }, data: { armedWorkflowGrant: arm } });
                const nonce = randomUUID();
                const exact = await claim(nonce);
                expect(exact.statusCode, exact.body).toBe(200);
                expect(exact.json()).toMatchObject({ run: { id: queued.run.id, attempt: 1 }, restrictedRunGrant: runGrant });
                const replay = await claim(nonce);
                expect(replay.statusCode, replay.body).toBe(200);
                const { accountCurrentness: replayCurrentness, ...replayedReceipt } = replay.json();
                const { accountCurrentness: claimedCurrentness, ...originalReceipt } = exact.json();
                expect(replayedReceipt).toEqual(originalReceipt);
                expect(replayCurrentness).toMatchObject({
                    mode: claimedCurrentness.mode,
                    contentKeyFingerprint: claimedCurrentness.contentKeyFingerprint,
                });
                expect(replayCurrentness.version).toBeGreaterThanOrEqual(claimedCurrentness.version);
                const independent = await claim();
                expect(independent.statusCode, independent.body).toBe(200);
                expect(independent.json()).toMatchObject({ run: null });
                expect(independent.json()).not.toHaveProperty('restrictedRunGrant');
                await expect(db.automationRun.findUnique({ where: { id: queued.run.id }, select: { attempt: true } }))
                    .resolves.toEqual({ attempt: 1 });
                await db.automation.update({ where: { id: automationId }, data: { armedWorkflowGrant: prismaRuntime.DbNull } });
                const revokedReplay = await claim(nonce);
                expect(revokedReplay.statusCode, revokedReplay.body).toBe(409);
                expect(revokedReplay.json()).toEqual({ error: 'automation_rearm_required' });
                await db.automation.update({ where: { id: automationId }, data: { armedWorkflowGrant: arm } });

                const { run: admitted, accountCurrentness: witness, restrictedRunGrant } = exact.json();
                const runId = queued.run.id;
                const receiverPlaintext = await openMachineSecretGrantBoxV1({
                    sealedContent: restrictedRunGrant.sealedContent, context: automationRunGrantXWingContextV1(runGrantScope),
                    recipientXWingSeed: receiverSeed,
                }).finally(() => receiverSeed.fill(0));
                if (!receiverPlaintext) throw new Error('The guest must open the box returned by its exact claim');
                const received = readRestrictedWorkflowRunClaimPlaintext(receiverPlaintext, runGrantScope);
                receiverPlaintext.fill(0);
                if (!received) throw new Error('Expected the claimed Workflow material');
                const { runDataKey, recipientKeyEnvelopes } = received;
                try {
                    const { inlineDefinition } = received.definition;
                    if (!inlineDefinition) throw new Error('Expected an inline Workflow definition');
                    const encryption = { mode: 'e2ee' as const, randomBytes, runDataKey };
                    const binding = { v: 1 as const, runId, accountId: account.accountId };
                    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                        ...encryption, binding: { ...binding, purpose: 'accepted_snapshot' },
                        acceptedSnapshot: await materializeWorkflowAcceptedSnapshotFixture({
                            definition: inlineDefinition,
                            context: { source: { kind: 'automation', automationId }, machineId, inputs: {},
                                executionTarget: { kind: 'session' }, authorization: { principal: { kind: 'host' } },
                                workspaceTarget: { project: { machineId, directory: '/repo', checkoutRootPath: '/repo' } } },
                            effects: { readActionContract: async actionId => freezeWorkflowActionContractV1(
                                actionSpecToActionDefinitionV1(getActionSpec(ActionIdSchema.parse(actionId))),
                            ) },
                        }),
                    }));
                    const snapshot = {
                        operation: 'accepted-snapshot.resolve', publisherMachineId: machineId, automationId, runId,
                        expectedAttempt: 1, expectedRevision: admitted.revision, accountCurrentness: witness,
                        definitionEnvelope: admitted.executionInputEnvelope, acceptedEnvelope,
                        recipientKeyEnvelopes, restrictedRunGrant,
                    };
                    const alteredGrant = { ...restrictedRunGrant, sealedContent: otherBox };
                    const altered = await post(WORKFLOW_RUN_STORAGE_HTTP_PATH, { ...snapshot, restrictedRunGrant: alteredGrant });
                    expect(altered.statusCode, altered.body).toBe(403);
                    expect(altered.json()).toEqual({ error: 'run_access_denied' });
                    const resolved = await post(WORKFLOW_RUN_STORAGE_HTTP_PATH, snapshot);
                    expect(resolved.statusCode, resolved.body).toBe(200);
                    const rootId = randomUUID();
                    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                        ...encryption, binding: { ...binding, purpose: 'checkpoint' },
                        checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '1',
                            frontier: { nextBlockOrdinal: 0, paused: false } },
                    }));
                    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                        ...encryption, binding: { ...binding, purpose: 'invocation_progress', recordId: rootId, sequence: '0',
                            parentRecordId: null, memberOrdinal: '0', attempt: '0' },
                        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
                            blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId },
                    }));
                    const initialize = {
                        operation: 'initialize', publisherMachineId: machineId, runId, parentAttempt: 1,
                        expectedRevision: resolved.json().run.revision, accountCurrentness: witness, restrictedRunGrant,
                        checkpointEnvelope, rootInvocation: { id: rootId, contentEnvelope }, rootLifecycle: 'running',
                    };
                    const initialized = await post(WORKFLOW_RUN_STORAGE_HTTP_PATH, initialize);
                    expect(initialized.statusCode, initialized.body).toBe(200);
                    expect(initialized.json()).toMatchObject({ initialization: 'created', run: { id: runId, state: 'running' } });
                    await expect(db.automationRun.findUniqueOrThrow({
                        where: { id: runId }, select: { attempt: true, state: true },
                    })).resolves.toEqual({ attempt: 1, state: 'running' });
                } finally {
                    runDataKey.fill(0);
                }
            }, { authentication: 'real' }).finally(() => receiverSeed.fill(0));
            guestSigner.secretKey.fill(0);

            const enabled = await settingsRequest('GET');
            expect(enabled.statusCode, enabled.body).toBe(200);
            expect(enabled.json()).toEqual({ enabled: true });

            const revoked = await settingsRequest('DELETE');
            expect(revoked.statusCode, revoked.body).toBe(204);
            expect(await readArm()).toBeNull();
            await expect(enroll()).rejects.toMatchObject({ code: 'automation_rearm_required' });
            await expect(issueBinding()).resolves.toBeNull();
            await expect(admitHostedPresetSandbox({ job })).rejects
                .toMatchObject({ code: 'automation_rearm_required' });
            const withdrawing = await db.managedMachine.findUniqueOrThrow({ where: { id: allocated.id } });
            await expect(openHostedPresetSnapshot(withdrawing)).resolves.toMatchObject({
                opened: scopedPresetContent,
            });
            expect(await db.automationRun.findUnique({ where: { id: heldForRevocation.run.id } })).toMatchObject({
                state: 'failed', errorCode: 'automation_rearm_required',
            });
            const disabled = await settingsRequest('GET');
            expect(disabled.json()).toEqual({ enabled: false });
            expect((await settingsRequest('DELETE')).statusCode).toBe(204);
            const staleCreateRetry = await request();
            expect(staleCreateRetry.statusCode, staleCreateRetry.body).toBe(409);
            expect(staleCreateRetry.json()).toEqual({ error: 'automation_create_conflict' });
            expect(await readArm()).toBeNull();
            expect(await start(heldForRevocation.run.id)).toEqual({ status: 'automation_rearm_required' });
            const unarmed = await queueRun();
            if (unarmed.kind !== 'admitted') throw new Error(`Expected fresh admitted Run, got ${unarmed.kind}`);
            expect(await start(unarmed.run.id)).toEqual({ status: 'unarmed' });
            await expect(issue(unarmed.run.id)).rejects
                .toMatchObject({ code: 'automation_rearm_required' });
            expect(await db.managedMachine.findUnique({
                where: { homeId_admittedActionRequestId: { homeId, admittedActionRequestId: unarmed.run.id } },
            })).toBeNull();

            expect((await settingsRequest('PUT')).statusCode).toBe(200);
            const renewedScope = { ...scope, templateVersion: 2, armingGrantId: randomUUID() };
            const { envelope: renewedArm } = await makeArm(renewedScope, resources);
            const renewed = await app.inject({ method: 'PATCH', url: `/v3/automations/${automationId}`,
                headers: { 'x-test-user-id': account.accountId }, payload: {
                    expectedTemplateVersion: scope.templateVersion,
                    executionRecipe: buildEncryptedColdWorkflowRecipe(renewedScope.templateVersion),
                    restrictedArmingGrant: renewedArm,
                },
            });
            expect(renewed.statusCode, renewed.body).toBe(200);
            const renewedRun = await queueRun();
            if (renewedRun.kind !== 'admitted') throw new Error(`Expected the replacement arm Run, got ${renewedRun.kind}`);
            await expect(issue(renewedRun.run.id)).resolves.toMatchObject({
                hostedEscrowArmingGrantId: renewedScope.armingGrantId,
            });
            await expect(enroll()).rejects.toMatchObject({ code: 'automation_rearm_required' });
            expect(await db.machine.count({ where: { accountId: account.accountId } })).toBe(1);

            await auth.signOutEverywhere(account.accountId);
            expect(await readArm()).toBeNull();
            expect(await db.automationRun.findUnique({ where: { id: renewedRun.run.id } })).toMatchObject({
                state: 'failed', attempt: 0, errorCode: 'automation_rearm_required',
            });
        } finally {
            await app.close();
        }
    });

    it('selects Restricted enrollment for a daemon-acquired guest without a Workflow Run', async () => {

        const account = await createRotatedE2eeAccount({ seed: 39 });
        const controller = { machineId: randomUUID(), installationId: randomUUID() };
        await db.machine.create({ data: { id: controller.machineId, installationId: controller.installationId,
            accountId: account.accountId, metadata: 'controller', active: true } });
        const requestId = randomUUID();
        const row = await db.managedMachine.create({ data: {
            homeId, custodianAccountId: account.accountId, controllerMachineId: controller.machineId,
            controllerInstallationId: controller.installationId, admittedActionRequestId: requestId,
            admittedInput: {}, allocation: 'bound', launch: hostedSandboxLaunch, retention: { kind: 'until-delete' },
            wakeOnAcceptedMessage: false,
        } });
        const prepare = () => inTx(tx => readRestrictedControllerEnrollmentInTx(tx, row, requestId, controller));
        await expect(prepare()).resolves.toEqual({ kind: 'full' });
        await db.account.update({ where: { id: account.accountId }, data: { cloudMachineDefaultAccess: 'restricted' } });
        await db.machine.update({ where: { id: controller.machineId }, data: { kind: 'ephemeral_session_runner' } });
        await expect(prepare()).rejects.toMatchObject({ code: 'no_trusted_machine_online' });
        await db.machine.update({ where: { id: controller.machineId }, data: { kind: 'persistent' } });
        const context = await prepare();
        expect(context).toMatchObject({ kind: 'machine', accountBinding: {
            binding: { homeId, accountId: account.accountId },
        } });
        if (context.kind !== 'machine') throw new Error('Expected the ordinary guest binding context');
        const guest = await createXWingDraft11Recipient(randomBytes(32));
        const replacement = await createXWingDraft11Recipient(randomBytes(32));
        const installationId = randomUUID();
        const machineId = deriveManagedRestrictedMachineIdV1({ homeId, accountId: account.accountId, managedId: row.id, installationId });
        guest.secretKey.fill(0);
        replacement.secretKey.fill(0);
        const controllerKeys = tweetnacl.sign.keyPair();
        const pairing = await signMachineInstallationBindingV1({ payload: { v: 1, homeId, accountId: account.accountId, ...controller,
            installationEd25519Pk: encodeBase64(controllerKeys.publicKey, 'base64url'),
            installationXWingPk: encodeBase64(replacement.publicKey, 'base64url') }, accountMlDsa65Pk: context.accountBinding.binding.mlDsa65Pk,
            recoverySecret: new Uint8Array(32).fill(51), randomBytes });
        if (!pairing) throw new Error('Expected a paired controller');
        // The paired controller signs for its guest with its own installation key.
        const signGuest = (approverEd25519SecretKey: Uint8Array) => signMachineInstallationBindingV3({ approver: pairing, approverEd25519SecretKey,
            payload: { v: 1, homeId, accountId: account.accountId, machineId, installationId,
                installationEd25519Pk: encodeBase64(tweetnacl.sign.keyPair().publicKey, 'base64url'),
                installationXWingPk: encodeBase64(guest.publicKey, 'base64url') } });
        const installationBinding = signGuest(controllerKeys.secretKey);
        const issue = (binding: typeof installationBinding, changed: Readonly<{ row?: typeof row; controllerMachineId?: string }> = {}) =>
            inTx(tx => issueRestrictedControllerMachineEnrollmentInTx(tx, {
                homeId, accountId: account.accountId, row, requestId, controllerMachineId: controller.machineId,
                accountBinding: context.accountBinding, installationBinding: binding,
                installationKeySelfBindingV1: encodeBase64(randomBytes(32)), ...changed,
            }));
        // The Home holds no pairing for this controller yet.
        await expect(issue(installationBinding)).rejects.toMatchObject({ code: 'controller_pairing_required' });
        await db.machine.update({ where: { id: controller.machineId }, data: { installationBinding: pairing } });
        await expect(issue(installationBinding, { controllerMachineId: randomUUID() })).rejects.toMatchObject({ code: 'controller_pairing_required' });
        await expect(issue(signGuest(tweetnacl.sign.keyPair().secretKey))).rejects.toMatchObject({ code: 'permission_denied' });
        await expect(issue({ ...installationBinding, installationXWingPk: encodeBase64(replacement.publicKey, 'base64url') }))
            .rejects.toMatchObject({ code: 'permission_denied' });
        await expect(issue(installationBinding, { row: { ...row, id: randomUUID() } })).rejects.toMatchObject({ code: 'permission_denied' });
        expect(await db.accountSignIn.count({ where: { accountId: account.accountId } })).toBe(0);
        const { token } = await issue(installationBinding);
        expect((await auth.verifyToken(token))?.restrictedMachine).toEqual({ v: 1, homeId, machineId, installationId,
            managedEnrollment: { managedId: row.id, requestId } });
        await db.machine.update({ where: { id: controller.machineId }, data: { accessClass: 'restricted' } });
        await expect(prepare()).rejects.toMatchObject({ code: 'no_trusted_machine_online' });
        await db.machine.update({ where: { id: controller.machineId }, data: { accessClass: 'full' } });
        await db.account.update({ where: { id: account.accountId }, data: { cloudMachineDefaultAccess: 'full' } });
        await expect(prepare()).resolves.toEqual({ kind: 'full' });
    });

    it.each(['restricted', 'full'] as const)('checks current armed resource consent before %s placement', async (cloudMachineDefaultAccess) => {

        process.env.HAPPIER_FEATURE_TEAMS__ENABLED = '1';
        process.env.HAPPIER_FEATURE_TEAMS_CREDENTIAL_RESOURCES__ENABLED = '1';
        const plainAccount = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        const controllerInstallationId = randomUUID();
        const controllerKeys = tweetnacl.sign.keyPair();
        const controller = await db.machine.create({ data: {
            id: randomUUID(), accountId: plainAccount.id, active: true,
            installationId: controllerInstallationId,
            installationPublicKey: new Uint8Array(controllerKeys.publicKey),
            metadata: 'controller',
        } });
        await createHostedPreset(plainAccount.id, presetId, 'stop', {
            machineId: controller.id, installationId: controllerInstallationId,
        });
        const accountSeed = 17;
        const account = await createRotatedE2eeAccount({ existingAccountId: plainAccount.id, seed: accountSeed });
        // Rotation activates the Account's scoped OTHER write policy in production.
        await db.account.update({ where: { id: account.accountId }, data: { accountScopedWriteV2At: new Date() } });
        const recoverySecret = new Uint8Array(32).fill(accountSeed + 12);
        const automationId = randomUUID();
        const accountBinding = await inTx(tx => readCurrentAccountPqBindingInTx(tx, account.accountId));
        if (!accountBinding) throw new Error('Expected current Account signing binding');
        const saved = await db.savedSecretResource.create({ data: {
            ownerAccountId: account.accountId, displayName: 'Selected resource', kind: 'value',
            encryptionMode: 'e2ee', storedContent: 'opaque-value',
        } });
        const { mlDsa65Pk: accountMlDsa65Pk } = accountBinding.binding;
        const controllerXWingSeed = randomBytes(32);
        const controllerRecipient = await createXWingDraft11Recipient(controllerXWingSeed);
        controllerRecipient.secretKey.fill(0);
        const controllerInstallation = { v: 1 as const, homeId, accountId: account.accountId, machineId: controller.id,
            installationId: controllerInstallationId, installationEd25519Pk: encodeBase64(controllerKeys.publicKey, 'base64url'),
            installationXWingPk: encodeBase64(controllerRecipient.publicKey, 'base64url') };
        const controllerBinding = await signMachineInstallationBindingV1({ payload: controllerInstallation,
            accountMlDsa65Pk, recoverySecret, randomBytes });
        if (!controllerBinding) throw new Error('Expected the Account-signed controller');
        await db.machine.update({ where: { id: controller.id }, data: {
            installationXWingPublicKey: Buffer.from(controllerRecipient.publicKey), installationBinding: controllerBinding } });
        const accountCurrentness = await inTx(tx => fetchAutomationAccountCurrentnessWitnessTx(tx, account.accountId));
        if (accountCurrentness?.mode !== 'e2ee') throw new Error('Expected the current E2EE Account');
        const savedResource = { kind: 'savedSecret' as const, ownerAccountId: account.accountId,
            resourceId: saved.id, resourceRevision: saved.revision };
        // Arms the way the person's device does: sealed to the paired controller, which attests the key it will sign the start with.
        const sealArm = async (templateVersion: number, targetAutomationId = automationId,
            resources: AutomationArmingGrantV1['resources'] = [savedResource]) => {
            const recipient = projectVerifiedOtherResourceRecipientV1(accountBinding.binding);
            const arm = await prepareAutomationArmingGrantV1({ kind: 'personal-device', resources,
                material: { v: 1, scope: { homeId, accountId: account.accountId, automationId: targetAutomationId, templateVersion,
                    armingGrantId: randomUUID(), presetId },
                    definition: AutomationStoredWorkflowDefinitionV2ReadSchema.parse(readPlainFixtureWorkflowRecipe(presetId, templateVersion, controller.id).workflow.v),
                    launchFacts: projectWorkflowMaterializationLaunchFacts(AccountSettingsSchema.parse({})),
                    runKeySeed: encodeBase64(randomBytes(32)),
                    runKeyCensus: { ownerAccountId: account.accountId, ownerAccountCurrentness: accountCurrentness,
                        ownerWriteRecipient: { kind: 'other', publicKey: encodeBase64(recipient.publicKey),
                            bindingFingerprint: recipient.bindingFingerprint } } },
                installation: controllerInstallation, controllerAccountMlDsa65Pk: accountMlDsa65Pk,
                requesterBinding: accountBinding.proof, requesterXWingPublicKey: account.currentRecipient.publicKey, randomBytes,
                signDelegation: (scope, teamControllerProof) => signRestrictedArmingDelegationV1({ scope, teamControllerProof,
                    accountMlDsa65Pk, recoverySecret, randomBytes }),
                requestAttestation: async scope => ({ installation: controllerBinding,
                    ...await attestTeamControllerArmingKeyV1({ scope, installationSecretKey: controllerKeys.secretKey }) }),
            });
            if (!arm || arm.issuerMode !== undefined) throw new Error('Expected an arm for the paired controller');
            return arm;
        };
        // What the paired controller signs for the guest of one start, with the key inside the stored arm.
        const signGuestOfArm = async (stored: unknown, scope: HostedRestrictedRunGrantOriginScopeV1, sealedContent: string) => {
            const signed = await openTeamControllerArmedWorkflowGrantV1({ grant: AccountArmedWorkflowGrantV1Schema.parse(stored),
                presetId, installation: controllerInstallation, installationEd25519SecretKey: controllerKeys.secretKey,
                installationXWingSeed: controllerXWingSeed, requesterBinding: accountBinding.proof,
                use: async ({ delegation, delegateSigningSeed }) => {
                    const signer = { delegation, delegateSigningSeed, scope, randomBytes };
                    return { installationBinding: await signMachineInstallationBindingV2(signer),
                        originProof: await signHostedRestrictedRunGrantOriginV2({ ...signer, sealedContent }) };
                } });
            if (!signed?.installationBinding || !signed.originProof) throw new Error('Expected the controller to sign for its guest');
            return { installationBinding: signed.installationBinding, originProof: signed.originProof };
        };

        const app = createAuthenticatedTestApp();
        registerAutomationV3Routes(app);
        registerSavedSecretResourceRoutes(app);
        await app.ready();
        try {
            const headers = { 'x-test-user-id': account.accountId };
            const input = {
                automationId, name: 'Armed Cold Workflow', enabled: true, triggers: [],
                executionRecipe: sealFixtureWorkflowRecipe(
                    readPlainFixtureWorkflowRecipe(presetId, 1, controller.id),
                    await readFixtureAccountWritePolicy(account.accountId),
                    account.rotatedRoot,
                ),
                restrictedArmingGrant: await sealArm(1),
            };
            const unsealed = await app.inject({ method: 'POST', url: '/v3/automations', headers, payload: {
                ...input, restrictedArmingGrant: { ...input.restrictedArmingGrant, sealedContent: 'arm-secret-sentinel' },
            } });
            expect(unsealed.statusCode, unsealed.body).toBe(400);
            expect(await db.automation.count({ where: { id: automationId } })).toBe(0);

            const foreignOwner = await db.account.create({ data: { encryptionMode: 'plain' } });
            const shared = await db.savedSecretResource.create({ data: {
                ownerAccountId: foreignOwner.id, displayName: 'Another Account resource', kind: 'value',
                encryptionMode: 'e2ee', storedContent: 'opaque-value',
            } });
            const foreignAutomationId = randomUUID();
            const foreignArm = await sealArm(1, foreignAutomationId, [{
                kind: 'savedSecret', ownerAccountId: foreignOwner.id, resourceId: shared.id, resourceRevision: shared.revision,
            }]);
            const armWithForeignResource = () => app.inject({ method: 'POST', url: '/v3/automations', headers, payload: {
                ...input, automationId: foreignAutomationId, restrictedArmingGrant: foreignArm,
            } });
            const assertForeignResourceRefusal = async () => {
                const refusal = await armWithForeignResource();
                expect(refusal.statusCode, refusal.body).toBe(400);
                expect(refusal.json()).toEqual({ error: 'automation_resource_consent_required' });
                expect(await db.automation.count({ where: { id: foreignAutomationId } })).toBe(0);
            };
            await assertForeignResourceRefusal();

            const team = await db.team.create({ data: { name: 'Resource sharing Team' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: account.accountId, role: 'member' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: foreignOwner.id, role: 'owner' } });
            const admin = await db.account.create({ data: { encryptionMode: 'plain' } });
            await db.teamMembership.create({ data: { teamId: team.id, accountId: admin.id, role: 'admin' } });
            await db.savedSecretTeamGrant.create({ data: { resourceId: shared.id, teamId: team.id, createdByAccountId: foreignOwner.id } });
            await assertForeignResourceRefusal();

            const setScope = (actorAccountId: string, allowed: boolean) => app.inject({
                method: 'POST', url: homeDomainActionPathForMethod('secrets.shared.grants.set', 'POST'),
                headers: { 'x-test-user-id': actorAccountId }, payload: { resourceId: shared.id,
                    expectedRevision: shared.revision, accountGrants: [], teamGrants: [], groupGrants: [],
                    automationScope: { grant: { kind: 'team', teamId: team.id }, allowed } },
            });
            const member = await setScope(account.accountId, true);
            expect(member.statusCode, member.body).toBe(403);
            await assertForeignResourceRefusal();
            const consent = await setScope(admin.id, true);
            expect(consent.statusCode, consent.body).toBe(200);
            const foreignArmed = await armWithForeignResource();
            expect(foreignArmed.statusCode, foreignArmed.body).toBe(200);
            await db.account.update({ where: { id: account.accountId }, data: { cloudMachineDefaultAccess } });
            const queueForeignRun = async (tx: Tx, runTargetMachineId?: string, targetAutomationId: string = foreignAutomationId) => {
                const now = new Date();
                const admission = await admitAutomationRunTx({
                    tx, accountId: account.accountId, automationId: targetAutomationId, runTargetMachineId,
                    cause: { kind: 'manual', invokedAt: now.getTime() }, triggerEvidenceEnvelope: null,
                    manualIdempotencyKey: randomUUID(), now,
                });
                if (admission.kind !== 'admitted') throw new Error('Expected admitted Workflow Run');
                return admission.run.id;
            };
            const queueColdStart = async (targetAutomationId?: string) => inTx(async tx => {
                const requestId = await queueForeignRun(tx, undefined, targetAutomationId);
                const row = await tx.managedMachine.create({ data: {
                    homeId, presetId, custodianAccountId: account.accountId, controllerMachineId: controller.id,
                    controllerInstallationId, admittedActionRequestId: requestId, admittedInput: {},
                    allocation: 'bound', launch: hostedSandboxLaunch, retention: { kind: 'until-delete' }, wakeOnAcceptedMessage: false,
                } });
                return () => inTx(startTx => readRestrictedControllerEnrollmentInTx(startTx, row, requestId, {
                    machineId: controller.id, installationId: controllerInstallationId,
                }));
            });
            const claimWithFullMachine = () => claimAutomationRun({
                accountId: account.accountId, machineId: controller.id, scope: 'workflow', leaseDurationMs: 30_000,
                verifiedMachine: { accountId: account.accountId, kind: controller.kind, installationId: controllerInstallationId,
                    encryptionMode: 'e2ee' },
                claimRequest: { machineInstallationId: controllerInstallationId, nonce: randomUUID(), expiresAt: new Date(Date.now() + 60_000) },
            });
            const startWithConsent = await queueColdStart();
            await expect(startWithConsent()).resolves.toMatchObject({ kind: cloudMachineDefaultAccess });
            const startAfterRevocation = await queueColdStart();
            if (cloudMachineDefaultAccess === 'full') {
                // Sent to the person's own computer, a Run needs nothing of what they sealed for the Preset.
                const claimable = await inTx(tx => queueForeignRun(tx, controller.id));
                await expect(claimWithFullMachine()).resolves.toMatchObject({ run: { id: claimable } });
            }
            const revoke = await setScope(foreignOwner.id, false);
            expect(revoke.statusCode, revoke.body).toBe(200);
            await expect(startAfterRevocation()).rejects.toMatchObject({ code: 'automation_rearm_required' });

            expect((await setScope(foreignOwner.id, true)).statusCode).toBe(200);
            const startAfterDisarming = await queueColdStart();
            const claimAfterDisarming = cloudMachineDefaultAccess === 'full'
                ? await inTx(tx => queueForeignRun(tx, controller.id)) : null;
            const clearArm = await app.inject({
                method: 'PUT', url: `/v3/automations/${foreignAutomationId}`, headers,
                payload: { expectedTemplateVersion: 1, name: 'Renamed armed Workflow', description: null,
                    enabled: true, assignments: [], triggers: [], removedTriggers: [] },
            });
            expect(clearArm.statusCode, clearArm.body).toBe(200);
            expect(await db.automation.findUniqueOrThrow({ where: { id: foreignAutomationId },
                select: { armedWorkflowGrant: true } })).toEqual({ armedWorkflowGrant: null });
            await expect(startAfterDisarming()).rejects.toMatchObject({ code: 'automation_rearm_required' });
            if (claimAfterDisarming) {
                await expect((await queueColdStart())()).resolves.toMatchObject({ kind: 'full' });
                await expect(claimWithFullMachine()).resolves.toMatchObject({ run: null });
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: claimAfterDisarming },
                    select: { attempt: true, state: true, errorCode: true } }))
                    .toMatchObject({ attempt: 0, state: 'failed', errorCode: 'automation_rearm_required' });
            }
            const ref = { service: { pluginId: 'example.connected-accounts', localId: 'armed-pinned' }, accountId: 'shared-source' };
            const connected = await mutateQualifiedConnectedServiceCredential({
                accountId: foreignOwner.id, ref, expectedCredentialRevision: null, authenticationModeId: 'api-key',
                content: { t: 'plain', v: { token: 'fixture' } }, metadata: { scopes: [] },
            });
            if (connected.status !== 'written') throw new Error('Expected connected service fixture');
            const source = await inTx(tx => readQualifiedConnectedAccountSourceIdentityInTx(tx, { accountId: foreignOwner.id, ref }));
            if (!source) throw new Error('Expected a connected source identity');
            const broker = await db.machine.create({ data: {
                id: randomUUID(), accountId: foreignOwner.id, metadata: '{}', kind: 'persistent',
                operationProtocolCapabilities: { providerBrokerIngress: { protocolVersions: [1] } },
                operationProtocolCapabilitiesRevision: 1,
            } });
            const share = {
                teamId: team.id, custodianAccountId: foreignOwner.id, displayName: 'Workflow connected service',
                brokerMachineId: broker.id, disclosureCeiling: 'brokered_only', sessionUsePolicy: 'personal_allowed',
                sourceBindingJson: JSON.stringify({ v: 1, kind: 'connected_account', target: { kind: 'account', account: ref },
                    credentialIncarnation: source.incarnation }),
                allMembersDeliveryMode: 'brokered',
            };
            const credentialResource = await db.teamCredentialResource.create({ data: share });
            const sibling = await db.teamCredentialResource.create({ data: { ...share, allMembersAllowTeamAutomations: true } });
            const credentialAutomationId = randomUUID();
            const credentialArm = await sealArm(1, credentialAutomationId, [{
                kind: 'connectedService', ownerAccountId: foreignOwner.id, ref, credentialRevision: connected.credentialRevision,
                teamCredentialResource: { teamId: team.id, resourceId: credentialResource.id, resourceRevision: credentialResource.revision },
            }]);
            const armConnected = () => app.inject({ method: 'POST', url: '/v3/automations', headers,
                payload: { ...input, automationId: credentialAutomationId, restrictedArmingGrant: credentialArm } });
            const setCredentialScope = (actorAccountId: string, allowed: boolean) => inTx(tx => setTeamCredentialAudienceInTx(tx, {
                actorAccountId, authentication: { authenticationAuthority: 'present_user' },
                input: { resourceId: credentialResource.id, expectedRevision: credentialResource.revision,
                    allMembersAllowedRoutes: null, groupGrants: [], memberGrants: [], automationScope: { grant: { kind: 'team' }, allowed } },
            }));
            const denied = await armConnected();
            expect(denied.json()).toEqual({ error: 'automation_resource_consent_required' });
            await expect(setCredentialScope(account.accountId, true)).resolves.toMatchObject({ ok: false });
            await expect(setCredentialScope(admin.id, true)).resolves.toMatchObject({ ok: true });
            const connectedArm = await armConnected();
            expect(connectedArm.statusCode, connectedArm.body).toBe(200);
            const startConnected = await queueColdStart(credentialAutomationId);
            await expect(startConnected()).resolves.toMatchObject({ kind: cloudMachineDefaultAccess });
            const startConnectedAfterRevocation = await queueColdStart(credentialAutomationId);
            await expect(setCredentialScope(foreignOwner.id, false)).resolves.toMatchObject({ ok: true });
            await expect(startConnectedAfterRevocation()).rejects.toMatchObject({ code: 'automation_rearm_required' });
            expect((await db.teamCredentialResource.findUniqueOrThrow({ where: { id: sibling.id } })).allMembersAllowTeamAutomations).toBe(true);
            await db.account.update({ where: { id: account.accountId }, data: { cloudMachineDefaultAccess: 'restricted' } });

            const armed = await app.inject({ method: 'POST', url: '/v3/automations', headers, payload: input });
            expect(armed.statusCode, armed.body).toBe(200);
            expect(armed.body).not.toContain(input.restrictedArmingGrant.sealedContent);
            const readArm = async () => (await db.automation.findUniqueOrThrow({ where: { id: automationId },
                select: { armedWorkflowGrant: true } })).armedWorkflowGrant;
            const first = await readArm();
            expect(first).toMatchObject({ ...input.restrictedArmingGrant, armingGrantId: expect.any(String) });
            expect(JSON.stringify(first)).not.toContain('notifications.notify_me');

            const retry = await app.inject({ method: 'POST', url: '/v3/automations', headers, payload: input });
            expect(retry.statusCode, retry.body).toBe(200);
            expect(await readArm()).toEqual(first);
            const now = new Date();
            const run = await inTx(tx => admitAutomationRunTx({
                tx, accountId: account.accountId, automationId,
                cause: { kind: 'manual', invokedAt: now.getTime() }, triggerEvidenceEnvelope: null,
                manualIdempotencyKey: randomUUID(), now,
            }));
            expect(run.kind).toBe('admitted');
            if (run.kind !== 'admitted') throw new Error('Expected admitted cold Workflow Run');
            const pin = { homeId, accountId: account.accountId, automationId, presetId, templateVersion: 1,
                runId: run.run.id, automationRunId: run.run.id, controllerMachineId: controller.id, controllerInstallationId };
            const readForRun = () => inTx(tx => readCurrentArmedWorkflowGrantForRunInTx(tx, pin));
            expect(await readForRun()).toEqual({
                status: 'available',
                scheduled: false,
                grant: first,
                teamController: { presetId, installation: controllerInstallation, requesterBinding: accountBinding.proof },
                frozenInputs: {
                    runId: run.run.id,
                    automationRunId: run.run.id,
                    definitionEnvelope: createCanonicalJsonSigningInput(input.executionRecipe.workflow),
                    triggerEvidenceEnvelope: null,
                    triggerDefinitionEnvelope: null,
                    accountCurrentness: expect.objectContaining({ mode: 'e2ee' }),
                },
            });
            const guestInstallationId = randomUUID();
            const guestXWing = await createXWingDraft11Recipient(randomBytes(32));
            const guest = { installationId: guestInstallationId,
                installationEd25519Pk: Buffer.from(tweetnacl.sign.keyPair().publicKey).toString('base64url'),
                installationXWingPk: Buffer.from(guestXWing.publicKey).toString('base64url') };
            const managedId = randomUUID();
            const machineId = randomUUID();
            const storedArm = await readForRun();
            if (storedArm.status !== 'available') throw new Error('Expected exact current arm');
            const { grant } = storedArm;
            const scope = { homeId, accountId: account.accountId, automationId, runId: run.run.id, automationRunId: run.run.id,
                managedId, machineId, installationId: guestInstallationId, templateVersion: grant.templateVersion, armingGrantId: grant.armingGrantId };
            const sealedContent = await sealMachineSecretGrantBoxV1({ plaintext: new Uint8Array([19]), recipientXWingPublicKey: guestXWing.publicKey,
                context: new TextEncoder().encode('test'), randomBytes });
            const { installationBinding, originProof } = await signGuestOfArm(grant, { ...scope, ...guest }, sealedContent);
            guestXWing.secretKey.fill(0);
            const issue = (runGrant: typeof restrictedRunGrant) => inTx(tx => issueRestrictedControllerEnrollmentInTx(tx, {
                grant, accountBinding: accountBinding.proof, managedId, runId: run.run.id,
                registration: { installationBinding, restrictedRunGrant: runGrant },
            }));
            const restrictedRunGrant = { v: 1 as const, ...scope, sealedContent, originProof };
            const enrolled = await issue(restrictedRunGrant);
            const verified = await auth.verifyToken(enrolled.token);
            const claims = JSON.parse(Buffer.from(enrolled.token.split('.')[1]!, 'base64url').toString('utf8'));
            expect(verified?.restrictedMachine).toEqual({ v: 1, homeId, machineId, installationId: guestInstallationId,
                managedEnrollment: { managedId, requestId: run.run.id } });
            expect(claims.restrictedMachine).toEqual(verified?.restrictedMachine);
            await expect(issue({ ...restrictedRunGrant, installationId: controllerInstallationId }))
                .rejects.toMatchObject({ code: 'permission_denied' });
            expect(await inTx(tx => readCurrentArmedWorkflowGrantForRunInTx(tx, { ...pin, controllerInstallationId: 'other-installation' })))
                .toEqual({ status: 'automation_rearm_required' });
            expect(await inTx(tx => readCurrentArmedWorkflowGrantForRunInTx(tx, { ...pin, homeId: 'other-home' })))
                .toEqual({ status: 'automation_rearm_required' });

            await db.savedSecretResource.update({ where: { id: saved.id }, data: { revision: { increment: 1 } } });
            expect(await readForRun()).toEqual({ status: 'automation_rearm_required' });
            await db.savedSecretResource.update({ where: { id: saved.id }, data: { revision: saved.revision } });
            await db.account.update({ where: { id: account.accountId }, data: { tokenEpoch: { increment: 1 } } });
            expect(await readForRun()).toEqual({ status: 'automation_rearm_required' });

            const url = `/v3/automations/${automationId}`;
            const disarmed = await app.inject({ method: 'PATCH', url, headers,
                payload: { expectedTemplateVersion: 1, enabled: false } });
            expect(disarmed.statusCode, disarmed.body).toBe(200);
            expect(await readArm()).toBeNull();

            const nextGrant = await sealArm(2);
            const stale = await app.inject({ method: 'PATCH', url, headers, payload: { expectedTemplateVersion: 1,
                enabled: true, restrictedArmingGrant: { ...nextGrant, recipientBindingDigest: 'A'.repeat(43) } } });
            expect(stale.statusCode, stale.body).toBe(400);
            expect(stale.json()).toEqual({ error: 'automation_rearm_required' });
            expect((await db.automation.findUniqueOrThrow({ where: { id: automationId }, select: { enabled: true } })).enabled).toBe(false);

            const rearmed = await app.inject({ method: 'PATCH', url, headers,
                payload: { expectedTemplateVersion: 1, enabled: true, restrictedArmingGrant: nextGrant } });
            expect(rearmed.statusCode, rearmed.body).toBe(200);
            expect(await readArm()).toMatchObject(nextGrant);
            expect(await readForRun()).toEqual({ status: 'automation_rearm_required' });
            expect(await readArm()).not.toEqual(first);

            {
                const admitted = await inTx(tx => admitAutomationRunTx({
                    tx, accountId: account.accountId, automationId,
                    cause: { kind: 'manual', invokedAt: now.getTime() }, triggerEvidenceEnvelope: null,
                    manualIdempotencyKey: randomUUID(), now,
                }));
                if (admitted.kind !== 'admitted') throw new Error('Expected re-armed Run');
                const guestId = randomUUID();
                const guestInstallationId = randomUUID();
                const guestKeys = tweetnacl.sign.keyPair();
                const guestRecipient = await createXWingDraft11Recipient(randomBytes(32));
                guestRecipient.secretKey.fill(0);
                const installation = { homeId, accountId: account.accountId, machineId: guestId,
                    installationId: guestInstallationId,
                    installationEd25519Pk: encodeBase64(guestKeys.publicKey, 'base64url'),
                    installationXWingPk: encodeBase64(guestRecipient.publicKey, 'base64url') };
                const scope = { homeId, accountId: account.accountId, automationId,
                    templateVersion: 2, armingGrantId: nextGrant.armingGrantId,
                    runId: admitted.run.id, automationRunId: admitted.run.id, managedId: randomUUID(),
                    machineId: guestId, installationId: guestInstallationId };
                const sealedContent = await sealMachineSecretGrantBoxV1({
                    plaintext: new TextEncoder().encode('arm-secret-sentinel'),
                    recipientXWingPublicKey: guestRecipient.publicKey,
                    context: automationRunGrantXWingContextV1(scope), randomBytes,
                });
                const { installationBinding, originProof } = await signGuestOfArm(await readArm(), { ...scope, ...installation }, sealedContent);
                const signInId = randomUUID();
                await db.accountSignIn.create({ data: { id: signInId, accountId: account.accountId, kind: 'terminal' } });
                const guest = await db.machine.create({ data: {
                    id: guestId, accountId: account.accountId, installationId: guestInstallationId,
                    active: true, lastActiveAt: now, metadata: 'guest', accessClass: 'restricted', signInId,
                    installationPublicKey: new Uint8Array(guestKeys.publicKey), installationXWingPublicKey: new Uint8Array(guestRecipient.publicKey),
                    installationBinding,
                } });
                const managed = await db.managedMachine.create({ data: {
                    id: scope.managedId,
                    homeId, custodianAccountId: account.accountId, controllerMachineId: controller.id,
                    controllerInstallationId, presetId, presetRevision: 1, admittedActionRequestId: admitted.run.id,
                    admittedInput: {}, allocation: 'bound', enrolledMachineId: guest.id,
                    launch: hostedSandboxLaunch, retention: { kind: 'unused', afterMs: 60_000, effect: 'stop' }, wakeOnAcceptedMessage: true,
                } });
                expect(await inTx(tx => bindPresetAcquiredMachineToAutomationRunInTx(tx, {
                    custodianAccountId: account.accountId, homeId,
                    controller: { machineId: controller.id, installationId: controllerInstallationId },
                    runId: admitted.run.id, managedId: managed.id, enrolledMachineId: guest.id,
                }))).toEqual({ bound: true });
                const grant = { v: 1 as const, ...scope, sealedContent, originProof };
                const nonce = randomUUID();
                const claim = (restrictedRunGrant: typeof grant, requestNonce = nonce) => claimAutomationRun({
                    accountId: account.accountId, machineId: guest.id, leaseDurationMs: 30_000,
                    verifiedMachine: { accountId: account.accountId, kind: guest.kind, installationId: guestInstallationId,
                        encryptionMode: 'e2ee' },
                    scope: 'workflow',
                    claimRequest: { machineInstallationId: guestInstallationId, nonce: requestNonce,
                        expiresAt: new Date(Date.now() + 60_000) }, restrictedRunGrant,
                });
                expect((await claim({ ...grant, runId: run.run.id, automationRunId: run.run.id })).run).toBeNull();
                expect((await claim({ ...grant, sealedContent: nextGrant.sealedContent })).run).toBeNull();
                const grantWithUnverifiedScope = { ...grant, presetId: 'another-preset' };
                expect((await claim(grantWithUnverifiedScope)).run).toBeNull();
                expect(await db.automationRun.findUniqueOrThrow({ where: { id: admitted.run.id }, select: { state: true, attempt: true } }))
                    .toEqual({ state: 'queued', attempt: 0 });
                const issued = await auth.createToken(account.accountId, {
                    restrictedMachine: { v: 1, homeId, machineId: guest.id, installationId: guestInstallationId,
                        managedEnrollment: { managedId: managed.id, requestId: admitted.run.id } },
                }, { kind: 'restricted_machine', authority: 'account_automation', signIn: { existing: signInId } });
                await withAuthenticatedTestApp(http => {
                    registerAutomationV3Routes(http);
                    registerWorkflowRunStorageRoutes(http);
                }, async http => {
                    const claimPath = '/v3/automations/runs/claim';
                    const bearer = { authorization: `Bearer ${issued}` };
                    const payload = { machineId: guest.id, scope: 'workflow', restrictedRunGrant: grant };
                    const post = (path: string, body: Record<string, unknown>, proof: 'own' | 'foreign' | 'unsigned', signedBody = body, requestNonce = randomUUID()) => http.inject({
                        method: 'POST', url: path, payload: body,
                        headers: { ...bearer, ...(proof === 'unsigned' ? {} : {
                            [PLUGIN_INSTALLATION_MANIFEST_PUBLISHER_HEADER_V1]: createSignedPluginInstallationPublisherHeader({
                                keyPair: proof === 'own' ? guestKeys : controllerKeys,
                                machineId: proof === 'own' ? guest.id : controller.id,
                                installationId: proof === 'own' ? guestInstallationId : controllerInstallationId,
                                path, body: signedBody, nonce: requestNonce,
                            }),
                        }) },
                    });
                    const sibling = { ...payload, restrictedRunGrant: { ...grant, runId: run.run.id, automationRunId: run.run.id } };
                    for (const refused of [
                        await post(claimPath, payload, 'foreign'), await post(claimPath, payload, 'unsigned'),
                        await post(claimPath, sibling, 'own'), await post(claimPath, payload, 'own', sibling),
                    ]) {
                        expect(refused.statusCode, refused.body).toBe(403);
                        expect(refused.json()).toEqual({ error: 'present_user_required' });
                    }
                    const response = await post(claimPath, payload, 'own', payload, nonce);
                    expect(response.statusCode, response.body).toBe(200);
                    expect(response.json()).toMatchObject({ run: { id: admitted.run.id, attempt: 1 } });
                    const accountCurrentness = response.json().accountCurrentness;
                    expect((await claim(grant)).receiptReplay?.run).toMatchObject({ id: admitted.run.id, attempt: 1 });
                    expect((await claim(grant, randomUUID())).run).toBeNull();
                    expect(await claim({ ...grant, sealedContent: nextGrant.sealedContent })).toEqual({ run: null, accountCurrentness: null });
                    if (!accountCurrentness) throw new Error('Expected claimed Account currentness');
                    const pending = await db.automationRun.findUniqueOrThrow({ where: { id: admitted.run.id } });
                    if (!pending.executionInputEnvelope) throw new Error('Expected frozen definition envelope');
                    const snapshot = {
                        accountId: account.accountId, automationId, machineId: guest.id, runId: admitted.run.id,
                        expectedAttempt: 1, expectedRevision: pending.revision, accountCurrentness,
                        definitionEnvelope: pending.executionInputEnvelope,
                        acceptedEnvelope: JSON.stringify({ t: 'encrypted', c: WORKFLOW_RUN_CIPHERTEXT_PREFIX + encodeBase64(randomBytes(64)) }),
                        restrictedRunGrant: { ...grant, sealedContent: nextGrant.sealedContent },
                    };
                    await expect(resolveAutomationWorkflowAcceptedSnapshot(snapshot)).rejects.toMatchObject({ code: 'run_access_denied' });
                    await expect(resolveAutomationWorkflowAcceptedSnapshot({ ...snapshot, restrictedRunGrant: { ...grant, runId: run.run.id, automationRunId: run.run.id } }))
                        .rejects.toMatchObject({ code: 'run_access_denied' });
                    expect(await db.automationRun.findUniqueOrThrow({ where: { id: admitted.run.id },
                        select: { revision: true, workflowAcceptedSnapshotEnvelope: true } })).toEqual({
                        revision: pending.revision, workflowAcceptedSnapshotEnvelope: null,
                    });
                    expect(await db.automationRun.findUniqueOrThrow({ where: { id: run.run.id },
                        select: { state: true, attempt: true, errorCode: true } }))
                        .toEqual({ state: 'failed', attempt: 0, errorCode: 'automation_rearm_required' });
                    const runDataKey = randomBytes(32);
                    const acceptedEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowAcceptedSnapshotStoredEnvelopeV1({
                        mode: 'e2ee', runDataKey, randomBytes,
                        binding: { v: 1, purpose: 'accepted_snapshot', accountId: account.accountId, runId: pending.id },
                        acceptedSnapshot: await materializeWorkflowAcceptedSnapshotFixture({
                            definition: {
                                version: 1, inputs: [],
                                defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
                                blocks: [{ kind: 'step', id: 'step', document: { text: 'Work', references: [], attachments: [] },
                                    input: [], result: { kind: 'text' } }],
                            },
                            context: { source: { kind: 'automation', automationId }, machineId: guest.id, inputs: {},
                                executionTarget: { kind: 'session' }, authorization: { principal: { kind: 'host' } },
                                workspaceTarget: { project: { machineId: guest.id, directory: '/repo', checkoutRootPath: '/repo' } } },
                        }),
                    }));
                    const ownerEnvelope = prepareVerifiedOtherResourceRecipientEnvelopeV1({
                        recipient: projectVerifiedOtherResourceRecipientV1(accountBinding.binding),
                        dataKey: runDataKey, purpose: 'workflow-run', kem: await loadXWingDraft11(), randomBytes,
                    });
                    const storage = {
                        operation: 'accepted-snapshot.resolve', publisherMachineId: guest.id,
                        runId: pending.id, automationId, expectedAttempt: 1, expectedRevision: pending.revision,
                        definitionEnvelope: pending.executionInputEnvelope, acceptedEnvelope, accountCurrentness,
                        recipientKeyEnvelopes: [ownerEnvelope], restrictedRunGrant: grant,
                    };
                    const storagePath = WORKFLOW_RUN_STORAGE_HTTP_PATH;
                    for (const refused of [
                        await post(storagePath, storage, 'foreign'), await post(storagePath, storage, 'unsigned'),
                        await post(storagePath, { ...storage, runId: run.run.id }, 'own'),
                        await post(storagePath, { operation: 'get', runId: pending.id }, 'own'),
                    ]) {
                        expect(refused.statusCode, refused.body).toBe(403);
                        expect(refused.json()).toEqual({ error: 'present_user_required' });
                    }
                    // A held Run goes on under a later attempt, so the Run itself judges the attempt, not the route.
                    const wrongAttempt = await post(storagePath, { ...storage, expectedAttempt: 2 }, 'own');
                    expect(wrongAttempt.statusCode, wrongAttempt.body).toBe(409);
                    expect(wrongAttempt.json()).toEqual({ error: 'currentness_conflict' });
                    const rootId = randomUUID();
                    const encryption = { mode: 'e2ee' as const, runDataKey, randomBytes };
                    const binding = { v: 1 as const, accountId: account.accountId, runId: pending.id };
                    const checkpointEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowCheckpointStoredEnvelopeV1({
                        ...encryption, binding: { ...binding, purpose: 'checkpoint' },
                        checkpoint: { kind: 'happier.workflow-checkpoint.v1', rootRecordId: rootId, nextSequence: '1',
                            frontier: { nextBlockOrdinal: 0, paused: false } },
                    }));
                    const contentEnvelope = serializeWorkflowStoredContentEnvelopeV1(sealWorkflowProgressStoredEnvelopeV1({
                        ...encryption, binding: { ...binding, purpose: 'invocation_progress', recordId: rootId, sequence: '0',
                            parentRecordId: null, memberOrdinal: '0', attempt: '0' },
                        progress: { kind: 'happier.workflow-progress.v1', invocationPath: { blockId: '$root', scope: [] },
                            blockKind: 'root', attempt: '0', logicalInvocationRecordId: rootId },
                    }));
                    runDataKey.fill(0);
                    const initialize = {
                        operation: 'initialize', publisherMachineId: guest.id, runId: pending.id, parentAttempt: 1,
                        expectedRevision: pending.revision + 1, accountCurrentness, restrictedRunGrant: grant,
                        checkpointEnvelope, rootInvocation: { id: rootId, contentEnvelope }, rootLifecycle: 'running',
                    };
                    const beforeSnapshot = await post(storagePath, initialize, 'own');
                    const resolved = await post(storagePath, storage, 'own');
                    expect(resolved.statusCode, resolved.body).toBe(200);
                    expect(resolved.json()).toMatchObject({ disposition: 'created', run: { id: pending.id } });
                    expect(await db.automationRun.findUniqueOrThrow({ where: { id: pending.id },
                        select: { attempt: true, workflowAcceptedSnapshotEnvelope: true } }))
                        .toEqual({ attempt: 1, workflowAcceptedSnapshotEnvelope: acceptedEnvelope });
                    const afterSnapshot = { ...initialize, expectedRevision: resolved.json().run.revision };
                    const routeRefusals = [
                        await post(storagePath, afterSnapshot, 'foreign'), await post(storagePath, afterSnapshot, 'unsigned'),
                        await post(storagePath, { ...afterSnapshot, runId: run.run.id }, 'own'),
                        await post(storagePath, { ...afterSnapshot, restrictedRunGrant: undefined }, 'own'),
                    ];
                    const stale = await post(storagePath, { ...afterSnapshot, expectedRevision: pending.revision }, 'own');
                    const laterAttempt = await post(storagePath, { ...afterSnapshot, parentAttempt: 2 }, 'own');
                    const invalidGrant = await post(storagePath, {
                        ...afterSnapshot, restrictedRunGrant: { ...grant, sealedContent: nextGrant.sealedContent },
                    }, 'own');
                    await db.automationRun.update({ where: { id: pending.id }, data: { leaseExpiresAt: new Date(0) } });
                    const expired = await post(storagePath, afterSnapshot, 'own');
                    await db.automationRun.update({ where: { id: pending.id }, data: { leaseExpiresAt: pending.leaseExpiresAt } });
                    for (const refused of routeRefusals) {
                        expect(refused.statusCode, refused.body).toBe(403);
                        expect(refused.json()).toEqual({ error: 'present_user_required' });
                    }
                    expect(beforeSnapshot.statusCode, beforeSnapshot.body).toBe(409);
                    expect(beforeSnapshot.json()).toEqual({ error: 'currentness_conflict' });
                    expect(stale.statusCode, stale.body).toBe(409);
                    expect(stale.json()).toEqual({ error: 'currentness_conflict' });
                    expect(laterAttempt.statusCode, laterAttempt.body).toBe(409);
                    expect(laterAttempt.json()).toEqual({ error: 'currentness_conflict' });
                    expect(invalidGrant.statusCode, invalidGrant.body).toBe(403);
                    expect(invalidGrant.json()).toEqual({ error: 'run_access_denied' });
                    expect(expired.statusCode, expired.body).toBe(403);
                    expect(expired.json()).toEqual({ error: 'run_access_denied' });
                    expect(await db.workflowRunInvocation.count({ where: { runId: pending.id } })).toBe(0);
                    const initialized = await post(storagePath, afterSnapshot, 'own');
                    expect(initialized.statusCode, initialized.body).toBe(200);
                    expect(initialized.json()).toMatchObject({ initialization: 'created',
                        run: { id: pending.id, state: 'running' },
                        rootInvocation: { index: { id: rootId, lifecycle: 'running' } } });
                    const replay = await post(storagePath, afterSnapshot, 'own');
                    expect(replay.statusCode, replay.body).toBe(200);
                    expect(replay.json()).toMatchObject({ initialization: 'existing', run: { id: pending.id, state: 'running' } });
                    expect(await db.automationRun.findUniqueOrThrow({ where: { id: pending.id },
                        select: { state: true, attempt: true, workflowAcceptedSnapshotEnvelope: true } }))
                        .toEqual({ state: 'running', attempt: 1, workflowAcceptedSnapshotEnvelope: acceptedEnvelope });
                    expect(await db.workflowRunInvocation.count({ where: { runId: pending.id } })).toBe(1);

                }, { authentication: 'real' });
            }
        } finally {
            account.currentRecipient.secretKey.fill(0);
            await app.close();
        }
    });

    it('does not emit HostedReadyPlacementV1 or bind before first ready observation, then emits frozen revision once ready', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createHostedPreset(account.id, presetId, 'delete');

        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Frozen Revision Run',
                enabled: true,
                templateVersion: 2,
                templateCiphertext: buildWorkflowRecipe(presetId, 2),
            },
        });
        const now = new Date();
        const admitted = await inTx(tx => admitAutomationRunTx({
            tx,
            accountId: account.id,
            automationId: automation.id,
            cause: { kind: 'manual', invokedAt: now.getTime() },
            manualIdempotencyKey: randomUUID(),
            triggerEvidenceEnvelope: null,
            now,
        }));
        expect(admitted.kind).toBe('admitted');
        if (admitted.kind !== 'admitted') throw new Error('Expected admitted run');

        // Re-arm Automation to version 3 while the Run admitted at version 2 is still queued.
        await db.automation.update({
            where: { id: automation.id },
            data: {
                templateVersion: 3,
                templateCiphertext: buildWorkflowRecipe(presetId, 3),
            },
        });

        const readyPlacements: HostedReadyPlacementV1[] = [];
        const onError = vi.fn();
        const sandboxKeys = tweetnacl.sign.keyPair();
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            onError,
            onReadyPlacement: async placement => {
                readyPlacements.push(placement);
            },
            provisionSandbox: async ({ job }) => ({
                nativeResource: { vmId: `vm-${job.requestId}` },
                installationPublicKey: sandboxKeys.publicKey,
            }),
        });
        try {
            await worker.settled();

            // Enrolled, but guest installation has NOT reported ready yet.
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            expect(managed.enrolledMachineId).toBeTruthy();
            const enrolled = await db.machine.findUniqueOrThrow({ where: { id: managed.enrolledMachineId! } });
            expect(enrolled.active).toBe(false);
            expect(readyPlacements).toEqual([]);
            const runBeforeReady = await db.automationRun.findUniqueOrThrow({
                where: { id: admitted.run.id },
                include: { assignments: true },
            });
            expect(runBeforeReady.assignments).toEqual([]);

            // Simulate first ready observation of the credential-bound installation.
            await db.machine.update({
                where: { id: enrolled.id },
                data: { active: true, lastActiveAt: new Date() },
            });
            emitHostedPresetWake({ kind: 'machine', machineId: enrolled.id });
            await worker.settled();

            expect(onError).not.toHaveBeenCalled();
            expect(readyPlacements).toEqual([{
                homeId,
                accountId: account.id,
                managedId: managed.id,
                machineId: enrolled.id,
                installationId: enrolled.installationId!,
                automationId: automation.id,
                runId: admitted.run.id,
                automationRunId: admitted.run.id,
                templateVersion: 2,
                placementMode: 'hosted_offline',
            }]);
            const runAfterReady = await db.automationRun.findUniqueOrThrow({
                where: { id: admitted.run.id },
                include: { assignments: true },
            });
            expect(runAfterReady.managedCreationId).toBe(managed.id);
            expect(runAfterReady.assignments).toHaveLength(1);
            expect(runAfterReady.assignments[0]?.machineId).toBe(enrolled.id);
        } finally {
            await worker.stop();
        }
    });

    it('forwards typed refusal from onReadyPlacement without binding or fallback', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createHostedPreset(account.id, presetId, 'delete');

        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Refused Grant Run',
                enabled: true,
                templateVersion: 2,
                templateCiphertext: buildWorkflowRecipe(presetId, 2),
            },
        });
        const now = new Date();
        const admitted = await inTx(tx => admitAutomationRunTx({
            tx,
            accountId: account.id,
            automationId: automation.id,
            cause: { kind: 'manual', invokedAt: now.getTime() },
            manualIdempotencyKey: randomUUID(),
            triggerEvidenceEnvelope: null,
            now,
        }));
        expect(admitted.kind).toBe('admitted');
        if (admitted.kind !== 'admitted') throw new Error('Expected admitted run');

        const onError = vi.fn();
        const refusal = new ManagedMachineError('permission_denied');
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            onError,
            onReadyPlacement: async () => {
                throw refusal;
            },
            provisionSandbox: async () => ({
                nativeResource: { vmId: 'vm-refused' },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
        });
        try {
            await worker.settled();
            const enrolled = await db.machine.findFirstOrThrow({ where: { accountId: account.id } });
            await db.machine.update({
                where: { id: enrolled.id },
                data: { active: true, lastActiveAt: new Date() },
            });
            emitHostedPresetWake({ kind: 'machine', machineId: enrolled.id });
            await worker.settled();

            expect(onError).toHaveBeenCalledWith(refusal);
            const run = await db.automationRun.findUniqueOrThrow({
                where: { id: admitted.run.id },
                include: { assignments: true },
            });
            expect(run.assignments).toEqual([]);
        } finally {
            await worker.stop();
        }
    });

    it('known hosted arrival reads only its Run and unknown wake retains recovery', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createHostedPreset(account.id, presetId, 'stop');
        const automation = await db.automation.create({ data: { accountId: account.id,
            name: 'Keyed arrival', enabled: true, templateVersion: 2,
            templateCiphertext: buildWorkflowRecipe(presetId, 2) } });
        const errors: unknown[] = [];
        const worker = startHostedPresetWorker({ redisEnabled: false,
            onError: error => { errors.push(error); },
            provisionSandbox: async () => ({ nativeResource: { vmId: 'keyed-arrival' },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey }),
        });
        await worker.settled();
        const queueReads: unknown[] = [];
        const stop = observeSqliteRequests({ before: ({ model, action, args }) => {
            if (model === 'AutomationRun' && action === 'findMany' && args && typeof args === 'object'
                && 'where' in args && args.where && typeof args.where === 'object'
                && 'assignments' in args.where && 'claimedByMachineId' in args.where) queueReads.push(args.where);
        } });
        try {
            const now = new Date();
            const admitted = await inTx(tx => admitAutomationRunTx({ tx, accountId: account.id,
                automationId: automation.id, cause: { kind: 'manual', invokedAt: now.getTime() },
                manualIdempotencyKey: randomUUID(), triggerEvidenceEnvelope: null, now }));
            if (admitted.kind !== 'admitted') throw new Error('Expected admitted Run');
            await worker.settled();
            const broad = queueReads.filter(where => !(where && typeof where === 'object' && 'id' in where));
            console.log('HOSTED_PERF keyedWake broadScans=' + broad.length + ' queueReads=' + queueReads.length);
            expect.soft(broad).toHaveLength(0);
            expect.soft(queueReads).toHaveLength(1);
            expect(await db.managedMachine.count({ where: { admittedActionRequestId: admitted.run.id } })).toBe(1);
            expect(errors).toEqual([]);
            queueReads.length = 0;
            emitHostedPresetWake();
            await worker.settled();
            expect(queueReads.length).toBeGreaterThanOrEqual(2);
        } finally { stop(); await worker.stop(); }
    });

    it('wakes and reuses an existing stopped hosted Machine for a new Run without provisioning a second sandbox', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createHostedPreset(account.id, presetId, 'stop');

        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Reuse Stopped Run',
                enabled: true,
                templateVersion: 2,
                templateCiphertext: buildWorkflowRecipe(presetId, 2),
            },
        });

        // Seed a completed first Run with a stopped hosted ManagedMachine + enrolled Machine.
        const firstRun = await db.automationRun.create({
            data: {
                accountId: account.id, linkedAccountId: account.id,
                automationId: automation.id,
                state: 'succeeded',
                causeKind: 'manual',
                causeOccurredAt: new Date(Date.now() - 60_000),
                scheduledAt: new Date(Date.now() - 60_000),
                dueAt: new Date(Date.now() - 60_000),
                finishedAt: new Date(Date.now() - 30_000),
            },
        });
        const firstJob = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId,
            requesterAccountId: account.id,
            requestId: firstRun.id,
            presetId,
        }));
        const firstAdmitted = await admitHostedPresetSandbox({ job: firstJob });
        const firstEnrolled = await inTx(tx => enrollHostedPresetSandboxInTx(tx, {
            job: firstJob,
            managedId: firstAdmitted.machine.id,
            nativeResource: { vmId: 'stopped-vm-1' },
            installationPublicKey: tweetnacl.sign.keyPair().publicKey,
        }));
        await inTx(async tx => {
            const current = await tx.managedMachine.findUniqueOrThrow({ where: { id: firstAdmitted.machine.id } });
            await reportManagedStoppedObservationInTx(tx, current, { observedAt: Date.now() }, { hostedRetentionStop: true });
        });
        expect(await db.machine.count({ where: { accountId: account.id } })).toBe(1);

        // Admit a second Run targeting the same preset.
        const now = new Date();
        const secondAdmitted = await inTx(tx => admitAutomationRunTx({
            tx,
            accountId: account.id,
            automationId: automation.id,
            cause: { kind: 'manual', invokedAt: now.getTime() },
            manualIdempotencyKey: randomUUID(),
            triggerEvidenceEnvelope: null,
            now,
        }));
        expect(secondAdmitted.kind).toBe('admitted');
        if (secondAdmitted.kind !== 'admitted') throw new Error('Expected admitted second run');

        const provisionSandbox = vi.fn(async () => ({
            nativeResource: { vmId: 'unexpected-second-vm' },
            installationPublicKey: tweetnacl.sign.keyPair().publicKey,
        }));
        const wokenManagedIds: string[] = [];
        const readyPlacements: HostedReadyPlacementV1[] = [];
        const onError = vi.fn();
        let selectionScans = 0;
        const stopSelectionCost = observeSqliteRequests({ before: ({ model, action, args }) => {
            if (model === 'ManagedMachine' && action === 'findMany' && args && typeof args === 'object'
                && 'where' in args && args.where && typeof args.where === 'object'
                && 'presetRevision' in args.where && !('id' in args.where)) selectionScans++;
        } });
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            onError,
            provisionSandbox,
            wakeStoppedMachine: async ({ managedId }) => {
                wokenManagedIds.push(managedId);
            },
            onReadyPlacement: async placement => {
                readyPlacements.push(placement);
            },
        });
        try {
            await worker.settled();

            // Must wake the stopped Machine, NOT provision a new sandbox.
            expect(onError).not.toHaveBeenCalled();
            expect(provisionSandbox).not.toHaveBeenCalled();
            console.log('HOSTED_PERF selectionScans=' + selectionScans);
            expect.soft(selectionScans).toBe(1);
            stopSelectionCost();
            expect(wokenManagedIds).toEqual([firstAdmitted.machine.id]);
            expect(await db.machine.count({ where: { accountId: account.id } })).toBe(1);
            expect(await db.managedMachine.count({ where: { presetId } })).toBe(1);
            expect(readyPlacements).toEqual([]);

            const reusedRow = await db.managedMachine.findUniqueOrThrow({ where: { id: firstAdmitted.machine.id } });
            expect(reusedRow.desired).toBe('start');
            expect(reusedRow.admittedActionRequestId).toBe(secondAdmitted.run.id);

            // Once the woken Machine comes online, ready placement fires and binds the second Run.
            await db.machine.update({
                where: { id: firstEnrolled.enrolledMachineId },
                data: { active: true, lastActiveAt: new Date() },
            });
            emitHostedPresetWake({ kind: 'machine', machineId: firstEnrolled.enrolledMachineId });
            await worker.settled();

            expect(onError).not.toHaveBeenCalled();
            expect(readyPlacements).toEqual([{
                homeId,
                accountId: account.id,
                managedId: firstAdmitted.machine.id,
                machineId: firstEnrolled.enrolledMachineId,
                installationId: firstEnrolled.installationId,
                automationId: automation.id,
                runId: secondAdmitted.run.id,
                automationRunId: secondAdmitted.run.id,
                templateVersion: 2,
                placementMode: 'hosted_offline',
            }]);
            const secondRun = await db.automationRun.findUniqueOrThrow({
                where: { id: secondAdmitted.run.id },
                include: { assignments: true },
            });
            expect(secondRun.managedCreationId).toBe(firstAdmitted.machine.id);
            expect(secondRun.assignments).toHaveLength(1);
            expect(secondRun.assignments[0]?.machineId).toBe(firstEnrolled.enrolledMachineId);
        } finally {
            await worker.stop();
        }
    });

    it('exposes the authenticated Restricted placement but refuses a Home-owned Run bind without controller custody', async () => {

        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createHostedPreset(account.id, presetId, 'delete');

        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Restricted Pin Run',
                enabled: true,
                templateVersion: 2,
                templateCiphertext: buildWorkflowRecipe(presetId, 2),
            },
        });
        const now = new Date();
        const admittedRun = await inTx(tx => admitAutomationRunTx({
            tx,
            accountId: account.id,
            automationId: automation.id,
            cause: { kind: 'manual', invokedAt: now.getTime() },
            manualIdempotencyKey: randomUUID(),
            triggerEvidenceEnvelope: null,
            now,
        }));
        expect(admittedRun.kind).toBe('admitted');
        if (admittedRun.kind !== 'admitted') throw new Error('Expected admitted run');

        // Re-arm Automation to version 3 after admission.
        await db.automation.update({
            where: { id: automation.id },
            data: { templateVersion: 3, templateCiphertext: buildWorkflowRecipe(presetId, 3) },
        });

        const seed = 49;
        await createRotatedE2eeAccount({ seed, existingAccountId: account.id });
        const currentPq = await inTx(tx => readCurrentAccountPqBindingInTx(tx, account.id));
        if (!currentPq) throw new Error('Expected rotated PQ binding');

        const job = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId,
            requesterAccountId: account.id,
            requestId: admittedRun.run.id,
            presetId,
        }));
        const admitted = await admitHostedPresetSandbox({ job });
        const pinnedResource = { vmId: 'restricted-pin-vm' };
        await db.managedMachine.update({
            where: { id: admitted.machine.id },
            data: {
                allocation: 'bound',
                resource: pinnedResource,
                launch: storeOpaquePresetLaunch({
                    contentEncryptionMode: 'plain',
                    content: {
                        t: 'plain',
                        v: {
                            v: 1,
                            name: 'Hosted Ready Sandbox',
                            launch: {
                                provider: { pluginId: 'happier.machine.hosted', localId: 'sandbox' },
                                schemaVersion: 1,
                                name: 'Hosted Ready Sandbox',
                                choices: {},
                            },
                            nativeResult: {
                                kind: 'bound',
                                resource: {
                                    contributionRef: { pluginId: 'happier.machine.hosted', localId: 'sandbox' },
                                    schemaVersion: 1,
                                    value: pinnedResource,
                                },
                            },
                        },
                    },
                    recipients: [],
                }),
            },
        });

        // Trusted-side placement pin carries the pinned nativeResource and frozen templateVersion: 2 (not 3).
        const pin = await inTx(tx => readHostedPresetPlacementPinInTx(tx, {
            homeId,
            managedId: admitted.machine.id,
            runId: admittedRun.run.id,
        }));
        expect(pin).toEqual({
            homeId,
            accountId: account.id,
            managedId: admitted.machine.id,
            presetId,
            nativeResource: pinnedResource,
            automationId: automation.id,
            runId: admittedRun.run.id,
            automationRunId: admittedRun.run.id,
            templateVersion: 2,
        });

        // Create a real live sign-in for the Account so Restricted enrollment converges with e32ce4b1e17.
        const signInId = randomUUID();
        await db.accountSignIn.create({
            data: { id: signInId, accountId: account.id, kind: 'terminal' },
        });
        const accountRow = await db.account.findUniqueOrThrow({
            where: { id: account.id },
            select: { tokenEpoch: true },
        });
        expect(await inTx(tx => auth.isSignedCredentialCurrent(tx, {
            accountId: account.id,
            tokenEpoch: accountRow.tokenEpoch,
            signInId,
        }))).toBeTruthy();

        const guestSign = tweetnacl.sign.keyPair();
        const guestXWing = await createXWingDraft11Recipient(randomBytes(32));
        guestXWing.secretKey.fill(0);
        const machineId = randomUUID();
        const installationId = randomUUID();
        const installation = {
            installationId,
            installationEd25519Pk: encodeBase64(guestSign.publicKey, 'base64url'),
            installationXWingPk: encodeBase64(guestXWing.publicKey, 'base64url'),
        };
        const binding = await signMachineInstallationBindingV1({
            payload: {
                v: 1,
                homeId,
                accountId: account.id,
                machineId,
                ...installation,
            },
            recoverySecret: new Uint8Array(32).fill(seed + 12),
            accountMlDsa65Pk: currentPq.binding.mlDsa65Pk,
            randomBytes,
        });
        if (!binding) throw new Error('Expected the signed installation binding');

        const enrolled = await inTx(tx => enrollHostedPresetSandboxInTx(tx, {
            job,
            managedId: admitted.machine.id,
            nativeResource: pinnedResource,
            installationPublicKey: guestSign.publicKey,
            restrictedInstallation: {
                machineId,
                installation,
                binding,
                signIn: { signInId, tokenEpoch: accountRow.tokenEpoch },
            },
        }));
        expect(enrolled.enrolledMachineId).toBe(machineId);
        const storedMachine = await db.machine.findUniqueOrThrow({
            where: { id: machineId },
            select: { accessClass: true, signInId: true, active: true },
        });
        expect(storedMachine).toEqual({ accessClass: 'restricted', signInId, active: false });

        // Inactive pre-enrollment row is incomplete -> null ready placement.
        expect(await inTx(tx => readHostedPresetReadyPlacementInTx(tx, {
            homeId,
            managedId: admitted.machine.id,
            runId: admittedRun.run.id,
        }))).toBeNull();

        // Unbound Restricted row (signInId cleared) is also refused even if marked active.
        await db.machine.update({
            where: { id: machineId },
            data: { active: true, lastActiveAt: new Date(), signInId: null },
        });
        expect(await inTx(tx => readHostedPresetReadyPlacementInTx(tx, {
            homeId,
            managedId: admitted.machine.id,
            runId: admittedRun.run.id,
        }))).toBeNull();

        // Restoring bound signInId + online readiness emits the complete HostedReadyPlacementV1.
        await db.machine.update({
            where: { id: machineId },
            data: { signInId, active: true, lastActiveAt: new Date() },
        });
        expect(await inTx(tx => readHostedPresetReadyPlacementInTx(tx, {
            homeId,
            managedId: admitted.machine.id,
            runId: admittedRun.run.id,
        }))).toEqual({
            homeId,
            accountId: account.id,
            managedId: admitted.machine.id,
            machineId,
            installationId,
            automationId: automation.id,
            runId: admittedRun.run.id,
            automationRunId: admittedRun.run.id,
            templateVersion: 2,
            placementMode: 'hosted_offline',
        });

        // F3: Invalid signIn passes MachineRegistrationReplacementError through unchanged.
        await expect(inTx(tx => enrollHostedPresetSandboxInTx(tx, {
            job,
            managedId: admitted.machine.id,
            nativeResource: pinnedResource,
            installationPublicKey: guestSign.publicKey,
            restrictedInstallation: {
                machineId,
                installation,
                binding,
                signIn: { signInId: randomUUID(), tokenEpoch: accountRow.tokenEpoch },
            },
        }))).rejects.toBeInstanceOf(MachineRegistrationReplacementError);

        const worker = startHostedPresetWorker({
            redisEnabled: false,
            onError: vi.fn(),
            provisionSandbox: async () => {
                throw new Error('The existing guest is already enrolled');
            },
        });
        try {
            await worker.settled();
            const refused = await db.automationRun.findUniqueOrThrow({
                where: { id: admittedRun.run.id },
                include: { assignments: true },
            });
            expect(refused).toMatchObject({
                state: 'failed',
                errorCode: 'automation_rearm_required',
                managedCreationId: null,
                assignments: [],
            });
        } finally {
            await worker.stop();
        }
    });

    /** An "Always on" Preset whose computer did one Run, is still on and was last heard from just now. */
    async function seedUsedAlwaysOnComputer() {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createHostedPreset(account.id, presetId, 'keep');
        const automation = await db.automation.create({ data: { accountId: account.id, name: 'Silent computer', enabled: true,
            templateVersion: 2, templateCiphertext: buildWorkflowRecipe(presetId, 2) } });
        const addComputer = async (vmId: string) => {
            const finishedAt = new Date();
            const firstRun = await db.automationRun.create({ data: { accountId: account.id, linkedAccountId: account.id, automationId: automation.id,
                state: 'failed', causeKind: 'manual', causeOccurredAt: finishedAt, scheduledAt: finishedAt, dueAt: finishedAt, finishedAt } });
            const job = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, { homeId, requesterAccountId: account.id, requestId: firstRun.id, presetId }));
            const { machine } = await admitHostedPresetSandbox({ job });
            const { enrolledMachineId: machineId } = await inTx(tx => enrollHostedPresetSandboxInTx(tx, { job, managedId: machine.id,
                nativeResource: { vmId }, installationPublicKey: tweetnacl.sign.keyPair().publicKey }));
            const hear = (active: boolean) => db.machine.update({ where: { id: machineId }, data: { active, daemonStateVersion: 1, lastActiveAt: new Date(),
                managedActivityKind: 'idle', managedActivityIdleSince: new Date() } });
            await hear(false);
            // As the start that made it recorded it.
            await db.managedMachine.update({ where: { id: machine.id }, data: { observation: { observedAt: Date.now(), availability: 'present', power: 'running' } } });
            return { managedId: machine.id, machineId, hear };
        };
        const admitRun = async () => {
            const now = new Date();
            const admitted = await inTx(tx => admitAutomationRunTx({ tx, accountId: account.id, automationId: automation.id,
                cause: { kind: 'manual', invokedAt: now.getTime() }, manualIdempotencyKey: randomUUID(), triggerEvidenceEnvelope: null, now }));
            if (admitted.kind !== 'admitted') throw new Error('Expected admitted Run');
            return admitted.run.id;
        };
        const readRun = (id: string) => db.automationRun.findUniqueOrThrow({ where: { id }, include: { assignments: true } });
        return { presetId, ...await addComputer('silent-vm'), addComputer, admitRun, readRun };
    }

    function startWorkerForSilentComputer(failedStops = 0) {
        const provisionSandbox = vi.fn(async () => ({ nativeResource: { vmId: 'second-vm' }, installationPublicKey: tweetnacl.sign.keyPair().publicKey }));
        const power: string[] = [];
        const worker = startHostedPresetWorker({ redisEnabled: false, onError: vi.fn(), provisionSandbox, onReadyPlacement: async () => {},
            stopHostedMachine: async ({ managedId }) => {
                power.push(`stop ${managedId}`);
                if (failedStops > 0) { failedStops -= 1; throw new ManagedMachineError('provider_unavailable'); }
            },
            wakeStoppedMachine: async ({ managedId }) => { power.push(`start ${managedId}`); } });
        /** Lets the worker finish what each step makes possible: the stop, the claim, the start. Like its retry, it looks at Runs and computers. */
        const look = async () => { for (let step = 0; step < 4; step += 1) {
            emitHostedPresetWake({ kind: 'lifecycle' }); emitHostedPresetWake(); await worker.settled();
        } };
        return { worker, provisionSandbox, power, look };
    }

    it('runs a historical Workflow without Cloud Terms on the ready computer it already has', async () => {
        const seeded = await seedUsedAlwaysOnComputer();
        await seeded.hear(true);
        process.env.HAPPIER_CANONICAL_SERVER_URL = 'https://api.happier.dev';
        const runId = await seeded.admitRun();
        const { worker, provisionSandbox, power, look } = startWorkerForSilentComputer();
        try {
            await look();
            expect(await seeded.readRun(runId)).toMatchObject({ errorCode: null, managedCreationId: seeded.managedId,
                assignments: [{ machineId: seeded.machineId }] });
            expect(power).toEqual([]);
            expect(provisionSandbox).not.toHaveBeenCalled();

            const coldRunId = await seeded.admitRun();
            await look();
            expect(await seeded.readRun(coldRunId)).toMatchObject({ state: 'failed', errorCode: 'terms_acceptance_required',
                managedCreationId: null, assignments: [] });
            expect(provisionSandbox).not.toHaveBeenCalled();
        } finally { await worker.stop(); }
    });

    it('waits for its computer through a short silence and never turns it off or makes another one', async () => {
        const seeded = await seedUsedAlwaysOnComputer();
        // Somebody may be working in a Session on it.
        await db.machine.update({ where: { id: seeded.machineId }, data: { managedActivityKind: 'busy', managedActivityIdleSince: null } });
        const { worker, provisionSandbox, power, look } = startWorkerForSilentComputer();
        try {
            const runId = await seeded.admitRun();
            await look();
            expect(provisionSandbox).not.toHaveBeenCalled();
            expect(power).toEqual([]);
            expect(await db.managedMachine.findMany({ where: { presetId: seeded.presetId } })).toMatchObject([{ id: seeded.managedId, desired: 'start' }]);
            expect(await seeded.readRun(runId)).toMatchObject({ state: 'queued', errorCode: null });

            await seeded.hear(true);
            await look();
            expect(await seeded.readRun(runId)).toMatchObject({ managedCreationId: seeded.managedId, assignments: [{ machineId: seeded.machineId }] });
            expect(provisionSandbox).not.toHaveBeenCalled();
        } finally { await worker.stop(); }
    });

    /** As a finished start leaves a computer the person asked for: made by hand, or by their own Pool. */
    async function makePersons(seeded: Awaited<ReturnType<typeof seedUsedAlwaysOnComputer>>, madeBy: 'hand' | 'pool', homeCreation: Prisma.InputJsonObject = {}) {
        const { admittedInput, custodianAccountId } = await db.managedMachine.findUniqueOrThrow({ where: { id: seeded.managedId } });
        const pool = madeBy === 'pool' ? await db.machinePool.create({ data: { id: randomUUID(), accountId: custodianAccountId, name: 'Own pool' } }) : null;
        await db.managedMachine.update({ where: { id: seeded.managedId }, data: { machinePoolId: pool?.id ?? null,
            admittedInput: { ...(admittedInput as Prisma.JsonObject), homeCreation } } });
    }

    it.each(['idle', 'asleep'] as const)("runs on an %s computer that the person's own Pool made, instead of making another one", async (state) => {
        const seeded = await seedUsedAlwaysOnComputer();
        await makePersons(seeded, 'pool');
        await seeded.hear(true);
        if (state === 'asleep') {
            await seeded.hear(false);
            await db.managedMachine.update({ where: { id: seeded.managedId }, data: { desired: 'stop',
                observation: { observedAt: Date.now(), availability: 'present', power: 'stopped' } } });
        }
        const { worker, provisionSandbox, power, look } = startWorkerForSilentComputer();
        try {
            const runId = await seeded.admitRun();
            await look();
            await seeded.hear(true);
            await look();
            expect(await seeded.readRun(runId)).toMatchObject({ managedCreationId: seeded.managedId, assignments: [{ machineId: seeded.machineId }] });
            expect(power).toEqual(state === 'asleep' ? [`start ${seeded.managedId}`] : []);
            expect(provisionSandbox).not.toHaveBeenCalled();
        } finally { await worker.stop(); }
    });

    it.each([
        ['made by hand', 'hand', {}, 'idle'],
        ['of a Pool while somebody works on it', 'pool', {}, 'busy'],
        ['of a Pool that a person is starting right now', 'pool', { pending: true }, 'idle'],
        ['of a Pool that failed to start', 'pool', { errorCode: 'provider_unavailable' }, 'idle'],
    ] as const)('leaves a computer %s to its person', async (_name, madeBy, homeCreation, activity) => {
        const seeded = await seedUsedAlwaysOnComputer();
        await makePersons(seeded, madeBy, homeCreation);
        await seeded.hear(true);
        await db.machine.update({ where: { id: seeded.machineId }, data: { managedActivityKind: activity } });
        const { worker, provisionSandbox, look } = startWorkerForSilentComputer();
        try {
            await seeded.admitRun();
            await look();
            expect(provisionSandbox).toHaveBeenCalledOnce();
        } finally { await worker.stop(); }
    });

    it.each(['Run', 'pool'] as const)('never takes a restricted computer that was made for another %s start', async (madeFor) => {
        const seeded = await seedUsedAlwaysOnComputer();
        if (madeFor === 'pool') await makePersons(seeded, 'pool');
        await seeded.hear(true);
        await db.machine.update({ where: { id: seeded.machineId }, data: { accessClass: 'restricted' } });
        const { worker, provisionSandbox, power, look } = startWorkerForSilentComputer();
        try {
            await seeded.admitRun();
            await look();
            expect(provisionSandbox).toHaveBeenCalledOnce();
            expect(power).toEqual([]);
        } finally { await worker.stop(); }
    });

    it("never turns a silent computer of a Pool off for a Run", async () => {
        const seeded = await seedUsedAlwaysOnComputer();
        await makePersons(seeded, 'pool');
        vi.useFakeTimers({ toFake: ['Date'] });
        const { worker, provisionSandbox, power, look } = startWorkerForSilentComputer();
        try {
            vi.setSystemTime(Date.now() + 60 * 60_000);
            await seeded.admitRun();
            await look();
            expect(power).toEqual([]);
            expect(provisionSandbox).toHaveBeenCalledOnce();
        } finally { await worker.stop(); vi.useRealTimers(); }
    });

    async function addFinishedFirstStep(runId: string) {
        const rootId = randomUUID();
        for (const step of [{ id: rootId, sequence: 1n, parentRecordId: null, lifecycle: 'running' as const },
            { id: randomUUID(), sequence: 2n, parentRecordId: rootId, lifecycle: 'completed' as const }]) {
            await db.workflowRunInvocation.create({ data: { ...step, runId, memberOrdinal: 0n, attempt: 0n,
                contentRevision: 1n, contentEnvelope: '{}' } });
        }
    }

    it('gives the computer of an interrupted Run to the next one, and starts it again when that Run goes on', async () => {
        const seeded = await seedUsedAlwaysOnComputer();
        const { admittedActionRequestId: interruptedId } = await db.managedMachine.findUniqueOrThrow({ where: { id: seeded.managedId } });
        await db.automationRun.update({ where: { id: interruptedId }, data: { state: 'interrupted', finishedAt: null,
            managedCreationId: seeded.managedId, workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: '{}',
            assignments: { create: { machineId: seeded.machineId, priority: 0 } } } });
        await addFinishedFirstStep(interruptedId);
        await seeded.hear(true);
        const { worker, provisionSandbox, power, look } = startWorkerForSilentComputer();
        try {
            const nextId = await seeded.admitRun();
            await look();
            expect(await seeded.readRun(nextId)).toMatchObject({ managedCreationId: seeded.managedId, assignments: [{ machineId: seeded.machineId }] });
            const interrupted = await seeded.readRun(interruptedId);
            expect(interrupted).toMatchObject({ state: 'interrupted', managedCreationId: seeded.managedId, assignments: [{ machineId: seeded.machineId }] });

            await db.automationRun.update({ where: { id: nextId }, data: { state: 'succeeded', finishedAt: new Date() } });
            await seeded.hear(false);
            await db.managedMachine.update({ where: { id: seeded.managedId }, data: { desired: 'stop',
                observation: { observedAt: Date.now(), availability: 'present', power: 'stopped' } } });
            await resumeWorkflowRunBoundary({ accountId: interrupted.accountId, runId: interruptedId, expectedRevision: interrupted.revision });
            await look();
            expect(power).toEqual([`start ${seeded.managedId}`]);
            expect(await seeded.readRun(interruptedId)).toMatchObject({ state: 'queued', assignments: [{ machineId: seeded.machineId }] });
            expect(provisionSandbox).not.toHaveBeenCalled();
            expect(await db.managedMachine.count({ where: { presetId: seeded.presetId } })).toBe(1);
        } finally { await worker.stop(); }
    });

    it.each(['had begun', 'waited for the computer', 'waited and a newer one replaced it'] as const)('lets an interrupted Run that goes on wait until the next one no longer works on their computer (it %s)', async next => {
        const seeded = await seedUsedAlwaysOnComputer();
        const { admittedActionRequestId: interruptedId } = await db.managedMachine.findUniqueOrThrow({ where: { id: seeded.managedId } });
        await db.automationRun.update({ where: { id: interruptedId }, data: { state: 'interrupted', finishedAt: null,
            managedCreationId: seeded.managedId, workflowCustodyState: 'pending', workflowAcceptedSnapshotEnvelope: '{}',
            assignments: { create: { machineId: seeded.machineId, priority: 0 } } } });
        await addFinishedFirstStep(interruptedId);
        await seeded.hear(true);
        const { worker, look, power } = startWorkerForSilentComputer();
        try {
            const nextId = await seeded.admitRun();
            await look();
            await db.automationRun.update({ where: { id: nextId }, data: { state: 'running', claimedByMachineId: seeded.machineId } });
            const { accountId, revision } = await seeded.readRun(interruptedId);
            await resumeWorkflowRunBoundary({ accountId, runId: interruptedId, expectedRevision: revision });
            expect(await seeded.readRun(interruptedId)).toMatchObject({ state: 'queued', errorCode: 'preset_limit_reached' });
            await look();
            const readClaimable = async () => (await db.automationRun.findMany({ where: (await readAutomationRunClaimEligibilityWhereInTx(db, { accountId,
                machineId: seeded.machineId, now: new Date() }))!, select: { id: true } })).map(run => run.id);
            for (const state of ['running', 'waiting_for_review'] as const) {
                await db.automationRun.update({ where: { id: nextId }, data: { state } });
                expect(await readClaimable()).toEqual([]);
            }
            // It gets the computer before a Run that starts later, also when that has gone to sleep.
            await db.automationRun.update({ where: { id: nextId }, data: { state: 'queued', claimedByMachineId: null,
                ...(next === 'had begun' ? {} : { managedCreationId: null, assignments: { deleteMany: {} } }) } });
            await seeded.hear(false);
            await db.managedMachine.update({ where: { id: seeded.managedId }, data: { desired: 'stop',
                observation: { observedAt: Date.now(), availability: 'present', power: 'stopped' } } });
            if (next === 'waited and a newer one replaced it') {
                const { automationId } = await seeded.readRun(nextId);
                const scheduledFor = Date.now();
                const trigger = await db.automationTrigger.create({ data: { automationId: automationId!, kind: 'schedule', enabled: true,
                    scheduleKind: 'interval', everyMs: 60_000 } });
                await db.automationRun.update({ where: { id: nextId }, data: { triggerId: trigger.id, causeKind: 'trigger', causeTriggerKind: 'schedule',
                    causeTriggerRevision: 1, causeOccurredAt: new Date(), causeScheduledFor: new Date(scheduledFor),
                    occurrenceKey: deriveAutomationOccurrenceKeyV1({ triggerId: trigger.id, evidence: { v: 1, kind: 'schedule', scheduledFor } }), legacyManualIdempotencyKey: null } });
                await inTx(tx => supersedeQueuedAutomationRunsTx({ tx, accountId, triggerId: trigger.id, now: new Date() }));
            } else await inTx(async tx => cancelWorkflowRunTx(tx, { accountId, runId: nextId, accountEncryptionMode: 'plain',
                expectedRevision: (await tx.automationRun.findUniqueOrThrow({ where: { id: nextId } })).revision }));
            await look();
            expect(power).toEqual([`start ${seeded.managedId}`]);
            const laterId = await seeded.admitRun();
            await look();
            expect(await readClaimable()).toEqual([interruptedId]);
            expect((await seeded.readRun(laterId)).managedCreationId).not.toBe(seeded.managedId);
        } finally { await worker.stop(); }
    });

    it("takes a free computer made for a Run before one of the person's Pool", async () => {
        const seeded = await seedUsedAlwaysOnComputer();
        await makePersons(seeded, 'pool');
        await seeded.hear(true);
        const runs = await seeded.addComputer('run-vm');
        await runs.hear(true);
        const { worker, provisionSandbox, look } = startWorkerForSilentComputer();
        try {
            const runId = await seeded.admitRun();
            await look();
            expect(await seeded.readRun(runId)).toMatchObject({ managedCreationId: runs.managedId, assignments: [{ machineId: runs.machineId }] });
            expect(provisionSandbox).not.toHaveBeenCalled();
        } finally { await worker.stop(); }
    });

    it('takes a computer that is still off because its last start was never carried out', async () => {
        const seeded = await seedUsedAlwaysOnComputer();
        await db.managedMachine.update({ where: { id: seeded.managedId }, data: {
            observation: { observedAt: Date.now(), availability: 'present', power: 'stopped' } } });
        vi.useFakeTimers({ toFake: ['Date'] });
        const { worker, provisionSandbox, power, look } = startWorkerForSilentComputer();
        try {
            vi.setSystemTime(Date.now() + 60 * 60_000);
            const runId = await seeded.admitRun();
            await look();
            expect(power.at(-1)).toBe(`start ${seeded.managedId}`);
            expect(await db.managedMachine.findUniqueOrThrow({ where: { id: seeded.managedId } })).toMatchObject({ desired: 'start', admittedActionRequestId: runId });
            expect(provisionSandbox).not.toHaveBeenCalled();
        } finally { await worker.stop(); vi.useRealTimers(); }
    });

    it('takes a silent computer only once it is really off, also when its provider first fails to stop it', async () => {
        const seeded = await seedUsedAlwaysOnComputer();
        vi.useFakeTimers({ toFake: ['Date'] });
        const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);
        const { worker, provisionSandbox, power, look } = startWorkerForSilentComputer(1);
        try {
            pass(60 * 60_000);
            const runId = await seeded.admitRun();
            await look();
            pass(60_000);
            await look();
            expect(await seeded.readRun(runId)).toMatchObject({ state: 'queued', errorCode: null });
            // Stopping one that is already off changes nothing; it starts once, after that.
            expect(new Set(power.slice(0, -1))).toEqual(new Set([`stop ${seeded.managedId}`]));
            expect(power.length).toBeGreaterThan(2);
            expect(power.at(-1)).toBe(`start ${seeded.managedId}`);
            expect(provisionSandbox).not.toHaveBeenCalled();
        } finally { await worker.stop(); vi.useRealTimers(); }
    });

    it('turns a computer that stays silent off and on for the next Run, and ends that Run with the reason if it still says nothing', async () => {
        const seeded = await seedUsedAlwaysOnComputer();
        vi.useFakeTimers({ toFake: ['Date'] });
        const pass = (ms: number) => vi.setSystemTime(Date.now() + ms);
        const { worker, provisionSandbox, power, look } = startWorkerForSilentComputer();
        const restart = [`stop ${seeded.managedId}`, `start ${seeded.managedId}`];
        try {
            pass(60 * 60_000);
            const first = await seeded.admitRun();
            await look();
            expect(power).toEqual(restart);
            expect(await seeded.readRun(first)).toMatchObject({ state: 'queued' });

            pass(60 * 60_000);
            await look();
            expect(await seeded.readRun(first)).toMatchObject({ state: 'failed', errorCode: 'daemon_not_running' });
            expect(power).toEqual([...restart, `stop ${seeded.managedId}`]);

            // The next one that is due takes the same computer again.
            const second = await seeded.admitRun();
            await look();
            await seeded.hear(true);
            await look();
            expect(await seeded.readRun(second)).toMatchObject({ managedCreationId: seeded.managedId, assignments: [{ machineId: seeded.machineId }] });
            expect(power).toEqual([...restart, ...restart]);
            expect(provisionSandbox).not.toHaveBeenCalled();
            expect(await db.managedMachine.count({ where: { presetId: seeded.presetId } })).toBe(1);
        } finally { await worker.stop(); vi.useRealTimers(); }
    });

    it('F1+F2: rescanning processJob while a reused stopped Machine boots does not throw request_conflict and retries failed power: start', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createHostedPreset(account.id, presetId, 'stop');

        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Reuse Retry Run',
                enabled: true,
                templateVersion: 2,
                templateCiphertext: buildWorkflowRecipe(presetId, 2),
            },
        });

        // Seed a completed first Run with a stopped hosted ManagedMachine + enrolled Machine.
        const firstRun = await db.automationRun.create({
            data: {
                accountId: account.id, linkedAccountId: account.id,
                automationId: automation.id,
                state: 'succeeded',
                causeKind: 'manual',
                causeOccurredAt: new Date(Date.now() - 60_000),
                scheduledAt: new Date(Date.now() - 60_000),
                dueAt: new Date(Date.now() - 60_000),
                finishedAt: new Date(Date.now() - 30_000),
            },
        });
        const firstJob = await inTx(tx => issueHostedPresetControllerJobCapabilityInTx(tx, {
            homeId,
            requesterAccountId: account.id,
            requestId: firstRun.id,
            presetId,
        }));
        const firstAdmitted = await admitHostedPresetSandbox({ job: firstJob });
        const firstEnrolled = await inTx(tx => enrollHostedPresetSandboxInTx(tx, {
            job: firstJob,
            managedId: firstAdmitted.machine.id,
            nativeResource: { vmId: 'stopped-vm-retry' },
            installationPublicKey: tweetnacl.sign.keyPair().publicKey,
        }));
        await inTx(async tx => {
            const current = await tx.managedMachine.findUniqueOrThrow({ where: { id: firstAdmitted.machine.id } });
            await reportManagedStoppedObservationInTx(tx, current, { observedAt: Date.now() }, { hostedRetentionStop: true });
        });

        // Admit a second Run targeting the same preset.
        const now = new Date();
        const secondAdmitted = await inTx(tx => admitAutomationRunTx({
            tx,
            accountId: account.id,
            automationId: automation.id,
            cause: { kind: 'manual', invokedAt: now.getTime() },
            manualIdempotencyKey: randomUUID(),
            triggerEvidenceEnvelope: null,
            now,
        }));
        expect(secondAdmitted.kind).toBe('admitted');
        if (secondAdmitted.kind !== 'admitted') throw new Error('Expected admitted second run');

        let wakeAttempts = 0;
        const onError = vi.fn();
        const readyPlacements: HostedReadyPlacementV1[] = [];
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            onError,
            provisionSandbox: async () => {
                throw new Error('Should not provision a second sandbox');
            },
            wakeStoppedMachine: async () => {
                wakeAttempts += 1;
                if (wakeAttempts === 1) {
                    throw new ManagedMachineError('provider_unavailable');
                }
            },
            onReadyPlacement: async placement => {
                readyPlacements.push(placement);
            },
        });
        try {
            // Attempt 1: claims stopped Machine, wakeStoppedMachine fails transiently.
            await worker.settled();
            expect(wakeAttempts).toBe(1);
            expect(onError).toHaveBeenCalledTimes(1);
            expect(onError.mock.calls[0]?.[0]).toBeInstanceOf(ManagedMachineError);
            expect((onError.mock.calls[0]?.[0] as ManagedMachineError).code).toBe('provider_unavailable');

            // Attempt 2: rescanning processJob while booting must NOT throw request_conflict and MUST retry wakeStoppedMachine.
            onError.mockClear();
            worker.wake();
            await worker.settled();
            expect(onError).not.toHaveBeenCalled();
            expect(wakeAttempts).toBe(2);
            expect(readyPlacements).toEqual([]);

            // Attempt 3: another rescan while still booting must still NOT throw request_conflict.
            worker.wake();
            await worker.settled();
            expect(onError).not.toHaveBeenCalled();

            // Machine comes online -> ready placement emits and binds Run 2.
            await db.machine.update({
                where: { id: firstEnrolled.enrolledMachineId },
                data: { active: true, lastActiveAt: new Date() },
            });
            emitHostedPresetWake({ kind: 'machine', machineId: firstEnrolled.enrolledMachineId });
            await worker.settled();

            expect(onError).not.toHaveBeenCalled();
            expect(readyPlacements).toHaveLength(1);
            expect(readyPlacements[0]?.runId).toBe(secondAdmitted.run.id);
            const secondRun = await db.automationRun.findUniqueOrThrow({
                where: { id: secondAdmitted.run.id },
                include: { assignments: true },
            });
            expect(secondRun.assignments).toHaveLength(1);
            expect(secondRun.assignments[0]?.machineId).toBe(firstEnrolled.enrolledMachineId);
        } finally {
            await worker.stop();
        }
    });

    it('F4: onReadyPlacement refusal in runHostedLifecycleSweep settles the Run and never blocks decision.kind === stop', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createHostedPreset(account.id, presetId, 'stop');

        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Sweep Refusal And Stop',
                enabled: true,
                templateVersion: 2,
                templateCiphertext: buildWorkflowRecipe(presetId, 2),
            },
        });
        const now = new Date();
        const admitted = await inTx(tx => admitAutomationRunTx({
            tx,
            accountId: account.id,
            automationId: automation.id,
            cause: { kind: 'manual', invokedAt: now.getTime() },
            manualIdempotencyKey: randomUUID(),
            triggerEvidenceEnvelope: null,
            now,
        }));
        expect(admitted.kind).toBe('admitted');
        if (admitted.kind !== 'admitted') throw new Error('Expected admitted run');

        const refusal = new ManagedMachineError('permission_denied');
        const onError = vi.fn();
        const stoppedManagedIds: string[] = [];
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            onError,
            onReadyPlacement: async () => {
                throw refusal;
            },
            stopHostedMachine: async ({ managedId }) => {
                stoppedManagedIds.push(managedId);
            },
            provisionSandbox: async () => ({
                nativeResource: { vmId: 'vm-sweep-refusal' },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
        });
        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            const enrolled = await db.machine.findUniqueOrThrow({ where: { id: managed.enrolledMachineId! } });

            // Machine comes online (not idle past retention yet) -> onReadyPlacement refuses and settles Run.
            await db.machine.update({
                where: { id: enrolled.id },
                data: { active: true, lastActiveAt: new Date() },
            });
            emitHostedPresetWake({ kind: 'machine', machineId: enrolled.id });
            await worker.settled();

            expect(onError).toHaveBeenCalledWith(refusal);
            const settledRun = await db.automationRun.findUniqueOrThrow({
                where: { id: admitted.run.id },
                include: { assignments: true },
            });
            expect(settledRun.state).toBe('failed');
            expect(settledRun.errorCode).toBe('permission_denied');
            expect(settledRun.assignments).toEqual([]);

            // Now mark Machine idle past retention afterMs (60_000ms) -> retention stop MUST run even if Run were still queued.
            await db.automationRun.update({
                where: { id: admitted.run.id },
                data: { state: 'queued', errorCode: null, finishedAt: null },
            });
            await db.managedMachine.update({
                where: { id: managed.id },
                data: { createdAt: new Date(Date.now() - 120_000) },
            });
            await db.machine.update({
                where: { id: enrolled.id },
                data: {
                    active: true,
                    lastActiveAt: new Date(),
                    managedActivityKind: 'idle',
                    managedActivityIdleSince: new Date(Date.now() - 120_000),
                },
            });
            onError.mockClear();
            emitHostedPresetWake({ kind: 'machine', machineId: enrolled.id });
            await worker.settled();

            expect(onError).not.toHaveBeenCalled();
            expect(stoppedManagedIds).toEqual([managed.id]);
            const stoppedManaged = await db.managedMachine.findUniqueOrThrow({ where: { id: managed.id } });
            expect(stoppedManaged.desired).toBe('stop');
            // The Run cannot start on the stopped computer, so it ends visibly instead of waiting for ever.
            expect(await db.automationRun.findUniqueOrThrow({ where: { id: admitted.run.id } }))
                .toMatchObject({ state: 'failed', errorCode: 'provider_unavailable' });
        } finally {
            await worker.stop();
        }
    });

    it('F5: already-bound desired: start rows on a sweep trigger 0 readHostedPresetReadyPlacementInTx reads', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' } });
        const presetId = randomUUID();
        await createHostedPreset(account.id, presetId, 'stop');

        const automation = await db.automation.create({
            data: {
                accountId: account.id,
                name: 'Already Bound Sweep Perf',
                enabled: true,
                templateVersion: 2,
                templateCiphertext: buildWorkflowRecipe(presetId, 2),
            },
        });
        const now = new Date();
        const admitted = await inTx(tx => admitAutomationRunTx({
            tx,
            accountId: account.id,
            automationId: automation.id,
            cause: { kind: 'manual', invokedAt: now.getTime() },
            manualIdempotencyKey: randomUUID(),
            triggerEvidenceEnvelope: null,
            now,
        }));
        expect(admitted.kind).toBe('admitted');
        if (admitted.kind !== 'admitted') throw new Error('Expected admitted run');

        const onError = vi.fn();
        const worker = startHostedPresetWorker({
            redisEnabled: false,
            onError,
            provisionSandbox: async () => ({
                nativeResource: { vmId: 'vm-already-bound' },
                installationPublicKey: tweetnacl.sign.keyPair().publicKey,
            }),
        });
        try {
            await worker.settled();
            const managed = await db.managedMachine.findFirstOrThrow({ where: { presetId } });
            const enrolled = await db.machine.findUniqueOrThrow({ where: { id: managed.enrolledMachineId! } });

            // Bring Machine online so Run gets bound.
            await db.machine.update({
                where: { id: enrolled.id },
                data: { active: true, lastActiveAt: new Date() },
            });
            emitHostedPresetWake({ kind: 'machine', machineId: enrolled.id });
            await worker.settled();

            const boundRun = await db.automationRun.findUniqueOrThrow({
                where: { id: admitted.run.id },
                include: { assignments: true },
            });
            expect(boundRun.assignments).toHaveLength(1);

            // Reset counter and trigger both a machine-targeted sweep and a full lifecycle sweep.
            readyPlacementReads.count = 0;
            emitHostedPresetWake({ kind: 'machine', machineId: enrolled.id });
            await worker.settled();
            worker.wake();
            await worker.settled();

            expect(onError).not.toHaveBeenCalled();
            expect(readyPlacementReads.count).toBe(0);
        } finally {
            await worker.stop();
        }
    });
});
