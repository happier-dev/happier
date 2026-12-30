import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { IconButton } from '@/components/ui/buttons/IconButton';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { describePieceAftermath, describePieceOutcome, type WorkPieceOutcome } from './useWorkPieceVerbs';
import { WorkFootTray } from './WorkFootTray';

/** What came of one press on several pieces: the count, why one didn't, and each one on demand. */
export function WorkPieceOutcomeTray(props: Readonly<{ outcome: WorkPieceOutcome; busy: boolean; onRetry: () => void; onUndo: () => void; onClose: () => void }>) {
    const { rows } = props.outcome;
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const [width, setWidth] = React.useState(0);
    const narrow = width < ACTIONS_BESIDE_MIN_WIDTH;
    const failed = rows.filter(({ status }) => status === 'failed');
    const missed = rows.filter(({ status }) => status === 'failed' || status === 'unknown').length;
    const undoes = props.outcome.verb === 'leave' && props.outcome.left !== undefined;
    const aftermath = describePieceAftermath(props.outcome);
    const reasons = [...new Set(failed.flatMap(({ why }) => why ?? []))];
    const actions = missed > 0 || undoes || rows.length > 1 ? (
        <View style={styles.actions}>
            {missed > 0 ? (
                <RoundButton testID="work-piece-outcome-retry" size="small" display="secondary" loading={props.busy}
                    title={t('stepIn.pieces.againFor', { count: missed })} onPress={props.onRetry} />
            ) : null}
            {undoes ? (
                <RoundButton testID="work-piece-outcome-undo" size="small" display="secondary" disabled={props.busy}
                    title={t('common.undo')} onPress={props.onUndo} />
            ) : null}
            {rows.length > 1 ? (
                <RoundButton testID="work-piece-outcome-each" size="small" display="inverted"
                    title={open ? t('stepIn.pieces.closeList') : t('stepIn.pieces.each')} onPress={() => setOpen(!open)} />
            ) : null}
        </View>
    ) : null;
    return (
        <WorkFootTray testID="work-piece-outcome" onWidth={setWidth} below={<>{open ? (
            <ScrollView testID="work-piece-outcome-list" style={styles.list} contentContainerStyle={styles.rows}>
                {rows.map(({ key, title, status, word, why }) => (
                    <View key={key} style={styles.row}>
                        <Icon name={status === 'ok' ? 'check' : status === 'failed' ? 'x' : status === 'unknown' ? 'question' : 'minus'} size={14}
                            color={status === 'failed' || status === 'unknown' ? theme.colors.state.warning.foreground : theme.colors.text.secondary} />
                        <View style={styles.words}>
                            <Text variant="body" numberOfLines={1} style={status === 'ok' ? styles.ok : null}>{title}</Text>
                            {reasons.length > 1 && why ? <Text variant="meta" style={styles.quiet}>{why}</Text> : null}
                        </View>
                        <Text variant="body" style={status === 'failed' || status === 'unknown' ? styles.failed : styles.quiet}>{word}</Text>
                    </View>
                ))}
            </ScrollView>
        ) : null}{narrow && actions ? <View style={styles.under}>{actions}</View> : null}</>}>
            <View style={styles.mark}>
                {missed > 0 ? <View style={styles.dot} /> : <Icon name="check-circle" size={16} color={theme.colors.state.success.foreground} />}
            </View>
            <View style={styles.words}>
                <Text variant="body" emphasis="semiBold" accessibilityLiveRegion="polite">{describePieceOutcome(props.outcome)}</Text>
                {reasons.length === 1 ? <Text variant="body" style={styles.quiet}>
                    {failed.length === 1 && rows.length > 1 ? `${failed[0]!.title}: ${reasons[0]}` : reasons[0]}
                </Text> : null}
                {aftermath ? <Text variant="body" style={styles.quiet}>{aftermath}</Text> : null}
            </View>
            {narrow ? null : actions}
            <IconButton testID="work-piece-outcome-close" iconName="x" variant="plain" accessibilityLabel={t('common.close')} onPress={props.onClose} />
        </WorkFootTray>
    );
}

/** Narrower than this, what can be done stands under the words (lab: on a phone). */
const ACTIONS_BESIDE_MIN_WIDTH = 480;

const styles = StyleSheet.create(theme => ({
    mark: { width: 16, alignItems: 'center' },
    dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: theme.colors.state.warning.foreground },
    words: { flex: 1, minWidth: 0 },
    actions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    under: { marginTop: theme.space.s8, paddingLeft: 26 },
    ok: { color: theme.colors.state.success.foreground },
    quiet: { color: theme.colors.text.secondary },
    failed: { color: theme.colors.state.warning.foreground },
    list: { maxHeight: 208, marginTop: theme.space.s8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.default },
    rows: { paddingTop: theme.space.s4, paddingRight: theme.space.s8 },
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s10, minHeight: 28 },
}));
