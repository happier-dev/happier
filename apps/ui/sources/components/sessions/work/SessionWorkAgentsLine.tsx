import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ComposerAuxiliaryFrame } from '@/components/sessions/shell/view/ComposerAuxiliaryFrame';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { HelpTextSideContext } from '@/components/ui/overlays/helpTextSide';
import { Tooltip } from '@/components/ui/overlays/Tooltip';
import { CapacityRing } from '@/components/ui/progress/CapacityRing';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text } from '@/components/ui/text/Text';
import { WORK_STATUS_WORKING_SPINNER_VARIANT, workStatusGlyphColor } from '@/components/work/status/workStatusTreatment';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import type { WorkAgentsLine, WorkAgentsName } from './workAgentsLine';
import type { WorkItem } from './workProjection';

/** A phone names the two things that matter most; the rest stands in Work. */
const PHONE_FACTS = 2;

/** Results that wait for the person keep their place among a phone's facts, in few words where another stands beside them. */
function readPhoneFacts({ facts, resultsShort }: WorkAgentsLine): WorkAgentsLine['facts'] {
    if (resultsShort === null || facts.length < 2) return facts.slice(0, PHONE_FACTS);
    const others = facts.filter(fact => fact.key !== 'results').slice(0, PHONE_FACTS - 1);
    return facts.flatMap(fact => fact.key === 'results' ? [{ ...fact, text: resultsShort }] : others.includes(fact) ? [fact] : []);
}

/** How a named helper stands, before its name (lab agents-at-work, story 2). Whoever works has no mark. */
function NameMark({ item, standing }: WorkAgentsName) {
    const { theme } = useUnistyles();
    if (standing === 'question' || standing === 'needsYou') return <StatusDot color={workStatusGlyphColor(theme.colors, 'attention')} size={7} />;
    if (standing === 'back') return <Icon name="check-circle" size={16} color={theme.colors.state.success.foreground} />;
    const icon: IconName | null = standing === 'paused' ? 'pause' : standing === 'waiting' ? item.status.bucket === 'offline' ? 'cloud-slash' : 'circle' : null;
    return icon ? <Icon name={icon} size={14} color={theme.colors.text.secondary} /> : null;
}

function HelperName({ item, standing, onOpen }: WorkAgentsName & Readonly<{ onOpen: (item: WorkItem) => void }>) {
    const { theme } = useUnistyles();
    const words = t('sessionWork.row.a11y', { title: item.title, status: item.doing ?? item.status.word });
    return <Tooltip label={words} focusable={false}>
        <HappierPressable testID={`session-work-line-name:${item.key}`} onPress={() => onOpen(item)} accessibilityLabel={words}
            style={({ hovered, pressed }) => [styles.name, hovered || pressed ? { backgroundColor: theme.colors.surface.pressedOverlay } : null]}>
            {({ hovered }) => <>
                <NameMark item={item} standing={standing} />
                <Text variant="body" emphasis="medium" numberOfLines={1} style={[styles.nameText, hovered ? { color: theme.colors.text.primary } : null]}>{item.title}</Text>
            </>}
        </HappierPressable>
    </Tooltip>;
}

function Facts({ facts }: Readonly<{ facts: WorkAgentsLine['facts'] }>) {
    return <>{facts.map(fact => <Text key={fact.key} variant="body" emphasis={fact.asks ? 'semiBold' : 'medium'} numberOfLines={1}
        style={fact.asks ? styles.asks : styles.fact}>{fact.text}</Text>)}</>;
}

/**
 * Who works on it and how far it is, in one line above the message field. It opens Work; `stopAll` stands beside it.
 * Beside a phone there is room for names: each opens that helper, and those that don't fit are left out whole.
 */
export const SessionWorkAgentsLine = React.memo(function SessionWorkAgentsLine({ line, onOpen, onOpenItem, stopAll }: Readonly<{
    line: WorkAgentsLine; onOpen: () => void; onOpenItem: (item: WorkItem) => void; stopAll?: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const { pieces } = line;
    const named = phone ? null : line.named;
    const done = pieces ? t('stepIn.line.done', pieces) : null;
    const facts = named?.before ?? (phone ? readPhoneFacts(line) : line.facts);
    const agents = t('stepIn.line.agents', { count: line.agents });
    const end = <>
        {named?.asks.length ? <Facts facts={named.asks} /> : phone || line.goesOnAfterStop || line.agents < 2 ? null : <Text variant="body" emphasis="medium" numberOfLines={1} style={styles.fact}>{agents}</Text>}
        <Icon name="caret-right" size={14} color={theme.colors.text.secondary} />
    </>;
    return (
        <ComposerAuxiliaryFrame>
            <View style={styles.line}>
            <HappierPressable testID="session-work-line" onPress={onOpen}
                accessibilityLabel={[done, ...line.facts.map(fact => fact.text), agents].filter(Boolean).join(', ')}
                style={[styles.open, named ? styles.openBeforeNames : null]}>
                {pieces ? <CapacityRing size={18} strokeWidth={3} ratio={pieces.total > 0 ? pieces.done / pieces.total : 0}
                    color={theme.colors.text.primary} trackColor={theme.colors.border.default} />
                    : line.working ? <ActivitySpinner size={14} color={theme.colors.text.secondary} variant={WORK_STATUS_WORKING_SPINNER_VARIANT} /> : null}
                {done ? <Text variant="body" emphasis="semiBold" numberOfLines={1} style={styles.done}>{done}</Text> : null}
                {named && facts.length === 0 ? null : <View style={[styles.facts, phone ? styles.factsPhone : null, done ? null : styles.factsAlone, stopAll || named ? styles.factsOwnWidth : null]}>
                    <Facts facts={facts} />
                </View>}
                {named ? null : end}
            </HappierPressable>
            {named ? <>
                <HelpTextSideContext.Provider value="above"><View style={styles.names}>
                    {named.names.map(name => <HelperName key={name.item.key} {...name} onOpen={onOpenItem} />)}
                </View></HelpTextSideContext.Provider>
                <HappierPressable testID="session-work-line-agents" onPress={onOpen}
                    accessibilityLabel={[...named.asks.map(fact => fact.text), agents].join(', ')} style={styles.openAfterNames}>
                    <Facts facts={named.after} />
                    {stopAll ? null : <View style={styles.room} />}
                    {end}
                </HappierPressable>
            </> : null}
            {stopAll ? <View>{stopAll}</View> : null}
            </View>
        </ComposerAuxiliaryFrame>
    );
});

const styles = StyleSheet.create(theme => ({
    line: {
        flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, minHeight: 44, paddingRight: theme.space.s16,
        borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.border.faint,
        backgroundColor: theme.colors.surface.tray, boxShadow: theme.colors.glass.castShadow,
    },
    open: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 42, paddingLeft: theme.space.s16 },
    // Names give way first, so what is said before them is never cut for one.
    openBeforeNames: { flexGrow: 0, flexShrink: 1, flexBasis: 'auto' },
    openAfterNames: { flexGrow: 1, flexShrink: 0, flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 42 },
    room: { flexGrow: 1 },
    // A name that doesn't fit goes to the next row, which is outside the line: none is cut in the middle.
    names: { flexDirection: 'row', flexWrap: 'wrap', flexShrink: 1000, minWidth: 0, height: 28, overflow: 'hidden', columnGap: theme.space.s2 },
    name: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s6, height: 28, paddingHorizontal: theme.space.s8, borderRadius: theme.borderRadius.sm },
    nameText: { color: theme.colors.text.secondary, maxWidth: 170 },
    done: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'], flexShrink: 0 },
    // What does not fit is cut at the line's end, never wrapped: the line keeps its one height.
    facts: { flexDirection: 'row', flex: 1, minWidth: 0, gap: theme.space.s14, marginLeft: theme.space.s8, overflow: 'hidden' },
    factsPhone: { gap: theme.space.s10, marginLeft: theme.space.s6 },
    factsAlone: { marginLeft: 0 },
    // Beside a Stop the way into Work ends with the facts, so its arrow never points at the Stop beside it.
    factsOwnWidth: { flexGrow: 0, flexShrink: 1, flexBasis: 'auto' },
    // The last letter reaches past its measured width; a line of text is cut there.
    fact: { color: theme.colors.text.secondary, flexShrink: 0, paddingRight: theme.space.s2 },
    asks: { color: theme.colors.state.attention.textForeground, flexShrink: 0 },
}));
