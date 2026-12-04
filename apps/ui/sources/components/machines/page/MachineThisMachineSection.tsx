import * as React from 'react';

import { useMachineAgents } from '@/agents/machineAgents/useMachineAgents';
import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { readCachedMachineDoctorSnapshot } from '@/components/machines/doctorSnapshot/machineDoctorSnapshotCache';
import { machinePageHref } from '@/components/settings/machines/collection/machineCollectionModel';
import { useMachineDirectConnectionSummary } from '@/components/settings/connections/DirectConnectionSettings';
import { useSettingsSelector } from '@/sync/store/hooks';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { resolveTerminalHost } from '@/sync/domains/settings/terminalSettings';
import { t } from '@/text';
import { usePreferredLanguage } from '@/text/usePreferredLanguage';
import { formatOSPlatform } from '@/utils/sessions/sessionUtils';
import { readComputerUseSettingsForMachine } from '@happier-dev/protocol/computer/v1';

import { useMachinesDoor } from './machinesDoor';
import {
    describeMachineAgentsReady,
    describeMachineComputerUse,
    describeMachineDoctorSummary,
    describeMachineDetailsSummary,
    describeMachineTerminalHost,
} from './machineThisMachineSummaries';
import type { MachineThisMachinePageId } from './machineSubPages';


/**
 * The machine's own settings and diagnostics (machine-surfaces-1204 b5 Settings cards): one fact each that its owner
 * already holds, and the pushed sub-page each opens in the door the page was opened through. A setting with no fact
 * yet has none, so Settings never asks the machine for something only a sub-page shows.
 */
export function useMachineThisMachineSummaries(props: Readonly<{
    serverId: string;
    machine: Machine;
}>) {
    const language = usePreferredLanguage();
    const router = useRouter();
    const door = useMachinesDoor();
    const machineId = props.machine.id;
    const agents = useMachineAgents({ serverId: props.serverId, machineId, load: false });
    const { terminalHost, computerUse } = useSettingsSelector(settings => ({
        terminalHost: resolveTerminalHost({ settings, machineId }),
        computerUse: readComputerUseSettingsForMachine(settings, machineId),
    }), ['sessionTerminalHost', 'sessionUseTmux', 'sessionTmuxByMachineId', 'sessionTerminalHostByMachineId', 'computerUseByMachineId']);
    const connection = useMachineDirectConnectionSummary(machineId);
    const doctor = React.useMemo(() => readCachedMachineDoctorSnapshot({ serverId: props.serverId, machineId }), [machineId, props.serverId]);
    const agentsReady = React.useMemo(
        () => describeMachineAgentsReady(agents.agents.filter((agent) => agent.state === 'ready' || agent.state === 'updateAvailable').map((agent) => agent.title)),
        [language, agents.agents],
    );
    const platform = formatOSPlatform(props.machine.metadata?.platform);
    const host = props.machine.metadata?.host?.trim();

    // Plan 10 MPG-10: a summary is a fact already held (cached or in settings), never a description. A row with no
    // fact yet is its title alone, and the line appears when the cache has state; nothing here fetches.
    const summaries: Readonly<Record<MachineThisMachinePageId, string | undefined>> = {
        agents: agentsReady ?? undefined,
        terminal: describeMachineTerminalHost(terminalHost),
        computer: describeMachineComputerUse(computerUse),
        connection,
        doctor: describeMachineDoctorSummary(doctor),
        details: describeMachineDetailsSummary({ host, platform, managed: props.machine.managedMachineRef != null }),
    };

    const open = (page: MachineThisMachinePageId) => {
        router.push(machinePageHref({ door, target: { machineId, serverId: props.serverId }, page }) as never);
    };

    return { summaries, open, terminalHost };
}
