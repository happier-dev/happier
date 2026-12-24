import * as React from 'react';
import type { CollectionRowActions } from '@happier-dev/plugin-ui';

import type { MachineCollectionCloudFacts } from '@/components/settings/machines/collection/machineCollectionModel';
import { useManagedMachinePower } from '@/components/settings/machines/managed/useManagedMachineStart';
import type { useManagedMachineInventory } from '@/components/settings/machines/managed/useManagedMachineInventory';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { Modal } from '@/modal';
import { resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

type CloudRow = Readonly<{ key: string; serverId: string; cloud?: MachineCollectionCloudFacts }>;
type CloudPower = NonNullable<MachineCollectionCloudFacts['power']>;
type PowerRequest = Readonly<{ key: string; serverId: string; managedId: string; intent: CloudPower; press: number }>;
type Inventory = Pick<ReturnType<typeof useManagedMachineInventory>, 'machinesByServerId' | 'bindings'>;

const NO_ACTIONS: CollectionRowActions = Object.freeze({});
const NO_BUSY: ReadonlySet<string> = new Set();
const CloudComputerPowerContext = React.createContext<Readonly<{
    busy: ReadonlySet<string>;
    press(row: CloudRow, intent: CloudPower): void;
}>>({ busy: NO_BUSY, press() {} });

/** One pressed row's request. Rows nobody pressed read and subscribe to nothing. */
function CloudComputerPowerRequest(props: Readonly<{
    request: PowerRequest;
    inventory: Inventory;
    onBusy(key: string, busy: boolean): void;
}>) {
    const { request, inventory, onBusy } = props;
    const { key, serverId, managedId, intent } = request;
    const binding = inventory.bindings.get(resolveServerProfileScopeIdForIdentifier(serverId) || serverId);
    const target = inventory.machinesByServerId[serverId]?.find(machine => machine.id === managedId) ?? null;
    const { submit, pending, reviewApproval } = useManagedMachinePower({ serverId, target, intent, binding,
        scopeKey: JSON.stringify([serverId, binding?.accountId, managedId]),
        onFailure: failure => Modal.alert(t('common.error'),
            resolveActionExecutionFailureMessage({ ...failure, ok: false, errorCode: failure.code }, t('common.requestFailed')) ?? t('common.requestFailed')) });
    // Pressed again while its approval waits, the row opens that approval instead of asking twice.
    const press = useEventCallback(() => (reviewApproval ?? submit)());
    React.useEffect(() => { press(); }, [press, request.press]);
    const busy = pending && reviewApproval === null;
    React.useEffect(() => {
        onBusy(key, busy);
        return () => onBusy(key, false);
    }, [busy, key, onBusy]);
    return null;
}

/** Stop and Start for the cloud computers of one Machines list. */
export function CloudComputerPowerProvider(props: Readonly<{ inventory: Inventory; children: React.ReactNode }>) {
    const [requests, setRequests] = React.useState<readonly PowerRequest[]>([]);
    const [busy, setBusy] = React.useState(NO_BUSY);
    const onBusy = React.useCallback((key: string, value: boolean) => setBusy(current => {
        if (current.has(key) === value) return current;
        const next = new Set(current);
        if (value) next.add(key);
        else next.delete(key);
        return next;
    }), []);
    const press = React.useCallback((row: CloudRow, intent: CloudPower) => {
        const managedId = row.cloud?.managedId;
        if (!managedId) return;
        setRequests(current => [...current.filter(request => request.key !== row.key),
            { key: row.key, serverId: row.serverId, managedId, intent, press: (current.find(request => request.key === row.key)?.press ?? 0) + 1 }]);
    }, []);
    const value = React.useMemo(() => ({ busy, press }), [busy, press]);
    return (
        <CloudComputerPowerContext.Provider value={value}>
            {requests.map(request => <CloudComputerPowerRequest key={request.key} request={request} inventory={props.inventory} onBusy={onBusy} />)}
            {props.children}
        </CloudComputerPowerContext.Provider>
    );
}

/** A cloud computer's one power change in its row's menu; every other row has none. */
export function useCloudComputerRowActions(row: CloudRow): CollectionRowActions {
    const { busy, press } = React.useContext(CloudComputerPowerContext);
    const intent = row.cloud?.power;
    const rowBusy = busy.has(row.key);
    const onSecondaryAction = useEventCallback(() => { if (intent) press(row, intent); });
    return React.useMemo(() => intent ? {
        busy: rowBusy,
        secondaryActions: [{ id: intent, label: t(`managedMachines.actions.${intent}`), disabled: rowBusy }],
        onSecondaryAction,
    } : NO_ACTIONS, [intent, onSecondaryAction, rowBusy]);
}
