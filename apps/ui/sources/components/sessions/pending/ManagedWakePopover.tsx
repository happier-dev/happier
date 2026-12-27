import * as React from 'react';
import { View } from 'react-native';
import type { ManagedWakeTargetV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import type { ManagedMachineV1 } from '@happier-dev/protocol/machines/managed/managedMachineV1';

import { AgentInputContentPopover } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionButtonRow } from '@/components/ui/lists/SectionButtonRow';
import { Icon } from '@/components/ui/icons/Icon';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import type { ManagedWakeProjection } from '@/sync/domains/pending/managedWakeProjection';
import { describeManagedAcquisitionRefusal } from '@/sync/ops/actions/managedAcquisitionFailureCopy';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { t } from '@/text';

type WakeNames = Readonly<{ controllerName: string; machineName: string; homeName: string; agentName: string }>;
type RecordedStart = Readonly<{
    target: ManagedWakeTargetV1 | null | undefined;
    machine: Pick<ManagedMachineV1, 'homeId' | 'id' | 'enrolledMachineId' | 'desired' | 'intentRevision' | 'startRefusal'> | null;
}>;

function describeRecordedStartRefusal(recordedStart: RecordedStart | undefined): string | null {
    const target = recordedStart?.target;
    const machine = recordedStart?.machine;
    if (!target || target.controller || target.origin.kind !== 'session-input' || !machine?.startRefusal
        || machine.homeId !== target.homeId || machine.id !== target.managedId
        || machine.enrolledMachineId !== target.enrolledMachineId || machine.desired !== 'stop') return null;

    // The Home can join the admitted Start or create its next revision. Withdrawing it advances one more revision.
    const revisionDelta = machine.intentRevision - target.expectedIntentRevision;
    if (revisionDelta !== 1 && revisionDelta !== 2) return null;
    return describeManagedAcquisitionRefusal(machine.startRefusal);
}

/** Copy only: native stages and pending custody remain the projection owner's facts. */
export function describeManagedWakeLabel(projection: ManagedWakeProjection, names: WakeNames, recordedStart?: RecordedStart): string {
    switch (projection.kind) {
        case 'loading': return t('common.loading');
        case 'waiting': return t('managedWake.waiting', { machine: names.machineName });
        case 'starting': return t('managedWake.starting', { machine: names.machineName });
        case 'connecting': return t('managedWake.connecting', { machine: names.machineName, home: names.homeName });
        case 'resuming': return t('managedWake.resuming');
        case 'resourceAbsent': return t('managedPower.resourceAbsent');
        case 'storageLost': return t('managedPower.volumeLost');
        case 'unknown': return t('managedWake.unknown', { machine: names.machineName });
        case 'deliveryUnknown': return t('managedWake.deliveryUnknown');
        case 'agentStartFailed': return describeStartFailure(projection, names, recordedStart);
        case 'unavailable': return t(projection.inputCustody === 'queued' ? 'managedWake.unavailable' : 'managedWake.deliveryUnknown');
    }
}

/** Which start failed: starting the machine (and why) is never reported as the Agent failing, or the reverse. */
function describeStartFailure(projection: ManagedWakeProjection, names: WakeNames, recordedStart?: RecordedStart): string {
    const machine = names.machineName;
    switch (projection.failureCode) {
        case 'managed_start_refused': return t('managedWake.startRefused', { machine });
        case 'managed_start_denied': return t('managedWake.startDenied', { machine });
        case 'managed_start_expired': return t('managedWake.startExpired', { machine });
        case 'managed_start_failed': return describeRecordedStartRefusal(recordedStart) ?? t('managedWake.startFailed', { machine });
        case 'runtime_start_failed': return projection.canRetryAgentStart
            ? t('managedWake.agentStartFailed', { machine, agent: names.agentName })
            : t('managedWake.agentFailed', { agent: names.agentName });
        // A predecessor row without a cause: say only what is known.
        default: return projection.canRetryAgentStart
            ? t('managedWake.agentStartFailed', { machine, agent: names.agentName })
            : t('managedWake.unavailable');
    }
}

/** The incumbent AgentInput overlay owns phone recomposition, anchoring and focus return. */
export function ManagedWakePopover(props: WakeNames & Readonly<{
    open: boolean;
    anchorRef: React.RefObject<React.ComponentRef<typeof View> | null>;
    projection: ManagedWakeProjection;
    recordedStart?: RecordedStart;
    controllerPresence: string;
    busy: boolean;
    onRequestClose: () => void;
    onOpenMachine: () => void;
    onOpenController: () => void;
    onCheckNow?: () => void;
    onRetry?: () => void;
    onResume?: () => void;
    onWithdraw?: () => void;
}>) {
    const progressing = ['starting', 'connecting', 'resuming'].includes(props.projection.kind);
    return <AgentInputContentPopover open={props.open} anchorRef={props.anchorRef} onRequestClose={props.onRequestClose}
        testID="session.managedWake.popover" content={props.open ? <>
            <ItemGroup>
                <Item title={props.machineName} subtitle={props.homeName} icon={<Icon name="desktop" />}
                    testID="session.managedWake.machine" onPress={() => { props.onRequestClose(); props.onOpenMachine(); }} />
                <Item title={props.controllerName} subtitle={props.controllerPresence} icon={<Icon name="desktop" />}
                    testID="session.managedWake.controller" onPress={() => { props.onRequestClose(); props.onOpenController(); }} />
                <Item title={describeManagedWakeLabel(props.projection, props, props.recordedStart)} titleLines={0} mode="info" showChevron={false}
                    testID={`session.managedWake.${props.projection.kind}.stage`}
                    subtitle={props.projection.observedAt === undefined ? undefined
                        : t('surfaceState.asOf', { time: formatAsOfTime(props.projection.observedAt) })}
                    subtitleLeading={progressing ? <ActivitySpinner size="small" /> : undefined} />
            </ItemGroup>
            <ItemGroup surface="none"><SectionButtonRow>
                {props.onRetry ? <RoundButton title={t('session.pendingActivation.actions.retry')} size="small" disabled={props.busy}
                    testID="session.managedWake.retry" onPress={props.onRetry} /> : null}
                {props.onResume ? <RoundButton title={t('session.pendingActivation.actions.resume')} size="small" disabled={props.busy}
                    testID="session.managedWake.resume" onPress={props.onResume} /> : null}
                {props.onWithdraw ? <RoundButton title={t('managedWake.withdraw')} size="small" display="inverted" disabled={props.busy}
                    testID="session.managedWake.withdraw" onPress={props.onWithdraw} /> : null}
                {props.onCheckNow ? <RoundButton title={t('managedMachines.inspect.checkNow')} size="small" display="inverted" disabled={props.busy}
                    testID="session.managedWake.checkNow" onPress={props.onCheckNow} /> : null}
            </SectionButtonRow>
            </ItemGroup>
        </> : null} />;
}
