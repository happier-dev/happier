import { Modal } from '@/modal';
import { t } from '@/text';
import { getStorage } from '@/sync/domains/state/storageStore';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { readSessionListRenderableOwnerMetadataView } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { resolveServerCredentialAccountScope } from '@/sync/domains/scope/serverCredentialAccountScope';
import { resolveExactServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachines';
import { resolveMachineReachability } from '@/sync/domains/machines/reachability/machineReachability';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import { describeSessionManagedEnds, readSessionManagedEnds } from './sessionManagedEndPresentation';
import { resolveSessionDeleteWarning } from './sessionActionPresentation';
import type { SessionActionTarget } from './sessionActionTypes';

type SessionDeleteWarningOptions = Readonly<{
    metadata?: unknown;
    machineOnline?: boolean | null;
    machineLabel?: string | null;
}>;

async function readTargetWarningOptions(target: SessionActionTarget) {
    const metadata = 'agentState' in target.session
        ? readSessionOwnerMetadataView(target.session)
        : readSessionListRenderableOwnerMetadataView(target.session);
    const machineId = resolveSessionMachineId(metadata);
    if (!target.serverId) return { metadata, machineLabel: metadata?.host, ends: [] };
    // This is a click-time read of incumbent identity and presence, never a new
    // Machine request or a subscription for every closed row menu.
    const binding = await resolveServerCredentialAccountScope(target.serverId);
    const state = getStorage().getState();
    const heldMachine = machineId ? state.machines[machineId] : undefined;
    const machine = machineId ? resolveExactServerScopedMachine({
        machineId, serverId: target.serverId, activeServerId: getActiveServerSnapshot().serverId,
        activeMachines: heldMachine ? [heldMachine] : [],
        machineListByServerId: state.machineListByServerId,
        machineListStatusByServerId: state.machineListStatusByServerId,
    }) : undefined;
    const reachability = machine
        ? resolveMachineReachability(binding.kind === 'bound' ? binding.scope : null, machine)
        : 'unknown';
    const ends = target.isArchived ? [] : await readSessionManagedEnds(target.serverId, [target.sessionId], {
        binding, lead: target.session,
    });
    return {
        metadata,
        machineOnline: reachability === 'unknown' ? null : reachability === 'reachable',
        machineLabel: machine ? getMachineDisplayName(machine) : metadata?.host,
        ends,
    };
}

/** One irreversible-delete confirmation for every single-Session surface. */
export async function confirmSessionDelete(
    options: SessionDeleteWarningOptions & Readonly<{
        target?: SessionActionTarget;
        /** Happier's detached-run history: deleting it leaves the Agent's own conversation on the Machine. */
        detachedHistory?: boolean;
    }> = {},
): Promise<boolean> {
    const warning = { ...(options.target ? await readTargetWarningOptions(options.target) : { ends: [] }), ...options };
    const stopAndDelete = options.target?.canStopAndDelete === true;
    const confirmText = t(stopAndDelete ? 'sessionInfo.stopAndDeleteSession' : 'sessionInfo.deleteSession');
    return await Modal.confirm(
        t('sessionInfo.deleteSession'),
        [resolveSessionDeleteWarning({
            metadata: warning.metadata,
            machineOnline: warning.machineOnline ?? null,
            defaultWarning: t(options.detachedHistory ? 'sessionInfo.deleteDetachedHistoryWarning'
                : stopAndDelete ? 'sessionInfo.stopAndDeleteSessionWarning' : 'sessionInfo.deleteSessionWarning'),
            offlineManagedWarning: warning.ends.some(end => end.effect === 'delete' || end.effect === 'unknown') ? undefined : t('sessionDirectoryRecovery.offlineDelete', {
                machine: warning.machineLabel ?? t('status.unknown'),
            }),
        }), ...describeSessionManagedEnds(warning.ends)].join('\n\n'),
        { cancelText: t('common.cancel'), confirmText, destructive: true },
    );
}
