import * as React from 'react';

import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { Item } from '@/components/ui/lists/Item';
import { SegmentedChoiceItem } from '@/components/ui/lists/SegmentedChoiceItem';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useMachinePoolProjections } from '@/sync/engine/machines/useMachinePoolProjections';
import { invalidateMachinePoolProjection } from '@/sync/engine/machines/machinePoolProjection';
import { t } from '@/text';
import type { ManagedControllerV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';
import { useMachinePresenceNowMs } from '@/hooks/machine/useMachinePresenceNowMs';
import { useMachineListForServer } from '@/sync/domains/state/storage';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import { ManagedFieldRow } from './MachinePresetDetail';
import { describeControllerPresence, managedFromField } from './managedFromField';

/** Authoring a target never resolves a pool. Acquire alone chooses the exact controller. */
export function ManagedPresetControllerSection(props: Readonly<{
    serverId: string;
    controllerPoolId: string | undefined;
    allowPool: boolean;
    disabled: boolean;
    exactController: React.ReactNode;
    /** The Home, where it can run this preset itself: it leads the machines in one field instead of `exactController`. */
    home?: Readonly<{ name: string; controller: ManagedControllerV1 | undefined; onChange: (next: ManagedControllerV1 | null) => void }>;
    onChange: (poolId: string | undefined) => void;
}>) {
    const pooled = props.controllerPoolId !== undefined;
    return <ItemGroup title={t('managedMachines.config.managedFrom')}
        description={pooled ? t('machinePresets.controllerPoolHelp') : undefined}>
        {props.allowPool ? <SegmentedChoiceItem title={t('machinePresets.controllerTarget')} testIDPrefix="managed-config.controller-target"
            options={[{ id: 'exact', label: t('machinePresets.controllerExact') }, { id: 'pool', label: t('machinePresets.controllerAnyInPool') }]}
            value={pooled ? 'pool' : 'exact'} disabled={props.disabled}
            onChange={kind => props.onChange(kind === 'pool' ? '' : undefined)} /> : null}
        {pooled ? <ManagedPresetPoolChoice {...props} value={props.controllerPoolId ?? ''} />
            : props.home ? <ManagedFromHomeOrMachine serverId={props.serverId} disabled={props.disabled} {...props.home} />
            : props.exactController ? <Item title={t('machinePresets.controllerRow')} mode="info" showChevron={false}
                rightElement={props.exactController} accessoryLayout="adaptive" /> : null}
    </ItemGroup>;
}

function ManagedFromHomeOrMachine(props: NonNullable<Parameters<typeof ManagedPresetControllerSection>[0]['home']> & Readonly<{ serverId: string; disabled: boolean }>) {
    const machines = useMachineListForServer(props.serverId) ?? [];
    const nowMs = useMachinePresenceNowMs(machines);
    const { binding } = useServerCredentialAccountScopeBinding(props.serverId);
    const row = managedFromField({ homeName: props.name, machines, controller: props.controller, disabled: props.disabled, onChange: props.onChange,
        presenceOf: machine => describeControllerPresence(machine, nowMs, binding?.isCurrent() ? binding.scope : null) });
    return row ? <ManagedFieldRow testID="managed-config.managed-from" row={row} /> : null;
}

function ManagedPresetPoolChoice(props: Readonly<{
    serverId: string; value: string; disabled: boolean; onChange: (poolId: string | undefined) => void;
}>) {
    // The Pool mode is explicit demand for this existing projection; exact targets and delegated
    // creation reviews never mount it, read its roster, or issue a resolve Action.
    const scopes = React.useMemo(() => [{ serverId: props.serverId, machines: [] }], [props.serverId]);
    const projection = useMachinePoolProjections(scopes)[0];
    const available = projection?.pools.filter(row => row.access?.canResolve === true) ?? [];
    const failed = projection?.status === 'error' || projection?.featureStatus === 'error';
    const pending = !projection || !projection.ready && !failed && projection.featureStatus !== 'disabled';
    return <>
        <ManagedFieldRow testID="managed-config.controller-pool" row={{ title: t('machinePresets.controllerPool'),
            value: props.value, choices: available.map(row => ({ id: row.pool.id, title: row.pool.name })),
            disabled: props.disabled || pending || failed || projection?.featureEnabled !== true,
            onChange: props.onChange }} />
        {pending ? <SurfaceStateCard testID="managed-config.controller-pool.loading" kind="loading" size="line" title={t('common.loading')} />
            : failed ? <SurfaceStateCard testID="managed-config.controller-pool.error" kind="error" size="line"
                title={t('machinePools.refreshFailed')} action={{ label: t('common.retry'), onPress: () => {
                    void invalidateMachinePoolProjection(props.serverId, { forceFeatures: true }).catch(() => {});
                } }} />
                : !available.length ? <SurfaceStateCard testID="managed-config.controller-pool.empty" kind="unavailable" size="line"
                    title={t('common.unavailable')} /> : null}
    </>;
}
