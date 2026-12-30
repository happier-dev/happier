import { SESSION_MODEL_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { MachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSecretGrantV1';
import type { TeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams/credentials/providerModelSelectionV1';
import type { SessionTeamCredentialBindingIntentListV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';
import { isRequestedTeamCredentialProviderModelSelectionV1 } from '@happier-dev/protocol/teams/credentials/sessionBindingIntentV1';

import { readCurrentAttachedRunMachineAdmissionInTx } from '@/app/api/socket/sessionScopedBinding';
import { auth } from '@/app/auth/auth';
import { verifyCurrentExternalActionPrincipalInTx } from '@/app/auth/externalActionExecutionAuthorization';
import { machineSecretGrantStorageKey } from '@/app/deployments/environmentSecretGrantRepository';
import {
    isPostQuantumAccount, postQuantumAccountSelect, readSessionStartOnMachine, resolveEffectiveMachineAccessClassInTx,
} from '@/app/machines/machineAccess';
import { readStoredSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import type { Tx } from '@/storage/inTx';

type SessionPlacement = NonNullable<ReturnType<typeof readStoredSessionMachineBinding>>;

export async function requiresDirectModelInstallationGrantInTx(tx: Tx, placement: SessionPlacement): Promise<boolean> {
    const machine = await tx.machine.findUnique({
        where: { id: placement.machineId }, select: { accountId: true, accessClass: true },
    });
    if (!machine) return false;
    const requester = await tx.account.findUniqueOrThrow({ where: { id: placement.accountId }, select: postQuantumAccountSelect });
    return readSessionStartOnMachine({
        requesterAccountId: placement.accountId, custodianAccountId: machine.accountId,
        effectiveAccessClass: await resolveEffectiveMachineAccessClassInTx(tx, {
            machineId: placement.machineId, actorAccountId: placement.accountId,
        }),
        installationAccessClass: machine.accessClass, madeForOneRun: false, postQuantumRequester: isPostQuantumAccount(requester),
    }) === 'scoped';
}

export async function readDirectModelGrantRequirementInTx(tx: Tx, target: Readonly<{
    sessionId: string; accountId: string; machineId: string; installationId: string;
}>): Promise<boolean> {
    const session = await tx.session.findUnique({
        where: { id: target.sessionId },
        select: { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true },
    });
    if (!session || session.accountId !== target.accountId) return false;
    const placement = readStoredSessionMachineBinding(session);
    return placement?.machineId === target.machineId && placement.installationId === target.installationId
        && await requiresDirectModelInstallationGrantInTx(tx, placement);
}

/** Resolve the proof at the boundary shared by preparation, member disclosure and the Session CAS. */
export async function readAdmittedDirectModelChangeInTx(tx: Tx, input: Readonly<{
    proof: string; sessionId: string; accountId: string; lockAuthority?: true;
}>) {
    const claims = await auth.verifyExternalActionExecutionAuthorizationClaims(input.proof);
    const binding = claims?.binding;
    const selection = binding?.sessionDirectTeamModel;
    if (!binding || !selection || selection.deliveryMode !== 'direct' || !binding.sessionDirectTeamModelNeedsGrant
        || binding.actionId !== SESSION_MODEL_SET_ACTION_ID_V1 || binding.target.kind !== 'session'
        || binding.target.sessionId !== input.sessionId || binding.accountId !== input.accountId
        || !('authentication' in binding)) return null;
    const session = await tx.session.findUnique({
        where: { id: input.sessionId },
        select: { id: true, accountId: true, archivedAt: true, runtimeMachineTarget: true },
    });
    if (!session || session.accountId !== input.accountId) return null;
    const placement = readStoredSessionMachineBinding(session);
    if (!placement || binding.serverIdentityId !== placement.homeId || binding.machineId !== placement.machineId
        || binding.installationId !== placement.installationId) return null;
    const admission = await readCurrentAttachedRunMachineAdmissionInTx({
        tx, accountId: input.accountId, sessionId: input.sessionId, machineId: placement.machineId,
        ...(input.lockAuthority ? { lockAuthority: true } : {}),
    });
    if (admission?.installationId !== placement.installationId || admission.custodianAccountId !== binding.custodianAccountId
        || !await verifyCurrentExternalActionPrincipalInTx(tx, binding)) return null;
    return { placement, selection };
}

export function matchesAdmittedDirectModelChange(
    selection: TeamCredentialProviderModelSelectionV1,
    intents: SessionTeamCredentialBindingIntentListV1,
): boolean {
    const [intent] = intents;
    return intents.length === 1 && intent?.slot.kind === 'provider_model' && intent.resourceId !== null
        && intent.resourceId === selection.resourceId && intent.teamId === selection.teamId
        && intent.expectedResourceRevision === selection.expectedResourceRevision && intent.deliveryMode === selection.deliveryMode
        && isRequestedTeamCredentialProviderModelSelectionV1(
            { agentTargetKey: selection.agentTargetKey, modelId: selection.modelId }, intent.providerModelSelection,
        );
}

export async function writeDirectModelInstallationGrantInTx(tx: Tx, grant: MachineSessionSecretGrantV1) {
    if (grant.credential.kind !== 'teamCredential') throw new Error('Expected an admitted Direct Team grant');
    const { machineId, installationId, sessionId, credential, sealedContent } = grant;
    const subjectKey = machineSecretGrantStorageKey(grant);
    await tx.machineSecretGrant.upsert({
        where: { subjectKey },
        create: { subjectKey, kind: 'session', machineId, installationId, sessionId,
            teamId: credential.teamId, teamCredentialResourceId: credential.resourceId,
            resourceRevision: credential.resourceRevision, contentEnvelope: sealedContent },
        update: { contentEnvelope: sealedContent },
    });
}
