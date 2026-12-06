import { useLaunchUsable } from '@/boot/launchCurtain';
import { useMachineUpdateFactsBackground } from './useMachineUpdateFactsBackground';
import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { useActiveServerAccountScopeLifetime } from '@/sync/domains/state/storage';
import { useSelectableMachineIds } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';

/**
 * Keeps the Updates summary's coverage: asks each online machine for its tools' update facts
 * through the installables background owner, whenever the server or its set of online machines changes. The
 * owner's freshness policy decides whether anything is actually sent; no timer re-asks. Renders
 * nothing; the summary only observes the cache this fills.
 */
export function UpdateFactsBackgroundRuntime(props: Readonly<{ enabled: boolean }>): null {
    // These machines' server: the facts land in that server's cache entries, the ones the summary reads.
    const serverId = useActiveServerSnapshot().serverId;
    const launchUsable = useLaunchUsable();
    const accountLifetime = useActiveServerAccountScopeLifetime(props.enabled && launchUsable);
    const machineIds = useSelectableMachineIds(serverId, accountLifetime);
    useMachineUpdateFactsBackground({ serverId, accountLifetime, machineIds });
    return null;
}
