import { resolveServerScopedMachine } from '@/sync/domains/machines/resolveServerScopedMachine';
import {
    readSessionTargetOwnerMetadataFromState,
    resolveDisplayIdentityForSessionFromState,
    type SessionMachineTargetIdentity,
} from '@/sync/domains/session/resolveMachineTargetForSessionFromState';
import { storage } from '@/sync/domains/state/storage';
import type { TransferFailureReason } from '@/sync/domains/transfers/runtime/transferRuntime';
import { getMachineSentenceName, keepHyphenatedNameTogether, readMachineName } from '@/utils/sessions/machineDisplayNames';

import { describeUploadFailure } from './describeUploadFailure';

/** Why a file did not reach a Session, naming the Machine that Session runs on at its own Home. */
export function describeSessionUploadFailure(reason: TransferFailureReason, target: SessionMachineTargetIdentity): string {
    const state = storage.getState();
    const sessionId = typeof target === 'string' ? target : target.sessionId;
    const serverId = typeof target === 'string' ? state.sessions[sessionId]?.serverId : target.serverId;
    const { machineId } = resolveDisplayIdentityForSessionFromState({ state, sessionId, serverId });
    const machine = resolveServerScopedMachine(state, serverId, machineId);
    // A Machine this device can't name keeps the host its Session recorded, as the Session's header does.
    const recorded = readMachineName(machine) ? null
        : readSessionTargetOwnerMetadataFromState(state, serverId ? { serverId, sessionId } : sessionId);
    const host = recorded?.machineId === machineId ? recorded.host?.trim() : '';
    return describeUploadFailure(reason, host ? keepHyphenatedNameTogether(host) : getMachineSentenceName(machine));
}
