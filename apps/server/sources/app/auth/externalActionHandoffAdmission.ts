import { decodeMachineStoredContent, withMachineContentSelect } from '@/storage/sessionMachineStoredContent';
import { ActionIdSchema, SESSION_HANDOFF_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import type { ExternalActionExecutionAuthorizationBindingV1, ExternalActionHandoffWorkspaceTargetAdmissionV1 } from '@happier-dev/protocol/actions/externalActionApi';
// The installation identity schema accepts only canonical unpadded base64url, as the recipient projection writes it.
import { encodeBase64 as encodeProtocolBase64 } from '@happier-dev/protocol/crypto/base64';
import type { MachineAccessClassV1, MachineAdmission, SocketRpcMachineAdmissionContextV1 } from '@happier-dev/protocol/machines/machineAccessV1';
import { resolveEffectiveAccountEncryptionModeFromAccountRow } from '@/app/encryption/accountEncryptionMode';
import { classifyMachineAvailabilityState } from '@/app/machines/machineStateGuards';
import { resourceContentMatchesMode } from '@/app/machines/machineAccess';
import { projectMachineInstallationRecipient } from '@/app/machines/installationProof';
import type { Tx } from '@/storage/inTx';

/** Only a Home-verified signed binding may reach these retained-admission readers. */
export function hasAdmittedExternalActionHandoffScope(binding: ExternalActionExecutionAuthorizationBindingV1): boolean {
    const handoff = binding.handoffAdmission;
    if (!handoff) return false;
    const sessionTargetedRoot = binding.homeMcp && binding.actionId === SESSION_HANDOFF_ACTION_ID_V1
        && !('authentication' in binding) && binding.grant.oauth && !binding.handoffPreflight && !binding.handoffContinuation
        && binding.target.kind === 'session' && binding.target.sessionId === handoff.sessionId
        && binding.machineId === handoff.sourceMachineId;
    if (!ActionIdSchema.safeParse(binding.actionId).success
        || !(binding.actionId === SESSION_HANDOFF_ACTION_ID_V1 || binding.actionId.startsWith('session.handoff.')
            || binding.actionId === 'session.spawn_new' && binding.handoffContinuation)
        || !sessionTargetedRoot && (binding.target.kind !== 'machine' || binding.target.machineId !== binding.machineId)
        || ![handoff.sourceMachineId, handoff.targetMachineId].includes(binding.machineId)
        || binding.installationId !== (binding.machineId === handoff.sourceMachineId
            ? handoff.sourceInstallationId : handoff.targetInstallationId)
        || binding.actionId === 'session.spawn_new' && binding.machineId !== handoff.targetMachineId
        || binding.sessionActionOrigin && (!binding.sessionActionSource
            || binding.sessionActionSource.machineId !== handoff.sourceMachineId
            || binding.sessionActionSource.installationId !== handoff.sourceInstallationId)) return false;
    return true;
}

type MachineAdmissionRole = Extract<MachineAdmission, { kind: 'admitted' }>['role'];

export const ADMITTED_EXTERNAL_ACTION_MACHINE_SELECT = withMachineContentSelect({
    accountId: true, installationId: true, revokedAt: true, replacedByMachineId: true,
    metadata: true, daemonState: true, dataEncryptionKey: true, accessClass: true,
    account: { select: { encryptionMode: true } },
});

export type AdmittedExternalActionMachineRow = Readonly<{
    accountId: string;
    accessClass: MachineAccessClassV1;
    installationId: string | null;
    revokedAt: Date | null;
    replacedByMachineId: string | null;
    account: Readonly<{ encryptionMode: unknown }>;
}> & Parameters<typeof resourceContentMatchesMode>[0];

/** Pure projection from an already-loaded Machine row; shared by single-row and batched callers. */
export function projectAdmittedExternalActionMachineFromRow(
    machine: AdmittedExternalActionMachineRow | null,
    binding: Pick<ExternalActionExecutionAuthorizationBindingV1, 'accountId' | 'machineId' | 'custodianAccountId' | 'admittedMachineRole'>,
    machineId: string,
    installationId: string | undefined,
    retained?: SocketRpcMachineAdmissionContextV1,
    /** The role a signed root admitted on a Machine other than its own. */
    admittedPeerRole?: MachineAdmissionRole,
): (Extract<MachineAdmission, { kind: 'admitted' }> & Readonly<{ accessClass: MachineAccessClassV1 }>) | null {
    const mode = machine && resolveEffectiveAccountEncryptionModeFromAccountRow(machine.account);
    const boundRole = machine && machineId === binding.machineId
        ? binding.admittedMachineRole ?? (machine.accountId === binding.accountId ? 'manage' : 'use')
        : admittedPeerRole;
    if (!machine?.installationId || installationId !== undefined && machine.installationId !== installationId
        || classifyMachineAvailabilityState(machine) !== 'available'
        || !mode || mode.status !== 'ready' || !resourceContentMatchesMode(machine, mode.mode)
        || machineId === binding.machineId && machine.accountId !== binding.custodianAccountId
        || retained && (retained.machineId !== machineId || retained.installationId !== installationId
            || retained.actorAccountId !== binding.accountId || retained.custodianAccountId !== machine.accountId
            || retained.encryptionMode !== mode.mode
            || boundRole === 'use' && retained.role !== 'use')) return null;
    return { kind: 'admitted', actorAccountId: binding.accountId, custodianAccountId: machine.accountId, accessClass: machine.accessClass,
        machineId, installationId: machine.installationId, encryptionMode: mode.mode,
        role: boundRole === 'use' ? 'use' : retained?.role ?? boundRole ?? (machine.accountId === binding.accountId ? 'manage' : 'use') };
}

/** Pure handoff projection from a pre-fetched Machine row; never re-admits grants. */
export function projectAdmittedExternalActionHandoffMachineFromRow(
    machine: AdmittedExternalActionMachineRow | null,
    binding: ExternalActionExecutionAuthorizationBindingV1,
    machineId = binding.machineId,
    retained?: SocketRpcMachineAdmissionContextV1,
): (Extract<MachineAdmission, { kind: 'admitted' }> & Readonly<{ accessClass: MachineAccessClassV1 }>) | null {
    if (!hasAdmittedExternalActionHandoffScope(binding)) return null;
    const handoff = binding.handoffAdmission!;
    const isTarget = machineId === handoff.targetMachineId;
    if (!isTarget && handoff.sourceCustodianAccountId !== undefined
        && machine?.accountId !== handoff.sourceCustodianAccountId) return null;
    if (isTarget && handoff.targetCustodianAccountId !== undefined
        && machine?.accountId !== handoff.targetCustodianAccountId) return null;
    const installationId = machineId === handoff.sourceMachineId ? handoff.sourceInstallationId
        : isTarget ? handoff.targetInstallationId : null;
    const admission = installationId ? projectAdmittedExternalActionMachineFromRow(machine, binding, machineId, installationId, retained,
        isTarget ? handoff.targetMachineRole : handoff.controllerMachineId ? 'manage' : undefined) : null;
    const admittedTeamIds = isTarget ? handoff.targetMachineTeamIds
        : machineId === binding.machineId ? binding.admittedMachineTeamIds : undefined;
    return admission && admittedTeamIds ? { ...admission, admittedTeamIds } : admission;
}

/** Installation identity remains live; requester permission was decided at the original admission. */
export async function readAdmittedExternalActionHandoffMachineInTx(
    reader: Tx,
    binding: ExternalActionExecutionAuthorizationBindingV1,
    machineId = binding.machineId,
    retained?: SocketRpcMachineAdmissionContextV1,
): Promise<(Extract<MachineAdmission, { kind: 'admitted' }> & Readonly<{ accessClass: MachineAccessClassV1 }>) | null> {
    if (!hasAdmittedExternalActionHandoffScope(binding)) return null;
    const machine = await reader.machine.findUnique({
        where: { id: machineId }, select: ADMITTED_EXTERNAL_ACTION_MACHINE_SELECT,
    }).then(decodeMachineStoredContent);
    return projectAdmittedExternalActionHandoffMachineFromRow(machine, binding, machineId, retained);
}

/**
 * The one read of a handoff phase's admitted peer. It also returns the peer's published installation
 * keys, which the TARGET workspace capture is sealed to, so issuing that phase needs no second Machine read.
 */
export async function readAdmittedExternalActionHandoffPeerInTx(
    reader: Tx,
    binding: ExternalActionExecutionAuthorizationBindingV1,
    machineId: string,
) {
    const row = await reader.machine.findUnique({ where: { id: machineId }, select: { ...ADMITTED_EXTERNAL_ACTION_MACHINE_SELECT,
        installationPublicKey: true, installationXWingPublicKey: true, installationXWingKeySignature: true, installationBinding: true } }).then(decodeMachineStoredContent);
    const machine = projectAdmittedExternalActionHandoffMachineFromRow(row, binding, machineId);
    return machine && row ? { machine, installation: row } : null;
}

/** The TARGET as its workspace capture preflight carries it: Home's one admission and the requester's custody class. */
export function projectExternalActionHandoffWorkspaceTargetAdmission(
    machine: Extract<MachineAdmission, { kind: 'admitted' }>,
    installation: Parameters<typeof projectMachineInstallationRecipient>[0] & Readonly<{ installationPublicKey: Uint8Array | null }>,
    accessClass: MachineAccessClassV1,
): ExternalActionHandoffWorkspaceTargetAdmissionV1 | undefined {
    if (!installation.installationPublicKey) return undefined;
    const { actorAccountId, custodianAccountId, machineId, installationId, role, encryptionMode, admittedTeamIds } = machine;
    const installationRecipient = projectMachineInstallationRecipient(installation);
    return {
        machineAdmission: { actorAccountId, custodianAccountId, machineId, installationId, role, encryptionMode, effectiveAccessClass: accessClass,
            ...(admittedTeamIds ? { admittedTeamIds } : {}) },
        // The same owner rule as admission: the custodian's own Machine; any other actor uses it by grant.
        ownership: actorAccountId === custodianAccountId ? 'owned' : 'foreign',
        accessClass,
        destinationInstallation: { machineId, installationId,
            installationPublicKey: encodeProtocolBase64(installation.installationPublicKey, 'base64url') },
        ...(installationRecipient ? { installationRecipient } : {}),
    };
}

/** The admitted scope owner supplies captured installation identity when present; this reader never re-admits grants. */
export async function readAdmittedExternalActionMachineInTx(
    reader: Tx,
    binding: Pick<ExternalActionExecutionAuthorizationBindingV1, 'accountId' | 'machineId' | 'custodianAccountId' | 'admittedMachineRole'>,
    machineId: string,
    installationId: string | undefined,
    retained?: SocketRpcMachineAdmissionContextV1,
): Promise<(Extract<MachineAdmission, { kind: 'admitted' }> & Readonly<{ accessClass: MachineAccessClassV1 }>) | null> {
    const machine = await reader.machine.findUnique({
        where: { id: machineId }, select: ADMITTED_EXTERNAL_ACTION_MACHINE_SELECT,
    }).then(decodeMachineStoredContent);
    return projectAdmittedExternalActionMachineFromRow(machine, binding, machineId, installationId, retained);
}
