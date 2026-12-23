import * as React from 'react';

import type { ManagedMachineUse } from '@/components/sessions/new/components/machineSelection/managedMachineSelection';
import { ModalCardPageFlow, type ModalCardPageFlowSetChrome } from '@/modal/components/card/ModalCardPageFlow';

import { useMachineAddCreate, useReportMachineArrival } from './MachineAddForm';
import { MachineAddFlowSheet, type MachineAddSheetPurpose } from './MachineAddFlowSheet';
import type { useMachineAddFlow } from './useMachineAddFlow';

type Flow = ReturnType<typeof useMachineAddFlow>;
type UseMachine = (machine: Readonly<{ machineId: string; serverId: string }>) => void;

/**
 * Add a machine on a wide page (lab machine-pick-1204 n-1…n-3): the Connect a machine flow sheet's body, head and footer,
 * placed on the page by `ModalCardPageFlow`. The page header keeps its way out (Discard), so the first step has no Back.
 * Create one opens the shared one-off flow as its own sheet.
 */
export function MachineAddFlowPage(props: Readonly<{
    testID: string;
    flow: Flow;
    purpose: MachineAddSheetPurpose;
    /** This Home's Account allows Create one. */
    canCreate: boolean;
    /** The Home Create one addresses, when it is not the connection's. */
    creationServerId?: string;
    /** A link named Create one: its sheet opens once on its own. */
    openCreate?: boolean;
    /** A link named a connection way: a way that joins by its command opens on it. */
    startOnWay?: boolean;
    /** A machine joined and the person chose to use it. */
    onUseMachine: UseMachine;
    /** Once, when a machine joins. */
    onArrived?: UseMachine;
    /** A machine Create one made, for the composer this page returns to. */
    onUseManagedMachine?: ManagedMachineUse;
}>): React.ReactElement {
    const { flow, testID, purpose, canCreate, onUseMachine, startOnWay } = props;
    const openCreate = useMachineAddCreate({ serverId: props.creationServerId ?? flow.serverId,
        enabled: canCreate && props.openCreate === true, onUse: props.onUseManagedMachine });
    useReportMachineArrival(flow, props.onArrived);
    const render = React.useCallback((setChrome: ModalCardPageFlowSetChrome) => (
        <MachineAddFlowSheet
            testID={testID}
            flow={flow}
            purpose={purpose}
            canCreate={canCreate}
            setChrome={setChrome}
            onUseMachine={onUseMachine}
            onCreate={openCreate}
            startOnWay={startOnWay}
        />
    ), [canCreate, flow, onUseMachine, openCreate, purpose, startOnWay, testID]);
    return <ModalCardPageFlow testID={testID} render={render} />;
}
