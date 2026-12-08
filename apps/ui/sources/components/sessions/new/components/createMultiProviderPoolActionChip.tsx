import type { MultiProviderPoolV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';

import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX, AGENT_INPUT_MENU_ICON_SIZE_PX } from '@/components/sessions/agentInput/definitions/agentInputChipIconMetrics';
import { AgentInputRailChip } from '@/components/sessions/agentInput/definitions/agentInputChipRowReach';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

const CHIP_KEY = 'new-session-multi-provider-pool';
const DEFAULT = 'account-default';
const NONE = 'none';
const optionId = (id: string) => `pool:${id}`;

/** Local draft selection. Only the ID crosses into the Session start Action. */
export function createMultiProviderPoolActionChip(props: Readonly<{
    pools: readonly MultiProviderPoolV1[];
    selectedPoolId: string | null | undefined;
    defaultPoolId: string | null;
    openSettings?(): void;
    onChange(id: string | null | undefined): void;
}>): AgentInputExtraActionChip {
    const title = t('multiProviderPools.choosePool');
    const choose = (id: string | null | undefined) => () => props.onChange(id);
    const selectedOptionId = props.selectedPoolId === undefined ? DEFAULT : props.selectedPoolId === null ? NONE : optionId(props.selectedPoolId);
    const active = props.pools.find(pool => pool.id === props.selectedPoolId);
    const accountDefault = props.pools.find(pool => pool.id === props.defaultPoolId);
    const label = props.selectedPoolId === undefined ? t('multiProviderPools.automatic')
        : props.selectedPoolId === null ? t('multiProviderPools.none') : active?.label ?? t('multiProviderPools.missingPool');
    return {
        key: CHIP_KEY,
        placement: { id: CHIP_KEY, title, icon: 'stack', defaultPlacement: 'overflow' },
        collapsedOptionsPopover: {
            presentation: 'list', title, label,
            icon: tint => <Icon name="stack" size={AGENT_INPUT_MENU_ICON_SIZE_PX} color={tint} />,
            rootStep: { id: CHIP_KEY, title, sections: [{ id: 'choices', kind: 'static', options: [
                { id: DEFAULT, label: t('multiProviderPools.automatic'), subtitle: accountDefault?.label, onSelect: choose(undefined) },
                { id: NONE, label: t('multiProviderPools.none'), onSelect: choose(null) },
                ...props.pools.map(pool => ({ id: optionId(pool.id), label: pool.label, onSelect: choose(pool.id) })),
                ...(props.openSettings ? [{ id: 'settings', label: t('multiProviderPools.manage'), onSelect: props.openSettings }] : []),
            ] }] },
            selectedOptionId,
            onSelect: () => {}, // The selection-list item's handler owns each deliberate choice.
        },
        render: ctx => <AgentInputRailChip
            ref={ctx.chipAnchorRef} testID="new-session-multi-provider-pool-chip" style={ctx.chipStyle}
            accessibilityRole="button" accessibilityLabel={`${title} · ${label}`}
            onPress={() => ctx.toggleCollapsedPopover?.(CHIP_KEY)}>
            <Icon name="stack" size={AGENT_INPUT_CHIP_ICON_SIZE_PX} color={ctx.iconColor} />
            {ctx.showLabel && <Text numberOfLines={1} style={ctx.textStyle}>{label}</Text>}
        </AgentInputRailChip>,
    };
}
