import * as React from 'react';

import { useActiveServerSnapshot } from '@/hooks/server/useActiveServerSnapshot';
import { selectMachineAgentUpdateFacts, useMachineAgentsByMachine } from '@/agents/machineAgents/useMachineAgents';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';
import { useMachineCliUpdateFacts } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';

import { buildUpdatesSummary, isSameUpdatesSummary, type UpdatesSummary } from './items/buildUpdatesSummary';
import { useMachinesCapabilitySnapshots } from './machineCapabilitySnapshots';
import { useMachineUpdateRuns, useUnseenUpdateCompletions } from './machineUpdateRuns';
import { buildMachineUpdateSummaryFacts, readUpdatableInstallables } from './buildMachineUpdateGroups';
import { useAppUpdateStatus } from './useAppUpdateStatus';
import { useHomeGuestCliFacts } from './useHomeGuestCliFacts';
import { useThisComputerCliUpdate } from './useThisComputerCliUpdate';

const SUMMARY_SNAPSHOT_READING = { ignoreCheckTimes: true } as const;

/**
 * The stable summary every always-mounted entry reads (sidebar pill, collapsed rail, phone header,
 * Settings row, tray). It classifies through the same builders the Updates surface lists, from
 * facts already on this device — no RPC: this app, this computer's Happier CLI, every machine's
 * Happier CLI from its metadata (K5), Agent CLIs from their canonical inventory, and helper latest
 * versions from the capability cache (K6).
 */
export function useUpdatesSummary(): UpdatesSummary {
    const app = useAppUpdateStatus();
    const thisComputer = useThisComputerCliUpdate();
    // The server these machines belong to: its runs and its cached detects, never another server's.
    const serverId = useActiveServerSnapshot().serverId;
    const activeScope = useActiveServerAccountScope();
    const updateScope = activeScope?.serverId === serverId ? activeScope : null;
    const { machineIds, facts: machineFacts } = useMachineCliUpdateFacts(serverId);
    const runs = useMachineUpdateRuns(updateScope);
    const completions = useUnseenUpdateCompletions(updateScope);
    // Observes (never fetches) the cached detects: K6 agent facts and helper latest versions that
    // the installables background owner keeps fresh, and each daemon's `tool.systemTasks` kinds.
    const machineAgents = useMachineAgentsByMachine({ serverId, machineIds, load: false,
        alwaysOnlineMachineId: thisComputer.machineId }, selectMachineAgentUpdateFacts);
    // The summary shows no check time, so a re-detect that only moved one does not re-render the shell.
    const snapshots = useMachinesCapabilitySnapshots(serverId, machineIds, updateScope?.accountId, SUMMARY_SNAPSHOT_READING);
    const home = useHomeGuestCliFacts(serverId);
    const installables = React.useMemo(readUpdatableInstallables, []);
    const summary = React.useMemo(() => {
        const { items, uncheckedMachineCount } = buildMachineUpdateSummaryFacts({
            appItem: app.model.item,
            machineFacts,
            thisMachineId: thisComputer.machineId,
            thisComputerItem: thisComputer.item,
            runs,
            machineAgents,
            snapshots,
            home,
            installables,
        });
        return buildUpdatesSummary(items, completions, { uncheckedMachineCount });
    }, [app.model.item, completions, home, installables, machineAgents, machineFacts, runs, snapshots, thisComputer.item, thisComputer.machineId]);
    // Rows change far more often than what the entries show (a newer release of a tool that is
    // already behind, a re-detect with a new check time): same values → same object, for every
    // field, so the always-mounted entries re-render only when something they show changed.
    const published = React.useRef(summary);
    if (!isSameUpdatesSummary(published.current, summary)) published.current = summary;
    return published.current;
}

import {
    NOTHING_TO_SHOW,
    registerUpdatesSummaryRuntime,
    UpdatesSummaryProvider,
    useSharedUpdatesSummary,
} from './updatesSummaryContext';

export { UpdatesSummaryProvider, useSharedUpdatesSummary };

export function UpdatesSummaryRuntime(props: Readonly<{ publish: (summary: UpdatesSummary) => void }>) {
    const { publish } = props;
    const summary = useUpdatesSummary();
    React.useLayoutEffect(() => { publish(summary); }, [publish, summary]);
    React.useLayoutEffect(() => () => publish(NOTHING_TO_SHOW), [publish]);
    return null;
}

registerUpdatesSummaryRuntime(UpdatesSummaryRuntime);
