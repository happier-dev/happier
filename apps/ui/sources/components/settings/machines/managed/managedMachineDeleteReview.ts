import { ManagedDeleteInputV1Schema, type ManagedMachineActionInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { RetentionCapabilitiesV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { MachineReferenceCensusV1Schema, type MachineReferenceCensusV1 } from '@happier-dev/protocol/machines/machineReferenceCensusV1';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { hasProjectedActiveTurnV1 } from '@happier-dev/protocol/sessions/awareness/runtime';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { storage } from '@/sync/domains/state/storageStore';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { Modal } from '@/modal';
import { readManagedMachineSelectionName, type ManagedMachineCreationIntent } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { t } from '@/text';
import { managedMachineSandboxController } from './hostMachineSandboxes';

export type ManagedMachineDeleteReview = Readonly<{ machine: ManagedMachineReadSnapshotV1; census: MachineReferenceCensusV1 }>;

/** What Delete removes. Files that stay behind are named with the computer they stay on. */
export function describeManagedMachineDeleteEffect(
    serverId: string, machine: ManagedMachineReadSnapshotV1, retention: RetentionCapabilitiesV1 | undefined,
): string {
    if (machine.allocation === 'confirmed-absent') return t('managedMachines.dependencies.helpEnded');
    // A Session's folder is copied into its sandbox, not into the volume a provider keeps, so it goes with it.
    if (!retention?.deleteKeepsWorkspace || machine.allocation !== 'bound' || !machine.controller || managedMachineSandboxController(machine)) return t('managedMachines.dependencies.help');
    return t('managedMachines.dependencies.helpKeepsWorkspace', { computer:
        getMachineSentenceName(resolveServerScopedMachine(storage.getState(), serverId, machine.controller.machineId)) });
}

/** Only Sessions already visible to the exact Account opening this review. */
function readManagedMachineSessions(scope: ServerAccountScope, machineId: string) {
    const state = storage.getState();
    const current = state.profileScope;
    const rows = current?.accountId === scope.accountId && areServerProfileIdentifiersEquivalent(current.serverId, scope.serverId)
        ? readSessionListRowsForServerId(state.sessionListRowsByServerId, scope.serverId) : null;
    return Object.values(rows ?? {}).filter(row => row.archivedAt == null && resolveSessionMachineId(row.metadata) === machineId);
}

/** What a yes to Delete was about: the Machine it had joined as, with the Sessions there. */
export function readManagedMachineDeleteSubject(scope: ServerAccountScope, machine: ManagedMachineReadSnapshotV1) {
    const { enrolledMachineId } = machine;
    return { enrolledMachineId, sessionIds: enrolledMachineId ? readManagedMachineSessions(scope, enrolledMachineId).map(row => row.id) : [] };
}

export function describeManagedMachineDeleteWork(scope: ServerAccountScope, machineId: string): string {
    const names = readManagedMachineSessions(scope, machineId).flatMap(row => hasProjectedActiveTurnV1(row.latestTurnStatus)
        ? [getSessionName(row, scope.serverId, { snapshotOnly: true })] : []);
    return names.length > 0
        ? t('managedMachines.dependencies.busySessions', { sessions: names.join(', ') })
        : t('managedMachines.dependencies.activeSessions');
}

/** Both the detail page and composer disclose references to the exact retained row before Delete. */
export function qualifyManagedMachineDeleteReview(machine: ManagedMachineReadSnapshotV1, result: unknown): ManagedMachineDeleteReview | null {
    const parsed = MachineReferenceCensusV1Schema.safeParse(result);
    if (!parsed.success || parsed.data.homeId !== machine.homeId
        || parsed.data.machineId !== null && parsed.data.machineId !== machine.enrolledMachineId) return null;
    return { machine, census: parsed.data };
}

function reviewedTarget(machine: ManagedMachineReadSnapshotV1) {
    return { homeId: machine.homeId, managedId: machine.id, intentRevision: machine.intentRevision,
        controller: machine.controller, resource: machine.resource, enrolledMachineId: machine.enrolledMachineId,
        allocation: machine.allocation, creationState: machine.creationState, archivedAt: machine.archivedAt };
}

/** A changed target or intent needs a new human review; never silently move a reviewed Delete. */
export function buildReviewedManagedMachineDeleteInput(
    machine: ManagedMachineReadSnapshotV1, review: ManagedMachineDeleteReview,
): ManagedMachineActionInputV1<'machines.managed.delete'> | null {
    if (!sameStrictJsonValue(reviewedTarget(machine), reviewedTarget(review.machine))
        || !qualifyManagedMachineDeleteReview(machine, review.census)) return null;
    return buildManagedMachineDeleteInput(machine);
}

export function buildManagedMachineDeleteInput(machine: ManagedMachineReadSnapshotV1): ManagedMachineActionInputV1<'machines.managed.delete'> {
    return ManagedDeleteInputV1Schema.parse({ homeId: machine.homeId, managedId: machine.id,
        when: 'now', expectedRevision: machine.intentRevision, intent: 'delete', reviewedDependencies: true });
}

/** Composer presentation of the same reviewed Delete contract as Machines. */
export function confirmManagedMachineDeleteReview(
    draft: ManagedMachineCreationIntent, scope: ServerAccountScope, census: MachineReferenceCensusV1, machine: ManagedMachineReadSnapshotV1,
): Promise<boolean> {
    const name = readManagedMachineSelectionName(draft) ?? t('managedMachines.picker.newMachine');
    // Never joined and named nowhere: only what goes and what stays is news.
    return Modal.confirm(t('managedMachines.actions.deleteMachine'), !machine.enrolledMachineId && census.references.length === 0
        ? t('managedMachines.dependencies.unfinishedStart', { name }) : [
        name,
        describeManagedMachineDeleteEffect(scope.serverId, machine,
            ('receipt' in draft ? draft.receipt : machine.reviewedFacts)?.retentionCapabilities),
        ...(census.machineId ? [describeManagedMachineDeleteWork(scope, census.machineId)] : []),
        census.references.length ? census.references.map(reference => reference.name || reference.id).join('\n')
            : t('managedMachines.dependencies.empty'),
        ...(census.coverage === 'partial' ? [t('managedMachines.dependencies.partial')] : []),
    ].join('\n\n'), { cancelText: t('common.keep'), confirmText: t('common.delete'), destructive: true });
}
