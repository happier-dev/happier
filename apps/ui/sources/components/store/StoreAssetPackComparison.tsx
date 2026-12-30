import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation/pageMetrics';
import type { RegistryAssetPackPayloadV1 } from '@happier-dev/protocol/registries';

import { Icon } from '@/components/ui/icons/Icon';
import { Text } from '@/components/ui/text/Text';
import { Modal } from '@/modal';
import { t } from '@/text';
import { StoreAssetPackGallery, StorePackPicture } from './StoreAssetPackGallery';
import { STORE_PACK_PICTURE_SIZE } from './storeAssetPackGalleryModel';

type Pack = RegistryAssetPackPayloadV1;
type PackItem = Pack['items'][number];
type ComparisonProps = Readonly<{ older: Pack; newer: Pack }>;

function compareItems(older: Pack, newer: Pack) {
    const before = new Map(older.items.map(item => [item.id, item]));
    const kept = new Set(newer.items.map(item => item.id));
    const added: PackItem[] = [];
    const unchanged: PackItem[] = [];
    const changed: Array<Readonly<{ from: PackItem; to: PackItem }>> = [];
    for (const to of newer.items) {
        const from = before.get(to.id);
        if (!from) added.push(to);
        else if (from.label === to.label && from.mediaType === to.mediaType && from.contentBase64 === to.contentBase64) unchanged.push(to);
        else changed.push({ from, to });
    }
    return { added, removed: older.items.filter(item => !kept.has(item.id)), changed, unchanged };
}

/** The words a pack carries beside its pictures. */
const packWords = ({ rights, credit }: Pack) => [
    rights ? joinHappierFacts(rights.label, rights.termsUrl) : '',
    credit ? joinHappierFacts(credit.text, credit.url) : '',
];

function StoreAssetPackComparison({ older, newer }: ComparisonProps) {
    const { added, removed, changed, unchanged } = React.useMemo(() => compareItems(older, newer), [older, newer]);
    const newerWords = packWords(newer);
    const changedWords = packWords(older).flatMap((from, index) => {
        const to = newerWords[index]!;
        return from === to ? [] : [[from && joinHappierFacts(older.version, from), to && joinHappierFacts(newer.version, to)].filter(Boolean).join('\n')];
    });
    return <View style={styles.body} testID="store.asset.comparison">
        {added.length ? <Group kind="added" count={added.length}><StoreAssetPackGallery pack={{ ...newer, items: added }} fullNames /></Group> : null}
        {removed.length ? <Group kind="removed" count={removed.length}><StoreAssetPackGallery pack={{ ...older, items: removed }} fullNames /></Group> : null}
        {changed.length || changedWords.length ? <Group kind="changed" count={changed.length + changedWords.length}>
            <View style={styles.panel}>
                {changed.map(({ from, to }) => <View key={to.id} style={styles.change}>
                    <VersionPicture asset={from} version={older.version} />
                    <ChangeArrow />
                    <VersionPicture asset={to} version={newer.version} />
                </View>)}
                {changedWords.map(words => <Text key={words} variant="body">{words}</Text>)}
            </View>
        </Group> : null}
        {unchanged.length ? <Group kind="unchanged" count={unchanged.length}><StoreAssetPackGallery pack={{ ...newer, items: unchanged }} fullNames /></Group> : null}
    </View>;
}

function Group({ kind, count, children }: Readonly<{
    kind: 'added' | 'removed' | 'changed' | 'unchanged'; count: number; children: React.ReactNode;
}>) {
    return <View style={styles.group} testID={`store.asset.comparison.${kind}`}>
        <Text variant="label" accessibilityRole="header">{joinHappierFacts(t(`capabilities.store.packComparison.${kind}`), String(count))}</Text>
        {children}
    </View>;
}

function ChangeArrow() {
    const { theme } = useUnistyles();
    return <View style={styles.arrow}><Icon name="arrow-right" size={16} color={theme.colors.text.secondary} /></View>;
}

function VersionPicture({ asset, version }: Readonly<{ asset: PackItem; version: string }>) {
    return <View style={styles.side}>
        <StorePackPicture asset={asset} size={STORE_PACK_PICTURE_SIZE} testID="store.asset.comparison.picture"
            accessibilityLabel={joinHappierFacts(asset.label, version)} />
        <Text variant="meta" style={styles.name} accessible={false} aria-hidden>{asset.label}</Text>
    </View>;
}

/** Two versions of a pack side by side, as pictures: a pack is never read as its encoded file. */
export function showStoreAssetPackComparison(props: ComparisonProps & Readonly<{ title: string; subtitle: string }>) {
    return Modal.show({
        component: StoreAssetPackComparison,
        props: { older: props.older, newer: props.newer },
        chrome: {
            kind: 'card',
            title: props.title,
            subtitle: props.subtitle,
            scrollHost: 'bounded',
            bodyScroll: 'auto',
            dimensions: { width: HAPPIER_PAGE_METRICS.dialogWidthPx.wide, maxHeightRatio: 0.85, size: 'lg' },
        },
    });
}

const styles = StyleSheet.create(theme => ({
    body: { gap: theme.space.s24, paddingHorizontal: HAPPIER_PAGE_METRICS.sheetInsetPx, paddingTop: theme.space.s12, paddingBottom: theme.space.s24 },
    group: { gap: theme.space.s8 },
    panel: { gap: theme.space.s16, padding: theme.space.s16, borderRadius: theme.borderRadius.lg, backgroundColor: theme.colors.surface.inset },
    change: { flexDirection: 'row', alignItems: 'flex-start', gap: theme.space.s12 },
    side: { flexGrow: 0, flexShrink: 1, width: 160, alignItems: 'center', gap: theme.space.s6 },
    arrow: { height: STORE_PACK_PICTURE_SIZE.height, justifyContent: 'center' },
    name: { alignSelf: 'stretch', textAlign: 'center', color: theme.colors.text.secondary },
}));
