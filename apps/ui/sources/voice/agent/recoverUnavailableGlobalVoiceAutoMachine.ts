import { Modal } from '@/modal';
import { storage } from '@/sync/domains/state/storage';
import { sync } from '@/sync/sync';
import { resolveMachineForActiveServerFromState, resolveVisibleMachinesForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import { t } from '@/text';
import { listPreferredMachineIds } from '@/components/settings/pickers/resolvePreferredMachineId';
import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { captureActiveServerAccountScopeLifetime, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import { promptDaemonUnavailableRetry } from '@/utils/errors/daemonUnavailableAlert';
import { getMachineDisplayName } from '@/utils/sessions/machineUtils';
import { resolvePersistedDaemonConversationSessionId } from '@/voice/binding/voiceConversationBindingPersistence';
import { persistVoiceAutoTargetMachineId, readVoiceAutoTargetMachineId } from '@/voice/persistence/voiceAutoTargetMachineSettings';
import { readLocalConversationVoiceSettings, voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';

type RecoveryDecision =
    | Readonly<{ kind: 'not_applicable' | 'cancel' | 'retry' }>
    | Readonly<{
          kind: 'switch';
          nextMachineId: string;
          replayConversation: boolean;
          replaySourceConversationSessionId: string | null;
      }>;

function readVoiceAgentSettings(state: any): any | null {
    return readLocalConversationVoiceSettings(voiceSettingsParse(state?.settings?.voice)).agent;
}

function resolveReplaySourceConversationSessionId(_state: any): string | null {
    return resolvePersistedDaemonConversationSessionId();
}

function resolveMachineName(machineId: string | null): string {
    if (!machineId) return t('status.unknown');
    const machine = resolveMachineForActiveServerFromState(storage.getState(), machineId);
    return getMachineDisplayName(machine) ?? machineId;
}

function resolveAlternateOnlineMachineId(state: any, stickyMachineId: string | null): string | null {
    const ordered = listPreferredMachineIds({
        scope: selectActiveServerAccountScopeForServer(state.profileScope, getAppliedActiveServerSnapshot().serverId),
        machines: resolveVisibleMachinesForActiveServerFromState(state),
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

    const switchConfirmed = await Modal.confirm(
        t('settingsVoice.local.conversation.machineRecovery.switchTitle'),
        t('settingsVoice.local.conversation.machineRecovery.switchBody', {
            currentMachine: resolveMachineName(stickyMachineId),
            nextMachine: resolveMachineName(alternateMachineId),
        }),
        {
            confirmText: t('settingsVoice.local.conversation.machineRecovery.switchAction'),
            cancelText: t('common.cancel'),
        },
    );
    if (!switchConfirmed) {
        return { kind: 'cancel' };
    }

    const replaySourceConversationSessionId = resolveReplaySourceConversationSessionId(state);
    let replayConversation = false;
    if (replaySourceConversationSessionId) {
        replayConversation = await Modal.confirm(
            t('settingsVoice.local.conversation.machineRecovery.replayTitle'),
            t('settingsVoice.local.conversation.machineRecovery.replayBody', {
                nextMachine: resolveMachineName(alternateMachineId),
            }),
            {
                confirmText: t('settingsVoice.local.conversation.machineRecovery.replayAction'),
                cancelText: t('settingsVoice.local.conversation.machineRecovery.startFreshAction'),
            },
        );
    }

    persistVoiceAutoTargetMachineId(alternateMachineId, expectedSettingsScope);

    return {
        kind: 'switch',
        nextMachineId: alternateMachineId,
        replayConversation,
        replaySourceConversationSessionId: replayConversation ? replaySourceConversationSessionId : null,
    };
}
