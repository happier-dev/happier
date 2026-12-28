import { ManagedDeleteInputV1Schema, ManagedMachineActionOutputSchemasV1, type ManagedMachineActionInputV1 } from '@happier-dev/protocol/machines/managed/actionsV1';
import type { ManagedMachineReadSnapshotV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import type { RetentionCapabilitiesV1 } from '@happier-dev/protocol/machines/managed/providerFactsV1';
import { isManagedMachineCreationEnded } from '@happier-dev/protocol/machines/managed/homeCreationV1';
import { MachineReferenceCensusV1Schema, type MachineReferenceCensusV1 } from '@happier-dev/protocol/machines/machineReferenceCensusV1';
import { hasProjectedActiveTurnV1 } from '@happier-dev/protocol/sessions/awareness/runtime';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { storage } from '@/sync/domains/state/storageStore';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { getMachineSentenceName } from '@/utils/sessions/machineDisplayNames';
import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import { randomUUID } from '@/platform/randomUUID';
import { getSessionName } from '@/utils/sessions/sessionUtils';
import { Modal } from '@/modal';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { readManagedMachineSelectionName, type ManagedMachineCreationIntent } from '@/sync/domains/state/newSessionManagedMachineDraft';
import { t } from '@/text';
import { managedMachineSandboxController } from './hostMachineSandboxes';
import { isManagedMachineDefinitelyAbsent } from './managedCreationPresentation';

export type ManagedMachineDeleteReview = Readonly<{ machine: ManagedMachineReadSnapshotV1; census: MachineReferenceCensusV1 }>;

/** What Delete removes, by its own name. Files that stay behind are named with the computer they stay on. */
export function describeManagedMachineDeleteEffect(
    serverId: string, machine: ManagedMachineReadSnapshotV1, name: string, retention: RetentionCapabilitiesV1 | undefined,
): string {
    if (isManagedMachineDefinitelyAbsent(machine)) return t('managedMachines.dependencies.helpEnded');
    // A Session's folder is copied into its sandbox, not into the volume a provider keeps, so it goes with it.
    if (!retention?.deleteKeepsWorkspace || machine.allocation !== 'bound' || !machine.controller || managedMachineSandboxController(machine)) return t('managedMachines.dependencies.help', { name });
    return t('managedMachines.dependencies.helpKeepsWorkspace', { name, computer:
        getMachineSentenceName(resolveServerScopedMachine(storage.getState(), serverId, machine.controller.machineId)) });
}

/** Only Sessions already visible to the exact Account opening this review. */
function readManagedMachineSessions(scope: ServerAccountScope, machineIds: readonly string[]) {
    if (machineIds.length === 0) return [];
    const ids = new Set(machineIds);
    const state = storage.getState();
    const current = state.profileScope;
    const rows = current?.accountId === scope.accountId && areServerProfileIdentifiersEquivalent(current.serverId, scope.serverId)
        ? readSessionListRowsForServerId(state.sessionListRowsByServerId, scope.serverId) : null;
    return Object.values(rows ?? {}).filter(row => {
        if (row.archivedAt != null) return false;
        const machineId = resolveSessionMachineId(row.metadata);
        return machineId !== null && ids.has(machineId);
    });
}

/** What a yes to Delete was about: the Machine it had joined as, with the Sessions there. */
export function readManagedMachineDeleteSubject(scope: ServerAccountScope, machine: ManagedMachineReadSnapshotV1) {
    const { enrolledMachineId } = machine;
    return { enrolledMachineId, sessionIds: enrolledMachineId ? readManagedMachineSessions(scope, [enrolledMachineId]).map(row => row.id) : [] };
}

export function readManagedMachineWorkingSessionNames(scope: ServerAccountScope, machineIds: readonly string[]): readonly string[] {
    return readManagedMachineSessions(scope, machineIds).flatMap(row => hasProjectedActiveTurnV1(row.latestTurnStatus)
        ? [getSessionName(row, scope.serverId, { snapshotOnly: true })] : []);
}

export function describeManagedMachineDeleteWork(scope: ServerAccountScope, machineId: string): string {
    const names = readManagedMachineWorkingSessionNames(scope, [machineId]);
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

/** An accepted Delete still runs: only its confirmed end, or a person who took the computer over, leaves nothing to remove. */
export function isManagedMachineGone(machine: ManagedMachineReadSnapshotV1): boolean {
    return isManagedMachineCreationEnded(machine) && (machine.allocation === 'confirmed-absent' || machine.archivedAt !== undefined);
}

/** Home answers a Delete for a row that moved on with a conflict, the controller with this code. */
export function readManagedMachineDeleteRefusal(result: unknown): 'intent_changed' | undefined {
    const parsed = ManagedMachineActionOutputSchemasV1['machines.managed.delete'].safeParse(result);
    return parsed.success && parsed.data.kind === 'conflict' ? 'intent_changed' : undefined;
}

/**
 * Sends the Delete a person said yes to, for as long as that yes covers the row: its own work may change it, but once
 * the computer joined or got a Session, or nobody was asked yet, the caller asks. `read` returns null where the row
 * can't be read. `refusal` is the code Home or the controller refused with, 'intent_changed' where the row had moved.
 */
export async function sendAnsweredManagedMachineDelete<T>(input: Readonly<{
    scope: ServerAccountScope;
    answered?: ReturnType<typeof readManagedMachineDeleteSubject>;
    machine: ManagedMachineReadSnapshotV1;
    read: () => Promise<ManagedMachineReadSnapshotV1 | null>;
    send: (machine: ManagedMachineReadSnapshotV1, requestId: string) => Promise<Readonly<{ value: T; refusal?: string }>>;
}>): Promise<Readonly<{ kind: 'sent'; machine: ManagedMachineReadSnapshotV1; value: T }>
    | Readonly<{ kind: 'gone' }> | Readonly<{ kind: 'asks'; machine: ManagedMachineReadSnapshotV1 }>> {
    let { machine } = input;
    const known = input.answered?.sessionIds;
    while (true) {
        const subject = readManagedMachineDeleteSubject(input.scope, machine);
        if (!known || input.answered?.enrolledMachineId !== subject.enrolledMachineId
            || subject.sessionIds.some(id => !known.includes(id))) return { kind: 'asks', machine };
        const requestId = randomUUID();
        let sent = await input.send(machine, requestId);
        if (!sent.refusal) return { kind: 'sent', machine, value: sent.value };
        let left = await input.read();
        // The answer can be lost after Home took the Delete: the row says so, and Home answers the same request with the removal that runs.
        if (left?.desired === 'delete' && !isManagedMachineGone(left)
            && machine.intentRevision < left.intentRevision && sent.refusal !== 'intent_changed') {
            sent = await input.send(machine, requestId);
            if (!sent.refusal) return { kind: 'sent', machine, value: sent.value };
            left = await input.read();
        }
        if (left && isManagedMachineGone(left) && !isManagedMachineGone(machine)) return { kind: 'gone' };
        if (!left || sent.refusal !== 'intent_changed' || left.intentRevision === machine.intentRevision) return { kind: 'sent', machine, value: sent.value };
        machine = left;
    }
}

export function buildManagedMachineDeleteInput(machine: ManagedMachineReadSnapshotV1): ManagedMachineActionInputV1<'machines.managed.delete'> {
    return ManagedDeleteInputV1Schema.parse({ homeId: machine.homeId, managedId: machine.id,
        when: 'now', expectedRevision: machine.intentRevision, intent: 'delete', reviewedDependencies: true });
}

/** The card goes with its computer, so a notice names what was deleted. Without an id there was no computer. */
export function presentDeletedManagedMachine(draft: ManagedMachineCreationIntent, managedId: string | undefined): void {
    if (!managedId) return;
    publishPresentationNotice({ key: `managed-machine-deleted:${managedId}`, severity: 'info', message: t('managedMachines.creation.deleted',
        { name: readManagedMachineSelectionName(draft) ?? t('managedMachines.picker.newMachine') }) });
}

/** Composer presentation of the same reviewed Delete contract as Machines. */
export function confirmManagedMachineDeleteReview(
    draft: ManagedMachineCreationIntent, scope: ServerAccountScope, census: MachineReferenceCensusV1, machine: ManagedMachineReadSnapshotV1,
): Promise<boolean> {
    const name = readManagedMachineSelectionName(draft) ?? t('managedMachines.picker.newMachine');
    return Modal.confirm(t('managedMachines.actions.deleteMachine'), [
        name,
        describeManagedMachineDeleteEffect(scope.serverId, machine, name,
            ('receipt' in draft ? draft.receipt : machine.reviewedFacts)?.retentionCapabilities),
        ...(census.machineId ? [describeManagedMachineDeleteWork(scope, census.machineId)] : []),
        ...(census.references.length ? [t('managedMachines.dependencies.title'), census.references.map(reference => reference.name || reference.id).join('\n'),
            t('managedMachines.dependencies.unchanged')] : []),
        ...(census.coverage === 'partial' ? [t('managedMachines.dependencies.partial')] : []),
    ].join('\n\n'), { cancelText: t('common.keep'), confirmText: t('common.delete'), destructive: true });
}
