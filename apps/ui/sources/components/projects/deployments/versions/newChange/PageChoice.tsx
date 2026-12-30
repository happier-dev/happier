import * as React from 'react';
import { Pressable, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { CompactSearchField } from '@/components/ui/forms/CompactSearchField';
import { Icon } from '@/components/ui/icons/Icon';
import { MiddleEllipsisText } from '@/components/ui/text/MiddleEllipsisText';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { DeploymentPages } from '../useDeploymentPages';
import { PageWindow } from './PageWindow';
import { searchPages, typedPagePath } from './pageAddress';

/** The pages people open most stand as pictures; the rest as rows. */
const PICTURES = 6;
const TILE_MIN_PX = 220;
const TILE_GAP_PX = 20;

export function weekWords(page: Readonly<{ visitorsPerWeek: number | null }>): string | null {
    return page.visitorsPerWeek === null ? null : t('pageChanges.peopleAWeek', { count: page.visitorsPerWeek, people: formatWithCachedNumberFormatter(page.visitorsPerWeek) });
}

/** Which page it is about: the ones people open, or any address. */
export const PageChoice = React.memo(function PageChoice({ pages, typed, onTyped, onChoose, onTurnOnInsights }: Readonly<{
    pages: DeploymentPages;
    typed: string;
    onTyped: (typed: string) => void;
    onChoose: (path: string) => void;
    onTurnOnInsights: () => void;
}>) {
    const [width, setWidth] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const found = searchPages(pages.pages, typed);
    const path = typedPagePath(typed, pages.address);
    const offered = path !== null && !found.some((page) => page.path === path) ? path : null;
    const columns = Math.max(1, Math.min(3, Math.floor((width + TILE_GAP_PX) / (TILE_MIN_PX + TILE_GAP_PX))));
    const pictured = columns > 1 ? found.slice(0, PICTURES) : [];
    const rows = found.slice(pictured.length);
    const tileWidth = Math.floor((width - TILE_GAP_PX * (columns - 1)) / columns);
    const host = pages.address === null ? null : new URL(pages.address).host;
    const submit = () => {
        const only = offered ?? (found.length === 1 ? found[0]!.path : null);
        if (only !== null) onChoose(only);
    };
    return (
        <View style={styles.root} onLayout={onLayout}>
            <CompactSearchField testID="new-change.page-search" value={typed} onChangeText={onTyped} placeholder={t('pageChanges.searchPage')} onSubmitEditing={submit} />
            {offered ? <PageRow testID="new-change.typed" path={offered} words={t('pageChanges.takeAddress', { address: offered })} onPress={() => onChoose(offered)} /> : null}
            {width > 0 && pictured.length > 0 ? (
                <View style={styles.tiles}>
                    {pictured.map((page) => (
                        <Pressable key={page.path} testID={`new-change.page.${page.path}`} accessibilityRole="button" accessibilityLabel={[page.title ?? page.path, weekWords(page)].filter(Boolean).join('. ')}
                            onPress={() => onChoose(page.path)} style={{ width: tileWidth }}>
                            {({ hovered }: { hovered?: boolean }) => (<>
                                <PageWindow host={host} path={page.path} active={hovered === true} />
                                <Text variant="label" emphasis="semiBold" style={styles.name} numberOfLines={1}>{page.title ?? page.path}</Text>
                                {weekWords(page) ? <Text variant="body" style={styles.quiet}>{weekWords(page)}</Text> : null}
                            </>)}
                        </Pressable>
                    ))}
                </View>
            ) : null}
            {rows.length > 0 ? <View>{rows.map((page) => <PageRow key={page.path} testID={`new-change.page.${page.path}`} path={page.path} words={page.title ?? page.path} side={weekWords(page)} onPress={() => onChoose(page.path)} />)}</View> : null}
            {pages.status === 'ready' && found.length === 0 && !offered ? (
                <Text variant="body" style={styles.note}>{t(typed.trim() ? 'pageChanges.noSuchPage' : 'pageChanges.noPagesYet')}</Text>
            ) : null}
            {pages.status === 'failed' ? <Text variant="body" style={styles.note}>{t('pageChanges.pagesFailed')}</Text> : null}
            {pages.status === 'notCounted' && !typed.trim() ? (
                <View style={styles.uncounted}>
                    <View style={styles.uncountedPicture}><PageWindow host={host} path="/" active={false} /></View>
                    <Text variant="heading" emphasis="semiBold" style={styles.name}>{t('pageChanges.notCountedTitle')}</Text>
                    <Text variant="body" style={[styles.quiet, styles.centered]}>{t('pageChanges.notCountedBody')}</Text>
                    <RoundButton testID="new-change.count" size="normal" display="secondary" title={t('visitorVersions.turnOnInsights')} onPress={onTurnOnInsights} />
                </View>
            ) : null}
        </View>
    );
});

function PageRow({ path, words, side, onPress, testID }: Readonly<{ path: string; words: string; side?: string | null; onPress: () => void; testID: string }>) {
    const { theme } = useUnistyles();
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={[words, side].filter(Boolean).join('. ')} onPress={onPress}
            style={({ hovered }: { hovered?: boolean }) => [styles.row, hovered ? styles.rowHovered : null]}>
            <Icon name="globe" size={17} color={theme.colors.text.secondary} />
            <View style={styles.rowWords}>
                {words === path ? <MiddleEllipsisText variant="label" emphasis="semiBold" style={styles.rowName} value={words} /> : <Text variant="label" emphasis="semiBold" style={styles.name} numberOfLines={1}>{words}</Text>}
            </View>
            {side ? <Text variant="body" style={styles.quiet}>{side}</Text> : <Icon name="caret-right" size={14} color={theme.colors.text.secondary} />}
        </Pressable>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { gap: theme.space.s24, paddingTop: theme.space.s16, paddingBottom: theme.space.s40 },
    tiles: { flexDirection: 'row', flexWrap: 'wrap', columnGap: TILE_GAP_PX, rowGap: theme.space.s24 },
    name: { color: theme.colors.text.primary, marginTop: theme.space.s10 },
    quiet: { color: theme.colors.text.secondary },
    centered: { textAlign: 'center' },
    note: { color: theme.colors.text.secondary, paddingVertical: theme.space.s12 },
    row: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s12, minHeight: 48, paddingHorizontal: theme.space.s8, borderBottomWidth: 1, borderColor: theme.colors.border.default },
    rowHovered: { backgroundColor: theme.colors.surface.inset },
    rowWords: { flex: 1, minWidth: 0 },
    rowName: { color: theme.colors.text.primary },
    uncounted: { alignItems: 'center', gap: theme.space.s8, paddingVertical: theme.space.s16, maxWidth: 460, alignSelf: 'center' },
    uncountedPicture: { width: 260, marginBottom: theme.space.s8 },
}));
