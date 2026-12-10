import { CHANNEL_STATE_COLLECTION_ID, CONVERSATION_CORE_PLUGIN_ID_V1 } from '@happier-dev/protocol/actions/channelManagementActionIdsV1';
import { WorkflowConditionSchema, isWorkflowSeriesCondition } from '@happier-dev/protocol/workflows';
import { ConversationNotificationDestinationV1Schema, type ConversationNotificationDestinationV1 } from '@happier-dev/channels-protocol/v1';
import { HostedTelegramDeliveryMaterialV1Schema } from '@happier-dev/plugins-channel-telegram/hosted';
import type { AutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { computeAccountPqBindingDigestV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { deriveKey } from '@happier-dev/protocol/crypto/keyDerivation';
import { deriveAccountMlDsa65PublicKey } from '@happier-dev/protocol/crypto/accountMlDsa65';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import { pqcWriterActivationEnabled } from '@happier-dev/protocol/crypto/pqcWriterActivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { openMachineSecretGrantBoxV1, readTeamControllerArmingDelegationV1, verifyRestrictedArmingDelegationV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { readArmedWorkflowRunMaterialV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import type { HostedTermsAcceptance } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import {
    AccountArmedWorkflowGrantV1Schema,
    automationArmingGrantXWingContextV1,
    type AccountArmedWorkflowGrantV1,
    type AutomationArmingGrantV1,
    type MachineAutomationRunSecretGrantV1,
} from '@happier-dev/protocol/automations/automationApiV3';
import { decodeBase64, encodeBase64, readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, XWING_BOX_V1_OVERHEAD_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { parseAutomationStoredWorkflowDefinitionRecipeV2, type AutomationObservationOnlyDefinitionV1 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import type { TeamControllerArmingScopeV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';

import { areSavedSecretRevisionsCurrentInTx } from '@/app/account/savedSecrets/savedSecretCurrentness';
import { allowSavedSecretAutomationUsesInTx, readOwnedHostedCredentialPinInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { readQualifiedConnectedAccountSourceIdentitiesInTx } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { readHostedDataViewDeliveryBindingInTx } from '@/app/dataViews/hostedDataViewPublication';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { acceptHostedTermsOptInInTx } from '@/app/legal/termsAcceptance';
import { TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT, resolveTeamCredentialEntitlementForResourceInTx } from '@/app/teams/credentials/resourceAccess';
import { resolveTeamCredentialResourceSourceInTx } from '@/app/teams/credentials/resourceSourceResolver';
import { readTeamCredentialSourceBinding } from '@/app/teams/credentials/sourceBindingRead';
import { decryptBytes, encryptBytes, hasActiveServerSealingKey } from '@/modules/encrypt';
import { verifyRestrictedMachineProof } from '@/app/machines/installationProof';
import { persistentMachineWhere } from '@/app/machines/machineSelection';
import { resolveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import type { Tx } from '@/storage/inTx';
import { prismaRuntime } from '@/storage/prisma';
import type { Prisma } from '@prisma/client';

import { fetchAutomationAccountCurrentnessWitnessTx } from './automationAccountCurrentness';
import { hasExplicitAutomationRunTarget, readAutomationRunPresetPlacement } from './automationRunPresetPlacement';
import { failAutomationRunWithoutContentInTx } from './automationRunSucceeded';
import { AutomationValidationError } from './automationValidation';

async function readGrantAccountBindingInTx(
    tx: Tx,
    accountId: string,
    grant: Pick<AccountArmedWorkflowGrantV1, 'homeId' | 'recipientBindingDigest'>,
): Promise<{ tokenEpoch: number; mlDsa65Pk: string } | null> {
    const [homeId, signing, account] = await Promise.all([
        readCurrentServerIdentityId(process.env, tx),
        readCurrentAccountPqBindingInTx(tx, accountId),
        tx.account.findUnique({ where: { id: accountId }, select: { tokenEpoch: true, status: true } }),
    ]);
    if (!account || account.status !== 'active' || !signing || homeId !== grant.homeId || signing.binding.homeId !== grant.homeId
        || computeAccountPqBindingDigestV1(signing.proof) !== grant.recipientBindingDigest) return null;
    return { tokenEpoch: account.tokenEpoch, mlDsa65Pk: signing.binding.mlDsa65Pk };
}

type HostedEscrowArm = Extract<AccountArmedWorkflowGrantV1, { issuerMode: 'hosted_escrow' }>;
type HostedEscrowRequest = Extract<AutomationArmingGrantV1, { issuerMode: 'hosted_escrow' }>;
type HostedDeliveryDelegation = Extract<HostedEscrowArm['armingDelegation'], { capability: 'scheduledChannelsDelivery' }>;
type HostedDataViewPin = Readonly<{ dataViewId: string; revision: number }>;

function matchesHostedDeliveryDestination(
    destination: ConversationNotificationDestinationV1,
    pin: Readonly<{ connectionId: string; destinationDigest: string }>,
): boolean {
    return destination.newThread === undefined && destination.connectionId === pin.connectionId
        && computeSha256HexDigest(createCanonicalJsonSigningInput(destination)) === pin.destinationDigest;
}

export async function readCurrentPlainHostedDataViewAlertInTx(tx: Tx, input: Readonly<{
    accountId: string;
    target: HostedDataViewPin;
    alert: NonNullable<AutomationObservationOnlyDefinitionV1['hostedDataViewAlert']>;
}>) {
    const destination = ConversationNotificationDestinationV1Schema.safeParse(input.alert.destination);
    if (!destination.success) return null;
    const binding = await readHostedDataViewDeliveryBindingInTx(tx, {
        accountId: input.accountId, dataViewId: input.target.dataViewId, dataViewRevision: input.target.revision,
    });
    if (!binding || !matchesHostedDeliveryDestination(destination.data, binding)
        || !await readCurrentHostedChannelsConnectionPinInTx(tx, input.accountId, binding)) return null;
    return { condition: input.alert.condition, destination: destination.data };
}

export async function assertPlainHostedDataViewAlertInTx(tx: Tx, input: Readonly<{
    accountId: string;
    accountMode: 'plain' | 'e2ee';
    target: HostedDataViewPin | undefined;
    observation: AutomationObservationOnlyDefinitionV1 | undefined;
}>) {
    const alert = input.observation?.hostedDataViewAlert;
    if (!alert) return;
    if (input.accountMode !== 'plain' || !input.target
        || !await readCurrentPlainHostedDataViewAlertInTx(tx, { accountId: input.accountId, target: input.target, alert })) {
        throw new AutomationValidationError('automation_resource_consent_required');
    }
}

async function isCurrentHostedEscrowScope(
    grant: HostedEscrowRequest | HostedEscrowArm,
    input: Readonly<{ accountId: string; mlDsa65Pk: string; nowMs: number }>,
): Promise<boolean> {
    const { armingDelegation: delegation } = grant;
    return delegation.delegate.kind === 'home' && delegation.delegate.keyId === grant.armingGrantId
        && delegation.expiresAtMs > input.nowMs
        && delegation.homeId === grant.homeId && delegation.accountId === input.accountId
        && delegation.automationId === grant.automationId && delegation.templateVersion === grant.templateVersion
        && delegation.armingGrantId === grant.armingGrantId
        && (delegation.capability !== 'scheduledChannelsDelivery'
            || delegation.sealedContentDigest === computeSha256HexDigest(grant.sealedContent))
        && createCanonicalJsonSigningInput(delegation.resources) === createCanonicalJsonSigningInput(grant.resources)
        && await verifyRestrictedArmingDelegationV1({ delegation, accountMlDsa65Pk: input.mlDsa65Pk });
}

async function readCurrentHostedDeliveryBindingInTx(tx: Tx, delegation: HostedDeliveryDelegation) {
    const binding = await readHostedDataViewDeliveryBindingInTx(tx, delegation);
    if (!binding || binding.connectionId !== delegation.connectionId
        || binding.connectionRevision !== delegation.connectionRevision
        || binding.destinationDigest !== delegation.destinationDigest) return null;
    const [credential] = delegation.resources;
    if (delegation.resources.length !== 1 || credential?.kind !== 'savedSecret'
        || credential.ownerAccountId !== delegation.accountId || credential.resourceId !== binding.credentialResourceId
        || credential.resourceRevision !== binding.credentialRevision) return null;
    return await readCurrentHostedChannelsConnectionPinInTx(tx, delegation.accountId, binding) ? binding : null;
}

export async function readCurrentHostedChannelsConnectionPinInTx(tx: Tx, accountId: string, binding: Readonly<{
    connectionId: string;
    connectionRevision: number;
}>) {
    return await tx.pluginCollectionRow.findFirst({ where: {
        accountId, pluginId: CONVERSATION_CORE_PLUGIN_ID_V1,
        collectionId: CHANNEL_STATE_COLLECTION_ID, rowId: binding.connectionId,
        revision: binding.connectionRevision, deletedAt: null,
    }, select: { contractDigest: true, schemaVersion: true } });
}

function hostedEscrowStoragePath(arm: Pick<HostedEscrowArm,
    'homeId' | 'accountId' | 'automationId' | 'templateVersion' | 'armingGrantId' | 'sealedContent'>): string[] {
    return ['storage', 'automation_hosted_escrow', arm.homeId, arm.accountId, arm.automationId,
        String(arm.templateVersion), arm.armingGrantId, computeSha256HexDigest(arm.sealedContent)];
}

async function openHostedEscrowContent(arm: HostedEscrowArm): Promise<Uint8Array | null> {
    let keys: Uint8Array;
    try {
        keys = decryptBytes(hostedEscrowStoragePath(arm), decodeBase64(arm.hostedEscrowSealedKeys));
    } catch {
        return null;
    }
    try {
        if (keys.length !== 64) return null;
        return await openMachineSecretGrantBoxV1({
            sealedContent: arm.sealedContent, recipientXWingSeed: keys.subarray(32),
            context: automationArmingGrantXWingContextV1(arm),
        });
    } finally {
        keys.fill(0);
    }
}

async function readHostedDeliveryMaterial(arm: HostedEscrowArm, delegation: HostedDeliveryDelegation) {
    const plaintext = await openHostedEscrowContent(arm);
    if (!plaintext) return null;
    try {
        const material = HostedTelegramDeliveryMaterialV1Schema.safeParse(JSON.parse(new TextDecoder().decode(plaintext)));
        if (!material.success || material.data.connection.connectionId !== delegation.connectionId
            || !matchesHostedDeliveryDestination(material.data.destination, delegation)) return null;
        const condition = WorkflowConditionSchema.safeParse(material.data.condition);
        if (!condition.success || !isWorkflowSeriesCondition(condition.data)) return null;
        return { ...material.data, condition: condition.data };
    } catch {
        return null;
    } finally {
        plaintext.fill(0);
    }
}

/**
 * The escrow seed is exclusive to this arm. Bind the key to both the signed
 * arm and the selected custody row, keeping the Channels row identity stable.
 */
async function deriveHostedChannelsRowKey(arm: HostedEscrowArm, armIdentity: string, custodyId: string) {
    const keys = decryptBytes(hostedEscrowStoragePath(arm), decodeBase64(arm.hostedEscrowSealedKeys));
    try {
        if (keys.length !== 64) return null;
        return deriveKey(keys.subarray(32), 'Happier Hosted Channels Delivery Row', [armIdentity, custodyId]);
    } finally {
        keys.fill(0);
    }
}

/** Re-read the consented revision and sealed subject for the active Cloud delivery attempt. */
export async function readCurrentHostedChannelsArmInTx(tx: Tx, input: Readonly<{
    accountId: string;
    automationId: string;
    dataViewId: string;
    dataViewRevision: number;
    now: Date;
    selectCustodyRow?: (routingIdentityKey: string, connectionId: string) => Promise<string | null>;
}>) {
    if (!pqcWriterActivationEnabled) return null;
    const { accountId, automationId, dataViewId, dataViewRevision, now } = input;
    const automation = await tx.automation.findFirst({
        where: { id: automationId, accountId, enabled: true, deletedAt: null,
            cloudJobKind: 'data_view_run', cloudDataViewId: dataViewId, cloudDataViewRevision: dataViewRevision },
        select: { templateVersion: true, armedWorkflowGrant: true },
    });
    const parsed = AccountArmedWorkflowGrantV1Schema.safeParse(automation?.armedWorkflowGrant);
    if (!automation || !parsed.success || parsed.data.issuerMode !== 'hosted_escrow') return null;
    const arm = parsed.data;
    const delegation = arm.armingDelegation;
    if (arm.accountId !== accountId || arm.automationId !== automationId || arm.templateVersion !== automation.templateVersion
        || delegation.capability !== 'scheduledChannelsDelivery' || delegation.dataViewId !== dataViewId
        || delegation.dataViewRevision !== dataViewRevision) return null;
    const account = await readGrantAccountBindingInTx(tx, accountId, arm);
    if (!account || account.tokenEpoch !== arm.tokenEpoch
        || !await isCurrentHostedEscrowScope(arm, { accountId, mlDsa65Pk: account.mlDsa65Pk, nowMs: now.getTime() })) return null;
    const binding = await readCurrentHostedDeliveryBindingInTx(tx, delegation);
    if (!binding) return null;
    const material = await readHostedDeliveryMaterial(arm, delegation);
    if (!material) return null;
    const armIdentity = computeSha256HexDigest(createCanonicalJsonSigningInput(delegation));
    let scopedCustody: { rowId: string; resourceDataKey: Uint8Array; routingIdentityKey: string } | undefined;
    if (input.selectCustodyRow && material.custody) {
        const { routingIdentityKey } = material.custody;
        const rowId = await input.selectCustodyRow(routingIdentityKey, binding.connectionId);
        if (!rowId) return null;
        const resourceDataKey = await deriveHostedChannelsRowKey(arm, armIdentity, rowId);
        if (!resourceDataKey) return null;
        scopedCustody = { rowId, resourceDataKey, routingIdentityKey };
    }
    return { ...material, resourceId: binding.credentialResourceId, connectionRevision: binding.connectionRevision,
        expectedRevision: binding.credentialRevision, armExpiresAt: new Date(delegation.expiresAtMs),
        armIdentity, scopedCustody };
}

async function prepareHostedEscrowKeys(
    grant: Extract<AutomationArmingGrantV1, { issuerMode: 'hosted_escrow' }>,
    accountId: string,
    tokenEpoch: number,
    retainedGrant: unknown,
): Promise<HostedEscrowArm> {
    const { hostedEscrowKeys, ...grantFields } = grant;
    const delegateSeed = decodeBase64(hostedEscrowKeys.delegateSigningSeed, 'base64url');
    const recipientSeed = decodeBase64(hostedEscrowKeys.recipientSeed, 'base64url');
    const keys = new Uint8Array(delegateSeed.length + recipientSeed.length);
    try {
        const { mlDsa65Pk } = grant.armingDelegation.delegate;
        if (encodeBase64(await deriveAccountMlDsa65PublicKey(delegateSeed), 'base64url') !== mlDsa65Pk) {
            throw new AutomationValidationError('automation_rearm_required');
        }
        const recipient = await createXWingDraft11Recipient(recipientSeed);
        recipient.secretKey.fill(0);
        const armFields = { ...grantFields, accountId, tokenEpoch,
            hostedEscrowRecipientDigest: computeSha256HexDigest(recipient.publicKey) };

        const retained = AccountArmedWorkflowGrantV1Schema.safeParse(retainedGrant);
        if (retained.success && retained.data.issuerMode === 'hosted_escrow') {
            const { hostedEscrowSealedKeys, ...retainedFields } = retained.data;
            if (createCanonicalJsonSigningInput(retainedFields) === createCanonicalJsonSigningInput(armFields)) {
                return { ...armFields, hostedEscrowSealedKeys };
            }
        }

        keys.set(delegateSeed);
        keys.set(recipientSeed, delegateSeed.length);
        return { ...armFields, hostedEscrowSealedKeys: encodeBase64(encryptBytes(hostedEscrowStoragePath(armFields), keys)) };
    } finally {
        keys.fill(0);
        delegateSeed.fill(0);
        recipientSeed.fill(0);
    }
}

async function selectedResourceRefusalInTx(tx: Tx, accountId: string, selected: AutomationArmingGrantV1['resources']): Promise<
    'automation_resource_consent_required' | 'automation_rearm_required' | null
> {
    const saved = selected.filter(resource => resource.kind === 'savedSecret');
    const savedByOwner = new Map<string, typeof saved>();
    for (const resource of saved) {
        const selection = savedByOwner.get(resource.ownerAccountId) ?? [];
        selection.push(resource);
        savedByOwner.set(resource.ownerAccountId, selection);
    }
    const shared = saved.filter(resource => resource.ownerAccountId !== accountId);
    if (!await allowSavedSecretAutomationUsesInTx(tx, { accountId, resources: shared })) return 'automation_resource_consent_required';
    for (const [ownerAccountId, resources] of savedByOwner) {
        if (!await areSavedSecretRevisionsCurrentInTx(tx, ownerAccountId, resources)) return 'automation_rearm_required';
    }

    const connected = selected.filter(resource => resource.kind === 'connectedService');
    const owned = connected.filter(resource => resource.teamCredentialResource === undefined);
    if (owned.some(resource => resource.ownerAccountId !== accountId)) return 'automation_resource_consent_required';
    const identities = await readQualifiedConnectedAccountSourceIdentitiesInTx(tx, owned.map(resource => ({
        accountId, ref: resource.ref,
    })));
    if (!identities.every((identity, index) => identity?.status === 'connected'
        && identity.credentialRevision === owned[index]?.credentialRevision)) return 'automation_rearm_required';

    for (const resource of connected) {
        const pin = resource.teamCredentialResource;
        if (!pin) continue;
        const credential = await tx.teamCredentialResource.findUnique({
            where: { id: pin.resourceId, teamId: pin.teamId, custodianAccountId: resource.ownerAccountId },
            select: { ...TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT, sourceBindingJson: true },
        });
        if (!credential) return 'automation_resource_consent_required';
        if (credential.revision !== pin.resourceRevision) return 'automation_rearm_required';
        const entitlement = await resolveTeamCredentialEntitlementForResourceInTx(tx, {
            resource: credential, accountId, purpose: 'armed_automation',
        });
        if (!entitlement.ok || !entitlement.mayBroker) return 'automation_resource_consent_required';

        const binding = readTeamCredentialSourceBinding(credential.sourceBindingJson);
        if (!binding.success || binding.data.kind !== 'connected_account'
            || !sameQualifiedConnectedAccountRef(binding.data.target.account, resource.ref)) return 'automation_rearm_required';
        const source = binding.data;
        const current = await resolveTeamCredentialResourceSourceInTx(tx, {
            custodianAccountId: credential.custodianAccountId, source,
        });
        if (current.status !== 'current' || current.requestPolicyCurrentness.kind !== 'connected_account'
            || current.requestPolicyCurrentness.identity.status !== 'connected'
            || current.requestPolicyCurrentness.identity.credentialRevision !== resource.credentialRevision) return 'automation_rearm_required';
    }
    return null;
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

export async function readTeamControllerArmingInstallationInTx(tx: Tx, scope: TeamControllerArmingScopeV1) {
    if (await selectedResourceRefusalInTx(tx, scope.accountId, scope.resources) !== null) return null;
    return await readVerifiedTeamControllerArmingInstallationInTx(tx, scope);
}

/** The caller already checked the exact selected resources with the Account arm owner. */
async function readVerifiedTeamControllerArmingInstallationInTx(
    tx: Tx, scope: Pick<TeamControllerArmingScopeV1, 'accountId' | 'homeId' | 'delegate' | 'expiresAtMs'>,
) {
    const { accountId, homeId, delegate } = scope;
    if (scope.expiresAtMs <= Date.now() || accountId === delegate.accountId
        || !await hasFullControllerInTx(tx, delegate.accountId, delegate.machineId, delegate.installationId)) return null;
    const admission = await resolveMachineAdmissionInTx(tx, { actorAccountId: accountId, machineId: delegate.machineId, purpose: 'workflow' });
    if (admission.kind !== 'admitted' || admission.availability !== 'available'
        || admission.custodianAccountId !== delegate.accountId || admission.installationId !== delegate.installationId) return null;
    const recipient = (await readCurrentAccountResourceRecipientsInTx(tx, [delegate.accountId], delegate)).get(delegate.accountId);
    return recipient?.installation?.homeId === homeId ? recipient.installation : null;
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
}>): Promise<AccountArmedWorkflowGrantV1> {
    const { accountId, automationId, grant } = input;
    const delivery = grant.issuerMode === 'hosted_escrow' && grant.armingDelegation.capability === 'scheduledChannelsDelivery'
        ? grant.armingDelegation : undefined;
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
    const teamController = grant.issuerMode !== 'hosted_escrow' && grant.armingDelegation?.delegate.kind === 'teamController';
    if (grant.issuerMode !== 'hosted_escrow' && !teamController
        && (!preset?.controllerMachineId || !await hasFullControllerInTx(tx, accountId, preset.controllerMachineId))) {
        throw new AutomationValidationError('automation_controller_online_required');
    }
    const sealedLength = readCanonicalPaddedBase64DecodedLength(grant.sealedContent);
    if (sealedLength === null || sealedLength <= XWING_BOX_V1_OVERHEAD_BYTES
        || decodeBase64(grant.sealedContent)[0] !== ENCRYPTED_DATA_KEY_OTHER_TAG) {
        throw new AutomationValidationError('automation_rearm_required');
    }
    const account = await readGrantAccountBindingInTx(tx, accountId, grant);
    if (account === null) throw new AutomationValidationError('automation_rearm_required');
    const resourceRefusal = await selectedResourceRefusalInTx(tx, accountId, grant.resources);
    if (resourceRefusal !== null) throw new AutomationValidationError(resourceRefusal);

    if (teamController) {
        const delegation = pqcWriterActivationEnabled && preset?.controllerMachineId
            ? await readTeamControllerArmingDelegationV1({ grant: { ...grant, accountId }, presetId: preset.presetId,
                machineId: preset.controllerMachineId, accountMlDsa65Pk: account.mlDsa65Pk, nowMs: Date.now() }) : null;
        if (!delegation) throw new AutomationValidationError('automation_rearm_required');
        if (!await readVerifiedTeamControllerArmingInstallationInTx(tx, delegation)) {
            throw new AutomationValidationError('automation_controller_online_required');
        }
    }

    if (grant.issuerMode === 'hosted_escrow') {
        if (!delivery || !pqcWriterActivationEnabled || !hasActiveServerSealingKey()
            || !await isCurrentHostedEscrowScope(grant, { accountId, mlDsa65Pk: account.mlDsa65Pk, nowMs: Date.now() })) {
            throw new AutomationValidationError('automation_rearm_required');
        }
        const binding = await readCurrentHostedDeliveryBindingInTx(tx, delivery);
        if (!binding) throw new AutomationValidationError('automation_resource_consent_required');
        const pin = await readOwnedHostedCredentialPinInTx(tx, {
            requesterAccountId: accountId, resourceId: binding.credentialResourceId, purpose: 'telegram_automation_result',
        });
        if (!pin.ok || pin.value.revision !== binding.credentialRevision) {
            throw new AutomationValidationError('automation_resource_consent_required');
        }
        await acceptHostedTermsOptInInTx(tx, { accountId, context: 'hosted_secret_delegation',
            acceptance: input.termsAcceptance, env: process.env });
        const arm = await prepareHostedEscrowKeys(grant, accountId, account.tokenEpoch, input.retainedGrant);
        if (!await readHostedDeliveryMaterial(arm, delivery)) {
            throw new AutomationValidationError('automation_rearm_required');
        }
        return arm;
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

/** Retire pending work while the previous arm is still identifiable in its locked definition. */
export async function withdrawQueuedArmedWorkflowStartsInTx(
    tx: Tx, input: Readonly<{ accountId: string; automationId: string; now: Date }>,
): Promise<void> {
    const { accountId, automationId, now } = input;
    const where = queuedArmedWorkflowRunsWhere(accountId, automationId);
    const runs = await tx.automationRun.findMany({ where, select: { id: true, revision: true }, orderBy: { id: 'asc' } });
    for (const run of runs) {
        await failAutomationRunWithoutContentInTx({
            tx, accountId, runId: run.id, previousState: 'queued', now,
            where: { ...where, revision: run.revision }, errorCode: rearmRequired.status, settleWorkflowCustody: true,
        });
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

type FrozenArmedWorkflowRunInputs = Readonly<{
    runId: string;
    automationRunId: string;
    definitionEnvelope: string;
    triggerEvidenceEnvelope: string | null;
    triggerDefinitionEnvelope: string | null;
    accountCurrentness: AutomationAccountCurrentnessWitnessV1;
}>;

type ArmedWorkflowStartPlacement = Readonly<{
    homeId: string;
    presetId: string | null;
    controllerMachineId: string | null;
    controllerInstallationId: string | null;
}>;
type ArmedWorkflowRunReplay = Readonly<{ machineId: string; now: Date; state?: 'running' }>;
type AvailableArmedWorkflowStart = Readonly<{
    status: 'available';
    grant: AccountArmedWorkflowGrantV1;
    frozenInputs: FrozenArmedWorkflowRunInputs;
}>;

/** Currentness for both cold enrollment and an ordinary first claim, against the queued input. */
export async function readArmedWorkflowStartForRunInTx(
    tx: Tx,
    input: Readonly<{ accountId: string; runId: string; placedTarget?: ArmedWorkflowStartPlacement }>,
    replay?: ArmedWorkflowRunReplay,
): Promise<typeof rearmRequired | AvailableArmedWorkflowStart | Readonly<{ status: 'no_run' | 'unarmed' }>> {
    const { accountId, runId, placedTarget } = input;
    const run = await tx.automationRun.findFirst({
        where: { id: runId, accountId },
        select: {
            automationId: true, state: true, attempt: true, errorCode: true, claimedByMachineId: true, leaseExpiresAt: true,
            admittedPresetPlacement: true,
            executionInputEnvelope: true,
            triggerEvidenceEnvelope: true,
            triggerId: true,
            causeTriggerRevision: true,
            automation: { select: {
                enabled: true, deletedAt: true, templateVersion: true, templateCiphertext: true, armedWorkflowGrant: true,
            } },
        },
    });
    if (!run) return { status: 'no_run' };
    if (run.state === 'failed' && run.attempt === 0 && run.errorCode === rearmRequired.status) return rearmRequired;
    const row = run.automation;
    if (!row || row.armedWorkflowGrant === null) return { status: 'unarmed' };
    const firstStart = run.state === 'queued' && run.attempt === 0;
    const sameClaim = replay !== undefined
        && run.state === (replay.state ?? 'claimed') && run.attempt === 1
        && run.claimedByMachineId === replay.machineId && run.leaseExpiresAt !== null && run.leaseExpiresAt > replay.now;
    if ((!firstStart && !sameClaim) || !row.enabled || row.deletedAt !== null || !run.executionInputEnvelope) {
        return rearmRequired;
    }

    const parsed = AccountArmedWorkflowGrantV1Schema.safeParse(row.armedWorkflowGrant);
    if (!parsed.success || parsed.data.issuerMode === 'hosted_escrow') return rearmRequired;
    const grant = parsed.data;
    const recipe = parseAutomationStoredWorkflowDefinitionRecipeV2(row.templateCiphertext);
    if (grant.accountId !== accountId || grant.automationId !== run.automationId || grant.templateVersion !== row.templateVersion
        || recipe.kind !== 'available' || recipe.recipe.templateVersion !== grant.templateVersion
        || createCanonicalJsonSigningInput(recipe.recipe.workflow) !== run.executionInputEnvelope) return rearmRequired;
    const preset = recipe.recipe.presetTarget;
    if (!preset?.controllerMachineId || preset.homeId !== grant.homeId) return rearmRequired;

    const placement = readAutomationRunPresetPlacement({ admittedPresetPlacement: run.admittedPresetPlacement });
    if (placement) {
        if (placement.homeId !== preset.homeId || placement.presetId !== preset.presetId
            || placement.controllerMachineId !== preset.controllerMachineId || !placement.controllerInstallationId
            || placement.templateVersion !== grant.templateVersion) return rearmRequired;
        if (placedTarget && (placedTarget.homeId !== placement.homeId || placedTarget.presetId !== placement.presetId
            || placedTarget.controllerMachineId !== placement.controllerMachineId
            || placedTarget.controllerInstallationId !== placement.controllerInstallationId)) return rearmRequired;
    } else if (placedTarget || !hasExplicitAutomationRunTarget(run.admittedPresetPlacement)) {
        return rearmRequired;
    }
    if (!await hasFullControllerInTx(tx, accountId, preset.controllerMachineId, placement?.controllerInstallationId)
        || (await readGrantAccountBindingInTx(tx, accountId, grant))?.tokenEpoch !== grant.tokenEpoch
        || await selectedResourceRefusalInTx(tx, accountId, grant.resources) !== null) return rearmRequired;

    const [accountCurrentness, trigger] = await Promise.all([
        fetchAutomationAccountCurrentnessWitnessTx(tx, accountId),
        run.triggerId === null || run.causeTriggerRevision === null
            ? Promise.resolve(null)
            : tx.automationTrigger.findFirst({
                where: {
                    id: run.triggerId, automationId: grant.automationId, deletedAt: null, revision: run.causeTriggerRevision,
                },
                select: { definitionEnvelope: true },
            }),
    ]);
    if (accountCurrentness?.mode !== 'e2ee' || (run.triggerId !== null && trigger === null)) return rearmRequired;
    return {
        status: 'available',
        grant,
        frozenInputs: {
            runId,
            automationRunId: runId,
            definitionEnvelope: run.executionInputEnvelope,
            triggerEvidenceEnvelope: run.triggerEvidenceEnvelope,
            triggerDefinitionEnvelope: trigger?.definitionEnvelope ?? null,
            accountCurrentness,
        },
    };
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
    const run = await tx.automationRun.findFirst({
        where: {
            id: grant.runId, accountId: grant.accountId, automationId: grant.automationId,
            managedCreationId: grant.managedId, originKind: 'automation', workflowCustodyState: 'pending',
            ...(input.firstAttempt ? {
                attempt: 1, claimedByMachineId: grant.machineId, leaseExpiresAt: { gt: now },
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
        select: { id: true, state: true, managedCreation: { select: { id: true, presetId: true, controllerMachineId: true, controllerInstallationId: true } } },
    });
    const allocation = run?.managedCreation;
    if (!run || !allocation?.presetId || !allocation.controllerMachineId || !allocation.controllerInstallationId) return false;
    const arm = await readCurrentArmedWorkflowGrantForRunInTx(tx, {
        homeId: grant.homeId, accountId: grant.accountId, automationId: grant.automationId,
        templateVersion: grant.templateVersion, runId: grant.runId, automationRunId: grant.automationRunId,
        presetId: allocation.presetId, controllerMachineId: allocation.controllerMachineId,
        controllerInstallationId: allocation.controllerInstallationId,
    }, { machineId: grant.machineId, now,
        ...(input.firstAttempt === "initialize" && run?.state === 'running' ? { state: "running" } : {}) });
    if (arm.status !== 'available' || arm.grant.armingGrantId !== grant.armingGrantId) return false;
    const [guest, accountSigning] = await Promise.all([
        tx.machine.findFirst({
            where: { id: grant.machineId, accountId: grant.accountId, installationId: grant.installationId,
                ...persistentMachineWhere, accessClass: 'restricted', signInId: { not: null }, revokedAt: null, replacedByMachineId: null },
            select: { installationPublicKey: true, installationXWingPublicKey: true, installationBinding: true },
        }),
        readCurrentAccountPqBindingInTx(tx, grant.accountId),
    ]);
    if (!guest?.installationPublicKey || !guest.installationXWingPublicKey || !accountSigning) return false;
    const installation = { homeId: grant.homeId, accountId: grant.accountId, machineId: grant.machineId,
        installationId: grant.installationId, installationEd25519Pk: encodeBase64(guest.installationPublicKey, 'base64url'),
        installationXWingPk: encodeBase64(guest.installationXWingPublicKey, 'base64url') };
    return await verifyRestrictedMachineProof({ binding: guest.installationBinding,
        expected: { v: 1, ...installation }, accountMlDsa65Pk: accountSigning.binding.mlDsa65Pk,
        run: { grant, scope: { automationId: arm.grant.automationId, templateVersion: arm.grant.templateVersion,
            armingGrantId: arm.grant.armingGrantId, runId: run.id, managedId: allocation.id } },
    }) !== null;
}
