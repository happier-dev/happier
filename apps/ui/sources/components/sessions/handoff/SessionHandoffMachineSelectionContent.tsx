import * as React from 'react';

import { NewSessionMachineSelectionContent } from '@/components/sessions/new/components/NewSessionMachineSelectionContent';
import { useMachinePoolGroups } from '@/components/sessions/new/hooks/machines/useMachinePoolGroups';
import { useMachinePoolSelection } from '@/components/sessions/new/hooks/machines/useMachinePoolSelection';
import { buildServerScopedMachine } from '@/components/sessions/new/hooks/machines/useServerScopedMachineOptions';
import type { WorkProject } from '@/hooks/projects/useWorkProjectTeam';
import { randomUUID } from '@/platform/randomUUID';
import type { Machine } from '@/sync/domains/state/storageTypes';

type Props = Readonly<{
    serverId: string;
    machines: readonly Machine[];
    selectedMachine: Machine | null;
    /** The handed-off Session's folder: its Project's Team stands first. */
    sourceFolder: Extract<WorkProject, { folder: unknown }>['folder'] | null;
    favoriteMachines: readonly Machine[];
    recentMachines: readonly Machine[];
    selectedManagedMachine: React.ComponentProps<typeof NewSessionMachineSelectionContent>['selectedManagedMachine'];
    onSelectMachine: (machineId: string) => void;
    onSelectManagedMachine: NonNullable<React.ComponentProps<typeof NewSessionMachineSelectionContent>['onSelectManagedMachine']>;
    onToggleFavorite: (machine: Machine) => void;
    /** The sheet presents the "New machine" review in its own place (never a second dialog on the sheet). */
    presentManagedMachineConfiguration: NonNullable<React.ComponentProps<typeof NewSessionMachineSelectionContent>['presentManagedMachineConfiguration']>;
    requestClose: () => void;
    maxHeight: number;
}>;

/** Supplies the handoff Home and destination callbacks to New Session's list. */
export function SessionHandoffMachineSelectionContent(props: Props) {
    const { machines, serverId, requestClose, onSelectMachine } = props;
    const groups = React.useMemo(() => {
        const home = { serverId, serverName: '' };
        return [{ ...home, machines: machines.map(machine => buildServerScopedMachine(machine, home)), loading: false, signedOut: false }];
    }, [machines, serverId]);
    const poolGroups = useMachinePoolGroups(groups);
    const [requestKey] = React.useState(randomUUID);
    const poolSelection = useMachinePoolSelection({
        requestKey,
        scopeKey: serverId,
        onResolved: ({ machineId }) => onSelectMachine(machineId),
    });
    const select = (machine: Machine) => {
        poolSelection.cancelPendingSelection();
        onSelectMachine(machine.id);
        requestClose();
    };

    return <NewSessionMachineSelectionContent
        currentUiContextDraftCommandScope="session.handoff.target"
        currentUiContextForegroundOverlay
        onRequestClose={requestClose}
        groups={groups}
        poolGroups={poolGroups}
        selectedMachine={props.selectedMachine}
        selectedServerId={serverId}
        serverId={serverId}
        recentMachines={props.recentMachines}
        favoriteMachines={props.favoriteMachines}
        selectedManagedMachine={props.selectedManagedMachine}
        project={props.sourceFolder ? { folder: props.sourceFolder } : null}
        onSelectMachine={select}
        onSelectScopedMachine={select}
        onSelectPool={async selection => { if (await poolSelection.selectPool(selection)) requestClose(); }}
        poolSelectionStatus={poolSelection.status}
        onConfigureManagedMachine={() => {
            poolSelection.cancelPendingSelection();
            requestClose();
        }}
        onSelectManagedMachine={props.onSelectManagedMachine}
        presentManagedMachineConfiguration={props.presentManagedMachineConfiguration}
        onToggleFavorite={props.onToggleFavorite}
        disableOfflineMachines
        // Each row says what a new Session does there, so a Machine that would refuse a bare
        // handoff (it runs new Sessions in a sandbox) reads that way before anything is chosen.
        isolationWorkKind="sessions"
        showCliGlyphs={false}
        autoDetectCliGlyphs={false}
        testIdPrefix="session-handoff-machine"
        maxHeight={props.maxHeight}
    />;
}
