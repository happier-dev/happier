import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { openActionOperationDetail } from '@/components/inbox/actionOperations/openActionOperationDetail';
import { MachinePageStateContext } from '@/components/machines/page/machinePageContext';
import { MachineResponseRow } from '@/components/machines/page/MachineResponseRow';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { canManageMachine } from '@/sync/domains/machines/canManageMachine';
import { t } from '@/text';

import { machineRepairRefusalLine, machineRepairResult } from './machineRepairPresentation';
import { showMachineRepairSheet, type MachineRepairSheetMode } from './MachineRepairSheet';
import { useMachineRepair, type MachineRepairPress, type MachineRepairRead } from './useMachineRepair';

const TEST_ID = 'machine-detail.response.repair';

/**
 * The last response to a server going down: its Home restarts Happier or reboots it over a restricted SSH key. Only for
 * a Linux server this person may manage; anyone else has no control here that could work.
 */
export function MachineRepairRow(props: Readonly<{ serverId: string; machineId: string; machineName: string; homeName: string; online: boolean }>) {
    const { serverId, machineId, machineName, homeName, online } = props;
    const machine = React.useContext(MachinePageStateContext)?.target.machine;
    const enabled = machine?.metadata?.platform === 'linux' && canManageMachine(machine);
    const { read, press, start, reload, setupOperation } = useMachineRepair({ serverId, machineId, online, enabled });
    if (!enabled || (read.kind === 'refused' && (read.code === 'unsupported_action' || read.code === 'machine_access_denied'))) return null;
    const openSheet = (mode: MachineRepairSheetMode) => {
        showMachineRepairSheet({ mode, serverId, machineId, machineName, homeName, online,
            broker: read.kind === 'state' ? read.state.broker : undefined,
            replacesAccess: read.kind === 'state' && read.state.state === 'ready', onChanged: () => { void reload(); } });
    };
    const reboot = async () => {
        if (await Modal.confirm(t('alwaysOnLookAfter.repair.rebootTitle', { machine: machineName }), t('alwaysOnLookAfter.repair.rebootBody'),
            { confirmText: t('alwaysOnLookAfter.repair.reboot'), cancelText: t('common.cancel'), destructive: true })) await start('reboot');
    };
    return (
        <MachineRepairRowView machineName={machineName} homeName={homeName} online={online} read={read} press={press}
            onRetry={() => { void reload(); }} onSetUp={() => openSheet('install')} onTurnOff={() => openSheet('remove')}
            onRestart={() => { void start('restart'); }} onReboot={() => { void reboot(); }}
            onOpenSetup={setupOperation ? () => openActionOperationDetail(setupOperation) : null} />
    );
}

/** The row for each state. The dev specimen draws it with fixture states. */
export function MachineRepairRowView(props: Readonly<{
    machineName: string;
    homeName: string;
    online: boolean;
    read: MachineRepairRead;
    press: MachineRepairPress | null;
    onRetry: () => void;
    onSetUp: () => void;
    onTurnOff: () => void;
    onRestart: () => void;
    onReboot: () => void;
    /** Opens the Setup that runs on this Machine now, with its administrator question; null when none does. */
    onOpenSetup: (() => void) | null;
}>) {
    const { read, press, online } = props;
    const names = { home: props.homeName, machine: props.machineName };
    const title = t('alwaysOnLookAfter.repair.title');
    const does = t('alwaysOnLookAfter.repair.line', { home: props.homeName });
    const [menuOpen, setMenuOpen] = React.useState(false);
    if (read.kind === 'loading') return <MachineResponseRow testID={TEST_ID} title={title} line={does} state={null} />;
    if (read.kind === 'refused') {
        const permanent = read.code === 'broker_ssh_custody_unverified' || read.code === 'broker_unavailable' || read.code === 'machine_unavailable';
        return <MachineResponseRow testID={TEST_ID} title={title} line={machineRepairRefusalLine(read.code, names)}
            state={permanent ? t('common.unavailable') : null}
            open={permanent ? null : { label: t('common.retry'), onPress: props.onRetry }} />;
    }
    const { state } = read;
    if (state.state === 'off') return online || state.broker
        ? <MachineResponseRow testID={TEST_ID} title={title} line={does} state={t('common.off')}
            open={{ label: t('alwaysOnLookAfter.repair.setUp'), onPress: props.onSetUp }} />
        : <MachineResponseRow testID={TEST_ID} title={title} state={t('common.off')}
            line={t('alwaysOnLookAfter.repair.setUpWhileOnline', { machine: props.machineName })} />;
    if (state.state === 'pending' && props.onOpenSetup) return (
        <MachineResponseRow testID={TEST_ID} title={title} line={t('alwaysOnLookAfter.repair.settingUpLine', { machine: props.machineName })}
            state={t('alwaysOnLookAfter.repair.settingUp')} open={{ label: t('common.open'), onPress: props.onOpenSetup }} />
    );
    // The separate key service restarts Happier only.
    const canReboot = !state.broker;
    const result = machineRepairResult({ state, press, online, canReboot }, names);
    if (state.state !== 'ready') {
        const canSetUp = online || !!state.broker;
        const line = state.state === 'pending' ? t('alwaysOnLookAfter.repair.pendingLine', names)
            : machineRepairRefusalLine(state.state, names);
        return (
            <MachineResponseRow testID={TEST_ID} title={title} line={line} tone="attention"
                state={t(state.state === 'pending' ? 'alwaysOnLookAfter.repair.notFinished' : 'alwaysOnLookAfter.repair.notWorking')}
                result={result?.after ? { testID: `${TEST_ID}.result`, after: result.after } : null}>
                <View style={styles.below}>
                    <View style={styles.actions}>
                        <RoundButton testID={`${TEST_ID}.setUp`} size="small" display="secondary" disabled={!canSetUp} onPress={props.onSetUp}
                            title={t(state.state === 'pending' ? 'alwaysOnLookAfter.repair.finishSetUp' : 'alwaysOnLookAfter.repair.setUpAgain')} />
                        <RoundButton testID={`${TEST_ID}.turnOff`} size="small" display="inverted" onPress={props.onTurnOff}
                            title={t('alwaysOnLookAfter.repair.turnOff')} />
                    </View>
                    {canSetUp ? null : <Text variant="meta" style={styles.note}>
                        {t('alwaysOnLookAfter.repair.setUpWhileOnline', { machine: props.machineName })}</Text>}
                </View>
            </MachineResponseRow>
        );
    }
    const running = press?.kind === 'running' ? press.command : null;
    return (
        <MachineResponseRow testID={TEST_ID} title={title} line={result?.line ?? does} state={t('common.on')} tone="on"
            result={result && { testID: `${TEST_ID}.result`, after: result.after }} menu={(
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen} matchTriggerWidth={false} placement="bottom" popoverAnchorAlign="end"
                popoverAccessibilityLabel={title}
                items={[
                    { id: 'setUpAgain', title: t('alwaysOnLookAfter.repair.setUpAgain'), disabled: (!online && !state.broker) || running !== null,
                        ...(online || state.broker ? {} : { subtitle: t('alwaysOnLookAfter.repair.setUpWhileOnline', { machine: props.machineName }) }) },
                    { id: 'turnOff', title: t('alwaysOnLookAfter.repair.turnOff'), disabled: running !== null },
                ]}
                onSelect={id => { if (id === 'turnOff') props.onTurnOff(); else props.onSetUp(); }}
                trigger={({ toggle }) => <IconButton testID={`${TEST_ID}.more`} iconName="dots-three" variant="plain"
                    accessibilityLabel={`${t('common.more')}: ${title}`} onPress={toggle} />} />
        )}>
            <View style={styles.actions}>
                <RoundButton testID={`${TEST_ID}.restart`} size="small" display="secondary" title={t('alwaysOnLookAfter.repair.restart')}
                    loading={running === 'restart'} disabled={running !== null} onPress={props.onRestart} />
                {canReboot ? <RoundButton testID={`${TEST_ID}.reboot`} size="small" display="secondary" title={t('alwaysOnLookAfter.repair.reboot')}
                    loading={running === 'reboot'} disabled={running !== null} onPress={props.onReboot} /> : null}
            </View>
        </MachineResponseRow>
    );
}

const styles = StyleSheet.create(theme => ({
    below: { gap: theme.space.s8 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: theme.space.s8 },
    note: { color: theme.colors.text.secondary },
}));
