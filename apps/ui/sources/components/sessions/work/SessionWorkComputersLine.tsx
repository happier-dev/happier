import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';

import { useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import { useThisComputerMachineId } from '@/components/machines/add/useMachineAddPaths';
import { resolveMachineKindGlyph } from '@/components/machines/machineKindGlyph';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldErrorText } from '@/components/ui/forms/FieldTextInput';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { FloatingOverlay } from '@/components/ui/overlays/FloatingOverlay';
import { Popover } from '@/components/ui/popover';
import { Text } from '@/components/ui/text/Text';
import { resolveSessionMachineId } from '@/sync/domains/session/external/resolveSessionMachineId';
import { useMachineDisplayNamesById, useServerScopedMachine, useSessionSelector } from '@/sync/store/hooks';
import { t } from '@/text';

import { useSessionWorkSources } from './sessionWorkSources';
import { useWorkLimit } from './useWorkLimit';
import { readWorkComputers, type WorkComputers } from './workComputers';
import type { WorkProjection } from './workProjection';
import { useWorkStops } from './workStops';

type Limit = ReturnType<typeof useWorkLimit>;

/** With more computers than this their names need the room their icons take. */
const ICONS_UP_TO = 4;
const WINDOW_WIDTH_PX = 300;

/**
 * Where a larger job works: each computer with one dot for every agent at work there, and how many may work at once.
 * On the page it is one line over the Board; in a pane and on a phone one row that opens both.
 */
export const SessionWorkComputersLine = React.memo(function SessionWorkComputersLine(props: Readonly<{ projection: WorkProjection; size: 'pane' | 'page' }>) {
    const { projection } = props;
    const sources = useSessionWorkSources();
    const { lead } = useWorkStops();
    const leadMachineId = useSessionSelector(sources?.sessionId ?? '', sources?.serverId, session => session && resolveSessionMachineId(session.metadata));
    const at = React.useMemo(() => readWorkComputers(projection, leadMachineId), [leadMachineId, projection]);
    const limit = useWorkLimit(lead, sources?.workLimit ?? null);
    if (at.working === 0 && limit.limit === null) return null;
    return <WorkComputersLine {...props} at={at} limit={limit} serverId={sources?.serverId ?? undefined} />;
});

/** The line itself, from what is known. */
export function WorkComputersLine(props: Readonly<{ size: 'pane' | 'page'; at: WorkComputers; limit: Limit; serverId?: string }>) {
    const { theme } = useUnistyles();
    const { at, limit, serverId } = props;
    const names = useMachineDisplayNamesById(at.computers.map(({ machineId }) => machineId), { serverId });
    const anchor = React.useRef<View>(null);
    const [open, setOpen] = React.useState(false);
    const computers = at.computers.flatMap(computer => {
        const name = names[computer.machineId];
        return name ? [{ ...computer, name }] : [];
    });
    const window = open ? (
        <Popover open anchorRef={anchor} boundaryRef={null} placement="auto-vertical" phonePresentation="sheet" accessibilityLabel={t('sessionWork.computers.title')} gap={8}
            edgePadding={{ horizontal: 8, vertical: 8 }} portal={{ web: true, native: true, matchAnchorWidth: false, anchorAlign: 'end' }} maxWidthCap={WINDOW_WIDTH_PX} onRequestClose={() => setOpen(false)}>
            {({ maxHeight, maxWidth, presentation }) => <FloatingOverlay maxHeight={maxHeight} surfaceChrome="theme" containerStyle={presentation === 'sheet' ? undefined : { width: Math.min(maxWidth, WINDOW_WIDTH_PX) }}>
                <View testID="session-work-computers-window" style={styles.window}>
                    <View style={styles.atOnce}>
                        <LimitStepper working={at.working} limit={limit} large />
                        <Text variant="body" style={styles.quiet}>{t('sessionWork.computers.atOnce')}</Text>
                    </View>
                    <RoundButton size="small" display="secondary" selected={limit.limit === null} leading={limit.limit === null ? <Icon name="check" size={14} /> : undefined} title={t('sessionWork.computers.asMany')} testID="session-work-computers-as-many"
                        disabled={limit.set === undefined} onPress={() => limit.set?.(null)} />
                    <Text variant="meta" style={styles.quiet}>{t('sessionWork.computers.note')}</Text>
                    {limit.problem === null ? null : <FieldErrorText>{limit.problem}</FieldErrorText>}
                    {props.size === 'page' ? null : <View style={styles.list}>
                        {computers.map(computer => <Computer key={computer.machineId} {...computer} serverId={serverId} icon row />)}
                    </View>}
                </View>
            </FloatingOverlay>}
        </Popover>
    ) : null;
    if (props.size === 'pane') return (
        <View ref={anchor} collapsable={false}>
            <HappierPressable accessibilityRole="button" testID="session-work-computers" onPress={() => setOpen(value => !value)} style={({ hovered }) => [styles.row, hovered ? styles.rowHovered : null]}>
                <Icon name="desktop" size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
                <Text variant="body" numberOfLines={1} style={styles.rowText}>{limit.limit !== null ? t('sessionWork.computers.atMostAtOnce', { n: String(limit.limit) })
                    : at.computers.length === 0 ? t('sessionWork.computers.working', { agents: String(at.working) })
                    : at.computers.length === 1 ? t('sessionWork.computers.onOneComputer', { agents: String(at.working) })
                    : t('sessionWork.computers.onComputers', { agents: String(at.working), computers: String(at.computers.length) })}</Text>
                <Icon name="caret-right" size={14} color={theme.colors.text.secondary} />
            </HappierPressable>
            {window}
        </View>
    );
    return (
        <View testID="session-work-computers" accessibilityLabel={t('sessionWork.computers.label')} style={styles.line}>
            <View style={styles.computers}>
                {computers.map(computer => <Computer key={computer.machineId} {...computer} serverId={serverId} icon={computers.length <= ICONS_UP_TO} />)}
            </View>
            <Text variant="body" numberOfLines={1} style={styles.quiet}>{limit.limit === null ? t('sessionWork.computers.asMany')
                : at.working > limit.limit ? t('sessionWork.computers.stillWork', { n: String(at.working) }) : t('sessionWork.computers.atMost')}</Text>
            <LimitStepper working={at.working} limit={limit} />
            {limit.set === undefined ? null : <View ref={anchor} collapsable={false}>
                <RoundButton size="small" display="secondary" title={t('sessionWork.computers.change')} testID="session-work-computers-change" onPress={() => setOpen(value => !value)} />
                {window}
            </View>}
            {limit.problem === null || open ? null : <FieldErrorText>{limit.problem}</FieldErrorText>}
        </View>
    );
}

/** Without a limit it starts from how many are at work. */
function LimitStepper(props: Readonly<{ working: number; limit: Limit; large?: boolean }>) {
    const { limit, set } = props.limit;
    const shown = limit ?? props.working;
    const figure = <Text variant={props.large ? 'title' : 'body'} emphasis="semiBold" accessibilityLiveRegion="polite" testID="session-work-computers-limit"
        style={props.large ? styles.largeFigure : styles.figure}>{String(shown)}</Text>;
    if (set === undefined) return figure;
    return (
        <View style={styles.stepper}>
            <IconButton iconName="minus" variant="plain" size={32} iconSize={16} accessibilityLabel={t('sessionWork.computers.fewer')} testID="session-work-computers-fewer" disabled={shown <= 1} onPress={() => set(shown - 1)} />
            {figure}
            <IconButton iconName="plus" variant="plain" size={32} iconSize={16} accessibilityLabel={t('sessionWork.computers.more')} testID="session-work-computers-more" onPress={() => set(shown + 1)} />
        </View>
    );
}

function Computer(props: Readonly<{ machineId: string; name: string; working: number; serverId?: string; icon: boolean; row?: boolean }>) {
    const { theme } = useUnistyles();
    const router = useDestinationRouter();
    const thisComputer = useThisComputerMachineId() === props.machineId;
    const platform = useServerScopedMachine(props.serverId, props.machineId, machine => machine?.metadata?.platform);
    return (
        <HappierPressable accessibilityRole="button" accessibilityLabel={t('sessionWork.computers.atWork', { computer: props.name, n: String(props.working) })} testID={`session-work-computer:${props.machineId}`}
            onPress={() => router.push(machinePageHref({ door: 'rail', target: { machineId: props.machineId, serverId: props.serverId } }) as never)}
            style={({ hovered }) => [styles.computer, hovered ? styles.computerHovered : null, props.row ? styles.computerRow : null]}>
            {props.icon ? <Icon name={resolveMachineKindGlyph({ isThisComputer: thisComputer, platform })} size={16} color={theme.colors.text.secondary} /> : null}
            <Text variant="body" emphasis="medium" numberOfLines={1} style={styles.name}>{props.name}</Text>
            <View style={styles.dots}>{Array.from({ length: props.working }, (_, index) => <View key={index} style={styles.dot} />)}</View>
        </HappierPressable>
    );
}

const styles = StyleSheet.create((theme) => ({
    line: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 46, marginHorizontal: -theme.space.s24, marginBottom: -theme.space.s16, paddingHorizontal: theme.space.s24, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    computers: { flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginLeft: -9 },
    computer: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 32, paddingHorizontal: 9, borderRadius: 9, maxWidth: '100%' },
    computerHovered: { backgroundColor: theme.colors.surface.inset },
    computerRow: { marginHorizontal: -9 },
    name: { color: theme.colors.text.primary, flexShrink: 1 },
    dots: { flexDirection: 'row', flexWrap: 'wrap', flexShrink: 1, gap: 3 },
    dot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
    stepper: { flexDirection: 'row', alignItems: 'center', gap: 2 },
    figure: { minWidth: 30, textAlign: 'center', fontVariant: ['tabular-nums'], color: theme.colors.text.primary },
    largeFigure: { minWidth: 44, textAlign: 'center', fontVariant: ['tabular-nums'], color: theme.colors.text.primary },
    row: { flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 42, paddingHorizontal: 12, borderRadius: 12, backgroundColor: theme.colors.surface.inset },
    rowHovered: { opacity: 0.8 },
    rowText: { flex: 1, minWidth: 0, color: theme.colors.text.primary },
    window: { padding: theme.space.s16, gap: theme.space.s12, alignItems: 'flex-start' },
    atOnce: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, marginLeft: -8 },
    list: { alignSelf: 'stretch', paddingTop: theme.space.s8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
}));
