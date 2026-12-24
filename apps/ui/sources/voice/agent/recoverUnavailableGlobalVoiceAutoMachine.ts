import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { resolveMachineForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import { listPreferredMachineIds } from '@/components/settings/pickers/resolvePreferredMachineId';
import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { captureActiveServerAccountScopeLifetime, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { promptDaemonUnavailableRetry } from '@/utils/errors/daemonUnavailableAlert';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import { resolvePersistedDaemonConversationSessionId } from '@/voice/binding/voiceConversationBindingPersistence';
import { persistVoiceAutoTargetMachineId, readVoiceAutoTargetMachineId } from '@/voice/persistence/voiceAutoTargetMachineSettings';
import { listVoiceAutomaticMachinesFromState } from '@/voice/settings/executionMachine';
import { readLocalConversationVoiceSettings, voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';

type RecoveryDecision =
    | Readonly<{ kind: 'not_applicable' | 'cancel' | 'retry' }>
    | Readonly<{
          kind: 'switch';
          nextMachineName: string;
          replaySourceConversationSessionId: string | null;
      }>;

function readVoiceAgentSettings(state: any): any | null {
    return readLocalConversationVoiceSettings(voiceSettingsParse(state?.settings?.voice)).agent;
}

function resolveAlternateOnlineMachineId(state: any, stickyMachineId: string | null): string | null {
    const ordered = listPreferredMachineIds({
        scope: selectActiveServerAccountScopeForServer(state.profileScope, getAppliedActiveServerSnapshot().serverId),
        machines: listVoiceAutomaticMachinesFromState(state),
        recentMachinePaths: Array.isArray(state?.authoringMemory?.recentMachinePaths) ? state.authoringMemory.recentMachinePaths : [],
        preferredMachineId: stickyMachineId,
        onlineOnly: true,
    });

    for (const candidateMachineId of ordered) {
        if (candidateMachineId === stickyMachineId) continue;
        return candidateMachineId;
    }

    return null;
}

export async function recoverUnavailableGlobalVoiceAutoMachine(): Promise<RecoveryDecision> {
    let state: any = storage.getState();
    const agentSettings = readVoiceAgentSettings(state);
    if (!agentSettings) return { kind: 'not_applicable' };
    if ((agentSettings.backend ?? 'daemon') !== 'daemon') return { kind: 'not_applicable' };
    if (voiceSettingsParse(state?.settings?.voice).executionMachine.mode !== 'auto') return { kind: 'not_applicable' };

    const stickyMachineId = readVoiceAutoTargetMachineId(state);
    if (!stickyMachineId) return { kind: 'not_applicable' };
    const expectedSettingsScope = state.settingsScope ?? null;

    const lifetime = captureActiveServerAccountScopeLifetime();
    if (lifetime) {
        await sync.prepareAuthoringMemory(lifetime);
        if (!lifetime.isCurrent()) return { kind: 'not_applicable' };
        state = storage.getState();
    }
    let alternateMachineId = resolveAlternateOnlineMachineId(state, stickyMachineId);
    if (!alternateMachineId) {
        await sync.refreshMachinesThrottled({ force: true }).catch(() => {});
        state = storage.getState();
        alternateMachineId = resolveAlternateOnlineMachineId(state, stickyMachineId);
    }
    if (!alternateMachineId) {
        const resolution = await promptDaemonUnavailableRetry({
            titleKey: 'errors.daemonUnavailableTitle',
            bodyKey: 'errors.daemonUnavailableBody',
            machine: resolveMachineForActiveServerFromState(state, stickyMachineId),
        });
        return resolution === 'retry' ? { kind: 'retry' } : { kind: 'cancel' };
    }

    persistVoiceAutoTargetMachineId(alternateMachineId, expectedSettingsScope);

    // Automatic leaves the choice of computer to Voice. The start that follows names it in the conversation.
    return {
        kind: 'switch',
        nextMachineName: getMachineDisplayName(
            resolveMachineForActiveServerFromState(storage.getState(), alternateMachineId)) ?? alternateMachineId,
        replaySourceConversationSessionId: resolvePersistedDaemonConversationSessionId(),
    };
}
