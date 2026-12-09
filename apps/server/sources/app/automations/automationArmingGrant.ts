import type { AutomationAccountCurrentnessWitnessV1 } from '@happier-dev/protocol/automations/automationAccountCurrentnessV1';
import { computeAccountPqBindingDigestV1 } from '@happier-dev/protocol/auth/accountRecoveryRotation';
import {
    AccountArmedWorkflowGrantV1Schema,
    type AccountArmedWorkflowGrantV1,
    type AutomationArmingGrantV1,
} from '@happier-dev/protocol/automations/automationApiV3';
import { decodeBase64, readCanonicalPaddedBase64DecodedLength } from '@happier-dev/protocol/crypto/base64';
import { ENCRYPTED_DATA_KEY_OTHER_TAG, XWING_BOX_V1_OVERHEAD_BYTES } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { parseAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';

import { readQualifiedConnectedAccountSourceIdentitiesInTx } from '@/app/api/routes/connect/qualifiedConnectedAccounts/credentialRepository';
import { readCurrentAccountPqBindingInTx } from '@/app/encryption/accountContentKeyAdmission';
import { persistentMachineWhere } from '@/app/machines/machineSelection';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

import { fetchAutomationAccountCurrentnessWitnessTx } from './automationAccountCurrentness';
import { readAutomationRunPresetPlacement } from './automationRunPresetPlacement';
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

async function selectedResourcesAreCurrentInTx(tx: Tx, accountId: string, selected: AutomationArmingGrantV1['resources']): Promise<boolean> {
    // Additional owners require their own exact arming consent.
    if (selected.some(resource => resource.ownerAccountId !== accountId)) return false;
    const saved = selected.filter(resource => resource.kind === 'savedSecret');
    const revisions = new Map<string, number>();
    const savedIds = [...new Set(saved.map(resource => resource.resourceId))];
    for (const chunk of portableQueryChunks({ values: savedIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.savedSecretResource.findMany({
            where: { ownerAccountId: accountId, id: { in: [...chunk] } },
            select: { id: true, revision: true },
        });
        for (const row of rows) revisions.set(row.id, row.revision);
    }
    if (saved.some(resource => revisions.get(resource.resourceId) !== resource.resourceRevision)) return false;

    const connected = selected.filter(resource => resource.kind === 'connectedService');
    const identities = await readQualifiedConnectedAccountSourceIdentitiesInTx(tx, connected.map(resource => ({
        accountId, ref: resource.ref,
    })));
    return identities.every((identity, index) => identity?.status === 'connected'
        && identity.credentialRevision === connected[index]?.credentialRevision);
}

async function hasFullControllerInTx(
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
    if (tokenEpoch === null || !await selectedResourcesAreCurrentInTx(tx, accountId, grant.resources)) {
        throw new AutomationValidationError('automation_rearm_required');
    }
    return { ...grant, accountId, tokenEpoch };
}

const rearmRequired = { status: 'automation_rearm_required' } as const;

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

export async function readCurrentArmedWorkflowGrantForRunInTx(
    tx: Tx,
    pin: AutomationArmingRunPinV1,
): Promise<typeof rearmRequired | Readonly<{
    status: 'available';
    grant: AccountArmedWorkflowGrantV1;
    frozenInputs: FrozenArmedWorkflowRunInputs;
}>> {
    if (pin.templateVersion === undefined || pin.automationRunId !== pin.runId) return rearmRequired;
    const run = await tx.automationRun.findFirst({
        where: { id: pin.runId, accountId: pin.accountId, automationId: pin.automationId, state: 'queued', attempt: 0 },
        select: {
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
    const row = run?.automation;
    if (!run || !row?.enabled || row.deletedAt !== null || row.templateVersion !== pin.templateVersion) return rearmRequired;
    const placement = readAutomationRunPresetPlacement({ admittedPresetPlacement: run.admittedPresetPlacement, automation: row });
    if (placement?.homeId !== pin.homeId || placement.presetId !== pin.presetId
        || placement.controllerMachineId !== pin.controllerMachineId
        || placement.controllerInstallationId !== pin.controllerInstallationId
        || placement.templateVersion !== pin.templateVersion
        || !await hasFullControllerInTx(tx, pin.accountId, pin.controllerMachineId, pin.controllerInstallationId)) return rearmRequired;
    const parsed = AccountArmedWorkflowGrantV1Schema.safeParse(row.armedWorkflowGrant);
    if (!parsed.success) return rearmRequired;
    const grant = parsed.data;
    if (grant.homeId !== pin.homeId || grant.accountId !== pin.accountId
        || grant.automationId !== pin.automationId || grant.templateVersion !== pin.templateVersion
        || await readGrantCredentialEpochInTx(tx, pin.accountId, grant) !== grant.tokenEpoch
        || !await selectedResourcesAreCurrentInTx(tx, pin.accountId, grant.resources)) return rearmRequired;
    if (!run.executionInputEnvelope) return rearmRequired;
    const [accountCurrentness, trigger] = await Promise.all([
        fetchAutomationAccountCurrentnessWitnessTx(tx, pin.accountId),
        run.triggerId === null || run.causeTriggerRevision === null
            ? Promise.resolve(null)
            : tx.automationTrigger.findFirst({
                where: {
                    id: run.triggerId, automationId: pin.automationId, deletedAt: null, revision: run.causeTriggerRevision,
                },
                select: { definitionEnvelope: true },
            }),
    ]);
    if (accountCurrentness?.mode !== 'e2ee' || (run.triggerId !== null && trigger === null)) return rearmRequired;
    return {
        status: 'available',
        grant,
        frozenInputs: {
            runId: pin.runId,
            automationRunId: pin.automationRunId,
            definitionEnvelope: run.executionInputEnvelope,
            triggerEvidenceEnvelope: run.triggerEvidenceEnvelope,
            triggerDefinitionEnvelope: trigger?.definitionEnvelope ?? null,
            accountCurrentness,
        },
    };
}
