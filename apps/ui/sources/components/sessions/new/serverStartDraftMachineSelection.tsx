import * as React from 'react';

import { NewSessionMachineSelectionContent } from './components/NewSessionMachineSelectionContent';
import { useServerScopedMachineOptions } from './hooks/machines/useServerScopedMachineOptions';
import type { SessionServerStartDraftPresentation, SessionServerStartDraftTarget } from './serverStartDraftComposer';
import { useLaunchSelectionMachines } from '@/sync/store/hooks';
import { SELECTION_LIST_MODAL_MAX_HEIGHT } from '@/components/ui/selectionList/selectionListModalPresentation';
import type { PopoverAnchor } from '@/components/ui/popover';
import { Modal } from '@/modal';
import { createDeferredOnce } from '@/modal/async/createDeferredOnce';
import { createAnchoredPickerChrome } from '@/modal/components/card/anchoredSheetChrome';
import { t } from '@/text';
import { getMachineDisplayName } from '@/utils/sessions/machineDisplayNames';

type MachineSelection = SessionServerStartDraftTarget & Readonly<{ machineDisplayName: string | null }>;

const NO_MACHINES = [] as const;

function SessionDraftMachineSelection(props: Readonly<{
    serverId: string;
    onSelect: (target: MachineSelection) => void;
}>) {
    const machines = useLaunchSelectionMachines();
    const allowedServerIds = React.useMemo(() => [props.serverId], [props.serverId]);
    const groups = useServerScopedMachineOptions({
        allowedServerIds, activeServerId: props.serverId, activeMachines: machines, inventoryPurpose: 'launch',
    });
    return <NewSessionMachineSelectionContent
        groups={groups}
        selectedMachine={null}
        selectedServerId={props.serverId}
        recentMachines={NO_MACHINES}
        favoriteMachines={NO_MACHINES}
        onSelectMachine={machine => props.onSelect({ serverId: props.serverId, machineId: machine.id, machineDisplayName: getMachineDisplayName(machine) })}
        onSelectScopedMachine={machine => props.onSelect({ serverId: machine.serverId, machineId: machine.id, machineDisplayName: getMachineDisplayName(machine) })}
        showSearch
        maxHeight={SELECTION_LIST_MODAL_MAX_HEIGHT}
    />;
}

/** A no-invoke draft uses New Session's Machine list before its target-bound recipe. */
export function presentSessionServerStartDraftMachineSelection(
    serverId: string,
    anchor?: PopoverAnchor,
): SessionServerStartDraftPresentation<MachineSelection> {
    const deferred = createDeferredOnce<MachineSelection | null>();
    let modalId = '';
    let closed = false;
    const settle = (target: MachineSelection | null) => {
        if (closed) return;
        closed = true;
        deferred.resolve(target);
        if (modalId) Modal.hide(modalId);
    };
    const close = () => settle(null);
    modalId = Modal.show({
        component: SessionDraftMachineSelection,
        props: { serverId, onSelect: settle },
        chrome: createAnchoredPickerChrome({ title: t('newSession.selectMachineTitle'), anchor }),
        onRequestClose: close,
        onHostUnmount: close,
        closeOnBackdrop: true,
    });
    if (!modalId) close();
    else if (closed) Modal.hide(modalId);
    return { result: deferred.promise, close };
}
