import type { AutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { computeAccountPqBindingDigestV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import { sameQualifiedConnectedAccountRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountPersistence';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import {
    AccountArmedWorkflowGrantV1Schema,
    type AccountArmedWorkflowGrantV1,
    type AutomationArmingGrantV1,
    type MachineAutomationRunSecretGrantV1,
} from '@happier-dev/protocol/automations/automationApiV3';
import { decodeBase64, encodeBase64, readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, XWING_BOX_V1_OVERHEAD_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import type { TeamControllerArmingScopeV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import { parseAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';

import { areSavedSecretRevisionsCurrentInTx } from '@/app/account/savedSecrets/savedSecretCurrentness';
import { allowSavedSecretAutomationUsesInTx } from '@/app/account/savedSecrets/savedSecretResourceService';
import { readQualifiedConnectedAccountSourceIdentitiesInTx } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { readCurrentAccountResourceRecipientsInTx } from '@/app/encryption/accountContentKeyAdmission';
import { readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { TEAM_CREDENTIAL_ENTITLEMENT_RESOURCE_SELECT, resolveTeamCredentialEntitlementForResourceInTx } from '@/app/teams/credentials/resourceAccess';
import { resolveTeamCredentialResourceSourceInTx } from '@/app/teams/credentials/resourceSourceResolver';
import { readTeamCredentialSourceBinding } from '@/app/teams/credentials/sourceBindingRead';
import { verifyRestrictedMachineProof } from '@/app/machines/installationProof';
import { resolveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { persistentMachineWhere } from '@/app/machines/machineSelection';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import type { Tx } from '@/storage/inTx';
import { prismaRuntime } from '@/storage/prisma';
import type { Prisma } from '@prisma/client';

import { fetchAutomationAccountCurrentnessWitnessTx } from './automationAccountCurrentness';
import { hasExplicitAutomationRunTarget, readAutomationRunPresetPlacement } from './automationRunPresetPlacement';
import { failAutomationRunWithoutContentInTx } from './automationRunSucceeded';
import { AutomationValidationError } from './automationValidation';

async function readGrantCredentialEpochInTx(
    tx: Tx,
    accountId: string,
    grant: AutomationArmingGrantV1,
): Promise<number | null> {
    const [homeId, signing, account] = await Promise.all([
        readCurrentServerIdentityId(process.env, tx),
        readCurrentAccountPqBindingInTx(tx, accountId),
        tx.account.findUnique({ where: { id: accountId }, select: { tokenEpoch: true } }),
    ]);
    if (!account || !signing || homeId !== grant.homeId || signing.binding.homeId !== grant.homeId
        || computeAccountPqBindingDigestV1(signing.proof) !== grant.recipientBindingDigest) return null;
    return account.tokenEpoch;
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
    const { accountId, homeId, delegate } = scope;
    if (scope.expiresAtMs <= Date.now() || accountId === delegate.accountId
        || !await hasFullControllerInTx(tx, delegate.accountId, delegate.machineId, delegate.installationId)) return null;
    const admission = await resolveMachineAdmissionInTx(tx, { actorAccountId: accountId, machineId: delegate.machineId, purpose: 'workflow' });
    if (admission.kind !== 'admitted' || admission.availability !== 'available'
        || admission.custodianAccountId !== delegate.accountId || admission.installationId !== delegate.installationId) return null;
    if (await selectedResourceRefusalInTx(tx, accountId, scope.resources) !== null) return null;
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
    grant: AutomationArmingGrantV1;
}>): Promise<AccountArmedWorkflowGrantV1> {
    const { accountId, automationId, grant } = input;
    const recipe = parseAutomationStoredWorkflowDefinitionRecipeV2(input.templateCiphertext);
    const preset = recipe.kind === 'available' ? recipe.recipe.presetTarget : undefined;
    if (!input.enabled || input.scopeSessionId !== null || !preset
        || grant.homeId !== preset.homeId || grant.automationId !== automationId
        || grant.templateVersion !== input.templateVersion) {
        throw new AutomationValidationError('automation_rearm_required');
    }
    if (!preset.controllerMachineId || !await hasFullControllerInTx(tx, accountId, preset.controllerMachineId)) {
        throw new AutomationValidationError('automation_controller_online_required');
    }
    const sealedLength = readCanonicalPaddedBase64DecodedLength(grant.sealedContent);
    if (sealedLength === null || sealedLength <= XWING_BOX_V1_OVERHEAD_BYTES
        || decodeBase64(grant.sealedContent)[0] !== ENCRYPTED_DATA_KEY_OTHER_TAG) {
        throw new AutomationValidationError('automation_rearm_required');
    }
    const tokenEpoch = await readGrantCredentialEpochInTx(tx, accountId, grant);
    if (tokenEpoch === null) throw new AutomationValidationError('automation_rearm_required');
    const resourceRefusal = await selectedResourceRefusalInTx(tx, accountId, grant.resources);
    if (resourceRefusal !== null) throw new AutomationValidationError(resourceRefusal);
    return { ...grant, accountId, tokenEpoch };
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
    if (!parsed.success) return rearmRequired;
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
        || await readGrantCredentialEpochInTx(tx, accountId, grant) !== grant.tokenEpoch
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
