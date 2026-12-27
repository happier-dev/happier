import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useShallow } from 'zustand/react/shallow';
import { isPersistentMachine } from '@happier-dev/protocol/machines/machineKind';

import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { useMachineRemoval } from '@/components/machines/details/useMachineRemoval';
import { resolveMachineKindGlyph } from '@/components/machines/machineKindGlyph';
import { useMachineReplacementActions } from '@/components/machines/page/MachinePageHeader';
import { formatPinLimit } from '@/components/plans/planSurfaceCopy';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Item } from '@/components/ui/lists/Item';
import { Modal } from '@/modal';
import type { CustomModalInjectedProps } from '@/modal/types';
import { resolveMachineReachability, type MachineReachabilityScope } from '@/sync/domains/machines/reachability/machineReachability';
import { useMachinePresenceRows } from '@/sync/domains/machines/reachability/useMachinePresenceSummary';
import { useAccountPlan, type AccountPlanEntry } from '@/sync/domains/plans/accountPlanResource';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';
import type { ProfileScopeResolver } from '@/sync/domains/server/serverProfiles';
import { useMachineListForServer } from '@/sync/domains/state/storage';
import type { Machine } from '@/sync/domains/state/storageTypes';
import { isOwnMachine } from '@/sync/store/domains/machines/ownMachines';
import { t } from '@/text';
import { resolveMachineDisplayNames } from '@/utils/sessions/machineDisplayNames';
import { formatLastSeen } from '@/utils/sessions/sessionUtils';

import { PLAN_LIMIT_SHEET_CHROME, PlanLimitSheetFrame, readPlanLimitName } from './PlanLimitSheetFrame';

const selectMachinesLimit = (entry: AccountPlanEntry) => ({
    plan: readPlanLimitName(entry),
    limit: entry.data?.limits.registeredPersistentMachinesMax ?? null,
    connected: entry.data?.quota?.live?.connectedMachines ?? null,
});

type ConnectedRow = Readonly<{ machine: Machine; serverId: string; name: string; online: boolean | null }>;
const EMPTY_MACHINES: readonly Machine[] = [];
const readRowMachine = (row: ConnectedRow) => row.machine;
const readRowServer = (row: ConnectedRow) => row.serverId;
const readRowId = (row: ConnectedRow) => row.machine.id;

const ConnectedMachineRow = React.memo(function ConnectedMachineRow({ row, scope }: Readonly<{
    row: ConnectedRow;
    scope: MachineReachabilityScope | null;
}>) {
    const { theme } = useUnistyles();
    const { machine, serverId } = row;
    const thisComputerId = useThisComputerMachineId();
    const target = React.useMemo(() => ({ machine, machineId: machine.id, serverId }), [machine, serverId]);
    const replacement = useMachineReplacementActions(target, scope);
    const removal = useMachineRemoval({ machine, serverId, stay: true });
    return (
        <Item
            testID={`machines-limit-sheet.machine:${machine.id}`}
            mode="info"
            showChevron={false}
            accessoryLayout="adaptive"
            accessoryMaxWidth="row"
            icon={<Icon name={resolveMachineKindGlyph({ isThisComputer: thisComputerId === machine.id, platform: machine.metadata?.platform })} size={20} color={theme.colors.text.primary} />}
            title={row.name}
            subtitle={row.online ? t('machineDetailPage.online')
                : row.online === false ? t('machineDetailPage.offlineFact', { lastSeen: formatLastSeen(machine.activeAt) }) : undefined}
            rightElement={(
                <View style={styles.actions}>
                    {replacement.menuActions.map(action => (
                        <RoundButton key={action.id} testID={`machines-limit-sheet.${action.id}:${machine.id}`} size="small" display="ghost"
                            title={action.title} loading={action.loading} onPress={() => { void action.onSelect(); }} />
                    ))}
                    {removal.offered ? (
                        <RoundButton testID={`machines-limit-sheet.remove:${machine.id}`} size="small" display="secondary"
                            title={t('common.remove')} loading={removal.loading} disabled={removal.disabled}
                            accessibilityHint={removal.consequence} onPress={removal.remove} />
                    ) : null}
                </View>
            )}
        />
    );
});

function MachinesLimitSheet({ serverId, onClose, setChrome }: Readonly<{ serverId: string }> & CustomModalInjectedProps) {
    const { plan, limit, connected } = useAccountPlan(useShallow(selectMachinesLimit), { quota: true, serverId });
    const { binding } = useServerCredentialAccountScopeBinding(serverId);
    const scope = binding?.isCurrent() ? binding.scope : null;
    const listed = useMachineListForServer(serverId) ?? EMPTY_MACHINES;
    // The Machines the Home counts, the longest unseen first: the likeliest one to give up its place.
    const rows = React.useMemo<readonly ConnectedRow[]>(() => {
        const holding = listed.filter(machine => isPersistentMachine(machine) && !machine.revokedAt && !machine.replacedByMachineId
            && scope !== null && isOwnMachine(scope, machine)).sort((left, right) => left.activeAt - right.activeAt);
        const names = resolveMachineDisplayNames(holding);
        return holding.map(machine => ({ machine, serverId, name: names.get(machine.id) ?? machine.id, online: null }));
    }, [listed, scope, serverId]);
    const readPresence = React.useCallback((row: ConnectedRow, nowMs: number, resolveScopeId: ProfileScopeResolver): ConnectedRow => {
        const reachability = resolveMachineReachability(scope, row.machine, nowMs, resolveScopeId);
        const online = reachability === 'unknown' ? null : reachability === 'reachable';
        return online === row.online ? row : { ...row, online };
    }, [scope]);
    const machines = useMachinePresenceRows(rows, readRowMachine, readRowServer, readRowId, readPresence);
    // One Machine less holds a place: the refused one has room, and its own setup offers Retry.
    const holding = rows.length;
    const held = React.useRef(holding);
    React.useEffect(() => {
        if (holding < held.current) onClose();
        held.current = holding;
    }, [holding]);
    return (
        <PlanLimitSheetFrame
            testID="machines-limit-sheet"
            setChrome={setChrome}
            onClose={onClose}
            title={t('planLimit.machinesTitle')}
            lead={plan !== null && limit !== null ? t('planLimit.machinesLead', { plan, limit: formatPinLimit(limit) }) : null}
            note={connected !== null && limit !== null
                ? t('planLimit.machinesConnected', { current: formatPinLimit(connected), limit: formatPinLimit(limit) }) : null}
        >
            {machines.map(row => <ConnectedMachineRow key={row.machine.id} row={row} scope={scope} />)}
        </PlanLimitSheetFrame>
    );
}

const styles = StyleSheet.create(theme => ({
    actions: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: theme.space.s6 },
}));

export function showMachinesLimitSheet(serverId: string): void {
    Modal.show({ component: MachinesLimitSheet, props: { serverId }, chrome: PLAN_LIMIT_SHEET_CHROME, closeOnBackdrop: true });
}
