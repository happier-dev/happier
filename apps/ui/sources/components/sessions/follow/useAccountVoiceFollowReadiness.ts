import * as React from 'react';
import { supportsMachineSessionFollowContextV1 } from '@happier-dev/protocol/machines/operationProtocolCapabilitiesV1';

import { storage, useStorage, useActiveServerAccountScope, useSessionSelector, useSetting } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { sync } from '@/sync/sync';
import { resolveMachineForActiveServerFromState } from '@/sync/store/domains/machines/resolveMachinesForActiveServerFromState';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resolveSessionListHomeSubscriptionKeys } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { useVoiceExecutionMachineId } from '@/voice/credentials/useExecutionMachinePresentation';
import { resolveVoiceProviderIdForBindingScope } from '@/voice/settings/resolveVoiceProviderId';
import { getVoiceAdapterRegistry, resolveVoiceAdapterContextChannel } from '@/voice/session/voiceAdapterRegistry';
import { useVoiceSessionSnapshot } from '@/voice/session/voiceSession';
import { voiceSettingsParse } from '@/sync/domains/settings/voiceSettings';

import { resolveAccountVoiceFollowReadiness, type AccountVoiceFollowReadiness } from './accountVoiceFollowReadiness';

const EMPTY_VOICE_FOLLOW_KEYS: readonly string[] = Object.freeze([]);

type SessionEncryptionPresence = 'missing' | 'plain' | 'encrypted';
type MachineFollowContextSupport = 'missing' | 'unsupported' | 'supported';

const SUPPORTED_FOLLOW_MACHINE = Object.freeze({
    operationProtocolCapabilities: Object.freeze({
        sessionFollow: Object.freeze({ contextV1: true as const }),
    }),
});
const UNSUPPORTED_FOLLOW_MACHINE = Object.freeze({
    operationProtocolCapabilities: null,
});

function selectSessionEncryptionPresence(session: Session | null): SessionEncryptionPresence {
    if (!session) return 'missing';
    return session.encryptionMode === 'plain' ? 'plain' : 'encrypted';
}

export function useAccountVoiceFollowReadiness(input: Readonly<{
    sessionId: string;
    serverId: string;
    initialSnapshotPending: boolean;
}>): AccountVoiceFollowReadiness {
    // Voice readiness is Home-scoped. A bare Session id can resolve whichever
    // Home hydrated that id last and must never decide encryption readiness for
    // the Home whose Follow editor is open.
    const sessionPresence = useSessionSelector(input.sessionId, input.serverId, selectSessionEncryptionPresence);
    const activeScope = useActiveServerAccountScope();
    const voice = useSetting('voice');
    const voiceSettings = React.useMemo(() => voiceSettingsParse(voice), [voice]);
    const snapshot = useVoiceSessionSnapshot();
    const executionMachineId = useVoiceExecutionMachineId();
    const [, setRegistryRevision] = React.useState(0);

    React.useEffect(() => getVoiceAdapterRegistry().subscribe?.(() => {
        setRegistryRevision((revision) => revision + 1);
    }), []);

    const adapterId = (snapshot.status === 'connected' || snapshot.status === 'connecting')
        ? snapshot.adapterId
        : resolveVoiceProviderIdForBindingScope(voiceSettings, 'session');
    const contextScope = adapterId
        ? resolveVoiceAdapterContextChannel(adapterId, voiceSettings)?.hostAuthoredContext ?? null
        : null;
    const activeServerId = activeScope?.serverId ?? getActiveServerSnapshot().serverId;
    const machineScope = React.useMemo(() => {
        if (!executionMachineId) {
            return {
                machines: EMPTY_VOICE_FOLLOW_KEYS,
                machineListByServerId: EMPTY_VOICE_FOLLOW_KEYS,
                machineListStatusByServerId: EMPTY_VOICE_FOLLOW_KEYS,
            };
        }
        const homeKeys = activeServerId ? resolveSessionListHomeSubscriptionKeys(activeServerId) : EMPTY_VOICE_FOLLOW_KEYS;
        return {
            machines: [executionMachineId],
            machineListByServerId: homeKeys,
            machineListStatusByServerId: homeKeys,
        };
    }, [activeServerId, executionMachineId]);
    const selectMachineFollowSupport = React.useCallback(
        (state: ReturnType<typeof storage.getState>): MachineFollowContextSupport => {
            if (!executionMachineId) return 'missing';
            const resolved = resolveMachineForActiveServerFromState(state, executionMachineId);
            if (!resolved) return 'missing';
            return supportsMachineSessionFollowContextV1(resolved.operationProtocolCapabilities)
                ? 'supported'
                : 'unsupported';
        },
        [executionMachineId],
    );
    const machineFollowSupport = useStorage(selectMachineFollowSupport, machineScope);
    const scopeCurrent = activeScope !== null
        && areServerProfileIdentifiersEquivalent(activeScope.serverId, input.serverId);
    if (sessionPresence === 'missing') return 'waiting_for_runtime';

    const sourceEncrypted = sessionPresence === 'encrypted';
    const sourceKeyReady = scopeCurrent
        && (!sourceEncrypted || (
            sync.encryption !== null
            && sync.encryption.getSessionEncryption(input.sessionId) !== null
        ));
    const machine = !scopeCurrent || machineFollowSupport === 'missing'
        ? null
        : machineFollowSupport === 'supported'
            ? SUPPORTED_FOLLOW_MACHINE
            : UNSUPPORTED_FOLLOW_MACHINE;

    return resolveAccountVoiceFollowReadiness({
        scopeCurrent,
        adapterPresent: adapterId !== null,
        contextScope,
        machine,
        sourceEncrypted,
        sourceKeyReady,
        initialSnapshotPending: input.initialSnapshotPending,
    });
}
