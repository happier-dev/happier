import {
    AutomationKeptStartClaimV1Schema,
    AutomationKeptStartGrantV1Schema,
    AutomationKeptStartStoredClaimV1Schema,
    type AutomationKeptSharedDefaultsV1,
    type AutomationKeptStartClaimV1,
    type AutomationKeptStartGrantRequestV1,
    type AutomationKeptStartGrantV1,
    type AutomationKeptStartStoredClaimV1,
} from '@happier-dev/protocol/automations/automationApiV3';
import { parseAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { loadManagedSessionDefaultsContextV1 } from '@happier-dev/protocol/projects/loadManagedSessionDefaultsContextV1';
import type { ManagedSessionDefaultsV1 } from '@happier-dev/protocol/teams/managedDefaults';
import { readProjectSourceInTx } from '@/app/projects/sources/projectSourceService';
import { readTeamSummaryForActorInTx } from '@/app/teams/lifecycle';
import { readHomeGovernancePolicyInTx } from '@/app/home/governance/governancePolicy';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';

import { readMachineIdsMadeForOneRunInTx, resolveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { decryptString, encryptString } from '@/modules/encrypt';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { getActivePrismaRuntime } from '@/storage/db';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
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

/** A person's own computer that became Full starts their schedules with their own sign-in, so it needs no kept start for them. */
export async function releaseOwnKeptStartsInTx(tx: Tx, { accountId, machineId }: Readonly<{ accountId: string; machineId: string }>): Promise<void> {
    const { DbNull } = getActivePrismaRuntime();
    const rows = await tx.automation.findMany({
        where: { accountId, assignments: { some: { machineId } }, armedWorkflowGrant: jsonPathEquals(['issuerMode'], 'kept_start') },
        select: { id: true, armedWorkflowGrant: true },
    });
    const ids = rows.filter(row => readAutomationKeptStartGrant(row.armedWorkflowGrant)?.machineId === machineId).map(row => row.id);
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 5 })) {
        await tx.automationRunAssignment.updateMany({
            where: { machineId, run: { accountId, automationId: { in: [...chunk] }, state: 'queued', attempt: 0 } },
            data: { restrictedRunGrant: DbNull },
        });
        await tx.automation.updateMany({ where: { id: { in: [...chunk] }, accountId }, data: { armedWorkflowGrant: DbNull } });
    }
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

/** Use the ordinary Source and Team readers, with the schedule's requester as actor. */
// Agreed for settings about reports only: read this path again before one of them decides a permission, an Agent, a model or money.
async function readKeptSharedWorkSettingsInTx(tx: Tx, start: AutomationKeptStartClaimV1): Promise<AutomationKeptSharedDefaultsV1> {
    const { actorAccountId: accountId, homeId, sharedProjectId } = start;
    const authentication = { authenticationAuthority: 'account_automation' as const };
    const { context } = await loadManagedSessionDefaultsContextV1({
        ...(sharedProjectId ? { sourceRef: { serverId: homeId, sourceId: sharedProjectId } } : {}),
    }, {
        readSource: async source => {
            const result = await readProjectSourceInTx(tx, accountId, source, authentication);
            if (!result.ok || result.source.owner.kind === 'team') return result;
            return { ok: false, error: 'source_unavailable' };
        },
        readTeam: async teamId => {
            const result = await readTeamSummaryForActorInTx(tx, { teamId, actorAccountId: accountId, authentication,
                includeManagedDefaultsRevision: true });
            return result.ok ? result.team : { ok: false, errorCode: result.error, error: result.error, effectAttempted: false };
        },
        readHome: async () => ({ homeDefaults: (await readHomeGovernancePolicyInTx(tx)).sessionDefaults ?? null }),
    });
    const onlySettings = (defaults?: ManagedSessionDefaultsV1 | null) => defaults?.settings ? { settings: defaults.settings } : null;
    const { readFailures, teamDefaults, teamDefaultsStatus, groupIds, teamName } = context;
    return {
        ...(readFailures ? { readFailures } : {}),
        ...(teamDefaultsStatus ? { teamDefaultsStatus } : {}),
        ...(teamName ? { teamName } : {}),
        projectDefaults: onlySettings(context.projectDefaults),
        homeDefaults: onlySettings(context.homeDefaults),
        ...(teamDefaults ? { teamDefaults: {
            team: { ...onlySettings(teamDefaults.team), ...(teamDefaults.team.fixedSettings ? { fixedSettings: teamDefaults.team.fixedSettings } : {}) },
            groups: Object.fromEntries((groupIds ?? []).flatMap(id => {
                const defaults = onlySettings(teamDefaults.groups[id]);
                return defaults ? [[id, defaults]] : [];
            })),
        }, groupIds } : {}),
    };
}

/** Runs entering their first installed claim use the arm currently held by their Automation. */
export async function freezeAutomationKeptStartInTx(tx: Tx, input: Readonly<{
    accountId: string; automationId: string; runId: string;
    assignment: Readonly<Record<string, unknown>>;
    scheduled: boolean;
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
    const { workSettings: _workSettings, ...legacyMaterial } = grant.keptMaterial;
    return AutomationKeptStartStoredClaimV1Schema.safeParse({
        ...input.assignment, runId: input.runId, tokenEpoch: grant.tokenEpoch, templateVersion: grant.templateVersion,
        armingGrantId: grant.armingGrantId, stepActionIds: grant.stepActionIds, keptMaterial: input.scheduled ? grant.keptMaterial : legacyMaterial,
        ...(input.scheduled && grant.sharedProjectId ? { sharedProjectId: grant.sharedProjectId } : {}),
    }).data ?? null;
}

/**
 * Only the admitted claim's reply carries current shared values. A later
 * delivery before acceptance can still start a Run and needs current values.
 */
export async function projectAutomationKeptStartForClaimantInTx(
    tx: Tx, start: AutomationKeptStartClaimV1, includeWorkSettings: boolean,
): Promise<AutomationKeptStartClaimV1> {
    if (includeWorkSettings && start.keptMaterial.workSettings !== undefined) {
        return { ...start, sharedWorkSettings: await readKeptSharedWorkSettingsInTx(tx, start) };
    }
    const { sharedProjectId: _sharedProjectId, keptMaterial, ...legacy } = start;
    const { workSettings: _workSettings, ...material } = keptMaterial;
    return { ...legacy, keptMaterial: material };
}

function storagePath(identity: KeptStartStorageIdentity, part: 'a' | 'b' | 'settings'): string[] {
    const path = ['storage', `automation-kept-start-${part}`, identity.homeId, identity.accountId,
        identity.automationId, identity.machineId, identity.installationId];
    return part === 'b' ? path : [...path, identity.armingGrantId];
}

function sealPart(identity: KeptStartStorageIdentity, part: 'a' | 'b' | 'settings', value: unknown, previous?: string | null): string {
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
    if (previous?.armingGrantId === grant.armingGrantId && previous.sharedProjectId !== grant.sharedProjectId) throw invalid();
    if (grant.sharedProjectId && previous?.sharedProjectId !== grant.sharedProjectId) {
        const source = await readProjectSourceInTx(tx, accountId, { sourceId: grant.sharedProjectId, serverId: home });
        if (!source.ok || source.source.owner.kind !== 'team') throw invalid();
    }
    const identity = { ...grant, accountId };
    const retained = previous && previous.accountId === accountId && previous.homeId === grant.homeId
        && previous.automationId === grant.automationId && previous.keptMaterial.mode === grant.keptMaterial.mode
        && matchesAutomationKeptStartPlacement(previous, grant) ? previous : null;
    const { keptMaterial } = grant;
    if (keptMaterial.partB === 'keep_saved' && !retained) throw invalid();
    const priorB = retained?.keptMaterial.partB ?? null;
    const storedMaterial = keptMaterial.mode === 'e2ee' ? {
        mode: 'e2ee' as const, partA: keptMaterial.partA,
        ...(keptMaterial.workSettings ? { workSettings: keptMaterial.workSettings } : {}),
        partB: keptMaterial.partB === 'keep_saved' ? priorB : keptMaterial.partB,
    } : {
        mode: 'plain' as const,
        partA: sealPart(identity, 'a', keptMaterial.partA, retained?.keptMaterial.partA),
        ...(keptMaterial.workSettings ? { workSettings: sealPart(identity, 'settings', keptMaterial.workSettings) } : {}),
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
        const { partA, partB, workSettings } = stored.keptMaterial;
        return AutomationKeptStartClaimV1Schema.safeParse({ ...stored, keptMaterial: {
            mode: 'plain',
            ...(workSettings ? { workSettings: JSON.parse(decryptString(storagePath(identity, 'settings'), decodeBase64(workSettings))) } : {}),
            partA: JSON.parse(decryptString(storagePath(identity, 'a'), decodeBase64(partA))),
            partB: partB === null ? null : JSON.parse(decryptString(storagePath(identity, 'b'), decodeBase64(partB))),
        } }).data ?? null;
    } catch { return null; }
}
