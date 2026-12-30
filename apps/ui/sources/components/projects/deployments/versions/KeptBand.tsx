import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

const VISITORS = 20;

function Fact({ done, title, body, first, phone, children }: Readonly<{ done: boolean; title: string; body: string | null; first?: boolean; phone: boolean; children?: React.ReactNode }>) {
    const { theme } = useUnistyles();
    return (
        <View style={[styles.fact, phone ? styles.factPhone : null, first ? null : phone ? styles.under : styles.beside]}>
            <View style={styles.mark}>{done ? <Icon name="check" size={14} color={theme.colors.state.success.foreground} /> : <View style={styles.open} />}</View>
            <View style={styles.words}>
                <Text variant="label" emphasis="semiBold" style={styles.title}>{title}</Text>
                {body ? <Text variant="body" style={styles.quiet}>{body}</Text> : null}
            </View>
            {children}
        </View>
    );
}

/** What came of a choice, as three separate facts: it was made, who gets it now, and what is left in the code. */
export const KeptBand = React.memo(function KeptBand({ letter, byResults, chosenWhen, everybody, who, left, page, onTakeOut, phone }: Readonly<{
    letter: string;
    /** The test was started with "By the results", and they were clear. */
    byResults: boolean;
    chosenWhen: string;
    /** Nobody is left with another version. */
    everybody: boolean;
    who: string;
    /** Versions nobody gets any more; null when the version is a value that can be changed without a release. */
    left: number | null;
    /** It lies over the live page and stays there; an agent can write it into the code. */
    page?: Readonly<{ onMakePartOfCode?: () => void }>;
    onTakeOut?: () => void;
    phone: boolean;
}>) {
    return (
        <View testID="visitor-test.facts" style={styles.root}>
            <View style={[styles.band, phone ? styles.bandPhone : null]}>
                <Fact first done phone={phone} title={t(byResults ? 'visitorVersions.clearlyBetter' : 'visitorVersions.youChose', { version: letter })} body={byResults ? t('visitorVersions.clearlyBetterWhen') : chosenWhen} />
                <Fact done phone={phone} title={everybody ? t('visitorVersions.chosenTitle', { version: letter }) : t('visitorVersions.factSeen', { who })} body={t('visitorVersions.withoutRelease')}>
                    {everybody ? <View style={styles.dots} importantForAccessibility="no-hide-descendants" aria-hidden>{Array.from({ length: VISITORS }, (_, index) => <View key={index} style={styles.dot} />)}</View> : null}
                </Fact>
                {page ? <Fact done phone={phone} title={t('visitorVersions.staysOnPage')} body={t('visitorVersions.staysOnPageBody')}>
                    {page.onMakePartOfCode ? <RoundButton testID="visitor-test.partOfCode" size="small" display="secondary" title={t('visitorVersions.makePartOfCode')} onPress={page.onMakePartOfCode} /> : null}
                </Fact> : left === null ? <Fact done phone={phone} title={t('visitorVersions.valueStays', { version: letter })} body={t('visitorVersions.valueStaysBody')} />
                    : left > 0 ? <Fact done={false} phone={phone} title={left === 1 ? t('visitorVersions.oneLeftInCode') : t('visitorVersions.leftInCode', { count: left })} body={t(left === 1 ? 'visitorVersions.oneLeftInCodeBody' : 'visitorVersions.leftInCodeBody')}>
                        {onTakeOut ? <RoundButton testID="visitor-test.takeOut" size="small" title={t('visitorVersions.lookAtIt')} onPress={onTakeOut} /> : null}
                    </Fact> : null}
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s12 },
    band: { flexDirection: 'row', borderRadius: theme.borderRadius.xl, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill },
    bandPhone: { flexDirection: 'column' },
    fact: { flexGrow: 1, flexShrink: 1, flexBasis: 'auto', minWidth: 160, flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, padding: theme.space.s16 },
    factPhone: { flexGrow: 0, flexShrink: 0, paddingVertical: theme.space.s12, flexWrap: 'wrap', minWidth: 0 },
    beside: { borderLeftWidth: 1, borderLeftColor: theme.colors.border.divider },
    under: { borderTopWidth: 1, borderTopColor: theme.colors.border.divider },
    mark: { width: 14, alignItems: 'center', justifyContent: 'center' },
    open: { width: 7, height: 7, borderRadius: 4, backgroundColor: theme.colors.state.warning.foreground },
    words: { flexGrow: 1, flexShrink: 1, flexBasis: 170, minWidth: 0, alignItems: 'flex-start' },
    title: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
    dots: { flexDirection: 'row', flexWrap: 'wrap', gap: 3, width: 10 * 5 + 9 * 3 },
    dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: theme.colors.state.success.foreground },
}));
