import {
    AutomationKeptStartClaimV1Schema,
    AutomationKeptStartGrantV1Schema,
    AutomationKeptStartStoredClaimV1Schema,
    type AutomationKeptStartGrantRequestV1,
    type AutomationKeptStartGrantV1,
    type AutomationKeptStartStoredClaimV1,
} from '@happier-dev/protocol/automations/automationApiV3';
import { parseAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

import { readMachineIdsMadeForOneRunInTx, resolveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { decryptString, encryptString } from '@/modules/encrypt';
import type { Tx } from '@/storage/inTx';

import { choosesComputerAtAdmission } from './automationPresetPoolSelection';
import { AutomationValidationError } from './automationValidation';

type KeptStartPlacement = Readonly<{ machineId: string; installationId: string | null }>;
type KeptStartStorageIdentity = Readonly<{
    machineId: string; installationId: string;
    homeId: string; automationId: string; accountId: string; armingGrantId: string;
}>;

export function isAutomationKeptStartGrant(value: unknown): boolean {
    return readRecord(value).issuerMode === 'kept_start';
}

export function readAutomationKeptStartGrant(value: unknown): AutomationKeptStartGrantV1 | null {
    if (!isAutomationKeptStartGrant(value)) return null;
    return AutomationKeptStartGrantV1Schema.safeParse(value).data ?? null;
}

export function readAutomationKeptConversationRecipient(value: unknown) {
    const grant = readAutomationKeptStartGrant(value);
    if (grant?.keptMaterial.mode !== 'e2ee' || !grant.conversationRecipient) return null;
    const { homeId, accountId, automationId, machineId, installationId, armingGrantId, conversationRecipient } = grant;
    return { homeId, accountId, automationId, machineId, installationId, armingGrantId, conversationRecipient };
}

export async function readAutomationKeptConversationRecipientInTx(
    tx: Tx, input: Readonly<{ accountId: string; automationId: string }>,
) {
    const row = await tx.automation.findFirst({
        where: { id: input.automationId, accountId: input.accountId, enabled: true, deletedAt: null, scopeSessionId: null },
        select: { armedWorkflowGrant: true },
    });
    const recipient = readAutomationKeptConversationRecipient(row?.armedWorkflowGrant);
    return recipient?.accountId === input.accountId && recipient.automationId === input.automationId ? recipient : null;
}

export function matchesAutomationKeptStartPlacement(grant: KeptStartPlacement, placement: KeptStartPlacement): boolean {
    return grant.machineId === placement.machineId && grant.installationId === placement.installationId;
}

/** Runs entering their first installed claim use the arm currently held by their Automation. */
export async function freezeAutomationKeptStartInTx(tx: Tx, input: Readonly<{
    accountId: string; automationId: string; runId: string;
    assignment: Readonly<Record<string, unknown>>;
}>): Promise<AutomationKeptStartStoredClaimV1 | null> {
    const [row, account] = await Promise.all([
        tx.automation.findFirst({ where: { id: input.automationId, accountId: input.accountId, enabled: true, deletedAt: null },
            select: { armedWorkflowGrant: true } }),
        tx.account.findUnique({ where: { id: input.accountId }, select: { tokenEpoch: true, status: true } }),
    ]);
    const grant = readAutomationKeptStartGrant(row?.armedWorkflowGrant);
    if (!grant || grant.accountId !== input.accountId || grant.automationId !== input.automationId
        || grant.machineId !== input.assignment.machineId || grant.installationId !== input.assignment.installationId
        || grant.homeId !== input.assignment.homeId || grant.keptMaterial.mode !== input.assignment.encryptionMode
        || account?.status !== 'active' || grant.tokenEpoch !== account.tokenEpoch) return null;
    return AutomationKeptStartStoredClaimV1Schema.safeParse({
        ...input.assignment, runId: input.runId, tokenEpoch: grant.tokenEpoch, templateVersion: grant.templateVersion,
        armingGrantId: grant.armingGrantId, stepActionIds: grant.stepActionIds, keptMaterial: grant.keptMaterial,
    }).data ?? null;
}

function storagePath(identity: KeptStartStorageIdentity, part: 'a' | 'b'): string[] {
    const path = ['storage', `automation-kept-start-${part}`, identity.homeId, identity.accountId,
        identity.automationId, identity.machineId, identity.installationId];
    return part === 'a' ? [...path, identity.armingGrantId] : path;
}

function sealPart(identity: KeptStartStorageIdentity, part: 'a' | 'b', value: unknown, previous?: string | null): string {
    const path = storagePath(identity, part);
    const plaintext = createCanonicalJsonSigningInput(value);
    if (previous) {
        try {
            if (decryptString(path, decodeBase64(previous)) === plaintext) return previous;
        } catch { /* An explicit save replaces unreadable prior material. */ }
    }
    return encodeBase64(encryptString(path, plaintext));
}

export async function prepareAutomationKeptStartGrantInTx(tx: Tx, input: Readonly<{
    accountId: string; automationId: string; enabled: boolean; scopeSessionId: string | null;
    templateCiphertext: string; templateVersion: number; retainedGrant?: unknown;
    assignments?: readonly Readonly<{ machineId: string; enabled?: boolean }>[];
    grant: AutomationKeptStartGrantRequestV1;
}>): Promise<AutomationKeptStartGrantV1> {
    const { accountId, grant } = input;
    const invalid = () => new AutomationValidationError('automation_rearm_required');
    const assignments = input.assignments?.filter(row => row.enabled !== false);
    const parsedRecipe = parseAutomationStoredWorkflowDefinitionRecipeV2(input.templateCiphertext);
    if (!input.enabled || input.scopeSessionId !== null || grant.automationId !== input.automationId
        || grant.templateVersion !== input.templateVersion || grant.resources.length !== 0
        || assignments?.length !== 1 || assignments[0]?.machineId !== grant.machineId
        || parsedRecipe.kind !== 'available' || choosesComputerAtAdmission(parsedRecipe.recipe)
        || parsedRecipe.recipe.placement !== undefined
        || (parsedRecipe.recipe.workflow.t === 'plain' ? 'plain' : 'e2ee') !== grant.keptMaterial.mode) throw invalid();
    if (grant.keptMaterial.mode === 'plain'
        && (grant.keptMaterial.partA.scope.accountId !== accountId || grant.conversationRecipient !== undefined)) throw invalid();
    const [home, account, machine, runOnly] = await Promise.all([
        readCurrentServerIdentityId(process.env, tx),
        tx.account.findUnique({ where: { id: accountId }, select: { encryptionMode: true, tokenEpoch: true, status: true } }),
        resolveMachineAdmissionInTx(tx, { machineId: grant.machineId, actorAccountId: accountId,
            purpose: 'workflow', requesterStart: { kind: 'kept_workflow' } }),
        readMachineIdsMadeForOneRunInTx(tx, [grant.machineId]),
    ]);
    if (!account || account.status !== 'active' || account.encryptionMode !== grant.keptMaterial.mode || grant.homeId !== home
        || machine.kind !== 'admitted' || machine.availability !== 'available' || machine.effectiveAccessClass !== 'restricted'
        || !matchesAutomationKeptStartPlacement(grant, machine) || runOnly.has(grant.machineId)) throw invalid();

    const previous = readAutomationKeptStartGrant(input.retainedGrant);
    const identity = { ...grant, accountId };
    const retained = previous && previous.accountId === accountId && previous.homeId === grant.homeId
        && previous.automationId === grant.automationId && previous.keptMaterial.mode === grant.keptMaterial.mode
        && matchesAutomationKeptStartPlacement(previous, grant) ? previous : null;
    const { keptMaterial } = grant;
    if (keptMaterial.partB === 'keep_saved' && !retained) throw invalid();
    const priorB = retained?.keptMaterial.partB ?? null;
    const storedMaterial = keptMaterial.mode === 'e2ee' ? {
        mode: 'e2ee' as const, partA: keptMaterial.partA,
        partB: keptMaterial.partB === 'keep_saved' ? priorB : keptMaterial.partB,
    } : {
        mode: 'plain' as const,
        partA: sealPart(identity, 'a', keptMaterial.partA, retained?.keptMaterial.partA),
        partB: keptMaterial.partB === 'keep_saved' ? priorB : keptMaterial.partB === null ? null
            : sealPart(identity, 'b', keptMaterial.partB, priorB),
    };
    return { ...identity, tokenEpoch: account.tokenEpoch, keptMaterial: storedMaterial };
}

/** This is only called after the existing Run assignment admits an exact installed claimant. */
export function openAutomationKeptStartClaim(stored: AutomationKeptStartStoredClaimV1) {
    if (stored.keptMaterial.mode === 'e2ee') return AutomationKeptStartClaimV1Schema.safeParse(stored).data ?? null;
    const identity = { ...stored, accountId: stored.actorAccountId };
    try {
        const { partA, partB } = stored.keptMaterial;
        return AutomationKeptStartClaimV1Schema.safeParse({ ...stored, keptMaterial: {
            mode: 'plain',
            partA: JSON.parse(decryptString(storagePath(identity, 'a'), decodeBase64(partA))),
            partB: partB === null ? null : JSON.parse(decryptString(storagePath(identity, 'b'), decodeBase64(partB))),
        } }).data ?? null;
    } catch { return null; }
}
