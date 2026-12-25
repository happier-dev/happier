import type { PluginUiWaitingMachine } from '@happier-dev/plugin-ui/advanced';

import { useMachinePresenceSummary } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { t } from '@/text';
import { describeMachinePresenceSummary } from '@/utils/sessions/machinePresenceLine';

import { useWaitingMachine } from './useWaitingMachine';

/**
 * What a page says instead of "offline" when the created machine it needs is asleep, stopped or starting: its name, that
 * word, and the step that helps. Null for a machine that answers and for one whose Home says nothing about its power.
 */
export function useSleepingMachine(serverId: string | null, machineId: string | null): PluginUiWaitingMachine | null {
    const presence = useMachinePresenceSummary(serverId, serverId ? machineId : null);
    const word = describeMachinePresenceSummary(presence).nativeWord ?? null;
    const waiting = useWaitingMachine(serverId, word ? machineId : null);
    if (!waiting || !word) return null;
    // "Starting Docker container…" names the machine itself.
    return { ...waiting, title: presence.nativeState === 'starting' ? word
        : `${presence.sentenceName ?? presence.name ?? t('common.machine')} · ${word}` };
}
