import { BrokerRentalStartV1Schema } from '@happier-dev/protocol/broker/brokerRentalStartV1';
import { derivePrivateProvisionBrokerIdsV1, type PrivateProvisionBrokerOccurrenceV1, type PrivateProvisionBrokerPressV1 } from '@happier-dev/protocol/machines/managed/privateProvisionBrokerV1';
import { approvedWorkflowTriggerAdmissionSelect, approvedWorkflowTriggerAdmissionWhere } from '@/app/workflows/workflowTriggerAdmission';
import { readPrivateProvisionBrokerReceiptInTx } from '@/app/machines/managed/readPrivateProvisionBrokerReceipt';
import { randomBytes } from 'node:crypto';
import { CHANNEL_STATE_COLLECTION_ID, CONVERSATION_CORE_PLUGIN_ID_V1 } from '@happier-dev/protocol/actions/channelManagementActionIdsV1';
import { WorkflowSeriesConditionV1Schema } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { readDeploymentCredentialCustody } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import type { HostedDataViewPrepareDeliveryInputV1, HostedDataViewPrepareDeliveryResultV1 } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';
import { ConversationNotificationDestinationV1Schema, HOSTED_DATA_VIEW_DELIVERY_CHANNEL_V1, type ConversationNotificationDestinationV1 } from '@happier-dev/channels-protocol/v1';
import { HostedTelegramDeliveryMaterialV1Schema } from '@happier-dev/plugins-channel-telegram/hosted';
import type { AutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { computeAccountPqBindingDigestV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { deriveKey } from '@happier-dev/protocol/crypto/keyDerivation';
import { ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES, deriveAccountMlDsa65PublicKey, verifyAccountMlDsa65 } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { decodeCanonicalBase64UrlFixedLength } from '@happier-dev/protocol/machines/peer/mediation/strictBase64Url';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import {
    HostedRestrictedRunGrantOriginScopeV1Schema, readTeamControllerArmingDelegationV1,
    verifyRestrictedArmingDelegationV1, type HostedRestrictedRunGrantOriginScopeV1, type RestrictedArmingDelegationContextV1,
} from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { signMachineInstallationBindingV2 } from '@happier-dev/protocol/machines/identity/machineInstallationBindingV1';
import { readMachineInstallationBindingPayloadV1, type MachineInstallationBindingPayloadV1 } from '@happier-dev/protocol/machines/identity/installationKeySchemas';
import type { AccountPqCurrentBindingProof } from '@happier-dev/protocol/crypto/accountPqCurrentBinding';
import { readArmedWorkflowRunMaterialV1, sealRestrictedWorkflowRunDeliveryV1, useArmedWorkflowRunClaimV1, type ArmedWorkflowRunMaterialV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { HostedTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { deriveBrokerRentalEventIdsV1, type BrokerRentalEventProofV1 } from '@happier-dev/protocol/broker/brokerPermissionV1';
import {
    AccountArmedWorkflowGrantV1Schema,
    HostedRestrictedRunDeliveryV2Schema,
    createHostedChannelsArmingSigningInputV1,
    type AccountArmedWorkflowGrantV1,
    type ArmedWorkflowRunFrozenInputsV1,
    type AutomationArmingGrantV1,
    type AutomationBrokerRentalArmV1,
    type AutomationCloudDataViewTarget,
    type AutomationDefinitionDetail,
    type HostedRestrictedRunDeliveryV2,
    type MachineAutomationRunSecretGrantV1,
} from '@happier-dev/protocol/automations/automationApiV3';
import { decodeBase64, encodeBase64, readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, XWING_BOX_V1_OVERHEAD_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { parseAutomationObservationOnlyDefinitionV1, parseAutomationStoredWorkflowDefinitionRecipeV2, type AutomationObservationOnlyDefinitionV1 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import type { TeamControllerArmingInstallationReadRequestV1, TeamControllerArmingScopeV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import type { AutomationArmingReadbackV1 } from '@happier-dev/protocol/automations/automationApiV3';

import { areSavedSecretRevisionsCurrentInTx } from '@/app/account/savedSecrets/savedSecretCurrentness';
import { allowHostedArmedWorkflowResourcesInTx, areArmedSavedSecretsCurrentInTx, allowSavedSecretAutomationUsesInTx, readOwnedHostedCredentialPinInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { readQualifiedConnectedAccountSourceIdentitiesInTx, readQualifiedConnectedServiceCredentialMutationBasisInTx } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { parseHostedDataViewDeliveryBinding, readHostedDataViewDeliveryBindingInTx } from '@/app/dataViews/hostedDataViewPublication';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { readAccountSealRecipientInTx } from '@/app/encryption/accountRecipientEnvelopeReadiness';
import { acceptHostedTermsOptInInTx } from '@/app/legal/termsAcceptance';
import { TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT, resolveTeamCredentialEntitlementsForResourcesInTx } from '@/app/teams/credentials/resourceAccess';
import { resolveTeamCredentialResourceSourcesInTx } from '@/app/teams/credentials/resourceSourceResolver';
import { readTeamCredentialSourceBinding } from '@/app/teams/credentials/sourceBindingRead';
import { isHostedMachinePresetTargetInTx } from '@/app/machines/managed/machinePresetService';
import { ManagedMachineError, readManagedAcquisitionDigest, readManagedAdmissionState, sameManagedInput } from '@/app/machines/managed/managedRows';
import type { HostedPlacementPinV1, HostedPresetControllerJobCapability, HostedReadyPlacementV1 } from '@/app/machines/managed/hostedPresetController';
import { decryptBytes, encryptBytes, hasActiveServerSealingKey } from '@/modules/encrypt';
import { verifyRestrictedMachineProof } from '@/app/machines/installationProof';
import { persistentMachineWhere } from '@/app/machines/machineSelection';
import { resolveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { db } from '@/storage/db';
import { inReadSnapshot, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { prismaRuntime } from '@/storage/prisma';
import type { Prisma } from '@prisma/client';
import { AutomationTriggerInstallationOccurrenceV1Schema } from '@happier-dev/protocol/automations/automationEventTriggerEvidence';

import { fetchAutomationAccountCurrentnessWitnessTx } from './automationAccountCurrentness';
import { hasExplicitAutomationRunTarget, readAdmittedBrokerRentalEvent, readAdmittedPrivateProvisionPress, readAutomationRunPresetPlacement } from './automationRunPresetPlacement';
import { failAutomationRunWithoutContentInTx } from './automationRunSucceeded';
import { automationTriggerHasPrivateDefinition, readAutomationTriggerDefinitionBinding, validateAutomationTriggerDefinitionEnvelopeOuterForMode } from './automationStoredContentRead';
import { isHappierCloudCredentialDeployment } from '@/app/serverUrls/effectiveServerUrls';
import { AutomationValidationError } from './automationValidation';
import { invalidateCloudAutomationRunsInTx } from './automationCloudClaimService';
import { disableAutomationInTx } from './automationCrudService';
import { isAutomationKeptStartGrant, prepareAutomationKeptStartGrantInTx } from './automationKeptStart';

async function readGrantAccountBindingInTx(
    tx: Tx,
    accountId: string,
    grant: AutomationArmingGrantV1 | AccountArmedWorkflowGrantV1,
) {
    const homeId = await readCurrentServerIdentityId(process.env, tx);
    const signing = await readCurrentAccountPqBindingInTx(tx, accountId);
    const account = await tx.account.findUnique({ where: { id: accountId },
        select: { tokenEpoch: true, status: true, automationHostedEscrowEnabled: true } });
    if (!account || account.status !== 'active' || !signing || homeId !== grant.homeId || signing.binding.homeId !== grant.homeId) return null;
    // Scheduled delivery carries its own View consent. Controllerless starts held by Happier, sealed for
    // this Home or for the person's private Broker, require Account opt-in.
    const heldByHappier = grant.issuerMode === 'private_provision_broker'
        || (grant.issuerMode === 'hosted_escrow' && !grant.hostedDelivery);
    if (heldByHappier && !account.automationHostedEscrowEnabled) return null;
    const recipientBindingDigest = computeAccountPqBindingDigestV1(signing.proof);
    if ('recipientBindingDigest' in grant && grant.recipientBindingDigest !== undefined
        && grant.recipientBindingDigest !== recipientBindingDigest) return null;
    return { tokenEpoch: account.tokenEpoch, mlDsa65Pk: signing.binding.mlDsa65Pk,
        xWingDraft11Pk: signing.binding.xWingDraft11Pk, recipientBindingDigest, proof: signing.proof };
}

type HostedEscrowArm = Extract<AccountArmedWorkflowGrantV1, { issuerMode: 'hosted_escrow' }>;
type HostedEscrowRequest = Extract<AutomationArmingGrantV1, { issuerMode: 'hosted_escrow' }>;
type HostedDeliveryPin = NonNullable<HostedEscrowArm['hostedDelivery']>;
type HostedColdArm = Extract<HostedEscrowArm, { armingDelegation: unknown }>;
type HostedDataViewPin = Readonly<{ dataViewId: string; revision: number }>;

export function computeHostedChannelsDestinationDigest(destination: ConversationNotificationDestinationV1): string {
    return computeSha256HexDigest(createCanonicalJsonSigningInput(destination));
}

function matchesHostedDeliveryDestination(
    destination: ConversationNotificationDestinationV1,
    pin: Readonly<{ connectionId: string; destinationDigest: string }>,
): boolean {
    return destination.newThread === undefined && destination.connectionId === pin.connectionId
        && computeHostedChannelsDestinationDigest(destination) === pin.destinationDigest;
}

type HostedDataViewDeliverySubject =
    | (NonNullable<AutomationObservationOnlyDefinitionV1['hostedDataViewAlert']> & Readonly<{ intent: 'alert' }>)
    | (NonNullable<AutomationObservationOnlyDefinitionV1['hostedDataViewDigest']> & Readonly<{ intent: 'digest' }>);

export function readPlainHostedDataViewDeliverySubject(observation: AutomationObservationOnlyDefinitionV1 | null | undefined): HostedDataViewDeliverySubject | null {
    if (observation?.hostedDataViewAlert) return { intent: 'alert', ...observation.hostedDataViewAlert };
    if (observation?.hostedDataViewDigest) return { intent: 'digest', ...observation.hostedDataViewDigest };
    return null;
}

export async function readCurrentPlainHostedDataViewDeliveryInTx(tx: Tx, input: Readonly<{
    accountId: string;
    target: HostedDataViewPin;
    subject: HostedDataViewDeliverySubject;
}>) {
    const binding = await readHostedDataViewDeliveryBindingInTx(tx, {
        accountId: input.accountId, dataViewId: input.target.dataViewId, dataViewRevision: input.target.revision,
    });
    return binding && readPlainHostedDataViewDeliveryForBindingInTx(tx, input.accountId, input.subject, binding);
}

async function readPlainHostedDataViewDeliveryForBindingInTx(tx: Tx, accountId: string,
    subject: HostedDataViewDeliverySubject, binding: NonNullable<ReturnType<typeof parseHostedDataViewDeliveryBinding>>) {
    const destination = ConversationNotificationDestinationV1Schema.safeParse(subject.destination);
    if (!destination.success || binding.intent !== subject.intent || !matchesHostedDeliveryDestination(destination.data, binding)
        || !await readCurrentHostedChannelsConnectionPinInTx(tx, accountId, binding)) return null;
    return { ...subject, destination: destination.data };
}

export async function assertPlainHostedDataViewDeliveryInTx(tx: Tx, input: Readonly<{
    accountId: string;
    accountMode: 'plain' | 'e2ee';
    target: HostedDataViewPin | undefined;
    observation: AutomationObservationOnlyDefinitionV1 | undefined;
}>) {
    const subject = readPlainHostedDataViewDeliverySubject(input.observation);
    if (!subject) return;
    if (readDeploymentCredentialCustody() === 'broker') throw new AutomationValidationError('automation_rearm_required');
    if (input.accountMode !== 'plain' || !input.target
        || !await readCurrentPlainHostedDataViewDeliveryInTx(tx, { accountId: input.accountId, target: input.target, subject })) {
        throw new AutomationValidationError('automation_resource_consent_required');
    }
}

async function isCurrentHostedEscrowScope(
    grant: HostedEscrowRequest | HostedEscrowArm,
    input: Readonly<{ accountId: string; mlDsa65Pk: string }>,
): Promise<boolean> {
    const { armingDelegation: delegation } = grant;
    return delegation?.delegate.kind === 'home' && delegation.delegate.keyId === grant.armingGrantId
        && delegation.homeId === grant.homeId && delegation.accountId === input.accountId
        && delegation.automationId === grant.automationId && delegation.templateVersion === grant.templateVersion
        && delegation.armingGrantId === grant.armingGrantId
        && createCanonicalJsonSigningInput(delegation.resources) === createCanonicalJsonSigningInput(grant.resources)
        && await verifyRestrictedArmingDelegationV1({ delegation, accountMlDsa65Pk: input.mlDsa65Pk });
}

async function readCurrentHostedDeliveryBindingInTx(tx: Tx, input: Readonly<{
    accountId: string;
    pin: HostedDeliveryPin;
    resources: HostedEscrowArm['resources'];
}>) {
    const { accountId, pin, resources } = input;
    const binding = await readHostedDataViewDeliveryBindingInTx(tx, { accountId, ...pin });
    if (!binding || binding.connectionId !== pin.connectionId || binding.connectionRevision !== pin.connectionRevision
        || binding.destinationDigest !== pin.destinationDigest) return null;
    const [credential] = resources;
    if (resources.length !== 1 || credential?.kind !== 'savedSecret' || credential.resourceRevision === undefined
        || credential.ownerAccountId !== accountId || credential.resourceId !== binding.credentialResourceId) return null;
    return await readCurrentHostedChannelsConnectionPinInTx(tx, accountId, binding) ? binding : null;
}

export async function readCurrentHostedChannelsConnectionPinInTx(tx: Tx, accountId: string, binding: Readonly<{
    connectionId: string;
    connectionRevision: number;
}>) {
    return await readHostedChannelsConnectionInTx(tx, accountId, binding.connectionId, binding.connectionRevision);
}

async function readHostedChannelsConnectionInTx(tx: Tx, accountId: string, connectionId: string, revision?: number) {
    return await tx.pluginCollectionRow.findFirst({ where: {
        accountId, pluginId: CONVERSATION_CORE_PLUGIN_ID_V1,
        collectionId: CHANNEL_STATE_COLLECTION_ID, rowId: connectionId,
        ...(revision === undefined ? {} : { revision }), deletedAt: null,
    }, select: { contractDigest: true, schemaVersion: true, revision: true } });
}

/** Prepare pins for the present person's selected destination and separately consented credential. */
export async function prepareHostedDataViewDelivery(accountId: string, input: HostedDataViewPrepareDeliveryInputV1): Promise<HostedDataViewPrepareDeliveryResultV1> {
    if (readDeploymentCredentialCustody() === 'broker') return { ok: false, code: 'offline_delivery_requires_home_custody' };
    const parsed = ConversationNotificationDestinationV1Schema.safeParse(input.destination);
    const destinationMismatch = { ok: false, code: 'offline_delivery_destination_mismatch' } as const;
    if (!parsed.success || parsed.data.newThread !== undefined) return destinationMismatch;
    const { connectionId } = parsed.data;
    return await inReadSnapshot(async tx => {
        const connection = await readHostedChannelsConnectionInTx(tx, accountId, connectionId);
        if (!connection) return destinationMismatch;
        const credential = await readOwnedHostedCredentialPinInTx(tx, {
            requesterAccountId: accountId, resourceId: input.credentialResourceId, purpose: 'telegram_automation_result',
        });
        if (!credential.ok) return { ok: false, code: 'offline_delivery_requires_home_custody' };
        return { ok: true,
            binding: {
                connectionId, connectionRevision: connection.revision,
                destinationDigest: computeHostedChannelsDestinationDigest(parsed.data),
                credentialResourceId: credential.value.resourceId, credentialRevision: credential.value.revision,
            },
            connectionContract: {
                pluginId: CONVERSATION_CORE_PLUGIN_ID_V1, collectionId: CHANNEL_STATE_COLLECTION_ID,
                schemaVersion: connection.schemaVersion, contractDigest: connection.contractDigest,
            },
            providerPluginId: HOSTED_DATA_VIEW_DELIVERY_CHANNEL_V1.pluginId,
        };
    });
}

function hostedEscrowStoragePath(fields: Omit<HostedEscrowArm, 'sealedContent'>): string[] {
    return ['storage', 'automation_hosted_material', fields.homeId, fields.accountId, fields.automationId,
        String(fields.templateVersion), fields.armingGrantId, computeSha256HexDigest(createCanonicalJsonSigningInput(fields))];
}

const HOSTED_ARM_KEY_BYTES = 32;

function readHomeReadableWorkflowArmRefusal(arm: AutomationArmingGrantV1 | HostedEscrowArm) {
    const homeReadable = arm.issuerMode === 'kept_start'
        ? arm.keptMaterial.mode === 'plain'
        : arm.issuerMode === 'hosted_escrow' && !arm.hostedDelivery;
    return homeReadable && isHappierCloudCredentialDeployment() ? 'broker_operation_unavailable' as const : undefined;
}

async function useHostedEscrowContent<T>(arm: HostedEscrowArm,
    use: (plaintext: Uint8Array, key: Uint8Array) => T | Promise<T>): Promise<T | null> {
    const refusal = readHomeReadableWorkflowArmRefusal(arm);
    if (refusal) throw new ManagedMachineError(refusal);
    const { sealedContent, ...fields } = arm;
    let opened: Uint8Array;
    try {
        opened = decryptBytes(hostedEscrowStoragePath(fields), decodeBase64(sealedContent));
    } catch {
        return null;
    }
    try {
        if (opened.length <= HOSTED_ARM_KEY_BYTES) return null;
        return await use(opened.subarray(HOSTED_ARM_KEY_BYTES), opened.subarray(0, HOSTED_ARM_KEY_BYTES));
    } finally {
        opened.fill(0);
    }
}

function readHostedDeliveryMaterial(plaintext: Uint8Array, pin: HostedDeliveryPin) {
    try {
        const material = HostedTelegramDeliveryMaterialV1Schema.safeParse(JSON.parse(new TextDecoder().decode(plaintext)));
        if (!material.success || material.data.connection.connectionId !== pin.connectionId
            || !matchesHostedDeliveryDestination(material.data.destination, pin)) return null;
        if ('intent' in material.data) return material.data;
        const condition = WorkflowSeriesConditionV1Schema.safeParse(material.data.condition);
        if (!condition.success) return null;
        return { ...material.data, intent: 'alert' as const, condition: condition.data };
    } catch {
        return null;
    }
}

/** Read the View-scoped consent. Execution callers admit an active Cloud lease before opening it. */
export async function readCurrentHostedChannelsArmInTx(tx: Tx, input: Readonly<{
    accountId: string;
    automationId: string;
    dataViewId: string;
    dataViewRevision: number;
    selectCustodyRow?: (routingIdentityKey: string, connectionId: string) => Promise<string | null>;
}>) {
    const { accountId, automationId, dataViewId, dataViewRevision } = input;
    const automation = await tx.automation.findFirst({
        where: { id: automationId, accountId, deletedAt: null,
            cloudJobKind: 'data_view_run', cloudDataViewId: dataViewId, cloudDataViewRevision: dataViewRevision },
        select: { templateVersion: true, armedWorkflowGrant: true },
    });
    const parsed = AccountArmedWorkflowGrantV1Schema.safeParse(automation?.armedWorkflowGrant);
    if (!automation || !parsed.success || parsed.data.issuerMode !== 'hosted_escrow') return null;
    const arm = parsed.data;
    const pin = arm.hostedDelivery;
    // The issuing version remains in the sealed envelope. A schedule-only write can carry
    // this grant forward for the same View revision without replacing Channels custody.
    if (!pin || arm.accountId !== accountId || arm.automationId !== automationId || arm.templateVersion > automation.templateVersion
        || pin.dataViewId !== dataViewId || pin.dataViewRevision !== dataViewRevision) return null;
    const account = await readGrantAccountBindingInTx(tx, accountId, arm);
    if (!account || account.tokenEpoch !== arm.tokenEpoch) return null;
    const binding = await readCurrentHostedDeliveryBindingInTx(tx, { accountId, pin, resources: arm.resources });
    if (!binding) return null;
    return await useHostedEscrowContent(arm, async (plaintext, rowSeed) => {
        const material = readHostedDeliveryMaterial(plaintext, pin);
        if (!material || material.intent !== binding.intent) return null;
        const armIdentity = computeSha256HexDigest(arm.sealedContent);
        let scopedCustody: { rowId: string; resourceDataKey: Uint8Array; routingIdentityKey: string } | undefined;
        if (input.selectCustodyRow && material.custody) {
            const { routingIdentityKey } = material.custody;
            const rowId = await input.selectCustodyRow(routingIdentityKey, binding.connectionId);
            if (!rowId) return null;
            const resourceDataKey = await deriveKey(rowSeed, 'Happier Hosted Channels Delivery Row', [armIdentity, rowId]);
            scopedCustody = { rowId, resourceDataKey, routingIdentityKey };
        }
        return { ...material, resourceId: binding.credentialResourceId, connectionRevision: binding.connectionRevision,
            armIdentity, scopedCustody };
    });
}

async function isHostedDataViewDeliveryInTx(tx: Tx, { accountId, automationId, observation }: Readonly<{
    accountId: string; automationId: string; observation: AutomationObservationOnlyDefinitionV1;
}>) {
    if (readPlainHostedDataViewDeliverySubject(observation)) return true;
    const automation = await tx.automation.findFirst({ where: { id: automationId, accountId, deletedAt: null },
        select: { armedWorkflowGrant: true } });
    const grant = AccountArmedWorkflowGrantV1Schema.safeParse(automation?.armedWorkflowGrant);
    return grant.success && grant.data.issuerMode === 'hosted_escrow' && grant.data.hostedDelivery !== undefined;
}

/** Review the incumbent Channels arm without transferring delivery custody or mutating its pinned revision. */
export async function readHostedDataViewDeliveryReviewInTx(tx: Tx, input: Readonly<{
    accountId: string;
    automationId: string;
    accountMode: AutomationAccountCurrentnessWitnessV1['mode'];
    observation: AutomationObservationOnlyDefinitionV1;
    target: AutomationCloudDataViewTarget;
}>): Promise<AutomationDefinitionDetail['hostedDataViewDeliveryReview']> {
    const { accountId, automationId, target } = input;
    const view = await tx.dataView.findFirst({ where: { accountId, id: target.dataViewId },
        select: { revision: true, sourceKind: true, sourceRef: true, viewArtifactId: true, invalidatedAt: true, invalidatedForViewRevision: true, consentedAt: true } });
    if (!view) return { kind: 'unavailable' };
    const sameConsentedRevision = view.revision === target.revision && view.consentedAt !== null;
    const current = sameConsentedRevision && !view.invalidatedAt;
    if (input.observation.brokerDelivery) {
        const { brokerDelivery, brokerDeliveryReview } = input.observation;
        // An encryption rewrite invalidates the publication without advancing the View's body version.
        // Leave the withdrawn definition available for review and explicit reapproval.
        if (view.sourceKind === 'broker_delivery' && !brokerDelivery.input && sameConsentedRevision
            && view.invalidatedAt && view.invalidatedForViewRevision === view.revision) {
            const artifact = await tx.artifact.findFirst({
                where: { id: view.viewArtifactId, accountId, bodyVersion: view.revision, deletedAt: null },
                select: { id: true },
            });
            if (artifact) return undefined;
        }
        if (!current) return { kind: 'view_changed' };
        if (view.sourceKind !== 'broker_delivery') return { kind: 'unavailable' };
        if (!brokerDelivery.input || brokerDeliveryReview === undefined) return undefined;
        return { kind: 'broker_delivery', target, brokerDelivery: { ...brokerDelivery, input: brokerDelivery.input }, brokerDeliveryReview };
    }
    const binding = parseHostedDataViewDeliveryBinding(view.sourceRef);
    if (!current && (binding || await isHostedDataViewDeliveryInTx(tx, input))) return { kind: 'view_changed' };
    if (!binding) return { kind: 'source_only' };
    const delivery = await (async () => {
        if (input.accountMode === 'plain') {
            const subject = readPlainHostedDataViewDeliverySubject(input.observation);
            return subject && readPlainHostedDataViewDeliveryForBindingInTx(tx, accountId, subject, binding);
        }
        const arm = await readCurrentHostedChannelsArmInTx(tx, {
            accountId, automationId, dataViewId: target.dataViewId, dataViewRevision: target.revision,
        });
        return arm?.custody ? arm : null;
    })();
    if (!delivery) return { kind: 'unavailable' };
    return { kind: 'delivery', target, series: delivery.intent === 'alert'
        ? { kind: 'alert', seasonality: delivery.condition.seasonality }
        : { kind: 'digest' } };
}

async function prepareHostedEscrowContent(tx: Tx, grant: HostedEscrowRequest, accountId: string,
    account: Readonly<{ tokenEpoch: number; recipientBindingDigest: string }>, retainedGrant: unknown,
    deliveryIntent?: 'alert' | 'digest'): Promise<HostedEscrowArm> {
    const { hostedMaterial, delegateSigningSeed, accountSignature: _signature, ...requestFields } = grant;
    const fields = { ...requestFields, ...account, accountId };
    const delegateSeed = delegateSigningSeed ? decodeBase64(delegateSigningSeed, 'base64url') : undefined;
    const plaintext = new TextEncoder().encode(createCanonicalJsonSigningInput(hostedMaterial));
    try {
        if (fields.hostedDelivery) {
            const material = readHostedDeliveryMaterial(plaintext, fields.hostedDelivery);
            if (!material || material.intent !== deliveryIntent) {
                throw new AutomationValidationError('automation_rearm_required');
            }
        } else {
            const { armingDelegation } = fields;
            if (!armingDelegation || !delegateSeed || encodeBase64(await deriveAccountMlDsa65PublicKey(delegateSeed), 'base64url') !== armingDelegation.delegate.mlDsa65Pk) {
                throw new AutomationValidationError('automation_rearm_required');
            }
            const recipient = await readAccountSealRecipientInTx(tx, accountId);
            const material = recipient.kind === 'other'
                ? readArmedWorkflowRunMaterialV1(plaintext, { ...fields, presetId: armingDelegation.presetId }, recipient.recipient)
                : null;
            if (!material?.scopedPreset?.copyDataKey) throw new AutomationValidationError('automation_rearm_required');
            if (material.hostedWakeCredential) {
                const pins = readHostedWakeCredentialPins(material, fields);
                if (!pins || !await allowHostedArmedWorkflowResourcesInTx(tx, pins, [
                    { service: 'always_on', purpose: 'cloud_machine_wake' },
                ])) throw new AutomationValidationError('automation_resource_consent_required');
                if (!await isCurrentHostedWakeCredentialInTx(tx, accountId, material.hostedWakeCredential)) {
                    throw new AutomationValidationError('automation_rearm_required');
                }
            }
        }
        const retained = AccountArmedWorkflowGrantV1Schema.safeParse(retainedGrant);
        if (retained.success && retained.data.issuerMode === 'hosted_escrow') {
            const { sealedContent: _ciphertext, ...retainedFields } = retained.data;
            if (createCanonicalJsonSigningInput(retainedFields) === createCanonicalJsonSigningInput(fields)
                && await useHostedEscrowContent(retained.data, (previous, previousKey) =>
                    Buffer.from(previous.buffer, previous.byteOffset, previous.byteLength).equals(plaintext)
                    && (!delegateSeed || Buffer.from(previousKey.buffer, previousKey.byteOffset, previousKey.byteLength).equals(delegateSeed)))) {
                return retained.data;
            }
        }
        const payload = new Uint8Array(HOSTED_ARM_KEY_BYTES + plaintext.length);
        const key = delegateSeed ?? randomBytes(HOSTED_ARM_KEY_BYTES);
        try {
            payload.set(key);
            payload.set(plaintext, HOSTED_ARM_KEY_BYTES);
            return { ...fields, sealedContent: encodeBase64(encryptBytes(hostedEscrowStoragePath(fields), payload)) };
        } finally {
            key.fill(0);
            payload.fill(0);
        }
    } finally {
        delegateSeed?.fill(0);
        plaintext.fill(0);
    }
}

/** `passing`: only an account's last check or refresh failed for now. The same sign-in can be good again without anybody saving anew. */
type SelectedResourceRefusal = Readonly<{ code: 'automation_resource_consent_required' | 'automation_rearm_required'; passing?: true }>;

async function selectedResourceRefusalInTx(tx: Tx, accountId: string, selected: AutomationArmingGrantV1['resources']): Promise<SelectedResourceRefusal | null> {
    const saved = selected.filter(resource => resource.kind === 'savedSecret');
    const shared = saved.filter(resource => resource.ownerAccountId !== accountId);
    if (!await allowSavedSecretAutomationUsesInTx(tx, { accountId, resources: shared })) return { code: 'automation_resource_consent_required' };
    if (!await areArmedSavedSecretsCurrentInTx(tx, selected)) return { code: 'automation_rearm_required' };

    // An account a step signs in with isn't pinned: the hand-over at the due time decides about each one, by name.
    const connected = selected.filter(resource => resource.kind === 'connectedService')
        .filter(resource => resource.credentialRevision !== undefined);
    const owned = connected.filter(resource => resource.teamCredentialResource === undefined);
    if (owned.some(resource => resource.ownerAccountId !== accountId)) return { code: 'automation_resource_consent_required' };
    const identities = await readQualifiedConnectedAccountSourceIdentitiesInTx(tx, owned.map(resource => ({
        accountId, ref: resource.ref,
    })));
    if (!identities.every((identity, index) => identity && identity.status !== 'needs_reauth'
        && identity.credentialRevision === owned[index]?.credentialRevision)) return { code: 'automation_rearm_required' };

    const unsettled = { code: 'automation_rearm_required', passing: true } as const;
    const ownedRefusal = identities.some(identity => identity?.status !== 'connected') ? unsettled : null;

    type PinnedTeamConnectedResource = (typeof connected)[number] & Readonly<{
        teamCredentialResource: NonNullable<(typeof connected)[number]['teamCredentialResource']>;
    }>;
    const teamConnected = connected.filter(
        (resource): resource is PinnedTeamConnectedResource => resource.teamCredentialResource !== undefined,
    );
    if (teamConnected.length === 0) return ownedRefusal;

    const teamCredentialSelect = { ...TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT, sourceBindingJson: true } as const;
    type LoadedTeamCredential = Prisma.TeamCredentialResourceGetPayload<{ select: typeof teamCredentialSelect }>;
    const credentialsById = new Map<string, LoadedTeamCredential>();
    const uniqueCredentialIds = [...new Set(teamConnected.map(resource => resource.teamCredentialResource.resourceId))];
    for (const chunk of portableQueryChunks({ values: uniqueCredentialIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.teamCredentialResource.findMany({
            where: { id: { in: [...chunk] } },
            select: teamCredentialSelect,
        });
        for (const row of rows) credentialsById.set(row.id, row);
    }

    // Preserve exact left-to-right refusal priority and short-circuit downstream phases.
    const loadedCandidates: Array<Readonly<{ resource: PinnedTeamConnectedResource; credential: LoadedTeamCredential }>> = [];
    let loadedPhaseRefusal: SelectedResourceRefusal | null = null;
    for (const resource of teamConnected) {
        const pin = resource.teamCredentialResource;
        const credential = credentialsById.get(pin.resourceId);
        if (!credential || credential.teamId !== pin.teamId || credential.custodianAccountId !== resource.ownerAccountId) {
            loadedPhaseRefusal = { code: 'automation_resource_consent_required' };
            break;
        }
        if (credential.revision !== pin.resourceRevision) {
            loadedPhaseRefusal = { code: 'automation_rearm_required' };
            break;
        }
        loadedCandidates.push({ resource, credential });
    }
    if (loadedCandidates.length === 0) return loadedPhaseRefusal;

    const entitlements = await resolveTeamCredentialEntitlementsForResourcesInTx(
        tx,
        loadedCandidates.map(({ credential }) => ({
            resource: credential,
            accountId,
            purpose: 'armed_automation' as const,
        })),
    );
    type BoundSourceCandidate = Readonly<{
        resource: PinnedTeamConnectedResource;
        credential: LoadedTeamCredential;
        source: Extract<ReturnType<typeof readTeamCredentialSourceBinding>, { success: true }>['data'];
    }>;
    const sourceCandidates: BoundSourceCandidate[] = [];
    let entitlementPhaseRefusal: SelectedResourceRefusal | null = null;
    for (let index = 0; index < loadedCandidates.length; index += 1) {
        const { resource, credential } = loadedCandidates[index]!;
        const entitlement = entitlements[index]!;
        if (!entitlement.ok || !entitlement.mayBroker) {
            entitlementPhaseRefusal = { code: 'automation_resource_consent_required' };
            break;
        }
        const binding = readTeamCredentialSourceBinding(credential.sourceBindingJson);
        if (!binding.success || binding.data.kind !== 'connected_account'
            || !sameQualifiedConnectedAccountRef(binding.data.target.account, resource.ref)) {
            entitlementPhaseRefusal = { code: 'automation_rearm_required' };
            break;
        }
        sourceCandidates.push({ resource, credential, source: binding.data });
    }
    if (sourceCandidates.length === 0) return entitlementPhaseRefusal;

    const sources = await resolveTeamCredentialResourceSourcesInTx(
        tx,
        sourceCandidates.map(({ credential, source }) => ({
            custodianAccountId: credential.custodianAccountId,
            source,
        })),
    );
    let sourceRefusal: SelectedResourceRefusal | null = null;
    for (let index = 0; index < sourceCandidates.length; index += 1) {
        const { resource } = sourceCandidates[index]!;
        const current = sources[index]!;
        if (current.status !== 'current' || current.requestPolicyCurrentness.kind !== 'connected_account'
            || current.requestPolicyCurrentness.identity.status === 'needs_reauth'
            || current.requestPolicyCurrentness.identity.credentialRevision !== resource.credentialRevision) {
            return { code: 'automation_rearm_required' };
        }
        if (current.requestPolicyCurrentness.identity.status !== 'connected') sourceRefusal = unsettled;
    }
    return entitlementPhaseRefusal ?? loadedPhaseRefusal ?? sourceRefusal ?? ownedRefusal;
}

export async function hasFullControllerInTx(
    tx: Tx, accountId: string, controllerMachineId: string, controllerInstallationId?: string,
): Promise<boolean> {
    return await tx.machine.findFirst({
        where: {
            id: controllerMachineId, accountId, ...persistentMachineWhere, accessClass: 'full',
            installationId: controllerInstallationId ?? { not: null }, revokedAt: null, replacedByMachineId: null,
        },
        select: { id: true },
    }) !== null;
}

/** Team arming requires Workflow-purpose access and the same persistent Full controller as an owned arm. */
export async function readTeamControllerArmingInstallationInTx(tx: Tx, scope: TeamControllerArmingScopeV1) {
    const recipient = await readTeamControllerArmingRecipientInTx(tx, scope, scope.delegate);
    return recipient?.installation ?? null;
}

type ControllerArmingAdmission = Pick<TeamControllerArmingInstallationReadRequestV1['params'],
    'accountId' | 'homeId' | 'resources'>;
type ControllerArmingSelector = Pick<TeamControllerArmingScopeV1['delegate'], 'machineId' | 'installationId'>
    & Partial<Pick<TeamControllerArmingScopeV1['delegate'], 'accountId'>>;

export async function readTeamControllerArmingRecipientInTx(
    tx: Tx, scope: ControllerArmingAdmission, target: ControllerArmingSelector,
) {
    if (await selectedResourceRefusalInTx(tx, scope.accountId, scope.resources) !== null) return null;
    return await readVerifiedTeamControllerArmingRecipientInTx(tx, scope, target);
}

/** The caller already checked the exact selected resources with the Account arm owner. */
async function readVerifiedTeamControllerArmingInstallationInTx(
    tx: Tx, scope: Pick<TeamControllerArmingScopeV1, 'accountId' | 'homeId' | 'delegate'>,
) {
    const recipient = await readVerifiedTeamControllerArmingRecipientInTx(tx, scope, scope.delegate);
    return recipient?.installation ?? null;
}

async function readVerifiedTeamControllerArmingRecipientInTx(
    tx: Tx, scope: Omit<ControllerArmingAdmission, 'resources'>, target: ControllerArmingSelector,
) {
    const { homeId, accountId } = scope;
    const { machineId, installationId } = target;
    const admission = await resolveMachineAdmissionInTx(tx, { actorAccountId: accountId, machineId });
    if (admission.kind !== 'admitted' || admission.installationId !== installationId
        || (target.accountId !== undefined && admission.custodianAccountId !== target.accountId)) return null;
    const custodian = admission.custodianAccountId;
    if (!await hasFullControllerInTx(tx, custodian, machineId, installationId)) return null;
    const recipient = (await readCurrentAccountResourceRecipientsInTx(tx, [custodian],
        { accountId: custodian, machineId, installationId })).get(custodian);
    return recipient?.installation?.homeId === homeId ? recipient : null;
}

/** Provides an Account author the current installation and private definition for one trigger revision. */
export async function readAutomationTriggerRecipientContextInTx(tx: Tx, input: Readonly<{
    accountId: string; automationId: string; triggerId: string; triggerRevision: number;
}>) {
    const { accountId, automationId, triggerId, triggerRevision } = input;
    const trigger = await tx.automationTrigger.findFirst({
        where: {
            id: triggerId, automationId, revision: triggerRevision, enabled: true, deletedAt: null,
            kind: { in: ['pluginEvent', 'prComment', 'ciFailed'] },
            automation: { accountId, enabled: true, deletedAt: null, scopeSessionId: null },
        },
        select: {
            kind: true, eventPluginId: true, eventLocalId: true, sourceSelectorId: true, definitionEnvelope: true,
            automation: { select: { templateCiphertext: true, templateVersion: true, armedWorkflowGrant: true } },
        },
    });
    if (!trigger?.definitionEnvelope) return null;
    const arm = AccountArmedWorkflowGrantV1Schema.safeParse(trigger.automation.armedWorkflowGrant);
    if (!arm.success || arm.data.issuerMode === 'hosted_escrow' || arm.data.issuerMode === 'private_provision_broker'
        || arm.data.issuerMode === 'kept_start') return null;
    const grant = arm.data;
    const recipe = parseAutomationStoredWorkflowDefinitionRecipeV2(trigger.automation.templateCiphertext);
    const preset = recipe.kind === 'available' ? recipe.recipe.presetTarget : undefined;
    if (grant.accountId !== accountId || grant.automationId !== automationId
        || grant.templateVersion !== trigger.automation.templateVersion
        || recipe.kind !== 'available' || recipe.recipe.templateVersion !== grant.templateVersion
        || preset?.homeId !== grant.homeId || !preset.controllerMachineId) return null;
    const requester = await readGrantAccountBindingInTx(tx, accountId, grant);
    if (!requester || requester.tokenEpoch !== grant.tokenEpoch) return null;
    const delegation = await readTeamControllerArmingDelegationV1({
        grant, presetId: preset.presetId, machineId: preset.controllerMachineId,
        accountMlDsa65Pk: requester.mlDsa65Pk,
    });
    if (!delegation) return null;
    const installationBinding = await readTeamControllerArmingInstallationInTx(tx, delegation);
    if (!installationBinding) return null;
    const controller = await readCurrentAccountPqBindingInTx(tx, delegation.delegate.accountId);
    if (!controller || controller.binding.homeId !== grant.homeId) return null;
    const binding = readAutomationTriggerDefinitionBinding({
        automationId, triggerId, triggerRevision, triggerKind: trigger.kind,
        triggerEventPluginId: trigger.eventPluginId, triggerEventLocalId: trigger.eventLocalId,
        triggerSourceSelectorId: trigger.sourceSelectorId,
    });
    if (!binding) return null;
    const definition = validateAutomationTriggerDefinitionEnvelopeOuterForMode({ raw: trigger.definitionEnvelope, mode: 'e2ee', binding });
    if (definition.kind !== 'available' || definition.envelope.t !== 'encrypted') return null;
    return {
        grant,
        presetId: preset.presetId,
        requesterBinding: requester.proof,
        installationBinding,
        controllerAccountMlDsa65Pk: controller.binding.mlDsa65Pk,
        triggerDefinition: { binding, envelope: definition.envelope },
    };
}

export async function prepareArmedWorkflowGrantInTx(tx: Tx, input: Readonly<{
    accountId: string;
    automationId: string;
    enabled: boolean;
    scopeSessionId: string | null;
    templateCiphertext: string;
    templateVersion: number;
    cloudDataView?: HostedDataViewPin | undefined;
    grant: AutomationArmingGrantV1;
    termsAcceptance?: HostedTermsAcceptance;
    retainedGrant?: unknown;
    assignments?: readonly Readonly<{ machineId: string; enabled?: boolean }>[];
}>): Promise<AccountArmedWorkflowGrantV1> {
    const { accountId, automationId, grant } = input;
    const refusal = readHomeReadableWorkflowArmRefusal(grant);
    if (refusal) throw new AutomationValidationError(refusal);
    if (grant.issuerMode === 'kept_start') return prepareAutomationKeptStartGrantInTx(tx, { ...input, grant });
    // A Home without a storage sealing keyring holds nothing; it publishes the same fact as `workflows.hostedEscrow`.
    if (grant.issuerMode === 'hosted_escrow') {
        if (grant.hostedDelivery && readDeploymentCredentialCustody() === 'broker') {
            throw new AutomationValidationError('automation_rearm_required');
        }
        if (!hasActiveServerSealingKey()) throw new AutomationValidationError('automation_hosted_escrow_not_supported');
    }
    const delivery = grant.issuerMode === 'hosted_escrow' ? grant.hostedDelivery : undefined;
    const recipe = delivery ? null : parseAutomationStoredWorkflowDefinitionRecipeV2(input.templateCiphertext);
    const preset = recipe?.kind === 'available' ? recipe.recipe.presetTarget : undefined;
    if (!input.enabled || input.scopeSessionId !== null || grant.automationId !== automationId
        || grant.templateVersion !== input.templateVersion
        || (!delivery && (!preset || grant.homeId !== preset.homeId))) {
        throw new AutomationValidationError('automation_rearm_required');
    }
    if (delivery && (input.cloudDataView?.dataViewId !== delivery.dataViewId
        || input.cloudDataView.revision !== delivery.dataViewRevision)) {
        throw new AutomationValidationError('automation_rearm_required');
    }
    if (grant.issuerMode === 'private_provision_broker') {
        // Home retains this signed arm only as a projection. The broker verifies its signature
        // and every due time before any provider effect. Whose key signed it is for Home to say.
        const { brokerArm, brokerRental } = grant;
        const rental = brokerRental && BrokerRentalStartV1Schema.parse(brokerRental.input);
        if (!preset || preset.controllerMachineId || (brokerArm && brokerArm.accountId !== accountId)
            || (brokerArm?.presetId ?? brokerRental?.presetId) !== preset.presetId
            || (brokerRental && !await isHostedMachinePresetTargetInTx(tx, { accountId, ...preset }))) {
            throw new AutomationValidationError('automation_rearm_required');
        }
        const account = await readGrantAccountBindingInTx(tx, accountId, grant);
        if (!account || account.mlDsa65Pk !== (brokerArm?.accountSigningPublicKey ?? rental?.renterSigningPublicKey)
            || (rental && account.xWingDraft11Pk !== rental.renterEncryptionPublicKey)) {
            throw new AutomationValidationError('automation_rearm_required');
        }
        const resourceRefusal = await selectedResourceRefusalInTx(tx, accountId, grant.resources);
        if (resourceRefusal !== null) throw new AutomationValidationError(resourceRefusal.code);
        await acceptHostedTermsOptInInTx(tx, { accountId, context: 'hosted_secret_delegation',
            acceptance: input.termsAcceptance, env: process.env });
        return { ...grant, accountId, tokenEpoch: account.tokenEpoch, recipientBindingDigest: account.recipientBindingDigest };
    }
    const teamController = grant.issuerMode !== 'hosted_escrow' && grant.armingDelegation?.delegate.kind === 'teamController';
    if (grant.issuerMode !== 'hosted_escrow' && !teamController
        && (!preset?.controllerMachineId || !await hasFullControllerInTx(tx, accountId, preset.controllerMachineId))) {
        throw new AutomationValidationError('automation_controller_online_required');
    }
    if (grant.issuerMode !== 'hosted_escrow') {
        const sealedLength = readCanonicalPaddedBase64DecodedLength(grant.sealedContent);
        if (sealedLength === null || sealedLength <= XWING_BOX_V1_OVERHEAD_BYTES
            || decodeBase64(grant.sealedContent)[0] !== ENCRYPTED_DATA_KEY_OTHER_TAG) {
            throw new AutomationValidationError('automation_rearm_required');
        }
    }
    const account = await readGrantAccountBindingInTx(tx, accountId, grant);
    if (account === null) throw new AutomationValidationError('automation_rearm_required');
    const resourceRefusal = await selectedResourceRefusalInTx(tx, accountId, grant.resources);
    if (resourceRefusal !== null) throw new AutomationValidationError(resourceRefusal.code);

    if (teamController) {
        const delegation = preset?.controllerMachineId
            ? await readTeamControllerArmingDelegationV1({ grant: { ...grant, accountId }, presetId: preset.presetId,
                machineId: preset.controllerMachineId, accountMlDsa65Pk: account.mlDsa65Pk }) : null;
        if (!delegation) throw new AutomationValidationError('automation_rearm_required');
        if (!await readVerifiedTeamControllerArmingInstallationInTx(tx, delegation)) {
            throw new AutomationValidationError('automation_controller_online_required');
        }
    }

    if (grant.issuerMode === 'hosted_escrow') {
        let deliveryIntent: 'alert' | 'digest' | undefined;
        if (delivery) {
            const binding = await readCurrentHostedDeliveryBindingInTx(tx, { accountId, pin: delivery, resources: grant.resources });
            if (!binding) throw new AutomationValidationError('automation_resource_consent_required');
            deliveryIntent = binding.intent;
            const pin = await readOwnedHostedCredentialPinInTx(tx, {
                requesterAccountId: accountId, resourceId: binding.credentialResourceId, purpose: 'telegram_automation_result',
            });
            // The revision in grant.resources was compared with the current one above.
            if (!pin.ok) {
                throw new AutomationValidationError('automation_resource_consent_required');
            }
            const signingKey = decodeCanonicalBase64UrlFixedLength(account.mlDsa65Pk, ACCOUNT_ML_DSA_65_PUBLIC_KEY_BYTES);
            const signature = grant.accountSignature && decodeCanonicalBase64UrlFixedLength(grant.accountSignature, ACCOUNT_ML_DSA_65_SIGNATURE_BYTES);
            if (!signingKey || !signature || !await verifyAccountMlDsa65(
                createHostedChannelsArmingSigningInputV1(accountId, { ...grant, hostedDelivery: delivery }), signature, signingKey,
            )) throw new AutomationValidationError('automation_rearm_required');
        } else {
            const delegation = grant.armingDelegation;
            if (!delegation || !await isCurrentHostedEscrowScope(grant, { accountId, mlDsa65Pk: account.mlDsa65Pk }) || !preset
                || delegation.presetId !== preset.presetId || preset.controllerMachineId
                || !await isHostedMachinePresetTargetInTx(tx, { accountId, ...preset })) {
                throw new AutomationValidationError('automation_rearm_required');
            }
            if (!await allowHostedArmedWorkflowResourcesInTx(tx, grant.resources)) {
                throw new AutomationValidationError('automation_resource_consent_required');
            }
        }
        await acceptHostedTermsOptInInTx(tx, { accountId, context: 'hosted_secret_delegation',
            acceptance: input.termsAcceptance, env: process.env });
        return await prepareHostedEscrowContent(tx, grant, accountId, { tokenEpoch: account.tokenEpoch,
            recipientBindingDigest: account.recipientBindingDigest }, input.retainedGrant, deliveryIntent);
    }
    return { ...grant, accountId, tokenEpoch: account.tokenEpoch };
}

const rearmRequired = { status: 'automation_rearm_required' } as const;

export function queuedArmedWorkflowRunsWhere(accountId: string, automationId: string): Prisma.AutomationRunWhereInput {
    return {
        accountId, automationId, state: 'queued', attempt: 0, workflowCustodyState: 'pending',
        startedAt: null, producedSessionId: null, workflowAcceptedSnapshotEnvelope: null,
        automation: { is: { armedWorkflowGrant: { not: prismaRuntime.DbNull } } },
    };
}

async function withdrawQueuedArmedWorkflowStartsForAutomationsInTx(
    tx: Tx, input: Readonly<{ accountId: string; automationIds: readonly string[]; now: Date; triggerIds?: readonly string[] }>,
): Promise<void> {
    const { accountId, now } = input;
    const uniqueAutomationIds = [...new Set(input.automationIds)].sort();
    if (uniqueAutomationIds.length === 0 || input.triggerIds?.length === 0) return;
    const source = input.triggerIds ? { triggerId: { in: [...input.triggerIds] } } : {};
    const runs: Array<{ id: string; automationId: string | null; revision: number }> = [];
    for (const chunk of portableQueryChunks({ values: uniqueAutomationIds, bindingsPerValue: 1, fixedBindings: 6 })) {
        const where: Prisma.AutomationRunWhereInput = chunk.length === 1
            ? queuedArmedWorkflowRunsWhere(accountId, chunk[0]!)
            : {
                accountId, automationId: { in: [...chunk] }, state: 'queued', attempt: 0, workflowCustodyState: 'pending',
                startedAt: null, producedSessionId: null, workflowAcceptedSnapshotEnvelope: null,
                automation: { is: { armedWorkflowGrant: { not: prismaRuntime.DbNull } } },
            };
        runs.push(...await tx.automationRun.findMany({
            where: { ...where, ...source },
            select: { id: true, automationId: true, revision: true },
            orderBy: [{ automationId: 'asc' }, { id: 'asc' }],
        }));
    }
    for (const run of runs) {
        if (run.automationId === null) continue;
        await failAutomationRunWithoutContentInTx({
            tx, accountId, runId: run.id, previousState: 'queued', now,
            where: { ...queuedArmedWorkflowRunsWhere(accountId, run.automationId), ...source, revision: run.revision },
            errorCode: rearmRequired.status, settleWorkflowCustody: true,
        });
    }
}

/** Retire pending work while the previous arm is still identifiable in its locked definition. */
export async function withdrawQueuedArmedWorkflowStartsInTx(
    tx: Tx, input: Readonly<{ accountId: string; automationId: string; now: Date; triggerIds?: readonly string[] }>,
): Promise<void> {
    await withdrawQueuedArmedWorkflowStartsForAutomationsInTx(tx, {
        accountId: input.accountId,
        automationIds: [input.automationId],
        now: input.now,
        triggerIds: input.triggerIds,
    });
}

/** A computer asks again for a Run it took but never began. Once the saved start no longer holds, the Run ends with that reason. */
export async function endUnbegunArmedWorkflowRunInTx(
    tx: Tx, input: Readonly<{ accountId: string; runId: string; machineId: string; now: Date }>,
): Promise<void> {
    const { accountId, runId, machineId, now } = input;
    const unbegun = {
        id: runId, accountId, state: 'claimed', claimedByMachineId: machineId, leaseExpiresAt: { lte: now },
        workflowCustodyState: 'pending', workflowCheckpointEnvelope: null, producedSessionId: null,
        automation: { is: { armedWorkflowGrant: { not: prismaRuntime.DbNull } } },
    } satisfies Prisma.AutomationRunWhereInput;
    const run = await tx.automationRun.findFirst({ where: unbegun, select: { revision: true } });
    if (!run) return;
    const start = await readArmedWorkflowStartForRunInTx(tx, { accountId, runId }, { machineId, now });
    if (start.status !== rearmRequired.status || 'privateStartRequired' in start) return;
    await failAutomationRunWithoutContentInTx({
        tx, accountId, runId, previousState: 'claimed', now, where: { ...unbegun, revision: run.revision },
        errorCode: rearmRequired.status, settleWorkflowCustody: true,
    });
}

/** Arms held by Happier: sealed for this Home or for the person's private Broker. One opt-in admits and withdraws both. */
const heldStartWithdrawal = {
    hosted_escrow: 'hosted_escrow',
    private_provision_broker: 'hosted_escrow',
    kept_start: 'account_change',
} satisfies Record<NonNullable<AutomationArmingGrantV1['issuerMode']>, 'hosted_escrow' | 'account_change'>;

function heldStartArmsWhere(
    accountId: string, scope: 'hosted_escrow' | 'account_change' = 'hosted_escrow',
): Prisma.AutomationWhereInput {
    return { accountId, OR: Object.entries(heldStartWithdrawal)
        .filter(([, withdrawal]) => scope === 'account_change' || withdrawal === scope)
        .map(([issuerMode]) => ({ armedWorkflowGrant: jsonPathEquals(['issuerMode'], issuerMode) })),
    };
}

/**
 * Who keeps each armed definition on this Account's page, read from ids only: no arm bytes leave
 * the database. At most three id reads; all but the first run only when the page has an arm.
 * Hosted means Happier holds it, for the Home's service or the person's private Broker, and Team a
 * controller delegate of another Account.
 * Any other arm is on the person's own computer.
 */
export async function loadAutomationArmingReadbacks(
    accountId: string, rows: readonly Readonly<{ id: string }>[],
): Promise<ReadonlyMap<string, AutomationArmingReadbackV1> | undefined> {
    if (rows.length === 0) return undefined;
    const armed = await db.automation.findMany({
        where: { accountId, id: { in: rows.map(row => row.id) }, armedWorkflowGrant: { not: prismaRuntime.DbNull },
            OR: [
                // Older device arms omit issuerMode. SQL NOT alone drops missing JSON paths.
                { armedWorkflowGrant: jsonPathEquals(['issuerMode'], prismaRuntime.AnyNull) },
                { NOT: { armedWorkflowGrant: jsonPathEquals(['issuerMode'], 'kept_start') } },
            ] },
        select: { id: true },
    });
    if (armed.length === 0) return undefined;
    const ids = { in: armed.map(row => row.id) };
    const [hosted, team] = await Promise.all([
        db.automation.findMany({ where: { ...heldStartArmsWhere(accountId), id: ids }, select: { id: true } }),
        db.automation.findMany({ where: { accountId, id: ids, AND: [
            { armedWorkflowGrant: jsonPathEquals(['armingDelegation', 'delegate', 'kind'], 'teamController') },
            { NOT: { armedWorkflowGrant: jsonPathEquals(['armingDelegation', 'delegate', 'accountId'], accountId) } },
        ] }, select: { id: true } }),
    ]);
    const hostedIds = new Set(hosted.map(row => row.id));
    const teamIds = new Set(team.map(row => row.id));
    return new Map(armed.map(({ id }): [string, AutomationArmingReadbackV1] => [id, hostedIds.has(id)
        ? { kind: 'hosted', scope: 'own' }
        : { kind: 'device', scope: teamIds.has(id) ? 'team' : 'own' }]));
}

/** The migration replay compares the same retained definition written at withdrawal. */
export function retireSavedBrokerCheckInput(templateCiphertext: string): string {
    const observation = parseAutomationObservationOnlyDefinitionV1(templateCiphertext);
    const pin = observation?.brokerDelivery;
    if (!observation || !pin?.input) return templateCiphertext;
    return createCanonicalJsonSigningInput({
        ...observation,
        brokerDelivery: { brokerId: pin.brokerId, permission: pin.permission },
    });
}

/**
 * The caller holds the exclusive Account fence used by arming and erasure.
 * `confirmedBrokerPermissions` are the digests the person kept when a new signing key takes over what the Broker holds.
 * Their saved checks go on. The others are switched off and keep their sealed input, so they work again once allowed.
 */
export async function withdrawHostedEscrowArmsInTx(
    tx: Tx, accountId: string, now: Date, scope: 'hosted_escrow' | 'account_change', confirmedBrokerPermissions?: ReadonlySet<string>,
): Promise<void> {
    const where = heldStartArmsWhere(accountId, scope);
    const arms = await tx.automation.findMany({ where, select: { id: true }, orderBy: { id: 'asc' } });
    if (arms.length > 0) {
        await withdrawQueuedArmedWorkflowStartsForAutomationsInTx(tx, {
            accountId,
            automationIds: arms.map(arm => arm.id),
            now,
        });
        await tx.automation.updateMany({ where, data: { armedWorkflowGrant: prismaRuntime.DbNull } });
    }
    if (scope !== 'account_change') return;

    const checks = await tx.automation.findMany({
        where: { accountId, deletedAt: null, cloudJobKind: 'data_view_run' },
        select: { id: true, templateCiphertext: true },
        orderBy: { id: 'asc' },
    });
    for (const check of checks) {
        if (confirmedBrokerPermissions) {
            const pin = parseAutomationObservationOnlyDefinitionV1(check.templateCiphertext)?.brokerDelivery;
            if (!pin?.input || confirmedBrokerPermissions.has(pin.permission.permissionDigest)) continue;
        } else {
            const templateCiphertext = retireSavedBrokerCheckInput(check.templateCiphertext);
            if (templateCiphertext === check.templateCiphertext) continue;
            await tx.automation.update({ where: { id: check.id }, data: { templateCiphertext } });
        }
        await disableAutomationInTx(tx, { accountId, automationId: check.id });
        await invalidateCloudAutomationRunsInTx(tx, { accountId, automationId: check.id, now });
    }
}

export type AutomationArmingRunPinV1 = Readonly<{
    homeId: string;
    accountId: string;
    presetId: string;
    automationId: string;
    runId: string;
    automationRunId: string;
    templateVersion?: number;
    controllerMachineId: string;
    controllerInstallationId: string;
}>;

type FrozenArmedWorkflowRunInputs = Readonly<ArmedWorkflowRunFrozenInputsV1>;

type ArmedWorkflowStartPlacement = Readonly<{
    homeId: string;
    presetId: string | null;
    controllerMachineId: string | null;
    controllerInstallationId: string | null;
}>;
type ArmedWorkflowRunReplay = Readonly<{
    machineId: string;
    now: Date;
    state?: 'running';
    requireClaim?: 'snapshot' | 'initialize';
}>;
function hasApprovedArmedOccurrence(run: Readonly<{
    causeTriggerKind: string | null;
    occurrenceKey: string | null;
    workflowInvocations: readonly { id: string }[];
}>): boolean {
    return run.causeTriggerKind === 'pluginEvent' && run.occurrenceKey !== null && run.workflowInvocations.length === 1;
}

function matchesFirstArmedWorkflowClaim(run: Readonly<{
    state: string;
    attempt: number;
    claimedByMachineId: string | null;
    leaseExpiresAt: Date | null;
    workflowCheckpointEnvelope: unknown;
}> & Parameters<typeof hasApprovedArmedOccurrence>[0], replay: ArmedWorkflowRunReplay): boolean {
    const recordedInitialization = replay.requireClaim === 'initialize'
        && run.state === 'running' && run.workflowCheckpointEnvelope !== null;
    return (run.state === (replay.state ?? 'claimed') || recordedInitialization)
        && (run.attempt === 1 || run.state === 'running' || run.workflowCheckpointEnvelope === null || hasApprovedArmedOccurrence(run))
        && run.claimedByMachineId === replay.machineId && run.leaseExpiresAt !== null && run.leaseExpiresAt > replay.now;
}
/** No start here now, but the Run keeps waiting: it is another computer's to start, or an account it needs isn't settled. */
const privateStartRequired = { ...rearmRequired, privateStartRequired: true } as const;
export type PrivateProvisionStart = PrivateProvisionBrokerOccurrenceV1 & Readonly<{ press?: PrivateProvisionBrokerPressV1 }>;
export type ScheduledBrokerRentalStart = Readonly<{
    arm: AutomationBrokerRentalArmV1;
    event?: BrokerRentalEventProofV1;
    /** Also the id of the Broker permission that starts it. */
    armingGrantId: string;
    scheduledFor: number;
    automationId: string;
    templateVersion: number;
    resources: AccountArmedWorkflowGrantV1['resources'];
    accountSigningPublicKey: string;
}>;
type PrivateArmedWorkflowStart = typeof privateStartRequired & Readonly<{
    privateProvision?: PrivateProvisionStart;
    scheduledBrokerRental?: ScheduledBrokerRentalStart;
}>;
type AvailableArmedWorkflowStart = Readonly<{
    status: 'available';
    grant: AccountArmedWorkflowGrantV1;
    frozenInputs: FrozenArmedWorkflowRunInputs;
    scheduled: boolean;
    /** The person's own computer that may start the Preset's computer for this Run. */
    teamController?: Readonly<{ presetId: string; installation: MachineInstallationBindingPayloadV1; requesterBinding: AccountPqCurrentBindingProof }>;
}>;

/** Currentness for both cold enrollment and an ordinary first claim, against the queued input. */
export async function readArmedWorkflowStartForRunInTx(
    tx: Tx,
    input: Readonly<{
        accountId: string; runId: string; placedTarget?: ArmedWorkflowStartPlacement;
    }>,
    replay?: ArmedWorkflowRunReplay,
): Promise<typeof rearmRequired | PrivateArmedWorkflowStart | AvailableArmedWorkflowStart | Readonly<{ status: 'no_run' | 'unarmed' }>> {
    const { accountId, runId, placedTarget } = input;
    const run = await tx.automationRun.findFirst({
        where: { id: runId, accountId },
        select: {
            ...approvedWorkflowTriggerAdmissionSelect,
            automationId: true, state: true, attempt: true, errorCode: true, claimedByMachineId: true, leaseExpiresAt: true,
            admittedPresetPlacement: true, managedCreationId: true,
            workflowCheckpointEnvelope: true,
            executionInputEnvelope: true,
            triggerEvidenceEnvelope: true,
            triggerId: true,
            causeKind: true,
            causeTriggerRevision: true,
            causeScheduledFor: true,
            automation: { select: {
                enabled: true, deletedAt: true, scopeSessionId: true, templateVersion: true,
                templateCiphertext: true, armedWorkflowGrant: true,
            } },
        },
    });
    if (!run) return { status: 'no_run' };
    if (run.state === 'failed' && run.attempt === 0 && run.errorCode === rearmRequired.status) return rearmRequired;
    const row = run.automation;
    if (!row || row.armedWorkflowGrant === null || isAutomationKeptStartGrant(row.armedWorkflowGrant)) return { status: 'unarmed' };
    // Sent to one computer, not to the Preset: the sealed start is for the Preset's computers, so this Run starts without it.
    if (!placedTarget && hasExplicitAutomationRunTarget(run.admittedPresetPlacement)) return { status: 'unarmed' };
    const approvedOccurrence = hasApprovedArmedOccurrence(run);
    // The computer stopped after taking the Run and before beginning it: the same computer may start it again.
    const expiredFirstClaim = (approvedOccurrence || run.workflowCheckpointEnvelope === null) && replay !== undefined
        && run.state === 'claimed' && run.claimedByMachineId === replay.machineId
        && run.leaseExpiresAt !== null && run.leaseExpiresAt <= replay.now;
    const firstStart = !replay?.requireClaim && (
        (run.state === 'queued' && (run.attempt === 0 || approvedOccurrence || run.workflowCheckpointEnvelope === null)) || expiredFirstClaim
    );
    const sameClaim = replay !== undefined && matchesFirstArmedWorkflowClaim(run, replay);
    if ((!firstStart && !sameClaim) || !row.enabled || row.deletedAt !== null || !run.executionInputEnvelope) {
        return rearmRequired;
    }

    const parsed = AccountArmedWorkflowGrantV1Schema.safeParse(row.armedWorkflowGrant);
    if (!parsed.success) return rearmRequired;
    const grant = parsed.data;
    if (grant.issuerMode === 'kept_start') return { status: 'unarmed' };
    if (grant.issuerMode === 'private_provision_broker') {
        const arm = grant.brokerArm;
        if (!arm) {
            const rental = grant.brokerRental;
            const event = 'permission' in rental ? undefined : readAdmittedBrokerRentalEvent(run.admittedPresetPlacement);
            const scheduledFor = event?.occurrence.verifiedAt ?? run.causeScheduledFor?.getTime();
            const placement = readAutomationRunPresetPlacement(run);
            if (!firstStart || placedTarget || !placement || placement.controllerMachineId
                || placement.homeId !== grant.homeId || placement.presetId !== rental.presetId
                || grant.accountId !== accountId || grant.automationId !== run.automationId || grant.templateVersion !== row.templateVersion
                || run.causeKind !== 'trigger' || run.triggerId !== rental.triggerId || scheduledFor === undefined) return rearmRequired;
            const expectedRunId = 'permission' in rental
                ? run.causeTriggerKind === 'schedule' && run.causeTriggerRevision === rental.triggerRevision
                    ? derivePrivateProvisionBrokerIdsV1({ homeId: grant.homeId, accountId,
                        armId: rental.permission.permissionId }, scheduledFor).runId : undefined
                : event && run.causeTriggerKind === 'pluginEvent' && event.occurrence.permission.permissionId === grant.armingGrantId
                    ? deriveBrokerRentalEventIdsV1(event.occurrence).runId : undefined;
            if (runId !== expectedRunId) return rearmRequired;
            const { renterSigningPublicKey: accountSigningPublicKey, renterEncryptionPublicKey } = BrokerRentalStartV1Schema.parse(rental.input);
            const account = await readCurrentAccountPqBindingInTx(tx, accountId);
            if (!account || account.binding.mlDsa65Pk !== accountSigningPublicKey
                || account.binding.xWingDraft11Pk !== renterEncryptionPublicKey) {
                return rearmRequired;
            }
            return { ...privateStartRequired, scheduledBrokerRental: { arm: rental, armingGrantId: grant.armingGrantId, scheduledFor, ...(event ? { event } : {}),
                automationId: grant.automationId, templateVersion: grant.templateVersion,
                resources: grant.resources, accountSigningPublicKey } };
        }
        const press = run.causeKind === 'manual' ? readAdmittedPrivateProvisionPress(run.admittedPresetPlacement) : undefined;
        const scheduledFor = press?.pressedAt ?? (run.causeKind === 'trigger' && run.causeTriggerKind === 'schedule'
            && arm.triggerId === run.triggerId ? run.causeScheduledFor?.getTime() : undefined);
        // Keep the admitted occurrence queued for the private worker.
        return firstStart && !placedTarget && scheduledFor !== undefined
            && derivePrivateProvisionBrokerIdsV1(arm, scheduledFor).runId === runId && arm.accountId === accountId && arm.automationId === run.automationId
            && arm.templateVersion === row.templateVersion
            // Signed with a key the person has replaced since, the computer could not become theirs.
            && (await readCurrentAccountPqBindingInTx(tx, accountId))?.binding.mlDsa65Pk === arm.accountSigningPublicKey
            ? { ...privateStartRequired, privateProvision: { arm, scheduledFor, ...(press ? { press } : {}) } } : rearmRequired;
    }
    const recipe = parseAutomationStoredWorkflowDefinitionRecipeV2(row.templateCiphertext);
    if (grant.accountId !== accountId || grant.automationId !== run.automationId || grant.templateVersion !== row.templateVersion
        || recipe.kind !== 'available' || recipe.recipe.templateVersion !== grant.templateVersion
        || createCanonicalJsonSigningInput(recipe.recipe.workflow) !== run.executionInputEnvelope) return rearmRequired;
    const preset = recipe.recipe.presetTarget;
    if (!preset || preset.homeId !== grant.homeId) return rearmRequired;

    // Decided before anyone waits: a private start whose arm no longer holds would otherwise stay queued without a reason.
    const binding = await readGrantAccountBindingInTx(tx, accountId, grant);
    if (!binding || binding.tokenEpoch !== grant.tokenEpoch) return rearmRequired;
    const resourceRefusal = await selectedResourceRefusalInTx(tx, accountId, grant.resources);
    if (resourceRefusal) return resourceRefusal.passing ? privateStartRequired : rearmRequired;

    const isControllerArm = grant.issuerMode !== 'hosted_escrow' && grant.armingDelegation?.delegate.kind === 'teamController';
    if (isControllerArm) {
        if (row.scopeSessionId !== null) return rearmRequired;
        // Acquisition already transferred this admitted Run to its guest.
        // Only an unbound first start still belongs to the private controller.
        if (!placedTarget && run.managedCreationId === null) return privateStartRequired;
    }

    const placement = readAutomationRunPresetPlacement({ admittedPresetPlacement: run.admittedPresetPlacement });
    if (placement) {
        if (placement.homeId !== preset.homeId || placement.presetId !== preset.presetId
            || placement.controllerMachineId !== preset.controllerMachineId
            || placement.templateVersion !== grant.templateVersion) return rearmRequired;
        if (placedTarget && (placedTarget.homeId !== placement.homeId || placedTarget.presetId !== placement.presetId
            || placedTarget.controllerMachineId !== (placement.controllerMachineId ?? null)
            || placedTarget.controllerInstallationId !== (placement.controllerInstallationId ?? null))) return rearmRequired;
    } else {
        return rearmRequired;
    }

    let teamController: AvailableArmedWorkflowStart['teamController'];
    if (isControllerArm) {
        if (!preset.controllerMachineId) return rearmRequired;
        const delegation = await readTeamControllerArmingDelegationV1({
            grant, presetId: preset.presetId, machineId: preset.controllerMachineId,
            accountMlDsa65Pk: binding.mlDsa65Pk,
        });
        if (!delegation) return rearmRequired;
        if (placement.controllerInstallationId !== delegation.delegate.installationId) return rearmRequired;
        const verified = await readVerifiedTeamControllerArmingInstallationInTx(tx, delegation);
        if (!verified) return rearmRequired;
        teamController = { presetId: preset.presetId, installation: readMachineInstallationBindingPayloadV1(verified),
            requesterBinding: binding.proof };
    } else if (grant.issuerMode === 'hosted_escrow') {
        if (!placedTarget) return privateStartRequired;
        if (!grant.armingDelegation || grant.hostedDelivery !== undefined
            || grant.armingDelegation.presetId !== preset.presetId
            || preset.controllerMachineId || placement.controllerInstallationId
            || !await isHostedMachinePresetTargetInTx(tx, { accountId, ...preset })
            || !await isCurrentHostedEscrowScope(grant, { accountId,
                mlDsa65Pk: binding.mlDsa65Pk })
            || !await allowHostedArmedWorkflowResourcesInTx(tx, grant.resources)) return rearmRequired;
    } else if (!preset.controllerMachineId || !placement.controllerInstallationId
        || !await hasFullControllerInTx(tx, accountId, preset.controllerMachineId, placement.controllerInstallationId)) {
        return rearmRequired;
    }

    const accountCurrentness = await fetchAutomationAccountCurrentnessWitnessTx(tx, accountId);
    const trigger = run.triggerId === null || run.causeTriggerRevision === null
        ? null
        : await tx.automationTrigger.findFirst({
            where: {
                id: run.triggerId, automationId: grant.automationId, deletedAt: null, revision: run.causeTriggerRevision,
            },
            select: { definitionEnvelope: true, enabled: true, kind: true, eventPluginId: true, eventLocalId: true },
        });
    if (accountCurrentness?.mode !== 'e2ee' || (run.triggerId !== null && trigger === null)) return rearmRequired;

    let triggerOccurrence: FrozenArmedWorkflowRunInputs['triggerOccurrence'];
    if (teamController && trigger) {
        if (!trigger.enabled || run.causeKind !== 'trigger' || trigger.kind !== run.causeTriggerKind) return rearmRequired;
        if (trigger.kind === 'pluginEvent' || trigger.kind === 'prComment' || trigger.kind === 'ciFailed') {
            const occurrence = AutomationTriggerInstallationOccurrenceV1Schema.safeParse({
                triggerId: run.triggerId, triggerRevision: run.causeTriggerRevision, occurrenceKey: run.occurrenceKey,
            });
            if (!occurrence.success || !run.triggerEvidenceEnvelope) return rearmRequired;
            triggerOccurrence = occurrence.data;
        } else if (trigger.kind !== 'schedule') {
            return rearmRequired;
        }
    }

    return {
        status: 'available',
        grant,
        scheduled: run.causeKind === 'trigger' && run.causeTriggerKind === 'schedule',
        ...(teamController ? { teamController } : {}),
        frozenInputs: {
            runId,
            automationRunId: runId,
            definitionEnvelope: run.executionInputEnvelope,
            triggerEvidenceEnvelope: run.triggerEvidenceEnvelope,
            triggerDefinitionEnvelope: trigger && automationTriggerHasPrivateDefinition(trigger) ? trigger.definitionEnvelope : null,
            ...(triggerOccurrence ? { triggerOccurrence } : {}),
            accountCurrentness,
        },
    };
}

type HostedWorkflowArmTarget = Readonly<{ accountId: string; runId: string; homeId: string; presetId: string }>;

/** Projects the current arm for the exact controllerless hosted occurrence. */
export async function readCurrentHostedArmedWorkflowGrantInTx(
    tx: Tx,
    job: HostedWorkflowArmTarget,
    replay?: ArmedWorkflowRunReplay,
): Promise<HostedColdArm | null> {
    return (await readCurrentHostedWorkflowStartInTx(tx, job, replay))?.grant ?? null;
}

async function readCurrentHostedWorkflowStartInTx(tx: Tx, job: HostedWorkflowArmTarget, replay?: ArmedWorkflowRunReplay) {
    const current = await readArmedWorkflowStartForRunInTx(tx, {
        accountId: job.accountId, runId: job.runId,
        placedTarget: { homeId: job.homeId, presetId: job.presetId,
            controllerMachineId: null, controllerInstallationId: null },
    }, replay);
    return current.status === 'available' && current.grant.issuerMode === 'hosted_escrow'
        && current.grant.armingDelegation ? { grant: current.grant, frozenInputs: current.frozenInputs, scheduled: current.scheduled } : null;
}

/** Use the same packet verification before assigning a hosted Run and before granting its first lease. */
export async function verifyHostedRestrictedWorkflowRunGrantInTx(tx: Tx, input: Readonly<{
    grant: MachineAutomationRunSecretGrantV1 & { originProof: unknown };
    target: HostedWorkflowArmTarget & Readonly<{ managedId: string; machineId: string; installationId: string }>;
    admittedInput?: unknown;
    now: Date;
    firstAttempt?: 'snapshot' | 'initialize';
}>): Promise<boolean> {
    const { grant, target, now, firstAttempt } = input;
    if (grant.homeId !== target.homeId || grant.accountId !== target.accountId || grant.runId !== target.runId
        || grant.automationRunId !== target.runId || grant.managedId !== target.managedId
        || grant.machineId !== target.machineId || grant.installationId !== target.installationId) return false;
    const scheduledRental = readManagedAdmissionState(input.admittedInput).scheduledBrokerRental;
    const privateReceipt = scheduledRental ? undefined
        : await readPrivateProvisionBrokerReceiptInTx(tx, { ...target, admittedInput: input.admittedInput });
    if (scheduledRental || (privateReceipt && privateReceipt.kind !== 'absent')) {
        const delivery = scheduledRental ?? (privateReceipt?.kind === 'verified' ? privateReceipt.receipt : undefined);
        if (!delivery || !sameManagedInput(delivery.hostedRunDelivery, grant)) return false;
        const guest = await tx.machine.findFirst({
            where: { id: target.machineId, accountId: target.accountId, installationId: target.installationId,
                ...persistentMachineWhere, accessClass: 'restricted', signInId: { not: null }, revokedAt: null, replacedByMachineId: null },
            select: { installationBinding: true },
        });
        return guest !== null && sameManagedInput(guest.installationBinding, delivery.installationBinding);
    }
    const arm = await readCurrentHostedArmedWorkflowGrantInTx(tx, target, {
        machineId: target.machineId, now, ...(firstAttempt ? { requireClaim: firstAttempt } : {}),
    });
    if (!arm || arm.armingGrantId !== grant.armingGrantId
        || arm.armingDelegation.capability !== 'restrictedEnrollmentAndFirstRun') return false;
    const guest = await tx.machine.findFirst({
        where: { id: target.machineId, accountId: target.accountId, installationId: target.installationId,
            ...persistentMachineWhere, accessClass: 'restricted', signInId: { not: null }, revokedAt: null, replacedByMachineId: null },
        select: { installationMlDsa65PublicKey: true, installationXWingPublicKey: true, installationBinding: true },
    });
    const accountSigning = await readCurrentAccountPqBindingInTx(tx, target.accountId);
    if (!guest?.installationMlDsa65PublicKey || !guest.installationXWingPublicKey || !accountSigning) return false;
    const installation = { homeId: target.homeId, accountId: target.accountId, machineId: target.machineId,
        installationId: target.installationId, installationMlDsa65Pk: encodeBase64(guest.installationMlDsa65PublicKey, 'base64url'),
        installationXWingPk: encodeBase64(guest.installationXWingPublicKey, 'base64url') };
    const scope = { automationId: arm.automationId, templateVersion: arm.templateVersion,
        armingGrantId: arm.armingGrantId, runId: target.runId, managedId: target.managedId };
    return await verifyRestrictedMachineProof({ binding: guest.installationBinding,
        expected: { v: 1, ...installation }, accountMlDsa65Pk: accountSigning.binding.mlDsa65Pk,
        run: { grant, scope }, delegated: {
            currentArm: arm, presetId: target.presetId,
            scope: { ...scope, ...installation, automationRunId: target.runId },
            delegate: { kind: 'home', keyId: arm.armingGrantId },
        },
    }) !== null;
}

/** Signs inside the enrollment transaction after the caller verifies the allocation digest and guest keys. */
export async function issueHostedRestrictedInstallationBindingInTx(tx: Tx, input: Readonly<{
    job: HostedPresetControllerJobCapability;
    placement: Omit<HostedPlacementPinV1, 'nativeResource'>;
    verifiedInstallation: Pick<HostedRestrictedRunGrantOriginScopeV1,
        'machineId' | 'installationId' | 'installationMlDsa65Pk' | 'installationXWingPk'>;
}>) {
    const { job, placement, verifiedInstallation } = input;
    if (!job.hostedEscrowArmingGrantId || placement.accountId !== job.requesterAccountId
        || placement.homeId !== job.homeId || placement.presetId !== job.presetId
        || placement.runId !== job.requestId || placement.automationRunId !== job.requestId) return null;

    const grant = await readCurrentHostedArmedWorkflowGrantInTx(tx, {
        accountId: job.requesterAccountId, homeId: job.homeId, runId: job.requestId, presetId: job.presetId,
    });
    if (!grant || grant.armingGrantId !== job.hostedEscrowArmingGrantId
        || grant.automationId !== placement.automationId || grant.templateVersion !== placement.templateVersion
        || grant.armingDelegation.capability !== 'restrictedEnrollmentAndFirstRun') return null;

    const scope = HostedRestrictedRunGrantOriginScopeV1Schema.safeParse({
        homeId: placement.homeId, accountId: placement.accountId, automationId: placement.automationId,
        templateVersion: placement.templateVersion, armingGrantId: grant.armingGrantId,
        runId: placement.runId, automationRunId: placement.automationRunId, managedId: placement.managedId,
        machineId: verifiedInstallation.machineId, installationId: verifiedInstallation.installationId,
        installationMlDsa65Pk: verifiedInstallation.installationMlDsa65Pk, installationXWingPk: verifiedInstallation.installationXWingPk,
    });
    if (!scope.success) return null;

    return await useHostedEscrowContent(grant, async (_plaintext, delegateSigningSeed) => {
        const binding = await signMachineInstallationBindingV2({
            delegation: grant.armingDelegation, delegateSigningSeed, randomBytes, scope: scope.data,
        });
        if (!binding) return null;
        const delegated = {
            currentArm: grant, scope: scope.data, presetId: job.presetId,
            delegate: { kind: 'home', keyId: grant.armingGrantId },
        } satisfies RestrictedArmingDelegationContextV1;
        return { binding, delegated };
    });
}

/** Seal only the retained Workflow material for the exact ready guest's first claim. */
export async function prepareHostedRestrictedWorkflowReadyGrant(
    placement: HostedReadyPlacementV1,
): Promise<HostedRestrictedRunDeliveryV2 | undefined> {
    if (placement.placementMode !== 'hosted_offline') return undefined;
    const { computeHostedPresetAcquireRequestEnvelopeDigest } =
        await import('@/app/machines/managed/hostedPresetController');
    return await inReadSnapshot(async tx => {
        const { homeId, accountId, runId, managedId, automationId, templateVersion, machineId, installationId } = placement;
        const managed = await tx.managedMachine.findUnique({
            where: { id: managedId },
            select: { presetId: true, admittedInput: true, enrolledMachine: { select: {
                id: true, installationId: true, accessClass: true, installationMlDsa65PublicKey: true, installationXWingPublicKey: true,
            } } },
        });
        const guest = managed?.enrolledMachine;
        if (!managed || guest?.accessClass !== 'restricted') return undefined;
        const admission = readManagedAdmissionState(managed.admittedInput);
        // The Broker that made this computer sealed its start in the receipt. Binding verifies that receipt.
        if (admission.privateProvisionBroker?.receipt || admission.scheduledBrokerRental) return undefined;

        const { presetId } = managed;
        if (!presetId || placement.automationRunId !== runId
            || guest.id !== machineId || guest.installationId !== installationId
            || !guest.installationMlDsa65PublicKey || !guest.installationXWingPublicKey) {
            throw new ManagedMachineError('automation_rearm_required');
        }

        const target = { accountId, homeId, presetId, runId };
        const start = await readCurrentHostedWorkflowStartInTx(tx, target);
        const digest = readManagedAcquisitionDigest(admission);
        if (!start || start.grant.automationId !== automationId || start.grant.templateVersion !== templateVersion
            || start.grant.armingDelegation.capability !== 'restrictedEnrollmentAndFirstRun'
            || digest !== computeHostedPresetAcquireRequestEnvelopeDigest({
                homeId, presetId, requesterAccountId: accountId, requestId: runId,
                hostedEscrowArmingGrantId: start.grant.armingGrantId,
            }) || start.frozenInputs.triggerEvidenceEnvelope !== null) {
            throw new ManagedMachineError('automation_rearm_required');
        }

        const { grant, frozenInputs: { accountCurrentness } } = start;
        const scope = { homeId, accountId, automationId, templateVersion: grant.templateVersion,
            armingGrantId: grant.armingGrantId, runId, automationRunId: runId, managedId, machineId, installationId };
        const originScope = HostedRestrictedRunGrantOriginScopeV1Schema.safeParse({
            ...scope,
            installationMlDsa65Pk: encodeBase64(guest.installationMlDsa65PublicKey, 'base64url'),
            installationXWingPk: encodeBase64(guest.installationXWingPublicKey, 'base64url'),
        });
        if (!originScope.success) throw new ManagedMachineError('automation_rearm_required');

        const packet = await useHostedWorkflowMaterialInTx(tx, target, grant, (material, delegateSigningSeed) =>
            useArmedWorkflowRunClaimV1({ material, runId, accountCurrentness, randomBytes,
                ...(start.scheduled ? { hostedScheduledReceiverMachineId: machineId } : {}),
                use: claim => sealRestrictedWorkflowRunDeliveryV1({
                claim, scope: originScope.data, delegation: grant.armingDelegation, delegateSigningSeed, randomBytes,
            }) }));
        if (!packet) throw new ManagedMachineError('automation_rearm_required');
        return packet;
    });
}

async function useCurrentHostedWorkflowMaterialInTx<T>(
    tx: Tx,
    job: HostedWorkflowArmTarget,
    admitGrant: (grant: HostedColdArm) => boolean,
    use: (material: ArmedWorkflowRunMaterialV1, grant: HostedColdArm) => T | Promise<T>,
): Promise<T | null> {
    const grant = await readCurrentHostedArmedWorkflowGrantInTx(tx, job);
    if (!grant || !admitGrant(grant)) return null;
    return await useHostedWorkflowMaterialInTx(tx, job, grant, material => use(material, grant));
}

async function useHostedWorkflowMaterialInTx<T>(
    tx: Tx,
    job: HostedWorkflowArmTarget,
    grant: HostedColdArm,
    use: (material: ArmedWorkflowRunMaterialV1, delegateSigningSeed: Uint8Array) => T | Promise<T>,
): Promise<T | null> {
    const recipient = await readAccountSealRecipientInTx(tx, job.accountId);
    if (recipient.kind !== 'other') return null;

    return await useHostedEscrowContent(grant, (plaintext, delegateSigningSeed) => {
        const material = readArmedWorkflowRunMaterialV1(plaintext, { homeId: job.homeId, accountId: job.accountId,
            automationId: grant.automationId, templateVersion: grant.templateVersion,
            armingGrantId: grant.armingGrantId, presetId: job.presetId }, recipient.recipient);
        return material ? use(material, delegateSigningSeed) : null;
    });
}

/** Opens only the preset copy carried by the arm pinned in this hosted job, and its provider key only for the row being made. */
export async function openHostedArmedWorkflowPresetCopyInTx(
    tx: Tx,
    job: HostedWorkflowArmTarget & Readonly<{ armingGrantId: string; forNewComputer?: true }>,
) {
    return await useCurrentHostedWorkflowMaterialInTx(tx, job, grant => grant.armingGrantId === job.armingGrantId, (material, grant) => {
        const copy = material.scopedPreset;
        if (!copy?.copyDataKey) return null;

        const provider = copy.content.hostedProviderSecretRef;
        if (provider && !grant.resources.some(resource => resource.kind === 'savedSecret'
            && resource.ownerAccountId === job.accountId && resource.resourceId === provider.resourceId
            && resource.resourceRevision === provider.resourceRevision)) return null;
        return { ...copy, copyDataKey: copy.copyDataKey,
            ...(job.forNewComputer && material.hostedWakeCredential ? { hostedWakeCredential: material.hostedWakeCredential } : {}) };
    });
}

function readHostedWakeCredentialPins(
    material: ArmedWorkflowRunMaterialV1,
    grant: Pick<HostedColdArm, 'accountId' | 'resources'>,
) {
    const wake = material.hostedWakeCredential;
    const ref = material.scopedPreset?.content.hostedProviderSecretRef;
    if (!wake || !ref) return null;
    const saved = grant.resources.find(resource => resource.kind === 'savedSecret'
        && resource.ownerAccountId === grant.accountId && resource.resourceId === ref.resourceId
        && resource.resourceRevision === ref.resourceRevision);
    const connected = grant.resources.find(resource => resource.kind === 'connectedService' && !resource.teamCredentialResource
        && resource.ownerAccountId === grant.accountId && resource.credentialRevision === wake.credentialRevision
        && sameQualifiedConnectedAccountRef(resource.ref, wake.ref));
    return saved && connected ? [saved, connected] : null;
}

export async function isCurrentHostedWakeCredentialInTx(tx: Tx, accountId: string,
    wake: NonNullable<ArmedWorkflowRunMaterialV1['hostedWakeCredential']>,
): Promise<boolean> {
    const basis = await readQualifiedConnectedServiceCredentialMutationBasisInTx(tx, { accountId, ref: wake.ref });
    if (!basis || basis.credentialRevision !== wake.credentialRevision
        || basis.configurationRevision !== (wake.configuration?.revision ?? null)) return false;
    if (!wake.sourceSecret) return basis.savedSecretResourceIds.length === 0;
    return basis.savedSecretResourceIds.length === 1 && basis.savedSecretResourceIds[0] === wake.sourceSecret.resourceId
        && await areSavedSecretRevisionsCurrentInTx(tx, [{ ...wake.sourceSecret, ownerAccountId: accountId }]);
}

/** Project a credential only for the exact consented linked read and arm-bound allocation. */
export async function openHostedArmedWorkflowWakeCredentialInTx(tx: Tx, input: Readonly<{
    accountId: string; runId: string; managedId: string; resourceId: string; ref: QualifiedConnectedAccountRef;
}>) {
    const managed = await tx.managedMachine.findFirst({ where: {
        id: input.managedId, custodianAccountId: input.accountId, admittedActionRequestId: input.runId,
        controllerMachineId: null, controllerInstallationId: null, archivedAt: null,
    }, select: { homeId: true, presetId: true, admittedInput: true } });
    if (!managed?.presetId) return null;
    const digest = readManagedAcquisitionDigest(readManagedAdmissionState(managed.admittedInput));
    if (!digest) return null;

    const { computeHostedPresetAcquireRequestEnvelopeDigest } = await import('@/app/machines/managed/hostedPresetController');
    const { accountId, runId } = input;
    const { homeId, presetId } = managed;
    return await useCurrentHostedWorkflowMaterialInTx(tx, { accountId, runId, homeId, presetId },
        grant => digest === computeHostedPresetAcquireRequestEnvelopeDigest({
            homeId, presetId, requesterAccountId: accountId, requestId: runId, hostedEscrowArmingGrantId: grant.armingGrantId,
        }), async (material, grant) => {
            const wake = material.hostedWakeCredential;
            const pin = material.scopedPreset?.content.hostedProviderSecretRef;
            if (!wake || !pin || !readHostedWakeCredentialPins(material, grant) || pin.resourceId !== input.resourceId
                || !sameQualifiedConnectedAccountRef(wake.ref, input.ref)) return null;
            if (!await isCurrentHostedWakeCredentialInTx(tx, accountId, wake)) return null;
            return { token: wake.token, ...(wake.configuration ? { configuration: wake.configuration.values } : {}) };
        });
}

export async function readCurrentArmedWorkflowGrantForRunInTx(
    tx: Tx,
    pin: AutomationArmingRunPinV1,
    replay?: ArmedWorkflowRunReplay,
): Promise<typeof rearmRequired | AvailableArmedWorkflowStart> {
    if (pin.templateVersion === undefined || pin.automationRunId !== pin.runId) return rearmRequired;
    const current = await readArmedWorkflowStartForRunInTx(tx, {
        accountId: pin.accountId, runId: pin.runId, placedTarget: pin,
    }, replay);
    return current.status === 'available' && current.grant.automationId === pin.automationId
        && current.grant.templateVersion === pin.templateVersion ? current : rearmRequired;
}

export type HostedRestrictedWorkflowClaimTarget = Readonly<{
    homeId: string; accountId: string; runId: string; managedId: string; machineId: string; installationId: string;
}>;

/** Load the frozen box from the exact published assignment and re-admit its proof under the Run fence. */
export async function readHostedRestrictedWorkflowClaimGrantInTx(tx: Tx, input: Readonly<{
    target: HostedRestrictedWorkflowClaimTarget;
    now: Date;
    firstAttempt?: 'snapshot' | 'initialize';
}>): Promise<HostedRestrictedRunDeliveryV2 | typeof rearmRequired | null> {
    const { target, now, firstAttempt } = input;
    const run = await tx.automationRun.findFirst({
        where: {
            id: target.runId, accountId: target.accountId, managedCreationId: target.managedId, originKind: 'automation',
            managedCreation: { is: {
                homeId: target.homeId, custodianAccountId: target.accountId, admittedActionRequestId: target.runId,
                creationState: 'active', allocation: 'bound', archivedAt: null, enrolledMachineId: target.machineId,
                controllerMachineId: null, controllerInstallationId: null,
            } },
        },
        select: { ...approvedWorkflowTriggerAdmissionSelect, state: true, attempt: true, errorCode: true, workflowCustodyState: true,
            claimedByMachineId: true, leaseExpiresAt: true, workflowCheckpointEnvelope: true,
            managedCreation: { select: { presetId: true, admittedInput: true } },
            assignments: { where: { machineId: target.machineId, admittedMachineInstallationId: target.installationId },
                select: { restrictedRunGrant: true } },
        },
    });
    const assignment = run?.assignments[0];
    const presetId = run?.managedCreation?.presetId;
    if (!assignment || !run || !presetId) return null;
    if (run.errorCode === rearmRequired.status && run.attempt === 0) return rearmRequired;
    // The arm decides whether a Run starts. A started Run goes on where it was bound, with the box Home verified then.
    const started = !firstAttempt && run.workflowCheckpointEnvelope !== null;
    if (run.workflowCustodyState !== 'pending' || (!started && run.state !== 'queued' && run.state !== 'claimed'
        && !(firstAttempt === 'initialize' && run.state === 'running'))) return null;

    if (firstAttempt
        && !matchesFirstArmedWorkflowClaim(run, { machineId: target.machineId, now, requireClaim: firstAttempt })) return rearmRequired;
    const parsed = HostedRestrictedRunDeliveryV2Schema.safeParse(assignment.restrictedRunGrant);
    if (!parsed.success || !started && !await verifyHostedRestrictedWorkflowRunGrantInTx(tx, {
        target: { ...target, presetId }, grant: parsed.data, admittedInput: run.managedCreation?.admittedInput, now, firstAttempt,
    })) return rearmRequired;
    return parsed.data;
}

/** Validates the exact placed first Run under its existing claim fences. */
export async function verifyRestrictedWorkflowClaimGrantInTx(
    tx: Tx,
    input: Readonly<{
        grant: MachineAutomationRunSecretGrantV1 & { originProof: unknown };
        now: Date;
        firstAttempt?: "snapshot" | "initialize";
    }>,
): Promise<boolean> {
    const { grant, now } = input;
    if (grant.runId !== grant.automationRunId) return false;
    const hosted = HostedRestrictedRunDeliveryV2Schema.safeParse(grant);
    if (hosted.success) {
        const retained = await readHostedRestrictedWorkflowClaimGrantInTx(tx, {
            target: hosted.data, now, firstAttempt: input.firstAttempt,
        });
        if (retained !== null) {
            return !('status' in retained)
                && createCanonicalJsonSigningInput(retained) === createCanonicalJsonSigningInput(hosted.data);
        }
    }
    const run = await tx.automationRun.findFirst({
        where: {
            id: grant.runId, accountId: grant.accountId, automationId: grant.automationId,
            managedCreationId: grant.managedId, originKind: 'automation', workflowCustodyState: 'pending',
            ...(input.firstAttempt ? {
                claimedByMachineId: grant.machineId, leaseExpiresAt: { gt: now },
                AND: [{ OR: [{ attempt: 1 }, { state: 'running' }, { workflowCheckpointEnvelope: null }, approvedWorkflowTriggerAdmissionWhere] }],
                OR: [
                    { state: 'claimed' },
                    ...(input.firstAttempt === "initialize"
                        ? [{ state: 'running' as const, workflowCheckpointEnvelope: { not: null } }]
                        : []),
                ],
            } : {}),
            assignments: { some: { machineId: grant.machineId, admittedMachineInstallationId: grant.installationId } },
            managedCreation: { is: {
                homeId: grant.homeId, custodianAccountId: grant.accountId, admittedActionRequestId: grant.runId,
                creationState: 'active', allocation: 'bound', archivedAt: null, enrolledMachineId: grant.machineId,
            } },
        },
        select: { id: true, state: true, workflowCheckpointEnvelope: true, managedCreation: { select: { id: true, presetId: true, controllerMachineId: true, controllerInstallationId: true } } },
    });
    const allocation = run?.managedCreation;
    if (!run || !allocation?.presetId || !allocation.controllerMachineId || !allocation.controllerInstallationId) return false;
    // Only a start asks for the current arm. A started Run goes on at the one computer it is bound to.
    if (!input.firstAttempt && run.workflowCheckpointEnvelope !== null) return true;
    const arm = await readCurrentArmedWorkflowGrantForRunInTx(tx, {
        homeId: grant.homeId, accountId: grant.accountId, automationId: grant.automationId,
        templateVersion: grant.templateVersion, runId: grant.runId, automationRunId: grant.automationRunId,
        presetId: allocation.presetId, controllerMachineId: allocation.controllerMachineId,
        controllerInstallationId: allocation.controllerInstallationId,
    }, { machineId: grant.machineId, now,
        ...(input.firstAttempt === "initialize" && run?.state === 'running' ? { state: "running" } : {}) });
    if (arm.status !== 'available' || arm.grant.armingGrantId !== grant.armingGrantId) return false;
    const guest = await tx.machine.findFirst({
        where: { id: grant.machineId, accountId: grant.accountId, installationId: grant.installationId,
            ...persistentMachineWhere, accessClass: 'restricted', signInId: { not: null }, revokedAt: null, replacedByMachineId: null },
        select: { installationMlDsa65PublicKey: true, installationXWingPublicKey: true, installationBinding: true },
    });
    const accountSigning = await readCurrentAccountPqBindingInTx(tx, grant.accountId);
    if (!guest?.installationMlDsa65PublicKey || !guest.installationXWingPublicKey || !accountSigning) return false;
    const installation = { homeId: grant.homeId, accountId: grant.accountId, machineId: grant.machineId,
        installationId: grant.installationId, installationMlDsa65Pk: encodeBase64(guest.installationMlDsa65PublicKey, 'base64url'),
        installationXWingPk: encodeBase64(guest.installationXWingPublicKey, 'base64url') };
    const scope = { automationId: arm.grant.automationId, templateVersion: arm.grant.templateVersion,
        armingGrantId: arm.grant.armingGrantId, runId: run.id, managedId: allocation.id };
    if (hosted.success) {
        const delegation = arm.grant.armingDelegation;
        if (!delegation || delegation.delegate.kind !== 'teamController'
            || delegation.delegate.accountId !== grant.accountId
            || delegation.delegate.machineId !== allocation.controllerMachineId
            || delegation.delegate.installationId !== allocation.controllerInstallationId
            || delegation.presetId !== allocation.presetId) return false;
        const { mlDsa65Pk: _delegateKey, ...delegate } = delegation.delegate;
        return await verifyRestrictedMachineProof({ binding: guest.installationBinding,
            expected: { v: 1, ...installation }, accountMlDsa65Pk: accountSigning.binding.mlDsa65Pk,
            run: { grant, scope }, delegated: {
                currentArm: arm.grant, presetId: allocation.presetId, delegate,
                scope: { ...scope, ...installation, automationRunId: run.id },
            },
        }) !== null;
    }
    return await verifyRestrictedMachineProof({ binding: guest.installationBinding,
        expected: { v: 1, ...installation }, accountMlDsa65Pk: accountSigning.binding.mlDsa65Pk,
        run: { grant, scope },
    }) !== null;
}
