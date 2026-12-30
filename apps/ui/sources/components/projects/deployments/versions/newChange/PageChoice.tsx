import * as React from 'react';
import { HappierFieldBoxHeightScope } from '@happier-dev/plugin-ui/presentation';
import { Pressable, View, type LayoutChangeEvent } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { FieldTextInput } from '@/components/ui/forms/FieldTextInput';
import { Icon } from '@/components/ui/icons/Icon';
import { MiddleEllipsisText } from '@/components/ui/text/MiddleEllipsisText';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

import type { DeploymentPagePicture } from '../useDeploymentPagePictures';
import type { DeploymentPages } from '../useDeploymentPages';
import { PagePicture } from './PagePicture';
import { searchPages, typedPagePath } from './pageAddress';

const NARROW_PX = 560;
/** The page's one question: its field stands taller than a list's search. */
const SEARCH_HEIGHT_PX = 40;
const TILE_GAP_PX = 20;
const TILE_GAP_NARROW_PX = 12;

/** By path: the picture, or null while it is on its way. A page that has none is missing. */
export type PagePictures = Readonly<Record<string, DeploymentPagePicture | null>>;

export function weekWords(page: Readonly<{ visitorsPerWeek: number | null }>): string | null {
    return page.visitorsPerWeek === null ? null : t('pageChanges.peopleAWeek', { count: page.visitorsPerWeek, people: formatWithCachedNumberFormatter(page.visitorsPerWeek) });
}

/** Which page it is about: the ones people open, or any address. */
export const PageChoice = React.memo(function PageChoice({ pages, pictures, typed, onTyped, onChoose, onPoint, onTurnOnInsights }: Readonly<{
    pages: DeploymentPages;
    /** A page without one is a line with its address. */
    pictures: PagePictures;
    typed: string;
    onTyped: (typed: string) => void;
    onChoose: (path: string) => void;
    /** Opens the live site, to go to the page and press what should change. */
    onPoint?: () => void;
    onTurnOnInsights: () => void;
}>) {
    const { theme } = useUnistyles();
    const [width, setWidth] = React.useState(0);
    const onLayout = React.useCallback((event: LayoutChangeEvent) => setWidth(Math.round(event.nativeEvent.layout.width)), []);
    const narrow = width < NARROW_PX;
    const found = searchPages(pages.pages, typed);
    const path = typedPagePath(typed, pages.address);
    const offered = path !== null && !found.some((page) => page.path === path) ? path : null;
    const pictured = found.filter((page) => pictures[page.path] !== undefined);
    const rows = found.filter((page) => pictures[page.path] === undefined);
    const columns = narrow ? 2 : 3;
    const gap = narrow ? TILE_GAP_NARROW_PX : TILE_GAP_PX;
    const tileWidth = Math.floor((width - gap * (columns - 1)) / columns);
    const submit = () => {
        const only = offered ?? (found.length === 1 ? found[0]!.path : null);
        if (only !== null) onChoose(only);
    };
    const uncounted = pages.status === 'notCounted';
    return (
        <View onLayout={onLayout} style={styles.root}>
            {width === 0 ? null : <>
                <View style={[styles.find, narrow ? styles.findNarrow : null]}>
                    <View style={narrow ? null : styles.findField}>
                        <HappierFieldBoxHeightScope heightPx={SEARCH_HEIGHT_PX}><FieldTextInput testID="new-change.page-search" value={typed} onChangeText={onTyped} placeholder={t('pageChanges.searchPage')} accessibilityLabel={t('pageChanges.searchPage')}
                            onSubmitEditing={submit} autoCapitalize="none" leading={<View style={styles.glass}><Icon name="magnifying-glass" size={16} color={theme.colors.text.secondary} /></View>} /></HappierFieldBoxHeightScope>
                    </View>
                    {onPoint ? <RoundButton testID="new-change.point" size="normal" display="secondary" title={t('pageChanges.pointAtIt')} onPress={onPoint}
                        leading={<Icon name="cursor-click" size={16} color={theme.colors.text.primary} />} /> : null}
                </View>
                {offered ? (
                    <Pressable testID="new-change.typed" accessibilityRole="button" accessibilityLabel={t('pageChanges.takeAddress', { address: offered })} onPress={() => onChoose(offered)}
                        style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.typed, hovered ? styles.hovered : null]}>
                        <Icon name="globe" size={16} color={theme.colors.text.secondary} />
                        <View style={styles.grow}><MiddleEllipsisText variant="body" style={styles.ink} value={t('pageChanges.takeAddress', { address: offered })} /></View>
                        <Icon name="caret-right" size={14} color={theme.colors.text.secondary} />
                    </Pressable>
                ) : null}
                {pictured.length > 0 ? (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: gap, rowGap: narrow ? 18 : 24 }}>
                        {pictured.map((page) => {
                            const picture = pictures[page.path];
                            // The page's own name comes with its picture.
                            const name = page.title ?? picture?.title ?? page.path;
                            return (
                            <Pressable key={page.path} testID={`new-change.page.${page.path}`} accessibilityRole="button" accessibilityLabel={[name, weekWords(page)].filter(Boolean).join('. ')}
                                onPress={() => onChoose(page.path)} style={{ width: tileWidth }}>
                                {({ hovered }: { pressed: boolean; hovered?: boolean }) => (<>
                                    <PagePicture address={page.path} picture={picture && picture.uri} active={hovered === true} />
                                    <Text variant="label" emphasis="semiBold" style={styles.tileName} numberOfLines={1}>{name}</Text>
                                    {weekWords(page) ? <Text variant="body" style={styles.quiet}>{weekWords(page)}</Text> : null}
                                </>)}
                            </Pressable>
                            );
                        })}
                    </View>
                ) : null}
                {rows.length > 0 ? (
                    <View style={pictured.length > 0 ? styles.rowsAfterTiles : null}>
                        {rows.map((page, index) => <PageRow key={page.path} page={page} narrow={narrow} first={index === 0} onPress={() => onChoose(page.path)} />)}
                    </View>
                ) : null}
                {pages.status === 'ready' && found.length === 0 && !offered ? (
                    <Text variant="body" style={styles.note}>{t(typed.trim() ? 'pageChanges.noSuchPage' : 'pageChanges.noPagesYet')}</Text>
                ) : null}
                {pages.status === 'failed' ? <Text variant="body" style={styles.note}>{t('pageChanges.pagesFailed')}</Text> : null}
                {uncounted && !offered ? (
                    <View style={styles.uncounted}>
                        <View style={styles.uncountedMark}><Icon name="chart-line" size={24} color={theme.colors.text.primary} /></View>
                        <Text variant="heading" emphasis="semiBold" style={styles.uncountedTitle}>{t('pageChanges.notCountedTitle')}</Text>
                        <Text variant="body" style={styles.uncountedBody}>{t('pageChanges.notCountedBody')}</Text>
                        <RoundButton testID="new-change.count" size="normal" title={t('visitorVersions.turnOnInsights')} onPress={onTurnOnInsights} />
                    </View>
                ) : null}
            </>}
        </View>
    );
});

function PageRow({ page, narrow, first, onPress }: Readonly<{ page: DeploymentPages['pages'][number]; narrow: boolean; first: boolean; onPress: () => void }>) {
    const { theme } = useUnistyles();
    const week = weekWords(page);
    // Without a title the address is the name, and then it stands once.
    const name = page.title ?? page.path;
    return (
        <View style={first ? null : styles.rowLine}>
            <Pressable testID={`new-change.page.${page.path}`} accessibilityRole="button" accessibilityLabel={[name, week].filter(Boolean).join('. ')} onPress={onPress}
                style={({ hovered }: { pressed: boolean; hovered?: boolean }) => [styles.row, narrow ? styles.rowNarrow : null, hovered ? styles.hovered : null]}>
                <Icon name="globe" size={16} color={theme.colors.text.secondary} />
                <View style={styles.rowWords}>
                    <View style={styles.shrinks}>{page.title ? <Text variant="body" emphasis="medium" style={styles.ink} numberOfLines={1}>{name}</Text> : <MiddleEllipsisText variant="body" emphasis="medium" style={styles.ink} value={name} />}</View>
                    {page.title && !narrow ? <Text variant="meta" style={styles.path} numberOfLines={1}>{page.path}</Text> : null}
                </View>
                {week ? <Text variant="body" style={[styles.quiet, styles.week]}>{week}</Text> : null}
            </Pressable>
        </View>
    );
}

const styles = StyleSheet.create((theme) => ({
    root: { width: '100%', maxWidth: 820, alignSelf: 'center', minHeight: 420 },
    find: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, width: '100%', maxWidth: 620, alignSelf: 'center', marginBottom: 26 },
    findNarrow: { flexDirection: 'column', alignItems: 'stretch', gap: theme.space.s12, marginBottom: theme.space.s20 },
    glass: { marginRight: theme.space.s6 },
    findField: { flex: 1, minWidth: 0 },
    typed: { flexDirection: 'row', alignItems: 'center', gap: 11, width: '100%', maxWidth: 620, minHeight: 48, alignSelf: 'center', marginTop: -14, marginBottom: theme.space.s24, paddingHorizontal: theme.space.s14,
        borderRadius: 12, borderWidth: 1, borderColor: theme.colors.border.default, backgroundColor: theme.colors.edge.cardFill },
    hovered: { backgroundColor: theme.colors.surface.inset },
    grow: { flex: 1, minWidth: 0 },
    shrinks: { flexShrink: 1, minWidth: 0 },
    ink: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
    tileName: { color: theme.colors.text.primary, marginTop: theme.space.s10 },
    rowsAfterTiles: { marginTop: theme.space.s24 },
    rowLine: { borderTopWidth: 1, borderColor: theme.colors.border.default },
    row: { flexDirection: 'row', alignItems: 'center', gap: 11, minHeight: 44, marginHorizontal: -10, paddingHorizontal: 10, borderRadius: 8 },
    rowNarrow: { minHeight: 48 },
    rowWords: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'baseline', gap: 11 },
    path: { ...Typography.mono(), color: theme.colors.text.secondary, flexShrink: 1, minWidth: 0 },
    week: { flexShrink: 0, fontVariant: ['tabular-nums'] },
    note: { color: theme.colors.text.secondary, textAlign: 'center', paddingVertical: theme.space.s12 },
    uncounted: { alignItems: 'center', paddingTop: 34, paddingHorizontal: theme.space.s24, paddingBottom: 26, borderRadius: 16, backgroundColor: theme.colors.surface.inset },
    uncountedMark: { width: 48, height: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center', backgroundColor: theme.colors.edge.cardFill, marginBottom: theme.space.s12 },
    uncountedTitle: { color: theme.colors.text.primary, fontSize: 17, lineHeight: 24, letterSpacing: -0.2, textAlign: 'center' },
    uncountedBody: { color: theme.colors.text.secondary, maxWidth: 440, textAlign: 'center', marginTop: theme.space.s6, marginBottom: theme.space.s16 },
}));
