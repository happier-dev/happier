import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { LookedAfterByChoiceRows } from '@happier-dev/plugin-ui/components';

import { MachineDownGroup, MachineLookedAfterHead } from '@/components/machines/page/MachineCaretaking';
import { MachineResponseRow } from '@/components/machines/page/MachineResponseRow';
import type { MachineCaretakingRead } from '@/components/machines/page/useMachineCaretaking';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { ICON_SIZE, Icon } from '@/components/ui/icons/Icon';
import { PageHeader } from '@/components/ui/layout/PageHeader';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { ItemList } from '@/components/ui/lists/ItemList';
import { t } from '@/text';

const MACHINE = 'vps-1';
const HOME = 'fathom-home';
const MINUTE = 60_000;
const nothing = () => undefined;

type LookedAfterState = Readonly<{ online: boolean; read: (now: number) => MachineCaretakingRead | null }>;
const said = (now: number, lookedAgo: number, downFor: number | null, told: boolean): MachineCaretakingRead => ({ readAt: now, observation: {
    watching: true, lastLookedAt: now - lookedAgo, downSince: downFor === null ? null : now - downFor, toldAt: told ? now - lookedAgo : null } });

const STATES: Readonly<Record<string, LookedAfterState>> = {
    watching: { online: true, read: now => said(now, 12_000, null, false) },
    /** Away for less than the Home waits before it counts as down. */
    offline: { online: false, read: now => said(now, 2 * MINUTE, null, false) },
    down: { online: false, read: now => said(now, 12_000, 3 * MINUTE, true) },
    'down-long': { online: false, read: now => said(now, 157 * MINUTE, 160 * MINUTE, true) },
    'down-not-told': { online: false, read: now => said(now, 12_000, 3 * MINUTE, false) },
    'older-home': { online: true, read: () => null },
};
export const MACHINE_LOOKED_AFTER_STATES = Object.keys(STATES);

/** "Looked after by" on the Machine page as the Home's watch goes (lab f-f1…f-f4), with fixture answers in place of the Home. */
export function MachineLookedAfterSpecimen(props: Readonly<{ state: string }>) {
    const { theme } = useUnistyles();
    const { online, read } = STATES[props.state] ?? STATES.watching!;
    const caretaking = React.useMemo(() => read(Date.now()), [read]);
    const edit = { label: t('alwaysOnLookAfter.editInAutomations'), onPress: nothing };
    return (
        <ItemList>
            <PageHeader title={MACHINE} description={`Specimen · ${props.state}`} />
            <MachineLookedAfterHead title={t('alwaysOnLookAfter.lookedAfterBy', { who: HOME })}
                line={t('alwaysOnLookAfter.lookedAfterByHomeLine', { machine: MACHINE })} caretaking={caretaking} online={online}
                action={<RoundButton size="small" display="secondary" title={t('projects.deployments.monitoring.addACheck')} onPress={nothing}
                    leading={<Icon name="plus" size={ICON_SIZE.sm} color={theme.colors.text.primary} />} />} />
            <MachineDownGroup caretaking={caretaking} online={online}>
                <MachineResponseRow testID="specimen.tellYou" title={t('alwaysOnLookAfter.tellYou')} state={t('common.on')} tone="on"
                    line={t('projects.deployments.monitoring.homeCheck.phoneAndDevices')} open={edit} />
                <MachineResponseRow testID="specimen.investigate" title={t('alwaysOnLookAfter.investigate')} state={t('common.off')}
                    line={t('alwaysOnLookAfter.investigateLine')} open={edit} />
            </MachineDownGroup>
            <ItemGroup title={t('alwaysOnLookAfter.whoLooksAfterIt')} titleRole="label" surface="none">
                <CorePluginUiPresentationScope>
                    <LookedAfterByChoiceRows offer={{ kind: 'selfHosted', homeName: HOME }} machines={[{ id: MACHINE, name: MACHINE, online }]}
                        canControlPower={false} alreadyLookedAfterByHome value={{ kind: 'home' }} onChange={nothing}
                        accessibilityLabel={t('alwaysOnLookAfter.whoLooksAfterIt')} />
                </CorePluginUiPresentationScope>
            </ItemGroup>
        </ItemList>
    );
}
