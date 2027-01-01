import * as React from 'react';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';

import { openActionOperationDetail } from '@/components/inbox/actionOperations/openActionOperationDetail';
import { MachineResponseRow } from '@/components/machines/page/MachineResponseRow';
import { MachineRepairRowView } from '@/components/machines/repair/MachineRepairRow';
import { MachineRepairSheetView, type MachineRepairSheetMode } from '@/components/machines/repair/MachineRepairSheet';
import type { MachineRepairEffect, MachineRepairPress, MachineRepairRead, MachineRepairState } from '@/components/machines/repair/useMachineRepair';
import type { MachineRepairSetupPhase } from '@/components/machines/repair/useMachineRepairSetup';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Modal, type CustomModalInjectedProps } from '@/modal';
import type { QualifiedActionOperation } from '@/sync/domains/actionOperations/qualifiedActionOperation';
import { repairAccessCommand } from '@/sync/api/machines/brokerMachineRepairSetup';
import { t } from '@/text';

const NAMES = { machineName: 'hetzner-vps', homeName: 'Homelab' };
const nothing = () => undefined;
const inTenMinutes = () => Date.now() + 10 * 60_000;

type RowState = Readonly<{ read: MachineRepairRead; press?: MachineRepairPress; online?: boolean; settingUp?: boolean }>;
const state = (value: MachineRepairState): MachineRepairRead => ({ kind: 'state', state: value });
const settled = (command: 'restart' | 'reboot', outcome: MachineRepairEffect['outcome'], cleanupWarning?: true): MachineRepairPress =>
    ({ command, kind: 'settled', effect: { outcome, ...(cleanupWarning ? { cleanupWarning } : {}) } });
const KEY_SERVICE = { installationId: 'specimen' };

const ROWS: Readonly<Record<string, () => RowState>> = {
    off: () => ({ read: state({ state: 'off' }) }),
    'off, server offline': () => ({ read: state({ state: 'off' }), online: false }),
    'setting up': () => ({ read: state({ state: 'pending' }), settingUp: true }),
    pending: () => ({ read: state({ state: 'pending' }) }),
    ready: () => ({ read: state({ state: 'ready' }) }),
    restarting: () => ({ read: state({ state: 'ready' }), online: false, press: { command: 'restart', kind: 'running', approvalPending: false } }),
    'service runs': () => ({ read: state({ state: 'ready', awaiting: 'service', dueAt: inTenMinutes() }), online: false,
        press: settled('restart', 'service_active') }),
    'service fails': () => ({ read: state({ state: 'ready', awaiting: 'service', serviceFailureConfirmed: true, dueAt: inTenMinutes() }), online: false,
        press: settled('restart', 'service_failed') }),
    rebooting: () => ({ read: state({ state: 'ready', awaiting: 'reboot', dueAt: inTenMinutes() }), online: false, press: settled('reboot', 'dispatched') }),
    'not reached': () => ({ read: state({ state: 'ready' }), online: false, press: settled('restart', 'ssh_unavailable') }),
    unclear: () => ({ read: state({ state: 'ready', awaiting: 'service', dueAt: inTenMinutes() }), online: false, press: settled('restart', 'uncertain') }),
    'not back in time': () => ({ read: state({ state: 'ready', awaiting: 'reboot', dueAt: Date.now() - 60_000 }), online: false }),
    'back online': () => ({ read: state({ state: 'ready' }), press: settled('reboot', 'dispatched') }),
    'identity changed': () => ({ read: state({ state: 'host_key_changed' }) }),
    'key refused, server offline': () => ({ read: state({ state: 'authentication_failed' }), online: false }),
    'private key service': () => ({ read: { kind: 'refused', code: 'broker_unavailable' } }),
    'key service, off, server offline': () => ({ read: state({ state: 'off', broker: KEY_SERVICE }), online: false }),
    'key service, ready': () => ({ read: state({ state: 'ready', broker: KEY_SERVICE }) }),
    'key service, service fails': () => ({ read: state({ state: 'ready', broker: KEY_SERVICE }), online: false, press: settled('restart', 'service_failed') }),
    'key service, service fails, not cleaned up': () => ({ read: state({ state: 'ready', broker: KEY_SERVICE }), online: false,
        press: settled('restart', 'service_failed', true) }),
    'key service, service runs, not cleaned up': () => ({ read: state({ state: 'ready', broker: KEY_SERVICE }), online: false,
        press: settled('restart', 'service_active', true) }),
    'key service, identity changed, server offline': () => ({ read: state({ state: 'host_key_changed', broker: KEY_SERVICE }), online: false }),
    'key service, key refused, server offline': () => ({ read: state({ state: 'authentication_failed', broker: KEY_SERVICE }), online: false }),
    'Home unreachable': () => ({ read: { kind: 'refused', code: 'network_error' } }),
};

/** The same refusal as the Inbox shows it to whoever approved the setup there. */
const refusedOperation = (errorCode: string): QualifiedActionOperation => ({
    serverId: 'specimen',
    snapshot: {
        version: 1, operationId: `machine-repair-specimen-${errorCode}`, revision: 1, actionId: 'machines.setup.apply', state: 'failed',
        scope: { accountId: 'specimen', machineId: 'specimen' }, title: 'Setup', createdAt: Date.now(), startedAt: Date.now(), settledAt: Date.now(),
        cancellation: 'unsupported', error: { errorCode, error: errorCode },
    } as unknown as ActionOperationSnapshotV1,
} as QualifiedActionOperation);

const passwordQuestion = (adminUsername: string): QualifiedActionOperation => ({
    serverId: 'specimen',
    snapshot: {
        version: 1, operationId: 'machine-repair-specimen', revision: 1, actionId: 'machines.setup.apply', state: 'running',
        scope: { accountId: 'specimen', machineId: 'specimen' }, title: 'Setup', createdAt: Date.now(), startedAt: Date.now(), cancellation: 'supported',
        domainRef: { kind: 'machineSetup', serverId: 'specimen', machineId: 'specimen', preset: null, steps: [],
            setupTask: { id: 'specimen-task', taskKind: 'machine.setup.apply.v1', prompt: { kind: 'sudo.password', adminUsername } } },
    } as unknown as ActionOperationSnapshotV1,
} as QualifiedActionOperation);

type SheetState = Readonly<{ mode: MachineRepairSheetMode; phase: () => MachineRepairSetupPhase; online?: boolean; replacesAccess?: boolean; keyService?: boolean }>;
const form = (refusal: string | null) => (): MachineRepairSetupPhase => ({ kind: 'form', refusal });
const running = (operation: () => QualifiedActionOperation | null) => (): MachineRepairSetupPhase =>
    ({ kind: 'running', approvalPending: false, operation: operation() });
const SPECIMEN_KEY = `ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIB${'q7Zk2mXw'.repeat(5)}Ys`;
/** What the first Restart through the key service found, in the step that pressed it. */
const keyServiceFound = (effect: MachineRepairEffect): SheetState => ({ mode: 'install', keyService: true, online: false,
    phase: () => ({ kind: 'broker-command', publicKey: SPECIMEN_KEY, command: repairAccessCommand(`install '${SPECIMEN_KEY}'`),
        refusal: null, pending: false, effect }) });
const SHEETS: Readonly<Record<string, SheetState>> = {
    setup: { mode: 'install', phase: form(null) },
    again: { mode: 'install', phase: form(null), replacesAccess: true },
    running: { mode: 'install', phase: running(() => null) },
    password: { mode: 'install', phase: running(() => passwordQuestion('deploy')) },
    refused: { mode: 'install', phase: form('unsupported_sshd_configuration') },
    'key-service': { mode: 'install', phase: form(null), keyService: true },
    'key-service-command': { mode: 'install', keyService: true, phase: () => ({ kind: 'broker-command', publicKey: SPECIMEN_KEY,
        command: repairAccessCommand(`install '${SPECIMEN_KEY}'`), refusal: null, pending: false }) },
    'key-service-down': keyServiceFound({ outcome: 'service_failed' }),
    'key-service-down-warning': keyServiceFound({ outcome: 'service_failed', cleanupWarning: true }),
    'key-service-runs-warning': keyServiceFound({ outcome: 'service_active', cleanupWarning: true }),
    'key-service-identity': keyServiceFound({ outcome: 'host_key_changed' }),
    'key-service-refused': keyServiceFound({ outcome: 'authentication_failed' }),
    'admin-off': { mode: 'install', phase: form('mode_none') },
    'turn-off': { mode: 'remove', phase: form(null) },
    'turn-off-offline': { mode: 'remove', phase: form(null), online: false },
    leftover: { mode: 'remove', phase: () => ({ kind: 'leftover', refusal: null }), online: false },
};
/** The same setup opened from the Inbox; its password question is long enough to wrap, as it is with a computer's name. */
const INBOX: Readonly<Record<string, () => QualifiedActionOperation>> = {
    'inbox-refused': () => refusedOperation('unsupported_sshd_configuration'),
    'inbox-password': () => passwordQuestion('administrator on hetzner-vps'),
};
export const MACHINE_REPAIR_SPECIMEN_SHEETS = [...Object.keys(SHEETS), ...Object.keys(INBOX)];

function SpecimenSheet(props: CustomModalInjectedProps & Readonly<{ sheet: string }>) {
    const { mode, phase, online = true, replacesAccess = false, keyService } = SHEETS[props.sheet]!;
    const [address, setAddress] = React.useState('vps.example.com');
    const [port, setPort] = React.useState('22');
    const fixed = React.useMemo(phase, [phase]);
    return <MachineRepairSheetView {...NAMES} mode={mode} phase={fixed} online={online} replacesAccess={replacesAccess} address={address} port={port}
        broker={keyService ? { installationId: 'specimen' } : undefined} onAddress={setAddress} onPort={setPort} onInstall={nothing} onRemove={nothing} onAdminAccess={nothing} onClose={props.onClose} setChrome={props.setChrome} />;
}

/**
 * Repair over SSH in "When it goes down", in every state beside the rows it sits under, with fixture answers in place
 * of the Home; `?sheet=` opens a step of its sheet. Nothing here sends an Action (do not type a real password).
 */
export function MachineRepairSpecimen(props: Readonly<{ sheet: string | null }>) {
    const { sheet } = props;
    React.useEffect(() => {
        if (sheet === null) return;
        const inboxOperation = INBOX[sheet];
        if (inboxOperation) return openActionOperationDetail(inboxOperation());
        const id = Modal.show({ component: SpecimenSheet, props: { sheet }, webPlacement: 'top', closeOnBackdrop: false });
        return () => Modal.hide(id);
    }, [sheet]);
    return (
        <ItemList>
            <PageHeader title="Repair over SSH" description="Specimen · every state of the row" />
            {Object.entries(ROWS).map(([name, create], index) => <SpecimenRow key={name} name={name} create={create} withNeighbours={index === 0 || name === 'ready'} />)}
        </ItemList>
    );
}

function SpecimenRow(props: Readonly<{ name: string; create: () => RowState; withNeighbours: boolean }>) {
    const { create } = props;
    const { read, press, online = true, settingUp } = React.useMemo(create, [create]);
    const edit = { label: t('alwaysOnLookAfter.editInAutomations'), onPress: nothing };
    return (
        <ItemGroup title={props.name} titleRole="label" description={props.withNeighbours ? t('alwaysOnLookAfter.whenItGoesDownLine') : undefined}>
            {props.withNeighbours ? <MachineResponseRow testID="specimen.tellYou" title={t('alwaysOnLookAfter.tellYou')} state={t('common.on')} tone="on"
                line={t('projects.deployments.monitoring.homeCheck.phoneAndDevices')} open={edit} /> : null}
            {props.withNeighbours ? <MachineResponseRow testID="specimen.investigate" title={t('alwaysOnLookAfter.investigate')} state={t('common.off')}
                line={t('alwaysOnLookAfter.investigateLine')} open={edit} /> : null}
            <MachineRepairRowView {...NAMES} online={online} read={read} press={press ?? null} onRetry={nothing} onSetUp={nothing} onTurnOff={nothing}
                onRestart={nothing} onReboot={nothing} onOpenSetup={settingUp ? nothing : null} />
        </ItemGroup>
    );
}
