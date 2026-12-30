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

/** Who works on it and how far it is, in one line above the message field. It opens Work. */
export const SessionWorkAgentsLine = React.memo(function SessionWorkAgentsLine({ line, onOpen }: Readonly<{ line: WorkAgentsLine; onOpen: () => void }>) {
    const { theme } = useUnistyles();
    const phone = useDeviceType() === 'phone';
    const { pieces } = line;
    const done = pieces ? t('stepIn.line.done', pieces) : null;
    const facts = phone ? line.facts.slice(0, PHONE_FACTS) : line.facts;
    return (
        <ComposerAuxiliaryFrame>
            <HappierPressable testID="session-work-line" onPress={onOpen}
                accessibilityLabel={[done, ...line.facts.map(fact => fact.text), t('stepIn.line.agents', { count: line.agents })].filter(Boolean).join(', ')}
                style={styles.line}>
                {pieces ? <CapacityRing size={18} strokeWidth={3} ratio={pieces.total > 0 ? pieces.done / pieces.total : 0}
                    color={theme.colors.text.primary} trackColor={theme.colors.border.default} />
                    : line.working ? <ActivitySpinner size={14} color={theme.colors.text.secondary} variant={WORK_STATUS_WORKING_SPINNER_VARIANT} /> : null}
                {done ? <Text variant="body" emphasis="semiBold" numberOfLines={1} style={styles.done}>{done}</Text> : null}
                <View style={[styles.facts, phone ? styles.factsPhone : null, done ? null : styles.factsAlone]}>
                    {facts.map(fact => <Text key={fact.key} variant="body" emphasis={fact.asks ? 'semiBold' : 'medium'} numberOfLines={1}
                        style={fact.asks ? styles.asks : styles.fact}>{fact.text}</Text>)}
                </View>
                {phone ? null : <Text variant="body" emphasis="medium" numberOfLines={1} style={styles.fact}>{t('stepIn.line.agents', { count: line.agents })}</Text>}
                <Icon name="caret-right" size={14} color={theme.colors.text.secondary} />
            </HappierPressable>
        </ComposerAuxiliaryFrame>
    );
});

const styles = StyleSheet.create(theme => ({
    line: {
        flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, minHeight: 44,
        paddingLeft: theme.space.s16, paddingRight: theme.space.s16,
        borderRadius: theme.borderRadius.lg, borderWidth: 1, borderColor: theme.colors.border.faint,
        backgroundColor: theme.colors.surface.tray, boxShadow: theme.colors.glass.castShadow,
    },
    done: { color: theme.colors.text.primary, fontVariant: ['tabular-nums'], flexShrink: 0 },
    // What does not fit is cut at the line's end, never wrapped: the line keeps its one height.
    facts: { flexDirection: 'row', flex: 1, minWidth: 0, gap: theme.space.s14, marginLeft: theme.space.s8, overflow: 'hidden' },
    factsPhone: { gap: theme.space.s10, marginLeft: theme.space.s6 },
    factsAlone: { marginLeft: 0 },
    fact: { color: theme.colors.text.secondary, flexShrink: 0 },
    asks: { color: theme.colors.state.attention.textForeground, flexShrink: 0 },
}));
