import * as React from 'react';
import { View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CardGrid } from '@/components/ui/cardGrid/CardGrid';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { useIsMobileLayoutWidth } from '@/components/sessions/layout/isMobileLayoutWidth';
import { useTranscriptRowLayoutMutation } from '@/components/sessions/transcript/measurement/TranscriptRowLayoutMutationContext';
import { joinList } from '@/utils/text/joinList';

import type { InvestigationRow } from './investigation';
import { InvestigationReplyCard, type InvestigationReplyActions } from './InvestigationReplyCard';

/** How every reply stands now, in one sentence each: what went out, what had an answer before, what is left to the person. */
export function describeInvestigationEnd(rows: readonly InvestigationRow[]): string {
    const named = (status: InvestigationRow['status'], unsent?: boolean) => {
        const names = [...new Set(rows.filter(row => row.status === status && row.statusBeforeTakeOut !== 'gone' && (unsent === undefined || (row.unsent === true) === unsent)).map(row => row.source.name))];
        return names.length > 0 ? { names: joinList(names), count: names.length } : null;
    };
    const sent = named('sent');
    const before = named('alreadyAnswered', true);
    const answered = named('alreadyAnswered', false);
    const yours = named('takenOut');
    return [sent && t('investigation.outNow', sent), before && t('investigation.outBefore', before),
        answered && t('investigation.outAnswered', answered),
        yours && t('investigation.outYours', yours)].filter(Boolean).join(' ');
}

/** A reply for each thing that was looked into, each sent alone or all that are left together. */
export function InvestigationReplies(props: Readonly<{
    rows: readonly InvestigationRow[];
    actions: InvestigationReplyActions;
    /** Who can read a Discussion post, by position, once its Home has said so. */
    audiences?: ReadonlyMap<number, string>;
    onSendAll: (positions: readonly number[]) => void;
}>) {
    const { rows, audiences } = props;
    const phone = useIsMobileLayoutWidth();
    const left = rows.filter(row => row.status === 'ready' && (row.source.kind !== 'discussion' || audiences?.has(row.position) === true));
    const open = rows.some(row => !['sent', 'alreadyAnswered', 'gone', 'takenOut', 'evidence', 'notice'].includes(row.status));
    const end = open ? '' : describeInvestigationEnd(rows);
    // The transcript holds a row at its tallest. The cards get shorter once they stand side by side, and as replies go out.
    const reportRowLayout = useTranscriptRowLayoutMutation();
    const lastHeight = React.useRef(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => {
        const { height } = event.nativeEvent.layout;
        if (height < lastHeight.current) reportRowLayout({ reason: 'content-change', sourceId: 'investigation.replies' });
        lastHeight.current = height;
    }, [reportRowLayout]);
    const sendAll = () => props.onSendAll(left.map(row => row.position));
    return (
        <View testID="investigation.replies" style={styles.replies} onLayout={onLayout}>
            <CardGrid columns={rows.length === 2 || rows.length === 4 ? 2 : 3}>
                {rows.map(row => (
                    <InvestigationReplyCard key={row.source.id} row={row} audience={audiences?.get(row.position)} actions={props.actions} />
                ))}
            </CardGrid>
            {left.length > 0 ? (
                <View style={styles.foot}>
                    {phone ? null : (
                        <Text variant="body" style={styles.quiet}>{t(left.length === 1 ? 'investigation.oneLeft' : 'investigation.each')}</Text>
                    )}
                    <RoundButton testID="investigation.send-all" size={phone ? 'large' : 'normal'} onPress={sendAll} style={phone ? styles.wide : undefined}
                        title={left.length === 1 ? t('investigation.sendIt') : left.length === 2 ? t('investigation.sendBoth')
                            : t('investigation.sendAll', { count: left.length })} />
                </View>
            ) : null}
            {end ? <Text testID="investigation.end" variant="body" accessibilityLiveRegion="polite" style={styles.end}>{end}</Text> : null}
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    replies: { gap: theme.space.s12 },
    foot: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: theme.space.s12 },
    wide: { flexGrow: 1 },
    quiet: { color: theme.colors.text.secondary },
    end: { color: theme.colors.text.primary, marginTop: theme.space.s4 },
}));
