import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';

import { weekWords } from './PageChoice';
import { PageWindow } from './PageWindow';

const COUNTS = [1, 2, 3, 4] as const;

/** The page it is about, and the ordinary composer under it. */
export const SayWhat = React.memo(function SayWhat({ host, page, versions, onVersions, onAnotherPage, example, children }: Readonly<{
    host: string | null;
    page: Readonly<{ path: string; title: string | null; visitorsPerWeek: number | null; picture?: string | null }> | null;
    /** How many designs to draw; null when one thing gets built. */
    versions: number | null;
    onVersions: (count: number) => void;
    onAnotherPage: () => void;
    /** What somebody could write; null once they have said it. */
    example: string | null;
    children: React.ReactNode;
}>) {
    const week = page ? weekWords(page) : null;
    return (
        <View style={styles.root}>
            {page ? (
                <View style={styles.page}>
                    <PageWindow host={host} path={page.path} picture={page.picture} active={false} />
                    <View style={styles.line}>
                        <Text variant="body" emphasis="semiBold" style={styles.name} numberOfLines={1}>{page.title ?? page.path}</Text>
                        {week ? <Text variant="body" style={styles.quiet} numberOfLines={1}>{week}</Text> : null}
                        <View style={styles.end}><TextLinkButton testID="new-change.another-page" size="body" label={t('pageChanges.anotherPage')} onPress={onAnotherPage} /></View>
                    </View>
                </View>
            ) : null}
            {children}
            <View style={styles.foot}>
                {versions === null ? null : (
                    <View style={styles.count}>
                        <Text variant="body" style={[styles.quiet, styles.countWords]}>{t('pageChanges.howManyVersions')}</Text>
                        <SegmentedTabBar testIDPrefix="new-change.versions" accessibilityLabel={t('pageChanges.howManyVersions')} presentation="segmented" segmentSizing="content"
                            tabs={COUNTS.map((count) => ({ id: String(count), label: String(count) }))} activeTabId={String(versions)} onSelectTab={(id) => onVersions(Number(id))} />
                    </View>
                )}
                {example === null ? null : <Text variant="body" style={[styles.quiet, styles.example]}>{t('pageChanges.forExample', { example })}</Text>}
            </View>
        </View>
    );
});

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s16, paddingTop: theme.space.s16, paddingBottom: theme.space.s40 },
    page: { width: '100%', maxWidth: 480, alignSelf: 'center', gap: theme.space.s10 },
    line: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: theme.space.s10 },
    end: { marginLeft: 'auto' },
    name: { color: theme.colors.text.primary, flexShrink: 1 },
    quiet: { color: theme.colors.text.secondary },
    foot: { alignItems: 'center', gap: theme.space.s16 },
    countWords: { flexShrink: 0 },
    count: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12 },
    example: { textAlign: 'center' },
}));
