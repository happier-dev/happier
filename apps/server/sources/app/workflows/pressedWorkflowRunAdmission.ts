import type { Prisma } from '@prisma/client';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { WorkflowRunProviderSignInsV1Schema, type WorkflowRunProviderSignInsV1 } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';
import { ExternalActionExecutionAuthorizationV1Schema, isRestrictedWorkflowStartBindingV1,
    type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { isHappierCloudCredentialDeployment } from '@/app/serverUrls/effectiveServerUrls';
import { decryptString, encryptString } from '@/modules/encrypt';
import { workflowRunHeldByMachineWhere } from './workflowRunHeldByMachine';
import type { Tx } from '@/storage/inTx';
import { jsonPathEquals } from '@/storage/jsonPathFilter';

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
    return readRecord(readRecord(raw).binding).restrictedWorkflowStart === true;
}

/** The existing assignment is the custody record for this accepted direct Run. */
export function pressedWorkflowRunAssignmentWhere(placement: Readonly<{ machineId: string; installationId: string }>) {
    return {
        machineId: placement.machineId,
        admittedMachineInstallationId: placement.installationId,
        restrictedRunGrant: jsonPathEquals(['binding', 'restrictedWorkflowStart'], true),
    } satisfies Prisma.AutomationRunAssignmentWhereInput;
}

export { readPressedWorkflowStepRecordId } from '@happier-dev/protocol/sessions/messages/sessionInputAdmission';

export async function readActivePressedWorkflowRunInTx(reader: Pick<Tx, 'automationRun'>, input: Readonly<{
    runId: string; accountId?: string; custodianAccountId: string; machineId: string; installationId: string;
    beforeBegin?: boolean; stepRecordId?: string; stepActionId?: string;
}>) {
    const assignment = pressedWorkflowRunAssignmentWhere(input);
    const active = await reader.automationRun.findFirst({
        where: { id: input.runId, accountId: input.accountId, workflowCustodyState: 'pending',
            OR: [{ originKind: 'direct' }, { originKind: 'automation', causeKind: 'manual', managedCreationId: { not: null } }],
            ...workflowRunHeldByMachineWhere(input.machineId),
            ...(!input.beforeBegin ? { workflowCheckpointEnvelope: { not: null } } : {}),
            ...(input.stepRecordId ? { workflowInvocations: { some: { id: input.stepRecordId, lifecycle: { in: [...WORKFLOW_UNSETTLED_INVOCATION_LIFECYCLES_V1] } } } } : {}),
            assignments: { some: assignment } },
        select: { accountId: true, assignments: { where: assignment, take: 1, select: { restrictedRunGrant: true } } },
    });
    if (!active) return null;
    const start = readPressedWorkflowRunAssignment(active.assignments[0]?.restrictedRunGrant,
        { ...input, accountId: active.accountId })?.pressedWorkflowStart;
    if (!start || input.stepActionId !== undefined
        && !start.binding.workflowRequesterConfirmation?.stepActionIds?.includes(input.stepActionId)) return null;
    return start;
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
