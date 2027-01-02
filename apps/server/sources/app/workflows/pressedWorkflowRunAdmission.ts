import type { Prisma } from '@prisma/client';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { WorkflowRunProviderSignInsV1Schema, type WorkflowRunProviderSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { ExternalActionExecutionAuthorizationBindingV1Schema, ExternalActionExecutionAuthorizationV1Schema, isRestrictedWorkflowStartBindingV1,
    type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { isHappierCloudCredentialDeployment } from '@/app/serverUrls/effectiveServerUrls';
import { AutomationKeptStartStoredClaimV1Schema, type AutomationKeptStartStoredClaimV1 } from '@happier-dev/protocol/automations/automationApiV3';
import { decryptString, encryptString } from '@/modules/encrypt';
import { workflowRunHeldByMachineWhere } from './workflowRunHeldByMachine';
import type { Tx } from '@/storage/inTx';
import { prismaRuntime } from '@/storage/prisma';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

type PressedWorkflowRunIdentity = Readonly<{
    runId: string;
    accountId: string;
    custodianAccountId: string;
    machineId: string;
    installationId: string;
}>;

function workflowRunProviderSignInsPath(identity: PressedWorkflowRunIdentity): string[] {
    return ['storage', 'workflow-run-provider-sign-ins', identity.accountId, identity.runId,
        identity.custodianAccountId, identity.machineId, identity.installationId];
}

export type PressedWorkflowSignInsRefusal = 'broker_operation_unavailable';

export function readPressedWorkflowSignInsRefusal(): PressedWorkflowSignInsRefusal | undefined {
    return isHappierCloudCredentialDeployment() ? 'broker_operation_unavailable' : undefined;
}

export function storePressedWorkflowRunAssignment(
    pressedWorkflowStart: ExternalActionExecutionAuthorizationV1,
    identity: PressedWorkflowRunIdentity,
    workflowRunProviderSignIns?: WorkflowRunProviderSignInsV1,
) {
    if (!workflowRunProviderSignIns) return pressedWorkflowStart;
    const providerSignInsCiphertext = encodeBase64(encryptString(
        workflowRunProviderSignInsPath(identity), JSON.stringify(workflowRunProviderSignIns),
    ));
    return { ...pressedWorkflowStart, providerSignInsCiphertext };
}

export function isPressedWorkflowRunAssignment(raw: unknown): boolean {
    return readRecord(readRecord(raw).binding).restrictedWorkflowStart === true
        || readRecord(readRecord(raw).keptStart).v === 1;
}

type KeptStartFrozen = Pick<AutomationKeptStartStoredClaimV1, 'templateVersion' | 'armingGrantId' | 'stepActionIds' | 'keptMaterial'>;
type KeptStartAssignment = Omit<AutomationKeptStartStoredClaimV1, keyof KeptStartFrozen | 'runId'> & {
    frozen?: KeptStartFrozen;
};

export function storeKeptWorkflowRunAssignment(keptStart: KeptStartAssignment) {
    return { keptStart };
}

export function freezeKeptWorkflowRunAssignment(claim: AutomationKeptStartStoredClaimV1) {
    const { runId: _runId, templateVersion, armingGrantId, stepActionIds, keptMaterial, ...placement } = claim;
    return storeKeptWorkflowRunAssignment({ ...placement, frozen: { templateVersion, armingGrantId, stepActionIds, keptMaterial } });
}

export function readKeptWorkflowRunAssignment(raw: unknown, identity: Omit<PressedWorkflowRunIdentity, 'runId'>) {
    const kept = readRecord(readRecord(raw).keptStart);
    return kept.v === 1 && kept.actorAccountId === identity.accountId
        && kept.custodianAccountId === identity.custodianAccountId
        && kept.machineId === identity.machineId && kept.installationId === identity.installationId
        ? kept : null;
}

export function readFrozenKeptWorkflowRunAssignment(raw: unknown, identity: PressedWorkflowRunIdentity & { automationId: string | null }) {
    const kept = readKeptWorkflowRunAssignment(raw, identity);
    if (!kept || kept.automationId !== identity.automationId || !kept.frozen) return null;
    const { frozen, ...placement } = kept;
    const parsed = AutomationKeptStartStoredClaimV1Schema.safeParse({ ...readRecord(frozen), ...placement, runId: identity.runId });
    return parsed.success ? parsed.data : null;
}

const pressedGrant = { path: ['binding', 'restrictedWorkflowStart'], value: true } as const;
const keptGrant = { path: ['keptStart', 'v'], value: 1 } as const;

export function keptWorkflowRunAssignmentWhere() {
    return { restrictedRunGrant: jsonPathEquals(keptGrant.path, keptGrant.value) } satisfies Prisma.AutomationRunAssignmentWhereInput;
}

/** SQLite compares the JSON value, keeping boolean true distinct from the number 1. */
export function sqlitePressedWorkflowRunAssignmentPredicate(column: Prisma.Sql, keptOnly: boolean): Prisma.Sql {
    const matches = (grant: typeof pressedGrant | typeof keptGrant) =>
        prismaRuntime.sql`${column} -> ${'$' + grant.path.map(segment => `.${JSON.stringify(segment)}`).join('')} = ${JSON.stringify(grant.value)}`;
    const kept = matches(keptGrant);
    return keptOnly ? kept : prismaRuntime.sql`(${matches(pressedGrant)} OR ${kept})`;
}

/** The existing assignment is the custody record for this accepted Run. */
export function pressedWorkflowRunAssignmentWhere(placement: Readonly<{ machineId: string; installationId: string }>, keptOnly?: boolean) {
    return {
        machineId: placement.machineId,
        admittedMachineInstallationId: placement.installationId,
        ...(keptOnly ? keptWorkflowRunAssignmentWhere() : { OR: [
            { restrictedRunGrant: jsonPathEquals(pressedGrant.path, pressedGrant.value) },
            keptWorkflowRunAssignmentWhere(),
        ] }),
    } satisfies Prisma.AutomationRunAssignmentWhereInput;
}

/** Call in the transaction that settles custody. History retains only the placement binding. */
export async function discardSettledWorkflowRunStartMaterialInTx(tx: Tx, runIds: readonly string[]): Promise<void> {
    for (const ids of portableQueryChunks({ values: runIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        const assignments = await tx.automationRunAssignment.findMany({
            where: { runId: { in: [...ids] }, OR: [
                { restrictedRunGrant: jsonPathEquals(pressedGrant.path, pressedGrant.value) },
                keptWorkflowRunAssignmentWhere(),
            ] },
            select: { runId: true, machineId: true, restrictedRunGrant: true },
        });
        for (const { runId, machineId, restrictedRunGrant: raw } of assignments) {
            const { binding, keptStart, token } = readRecord(raw);
            const { frozen, ...placement } = readRecord(keptStart);
            let retained: Prisma.InputJsonObject;
            if (readRecord(binding).restrictedWorkflowStart === true && typeof token === 'string') {
                retained = { binding: binding as Prisma.InputJsonObject };
            } else if (frozen) {
                retained = { keptStart: placement as Prisma.InputJsonObject };
            } else continue;
            await tx.automationRunAssignment.update({
                where: { runId_machineId: { runId, machineId } },
                data: { restrictedRunGrant: retained },
            });
        }
    }
}

/** Film settlement uses the retained assignment after the Run releases its execution lease. */
export async function readWorkflowFilmRequesterInTx(reader: Pick<Tx, 'automationRunAssignment'>, input: Readonly<{
    runId: string; custodianAccountId: string; machineId: string; installationId: string; homeId?: string;
    hostedForAccount?: boolean;
}>): Promise<string | undefined> {
    const assignment = await reader.automationRunAssignment.findFirst({
        where: { runId: input.runId, machineId: input.machineId, admittedMachineInstallationId: input.installationId,
            run: { workflowCustodyState: { not: null },
                ...(input.hostedForAccount ? { accountId: input.custodianAccountId } : {}) } },
        select: { restrictedRunGrant: true, run: { select: { accountId: true } } },
    });
    if (!assignment) return undefined;
    const { accountId } = assignment.run;
    if (input.hostedForAccount) return accountId;
    const raw = assignment.restrictedRunGrant;
    const kept = readKeptWorkflowRunAssignment(raw, { ...input, accountId });
    if (kept && (input.homeId === undefined || kept.homeId === input.homeId)) return accountId;
    const binding = ExternalActionExecutionAuthorizationBindingV1Schema.safeParse(readRecord(raw).binding);
    if (!binding.success || !isRestrictedWorkflowStartBindingV1(binding.data)) return undefined;
    const pressed = binding.data;
    return pressed.accountId === accountId && pressed.custodianAccountId === input.custodianAccountId
        && pressed.machineId === input.machineId && pressed.installationId === input.installationId
        && pressed.workflowRequesterConfirmation?.runId === input.runId
        && (input.homeId === undefined || pressed.serverIdentityId === input.homeId) ? accountId : undefined;
}

export { readPressedWorkflowStepRecordId } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

export async function readActivePressedWorkflowRunInTx(reader: Pick<Tx, 'automationRun'>, input: Readonly<{
    runId: string; accountId?: string; custodianAccountId: string; machineId: string; installationId: string;
    beforeBegin?: boolean; keptStartOnly?: boolean; stepRecordId?: string; stepActionId?: string;
}>) {
    const assignment = pressedWorkflowRunAssignmentWhere(input, input.keptStartOnly);
    const active = await reader.automationRun.findFirst({
        where: { id: input.runId, accountId: input.accountId, workflowCustodyState: 'pending',
            OR: [{ originKind: 'direct' }, { originKind: 'automation', causeKind: 'manual', managedCreationId: { not: null } },
                { originKind: 'automation', assignments: { some: { ...assignment, ...keptWorkflowRunAssignmentWhere() } } }],
            ...workflowRunHeldByMachineWhere(input.machineId),
            ...(!input.beforeBegin ? { workflowCheckpointEnvelope: { not: null } } : {}),
            ...(input.stepRecordId ? { workflowInvocations: { some: { id: input.stepRecordId, lifecycle: { in: [...WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1] } } } } : {}),
            assignments: { some: assignment } },
        select: { accountId: true, automationId: true, originKind: true,
            assignments: { where: assignment, take: 1, select: { restrictedRunGrant: true } } },
    });
    if (!active) return null;
    const raw = active.assignments[0]?.restrictedRunGrant;
    const identity = { ...input, accountId: active.accountId };
    if (active.originKind === 'automation') {
        const kept = readFrozenKeptWorkflowRunAssignment(raw, { ...identity, automationId: active.automationId });
        if (kept) {
            if (input.stepActionId !== undefined && !kept.stepActionIds.includes(input.stepActionId)) return null;
            return { kind: 'kept_start' as const, stepActionIds: kept.stepActionIds, binding: {
                serverIdentityId: kept.homeId, accountId: kept.actorAccountId, custodianAccountId: kept.custodianAccountId,
                machineId: kept.machineId, installationId: kept.installationId, admittedMachineRole: kept.role,
                accountEncryptionMode: kept.encryptionMode, tokenEpoch: kept.tokenEpoch,
            } };
        }
    }
    if (input.keptStartOnly) return null;
    const start = readPressedWorkflowRunAssignment(raw, identity)?.pressedWorkflowStart;
    if (!start || input.stepActionId !== undefined
        && !start.binding.workflowRequesterConfirmation?.stepActionIds?.includes(input.stepActionId)) return null;
    return { kind: 'pressed' as const, binding: start.binding };
}

function readPressedWorkflowRunAssignment(raw: unknown, identity: PressedWorkflowRunIdentity) {
    const { providerSignInsCiphertext, ...authorizationFields } = readRecord(raw);
    const authorization = ExternalActionExecutionAuthorizationV1Schema.safeParse(authorizationFields);
    if (!authorization.success) return null;
    const binding = authorization.data.binding;
    return isRestrictedWorkflowStartBindingV1(binding)
        && binding.workflowRequesterConfirmation?.runId === identity.runId
        && binding.accountId === identity.accountId
        && binding.custodianAccountId === identity.custodianAccountId
        && binding.machineId === identity.machineId && binding.installationId === identity.installationId
        ? { pressedWorkflowStart: authorization.data, providerSignInsCiphertext } : null;
}

/** Only an exact installed claimant opens the approved provider material. */
export function readPressedWorkflowClaimDelivery(raw: unknown, identity: PressedWorkflowRunIdentity) {
    const assignment = readPressedWorkflowRunAssignment(raw, identity);
    if (!assignment) return null;
    const { pressedWorkflowStart, providerSignInsCiphertext } = assignment;
    if (providerSignInsCiphertext === undefined) return { pressedWorkflowStart };
    if (pressedWorkflowStart.binding.accountEncryptionMode !== 'plain' || typeof providerSignInsCiphertext !== 'string') return null;
    const refusal = readPressedWorkflowSignInsRefusal();
    if (refusal) return { refusal };
    try {
        const plaintext = decryptString(workflowRunProviderSignInsPath(identity), decodeBase64(providerSignInsCiphertext));
        const workflowRunProviderSignIns = WorkflowRunProviderSignInsV1Schema.parse(JSON.parse(plaintext));
        return { pressedWorkflowStart, workflowRunProviderSignIns };
    } catch {
        return null;
    }
}
