import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';

import { ApiTokenOperationError } from "@/app/auth/auth";
import { resolveExternalActionExecutionMachineAdmissionInTx, verifyCurrentExternalActionPrincipalInTx } from "@/app/auth/externalActionExecutionAuthorization";
import { acquireAccountSessionOwnerMetadataFenceInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { getTransactionContext, type Tx } from "@/storage/inTx";
import { DiscussionModelSessionCreationProofV1Schema, buildDiscussionModelSessionCreationProofPayloadV1,
    SessionActionChildCreationProofV1Schema, buildSessionActionChildCreationProofPayloadV1,
    deriveDeploymentPrepareSessionCreationIdentityV1,
    type SessionActionChildCreationProofV1, type DiscussionModelSessionCreationProofV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { DeploymentPrepareInputV1Schema, deriveDeploymentPrepareSessionSpawnInputV1 } from '@happier-dev/protocol/deployments/deploymentPreparationV1';
import { SessionSpawnNewActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { materializeSessionCreationActionInput } from '@happier-dev/protocol/actions/executor/sessionSpawn';
import { verifyMachineInstallationProof } from '@happier-dev/protocol/machines/identity/installationIdentity';
import { verifyExternalActionMachineRpcRequestV1, isExternalActionAuthorizationBoundToEnvelope } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { SessionDiscussionParticipantV1Schema } from '@happier-dev/protocol/sessions/creation/sessionDiscussionParticipantV1';
import { DiscussionStoredParticipantLaunchV1Schema, isDiscussionCrewParticipantLaunch, isDiscussionSealedParticipantLaunch } from '@happier-dev/protocol/discussions/modelParticipantLaunch';
import { deriveSessionCreationTagV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationIdentityV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { resolveMachineAdmissionInTx } from '@/app/machines/machineAccess';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import { readDiscussionParticipantBirthAdmissionInTx } from '@/app/discussions/accessService';
import { hasCurrentSessionActionRpcSourceBindingInTx } from '@/app/api/socket/sessionScopedBinding';
import { readDiscussionSecondOpinionModelChildV1 } from '@happier-dev/protocol/discussions/secondOpinionActions';
import { TargetedActionRpcRequestV1Schema } from '@happier-dev/protocol/actions/actionRpcTransport';
import { beforeAccountChangePublication } from '@/app/changes/markAccountChanged';

const MACHINE_BIRTH_AUTH_SELECT = {
    id: true,
    accountId: true,
    installationId: true,
    installationPublicKey: true,
    revokedAt: true,
    replacedByMachineId: true,
} as const;

/** A typed, request-local native birth proof; the original signed binding is never rewritten. */
export type SessionCreationExecutionAuthorization = ExternalActionExecutionAuthorizationBindingV1 | Readonly<{
    binding: ExternalActionExecutionAuthorizationBindingV1;
    modelBirth: Readonly<{ body: Readonly<Record<string, unknown>>; proof: DiscussionModelSessionCreationProofV1; env: NodeJS.ProcessEnv }>;
}> | Readonly<{
    binding: ExternalActionExecutionAuthorizationBindingV1;
    prepareBirth: Readonly<{ body: Readonly<Record<string, unknown>>; proof: SessionActionChildCreationProofV1 }>;
}>;

/** Project the Machine named by the existing birth authorization; validation stays with its admission owner. */
export function projectSessionCreationAuthorizationMachineId(
    authorization: SessionCreationExecutionAuthorization | undefined,
): string | undefined {
    return authorization && ('modelBirth' in authorization
        ? authorization.modelBirth.proof.machineAdmission.machineId
        : 'binding' in authorization ? authorization.binding.machineId : authorization.machineId);
}

/** The admitted installation signs the one local child and its exact birth body. */
async function isDeploymentPrepareBirthInTx(tx: Tx, accountId: string,
    authorization: Extract<SessionCreationExecutionAuthorization, { prepareBirth: unknown }>): Promise<boolean> {
    const { binding, prepareBirth: { body, proof: rawProof } } = authorization;
    const parsed = SessionActionChildCreationProofV1Schema.safeParse(rawProof);
    const identity = deriveDeploymentPrepareSessionCreationIdentityV1(binding);
    if (!parsed.success || !identity || binding.accountId !== accountId || body.tag !== identity.sessionCreationTag) return false;
    const { sourceExecution, machineAdmission, proof } = parsed.data;
    const execution = sourceExecution.externalActionExecution;
    const envelope = sourceExecution.originalActionEnvelope;
    if (!envelope || !sameStrictJsonValue(execution.authorization.binding, binding)
        || !isExternalActionAuthorizationBoundToEnvelope(binding, { actionId: binding.actionId, machineId: binding.machineId, envelope })
        || sourceExecution.requestId !== identity.requestId || execution.effectActionId !== 'session.spawn_new'
        || !sameStrictJsonValue(execution.target, binding.target)
        || machineAdmission.actorAccountId !== accountId || machineAdmission.machineId !== binding.machineId
        || machineAdmission.installationId !== binding.installationId || execution.installationId !== binding.installationId
        || machineAdmission.custodianAccountId !== binding.custodianAccountId) return false;
    if (binding.sessionActionOrigin) {
        if (body.originKind !== 'session' || body.originSessionId !== binding.sessionActionOrigin.caller.sessionId
            || body.originRunId !== undefined) return false;
    } else if (binding.workflowActionOrigin) {
        if (body.originKind !== 'run_step' || body.originRunId !== binding.workflowActionOrigin.runId) return false;
        // Machine-targeted Workflow Actions retain ancestor attribution on the
        // admitted Run; sessionAuthority is only the Session-targeted carrier.
        const run = await tx.automationRun.findFirst({ where: { id: binding.workflowActionOrigin.runId, accountId },
            select: { originSessionId: true } });
        if (!run || body.originSessionId !== (run.originSessionId ?? undefined)) return false;
    } else if (body.originKind !== undefined || body.originSessionId !== undefined || body.originRunId !== undefined) return false;
    if (envelope.v === 1) {
        const root = DeploymentPrepareInputV1Schema.safeParse(envelope.input);
        const spawn = SessionSpawnNewActionInputV2Schema.safeParse(sourceExecution.params);
        if (!root.success || root.data.sessionRef !== undefined || !spawn.success || !('executionTarget' in spawn.data) || !spawn.data.executionTarget
            || spawn.data.executionTarget.machineId !== binding.machineId
            || spawn.data.executionTarget.serverId !== root.data.workspace.serverId
            || !sameStrictJsonValue(sourceExecution.params, materializeSessionCreationActionInput('session.spawn_new',
                deriveDeploymentPrepareSessionSpawnInputV1(root.data), { actionRequestId: identity.requestId }))) return false;
    } else if (binding.accountEncryptionMode !== 'e2ee'
        || sourceExecution.params !== undefined && typeof sourceExecution.params !== 'string') return false;
    // Root admission already chose this installation. Birth verifies its current
    // key and custody, without introducing another permission decision.
    const machine = await tx.machine.findUnique({
        where: { id: binding.machineId },
        select: { accountId: true, installationId: true, installationPublicKey: true },
    });
    return !!machine?.installationPublicKey && machine.installationId === binding.installationId
        && machine.accountId === binding.custodianAccountId
        && verifyExternalActionMachineRpcRequestV1({ reviewedChild: execution.reviewedChild,
            authorizationToken: execution.authorization.token, requesterAccountContext: execution.authorization.requesterAccountContext,
            effectActionId: execution.effectActionId, target: execution.target, installationId: execution.installationId,
            method: sourceExecution.method, requestId: sourceExecution.requestId,
            ...(sourceExecution.params === undefined ? {} : { params: sourceExecution.params }),
            publicKey: machine.installationPublicKey, signature: execution.machineSignature })
        && verifyMachineInstallationProof({ publicKey: machine.installationPublicKey, proof,
            payload: buildSessionActionChildCreationProofPayloadV1({ sourceExecution, machineAdmission, body }) });
}

type VerifiedExternalActionPrincipalResult = NonNullable<Awaited<ReturnType<typeof verifyCurrentExternalActionPrincipalInTx>>>;

const sessionCreationApiTokenIdSymbol = Symbol("session-creation-api-token-id");
type SessionCreationApiTokenIdTxContext = {
    [sessionCreationApiTokenIdSymbol]?: Map<SessionCreationExecutionAuthorization, Map<string, string | null>>;
};

async function isCurrentDiscussionModelBirthInTx(tx: Tx, accountId: string,
    authorization: Extract<SessionCreationExecutionAuthorization, { modelBirth: unknown }>,
    verifiedPrincipal?: VerifiedExternalActionPrincipalResult): Promise<boolean> {
    const { binding, modelBirth } = authorization;
    const parsed = DiscussionModelSessionCreationProofV1Schema.safeParse(modelBirth.proof);
    const ref = SessionDiscussionParticipantV1Schema.safeParse(modelBirth.body.discussionParticipant);
    const launch = DiscussionStoredParticipantLaunchV1Schema.safeParse(modelBirth.body.discussionParticipantLaunch);
    if (!parsed.success || !ref.success || !launch.success || binding.actionId !== 'discussion.second_opinion.start'
        || modelBirth.body.originKind !== 'discussion' || binding.accountId !== accountId
        || modelBirth.body.tag !== deriveSessionCreationTagV1({ callerCreationNamespace: JSON.stringify(['discussion-participant', ref.data.discussionId]),
            creationKey: ref.data.participantSlotId })) return false;
    const { sourceExecution, machineAdmission, proof } = parsed.data;
    const execution = sourceExecution.externalActionExecution;
    if (!sameStrictJsonValue(execution.authorization.binding, binding) || machineAdmission.actorAccountId !== accountId
        || execution.installationId !== binding.installationId || !sourceExecution.originalActionEnvelope
        || !isExternalActionAuthorizationBoundToEnvelope(binding, { actionId: binding.actionId, machineId: binding.machineId,
            envelope: sourceExecution.originalActionEnvelope })) return false;
    if (isDiscussionSealedParticipantLaunch(launch.data)) {
        // The signed encrypted child selects the target. Home can compare only its reserved launch tag.
        if (sourceExecution.originalActionEnvelope.v !== 2 || typeof sourceExecution.params !== 'string') return false;
    } else if (isDiscussionCrewParticipantLaunch(launch.data) || machineAdmission.machineId !== launch.data.executionTarget.machineId) {
        return false;
    }
    const discussion = await tx.discussion.findUnique({ where: { id: ref.data.discussionId },
        select: { ownerAccountId: true, creationLocalId: true, archivedAt: true } });
    if (!discussion || discussion.archivedAt || discussion.ownerAccountId !== accountId) return false;
    if (sourceExecution.originalActionEnvelope.v === 1 && typeof sourceExecution.params !== 'string') {
        const wrapper = TargetedActionRpcRequestV1Schema.safeParse(sourceExecution.params);
        const derived = readDiscussionSecondOpinionModelChildV1(sourceExecution.originalActionEnvelope.input,
            machineAdmission.machineId, wrapper.success ? wrapper.data.input : sourceExecution.params);
        if (!derived?.spawn || !sameStrictJsonValue(derived.spawn.discussionParticipant, ref.data)
            || discussion.creationLocalId !== derived.root.retry.creationLocalId || !derived.matchesLaunch(launch.data)) return false;
    }
    const sameMachine = binding.machineId === machineAdmission.machineId;
    const [machines, admission, separateSourceAdmission] = await Promise.all([
        sameMachine
            ? tx.machine.findUnique({
                where: { id: binding.machineId },
                select: MACHINE_BIRTH_AUTH_SELECT,
            }).then(row => (row ? [row] : []))
            : tx.machine.findMany({
                where: { id: { in: [binding.machineId, machineAdmission.machineId] } },
                select: MACHINE_BIRTH_AUTH_SELECT,
            }),
        resolveMachineAdmissionInTx(tx, { actorAccountId: accountId, machineId: machineAdmission.machineId, requiredRole: 'use' }),
        sameMachine
            ? Promise.resolve(null)
            : resolveMachineAdmissionInTx(tx, { actorAccountId: accountId, machineId: binding.machineId, requiredRole: 'use' }),
    ]);
    const sourceAdmission = separateSourceAdmission ?? admission;
    const machineById = new Map(machines.map(machine => [machine.id, machine]));
    const source = machineById.get(binding.machineId) ?? null;
    const target = machineById.get(machineAdmission.machineId) ?? null;
    if (!source?.installationPublicKey || !target?.installationPublicKey
        || classifyMachineAvailabilityState(source) !== 'available' || classifyMachineAvailabilityState(target) !== 'available'
        || source.installationId !== binding.installationId || target.installationId !== machineAdmission.installationId
        || target.accountId !== machineAdmission.custodianAccountId || source.accountId !== binding.custodianAccountId
        || admission.kind !== 'admitted' || sourceAdmission.kind !== 'admitted'
        || admission.installationId !== machineAdmission.installationId || sourceAdmission.installationId !== binding.installationId
        || admission.custodianAccountId !== machineAdmission.custodianAccountId || admission.encryptionMode !== machineAdmission.encryptionMode
        || machineAdmission.role === 'manage' && admission.role !== 'manage'
        || !verifyExternalActionMachineRpcRequestV1({ reviewedChild: execution.reviewedChild, authorizationToken: execution.authorization.token,
            requesterAccountContext: execution.authorization.requesterAccountContext, effectActionId: execution.effectActionId,
            target: execution.target, installationId: execution.installationId, method: sourceExecution.method,
            requestId: sourceExecution.requestId, ...(sourceExecution.params === undefined ? {} : { params: sourceExecution.params }),
            publicKey: source.installationPublicKey, signature: execution.machineSignature })
        || !verifyMachineInstallationProof({ publicKey: target.installationPublicKey, proof,
            payload: buildDiscussionModelSessionCreationProofPayloadV1({ sourceExecution, machineAdmission, body: modelBirth.body }) })) return false;
    if (binding.sessionActionOrigin && (!binding.sessionActionSource
        || !await hasCurrentSessionActionRpcSourceBindingInTx(tx, { accountId, ...binding.sessionActionSource,
            sourceSessionId: binding.sessionActionOrigin.caller.sessionId }))) return false;
    const principal = verifiedPrincipal ?? await verifyCurrentExternalActionPrincipalInTx(tx, binding);
    if (!principal) return false;
    const admitted = await readDiscussionParticipantBirthAdmissionInTx(tx, { accountId, discussionParticipant: ref.data, launch: launch.data,
        authentication: { env: modelBirth.env, authority: principal.authority,
            authenticationEvidence: principal.authenticationEvidence } });
    if (!admitted.ok) return false;
    const retained = admitted.value.launch;
    return isDiscussionSealedParticipantLaunch(retained) ? !retained.crewInvitation : !isDiscussionCrewParticipantLaunch(retained);
}

async function isCurrentSessionSpawnBirthInTx(
    tx: Tx,
    accountId: string,
    binding: ExternalActionExecutionAuthorizationBindingV1,
): Promise<boolean> {
    const admission = await resolveExternalActionExecutionMachineAdmissionInTx(tx, {
        actorAccountId: accountId,
        machineId: binding.machineId,
        actionId: binding.actionId,
        executionBinding: binding,
    });
    return admission.kind === 'admitted'
        && admission.installationId === binding.installationId
        && admission.custodianAccountId === binding.custodianAccountId;
}

/** Host-only proof carried from verified request admission, never a body field. */
export async function readSessionCreationApiTokenIdInTx(
    tx: Tx,
    accountId: string,
    authorization: SessionCreationExecutionAuthorization | undefined,
): Promise<string | null> {
    if (authorization === undefined) return null;
    const txContext = getTransactionContext(tx, { optional: true }) as SessionCreationApiTokenIdTxContext | undefined;
    const admittedByAccount = txContext?.[sessionCreationApiTokenIdSymbol]?.get(authorization);
    if (admittedByAccount?.has(accountId)) {
        return admittedByAccount.get(accountId)!;
    }
    await acquireAccountSessionOwnerMetadataFenceInTx(tx, accountId, "content");
    const binding = 'binding' in authorization ? authorization.binding : authorization;
    const principal = await verifyCurrentExternalActionPrincipalInTx(tx, binding, undefined, { pressedWorkflowSessionBirth: true });
    if (binding.accountId !== accountId || !principal || ('prepareBirth' in authorization
        ? !await isDeploymentPrepareBirthInTx(tx, accountId, authorization) : 'modelBirth' in authorization
        ? !await isCurrentDiscussionModelBirthInTx(tx, accountId, authorization, principal)
        : binding.actionId !== 'session.spawn_new' || !await isCurrentSessionSpawnBirthInTx(tx, accountId, binding))) {
        throw new ApiTokenOperationError("invalid_token");
    }
    if ('modelBirth' in authorization) {
        beforeAccountChangePublication(tx, [accountId], async client => {
            // Native Machine authority can change after the body proof's
            // initial admission. Reuse the same pure proof and Discussion
            // admission on current rows, without reacquiring resource locks.
            if (!await isCurrentDiscussionModelBirthInTx(client, accountId, authorization)) {
                throw new ApiTokenOperationError("invalid_token");
            }
        });
    }
    // This attribution proves that a newly created Session belongs to the
    // spawn-only child that may request a Session-scoped child credential.
    // Root PATs are revocation authorities, not creation-attribution subjects.
    // A start signed as the person's work on somebody else's Machine still names the key it came from.
    const createdByApiTokenId = 'credentialId' in principal ? principal.parentTokenId !== null ? principal.credentialId : null
        : binding.startedByApiTokenId === undefined ? null
            : (await tx.accountApiToken.findFirst({ where: { id: binding.startedByApiTokenId, accountId, parentTokenId: { not: null } },
                select: { id: true } }))?.id ?? null;
    if (txContext) {
        const byAuth = txContext[sessionCreationApiTokenIdSymbol] ??= new Map();
        let byAccount = byAuth.get(authorization);
        if (!byAccount) {
            byAccount = new Map();
            byAuth.set(authorization, byAccount);
        }
        byAccount.set(accountId, createdByApiTokenId);
    }
    return createdByApiTokenId;
}
