import * as React from 'react';

import type { AgentInputExtraActionChip } from '@/components/sessions/agentInput/agentInputContracts';
import type { AgentInputContentPopoverRenderArgs } from '@/components/sessions/agentInput/components/AgentInputContentPopover';
import { AgentInputPopoverSurface } from '@/components/sessions/agentInput/components/AgentInputPopoverSurface';
import { AgentInputChipLabel } from '@/components/sessions/agentInput/components/AgentInputChipLabel';
import { getNewSessionOptionsActionChipPlacement } from '@/components/sessions/agentInput/definitions/agentInputActionChipPlacements';
import { AGENT_INPUT_CHIP_ICON_SIZE_PX, AGENT_INPUT_CHIP_ICON_STYLE, AGENT_INPUT_MENU_ICON_SIZE_PX } from '@/components/sessions/agentInput/definitions/agentInputChipIconMetrics';
import { AgentInputRailChip } from '@/components/sessions/agentInput/definitions/agentInputChipRowReach';
import { LeveledSettingsBeforeStart, leveledSettingsSetForStart, type LeveledSettingsOfStart } from '@/components/settings/levels/LeveledSettingsBeforeStart';
import { LeveledSettingPlacesContext } from '@/components/settings/levels/leveledSettingPlaces';
import { OFFERED_LEVELED_SETTING_IDS } from '@/components/settings/levels/offeredLeveledSettings';
import { useOpenTeamDefaults } from '@/components/settings/teams/defaults/useOpenTeamDefaults';
import { Icon } from '@/components/ui/icons/Icon';
import { PhoneSheetPushContext, usePhoneSheetPush, type PhoneSheetPushStack } from '@/components/ui/popover/phoneSheetPush';
import { normalizeNodeForView } from '@/components/ui/rendering/normalizeNodeForView';
import { useLeveledSettingGroupNames } from '@/hooks/settings/useLeveledSettingGroupNames';
import { t } from '@/text';

export const NEW_SESSION_OPTIONS_CHIP_KEY = 'new-session-options';

const MAX_WIDTH_PX = 440;
const MAX_HEIGHT_PX = 640;

type OptionsChipParams = Readonly<{
    start: LeveledSettingsOfStart;
    serverId: string;
    /** Why a choice can't reach where this would start. */
    refusal?: string | null;
    /** Opens the Preset this start begins with, for a person whose Preset it is. */
    openPreset?: () => void;
}>;

/** The open list. Where a value can be changed for good is read only while somebody looks. */
function BeforeStartPicker(props: OptionsChipParams & Pick<AgentInputContentPopoverRenderArgs, 'maxHeight' | 'presentation' | 'requestClose'>) {
    const { openPreset, requestClose, start } = props;
    const { declared } = start;
    const settingIds = React.useMemo(() => [...OFFERED_LEVELED_SETTING_IDS, ...(declared ?? []).flatMap(({ settings }) => settings.map(({ id }) => id))], [declared]);
    const groupNames = useLeveledSettingGroupNames(start.scope ?? null, start.context, settingIds);
    const openTeam = useOpenTeamDefaults(props.serverId, start.context.primaryTeamId);
    const places = React.useMemo(() => {
        const leave = (go: (() => void) | undefined) => go && (() => { requestClose(); go(); });
        return { openTeam: leave(openTeam), openPreset: leave(openPreset), onLeave: requestClose };
    }, [openPreset, openTeam, requestClose]);
    const [all, setAll] = React.useState(false);
    // A phone gives each list its own Back row, which also names it.
    const pushStack = React.useContext(PhoneSheetPushContext);
    const pushes = props.presentation === 'sheet' && pushStack !== null;
    const list = (whole: boolean, maxHeight: number) => <LeveledSettingPlacesContext.Provider value={places}>
        <LeveledSettingsBeforeStart {...start} groupNames={groupNames} refusal={props.refusal} all={whole} onAllChange={setAll} named={pushes} maxHeight={maxHeight} />
    </LeveledSettingPlacesContext.Provider>;
    return <>
        {pushes && pushStack ? <AllOptionsPush stack={pushStack} open={all} onBack={() => setAll(false)} render={maxHeight => list(true, maxHeight)} /> : null}
        {list(all && !pushes, props.maxHeight)}
    </>;
}

function AllOptionsPush(props: Readonly<{ stack: PhoneSheetPushStack; open: boolean; onBack: () => void; render: (maxHeight: number) => React.ReactNode }>) {
    usePhoneSheetPush({
        stack: props.stack, open: props.open, title: t('leveledSettings.start.all'), onRequestClose: props.onBack,
        render: ({ maxHeight }) => <AgentInputPopoverSurface testID="before-start-all" maxHeight={maxHeight} scrollEnabled={false}>
            {props.render(maxHeight)}
        </AgentInputPopoverSurface>,
    });
    return null;
}

/** "Options" in the composer's +: how many settings somebody chose for this start, and what they will do. */
export function createNewSessionOptionsChip(params: OptionsChipParams): AgentInputExtraActionChip {
    const title = t('leveledSettings.start.options');
    const count = leveledSettingsSetForStart(params.start).length;
    const value = count > 0 ? t('leveledSettings.start.set', { count }) : undefined;
    const label = value ? `${title} · ${value}` : title;
    // A choice made for a computer stays reachable, so it can be taken back.
    const refused = params.refusal && Object.keys(params.start.settings ?? {}).length === 0 ? params.refusal : undefined;
    const menuIcon = (tint: string) => normalizeNodeForView(<Icon name="gear" size={AGENT_INPUT_MENU_ICON_SIZE_PX} color={tint} />);
    return {
        key: NEW_SESSION_OPTIONS_CHIP_KEY,
        controlId: 'options',
        placement: getNewSessionOptionsActionChipPlacement(),
        ...(refused ? {
            collapsedAction: ({ tint }) => ({ id: NEW_SESSION_OPTIONS_CHIP_KEY, label: title, subtitle: refused, disabled: true, icon: menuIcon(tint), onPress: () => {} }),
        } : { collapsedContentPopover: {
            title,
            label: title,
            ...(value ? { fieldValue: value, accessibilityLabel: label } : {}),
            icon: menuIcon,
            renderContent: args => <BeforeStartPicker {...params} maxHeight={args.maxHeight} presentation={args.presentation} requestClose={args.requestClose} />,
            header: { title: t('leveledSettings.start.title'), placement: 'label' },
            // The panel shortens under the pointer when a line or list closes, so leaving it must not close it.
            openOnHover: false,
            maxHeightCap: MAX_HEIGHT_PX,
            maxWidthCap: MAX_WIDTH_PX,
            scrollEnabled: false,
        } }),
        render: ({ chipStyle, iconColor, showLabel, textStyle, countTextStyle, chipAnchorRef, toggleCollapsedPopover }) => (
            <AgentInputRailChip ref={chipAnchorRef} testID={`${NEW_SESSION_OPTIONS_CHIP_KEY}-chip`} accessibilityLabel={label}
                disabled={refused !== undefined} webAttributes={refused ? { title: refused } : undefined}
                onPress={() => toggleCollapsedPopover?.(NEW_SESSION_OPTIONS_CHIP_KEY)} style={chipStyle}>
                {normalizeNodeForView(<Icon name="gear" size={AGENT_INPUT_CHIP_ICON_SIZE_PX} color={iconColor} style={AGENT_INPUT_CHIP_ICON_STYLE} />)}
                {showLabel ? <AgentInputChipLabel label={label} textStyle={textStyle} countTextStyle={countTextStyle} /> : null}
            </AgentInputRailChip>
        ),
    };
}
