import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { ComposerAuxiliaryFrame } from '@/components/sessions/shell/view/ComposerAuxiliaryFrame';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { CapacityRing } from '@/components/ui/progress/CapacityRing';
import { Text } from '@/components/ui/text/Text';
import { WORK_STATUS_WORKING_SPINNER_VARIANT } from '@/components/work/status/workStatusTreatment';
import { t } from '@/text';
import { useDeviceType } from '@/utils/platform/responsive';

import type { WorkAgentsLine } from './workAgentsLine';

/** A phone names the two things that matter most; the rest stands in Work. */
const PHONE_FACTS = 2;

/** Results that wait for the person keep their place among a phone's facts, in few words where another stands beside them. */
function readPhoneFacts({ facts, resultsShort }: WorkAgentsLine): WorkAgentsLine['facts'] {
    if (resultsShort === null || facts.length < 2) return facts.slice(0, PHONE_FACTS);
    const others = facts.filter(fact => fact.key !== 'results').slice(0, PHONE_FACTS - 1);
    return facts.flatMap(fact => fact.key === 'results' ? [{ ...fact, text: resultsShort }] : others.includes(fact) ? [fact] : []);
}

/** Who works on it and how far it is, in one line above the message field. It opens Work; `stopAll` stands beside it. */
export const SessionWorkAgentsLine = React.memo(function SessionWorkAgentsLine({ line, onOpen, stopAll }: Readonly<{
    line: WorkAgentsLine; onOpen: () => void; stopAll?: React.ReactNode;
}>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const { pieces } = line;
    const done = pieces ? t('stepIn.line.done', pieces) : null;
    const facts = phone ? readPhoneFacts(line) : line.facts;
    return (
        <ComposerAuxiliaryFrame>
            <View style={styles.line}>
            <HappierPressable testID="session-work-line" onPress={onOpen}
                accessibilityLabel={[done, ...line.facts.map(fact => fact.text), t('stepIn.line.agents', { count: line.agents })].filter(Boolean).join(', ')}
                style={styles.open}>
                {pieces ? <CapacityRing size={18} strokeWidth={3} ratio={pieces.total > 0 ? pieces.done / pieces.total : 0}
                    color={theme.colors.text.primary} trackColor={theme.colors.border.default} />
                    : line.working ? <ActivitySpinner size={14} color={theme.colors.text.secondary} variant={WORK_STATUS_WORKING_SPINNER_VARIANT} /> : null}
                {done ? <Text variant="body" emphasis="semiBold" numberOfLines={1} style={styles.done}>{done}</Text> : null}
                <View style={[styles.facts, phone ? styles.factsPhone : null, done ? null : styles.factsAlone, stopAll ? styles.factsBesideStop : null]}>
                    {facts.map(fact => <Text key={fact.key} variant="body" emphasis={fact.asks ? 'semiBold' : 'medium'} numberOfLines={1}
                        style={fact.asks ? styles.asks : styles.fact}>{fact.text}</Text>)}
                </View>
                {phone || line.goesOnAfterStop || line.agents < 2 ? null : <Text variant="body" emphasis="medium" numberOfLines={1} style={styles.fact}>{t('stepIn.line.agents', { count: line.agents })}</Text>}
                <Icon name="caret-right" size={14} color={theme.colors.text.secondary} />
            </HappierPressable>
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
    done: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'], flexShrink: 0 },
    // What does not fit is cut at the line's end, never wrapped: the line keeps its one height.
    facts: { flexDirection: 'row', flex: 1, minWidth: 0, gap: theme.space.s14, marginLeft: theme.space.s8, overflow: 'hidden' },
    factsPhone: { gap: theme.space.s10, marginLeft: theme.space.s6 },
    factsAlone: { marginLeft: 0 },
    // The way into Work ends with the facts, so its arrow never points at the Stop beside it.
    factsBesideStop: { flexGrow: 0, flexShrink: 1, flexBasis: 'auto' },
    // The last letter reaches past its measured width; a line of text is cut there.
    fact: { color: theme.colors.text.secondary, flexShrink: 0, paddingRight: theme.space.s2 },
    asks: { color: theme.colors.state.attention.textForeground, flexShrink: 0 },
}));
