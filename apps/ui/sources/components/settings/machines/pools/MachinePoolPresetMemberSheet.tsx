import * as React from 'react';
import type { MachinePoolPresetMemberInputV1 } from '@happier-dev/protocol/machines/pools/v1';

import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { Modal } from '@/modal';
import { t } from '@/text';
import { ManagedFieldRow, type ManagedFieldRowModel } from '../managed/MachinePresetDetail';

const COUNT_CHOICES: readonly number[] = [1, 2, 3, 4, 5, 10];
const NONE = 0;
const OTHER_COUNT = '__other-count';

function countRow(input: Readonly<{ title: string; subtitle: string; value: number; onChange: (value: number) => void;
    /** With a highest count, none is a choice too and there is nothing else to type. */
    upTo?: number }>): ManagedFieldRowModel {
    const { upTo } = input;
    const offered = upTo === undefined ? COUNT_CHOICES : [NONE, ...COUNT_CHOICES.filter(value => value < upTo), upTo];
    const values = [...new Set([...offered, input.value])].sort((left, right) => left - right);
    return {
        title: input.title,
        subtitle: input.subtitle,
        value: String(input.value),
        choices: [...values.map((value) => ({ id: String(value), title: String(value) })),
            ...(upTo === undefined ? [{ id: OTHER_COUNT, title: t('machinePresets.otherLimit') }] : [])],
        onChange: async (id) => {
            const answer = id === OTHER_COUNT
                ? await Modal.prompt(input.title, input.subtitle, { defaultValue: String(input.value), inputType: 'numeric' }) : id;
            const value = Number(answer);
            if (answer?.trim() && Number.isSafeInteger(value) && value >= (upTo === undefined ? 1 : NONE)) input.onChange(value);
        },
    };
}

/** How many machines a Pool may start from a preset and how full each gets, with the member's own actions below. */
export function MachinePoolPresetMemberSheet(props: Readonly<{
    member: MachinePoolPresetMemberInputV1;
    /** A sandbox on the person's own computer takes one Session, so there is nothing to choose. */
    oneSession: boolean;
    /** What computers kept ready cost. Absent when the Home doesn't run this preset's computers. */
    keepReadyCost?: (count: number) => string;
    /** The other tiers it can move to. */
    tiers: readonly Readonly<{ tier: number; label: string }>[];
    onChange: (member: MachinePoolPresetMemberInputV1) => void;
    onMove: (tier: number) => void;
    onRemove: () => void;
    onClose: () => void;
}>) {
    const [member, setMember] = React.useState(props.member);
    const change = (patch: Partial<MachinePoolPresetMemberInputV1>) => {
        const next = { ...member, ...patch };
        setMember(next);
        props.onChange(next);
    };
    const act = (run: () => void) => () => { run(); props.onClose(); };
    const testID = 'settings.machinePools.editor.presetSheet';
    return <ItemList>
        <ItemGroup>
            <ManagedFieldRow testID={`${testID}.maximumMachines`} row={countRow({
                title: t('machinePresets.atMost'), subtitle: t('machinePools.maximumMachinesHelp'),
                value: member.maximumMachines, onChange: (maximumMachines) => change({ maximumMachines,
                    ...(member.keepReadyMachines ? { keepReadyMachines: Math.min(member.keepReadyMachines, maximumMachines) } : {}) }),
            })} />
            {props.keepReadyCost ? <ManagedFieldRow testID={`${testID}.keepReadyMachines`} row={countRow({
                title: t('machinePools.keepReady'),
                subtitle: member.keepReadyMachines ? props.keepReadyCost(member.keepReadyMachines) : t('machinePools.keepReadyHelp'),
                value: member.keepReadyMachines ?? NONE, upTo: member.maximumMachines,
                onChange: (count) => change({ keepReadyMachines: count || undefined }),
            })} /> : null}
            {props.oneSession ? <Item testID={`${testID}.sessionsPerMachine`} title={t('machinePools.sessionsPerMachine')}
                subtitle={t('machinePools.sessionsPerMachineSandbox')} detail="1" mode="info" showChevron={false} />
                : <ManagedFieldRow testID={`${testID}.sessionsPerMachine`} row={countRow({
                    title: t('machinePools.sessionsPerMachine'), subtitle: t('machinePools.sessionsPerMachineHelp'),
                    value: member.sessionsPerMachine, onChange: (sessionsPerMachine) => change({ sessionsPerMachine }),
                })} />}
        </ItemGroup>
        <ItemGroup>
            {props.tiers.map(({ tier, label }) => <Item key={tier} testID={`${testID}.tier.${tier}`}
                title={`${t('machinePools.moveTo')} ${label}`} showChevron={false} onPress={act(() => props.onMove(tier))} />)}
            <Item testID={`${testID}.${member.enabled ? 'pause' : 'resume'}`} showChevron={false}
                title={member.enabled ? t('machinePools.pauseMember') : t('machinePools.resumeMember')}
                onPress={() => change({ enabled: !member.enabled })} />
            <Item testID={`${testID}.remove`} title={t('machinePools.removeMember')} showChevron={false} onPress={act(props.onRemove)} />
        </ItemGroup>
    </ItemList>;
}
