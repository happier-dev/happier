import * as React from 'react';
import { ANALYTICS_DIRECT_SOURCE_KEY } from '@happier-dev/plugins-telemetry/capture-views';
import { Pressable, View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';

import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { SegmentedTabBar } from '@/components/ui/navigation/SegmentedTabBar';
import { Text } from '@/components/ui/text/Text';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { useDeviceType } from '@/utils/platform/responsive';

import type { DeploymentVersionChoiceView } from './deploymentVersionViews';
import { TestCard, VERSION_COLUMN_PHONE_PX, VERSION_COLUMN_PX, VersionColumns } from './TestCard';
import { measureFigure, type TestMeasure } from './testReading';

export type TestPartKind = 'device' | 'browser' | 'os' | 'referrer' | 'utm_campaign' | 'entry' | 'next';
export type TestPartRow = Readonly<{
    /** As counted; null for visitors without one. */
    key: string | null;
    versions: readonly Readonly<{ version: string; visitors: number; value: number | null }>[];
}>;
/** `gone`: the events behind the numbers are no longer kept. */
export type TestPart = Readonly<{ status: 'loading' | 'ready' | 'gone' | 'unavailable'; rows: readonly TestPartRow[]; retry?: () => void }>;

export const TEST_PART_CARDS = [
    { id: 'devices', title: 'visitorVersions.devices', kinds: ['device', 'browser', 'os'] },
    { id: 'sources', title: 'visitorVersions.sources', kinds: ['referrer', 'utm_campaign'] },
    { id: 'pages', title: 'visitorVersions.pages', kinds: ['entry', 'next'] },
] as const satisfies readonly Readonly<{ id: string; title: string; kinds: readonly TestPartKind[] }>[];

const KIND_WORDS = {
    device: 'visitorVersions.deviceKind', browser: 'visitorVersions.browser', os: 'visitorVersions.system',
    referrer: 'visitorVersions.cameFrom', utm_campaign: 'visitorVersions.campaign', entry: 'visitorVersions.cameInOn', next: 'visitorVersions.wentOnTo',
} as const satisfies Record<TestPartKind, string>;
const DEVICES: Readonly<Record<string, 'visitorVersions.phones' | 'visitorVersions.computers' | 'visitorVersions.tablets'>> = {
    mobile: 'visitorVersions.phones', desktop: 'visitorVersions.computers', tablet: 'visitorVersions.tablets',
};
/** From fewer visitors a number of one version says nothing. */
const ENOUGH = 30;

/** A row as people say it: a referrer that is missing was typed in. */
export function partRowWords(kind: TestPartKind, key: string | null): string {
    if (key === null || key === '' || (kind === 'referrer' && key === ANALYTICS_DIRECT_SOURCE_KEY)) {
        return kind === 'referrer' ? t('visitorVersions.typedIn') : kind === 'utm_campaign' ? t('visitorVersions.noCampaign') : kind === 'next' ? t('visitorVersions.leftSite') : t('visitorVersions.notKnown');
    }
    const device = kind === 'device' ? DEVICES[key] : undefined;
    return device ? t(device) : key;
}

/** The main number of one version in a row; a dash where too few people stand behind it. */
export function partVersionFigure(row: TestPartRow, versionId: string | undefined, measure: Readonly<{ kind: TestMeasure['kind']; unit: string }>): string {
    const counted = row.versions.find((version) => version.version === versionId);
    return !counted || counted.visitors < ENOUGH || counted.value === null ? '–' : measureFigure(measure.kind, measure.unit, counted.value);
}

/** One card of Product, with the main number of every version beside each row. */
export const TestParts = React.memo(function TestParts({ card, kind, onKind, part, measure, choices, replaced, onOpenProduct }: Readonly<{
    card: typeof TEST_PART_CARDS[number];
    kind: TestPartKind;
    onKind: (kind: TestPartKind) => void;
    part: TestPart;
    measure: Readonly<{ kind: TestMeasure['kind']; unit: string }>;
    choices: readonly DeploymentVersionChoiceView[];
    replaced: boolean;
    /** Opens Product with this test, and one of its rows. */
    onOpenProduct?: (row?: Readonly<{ kind: TestPartKind; key: string | null }>) => void;
}>) {
    const columnPx = useDeviceType() === 'phone' ? VERSION_COLUMN_PHONE_PX : VERSION_COLUMN_PX;
    const title = t(card.title);
    const visitorsOf = (row: TestPartRow) => row.versions.reduce((sum, version) => sum + version.visitors, 0);
    const most = Math.max(1, ...part.rows.map(visitorsOf));
    return (
        <TestCard testID={`visitor-test.part.${card.id}`} title={title}
            end={<SegmentedTabBar<TestPartKind> compact segmentSizing="content" testIDPrefix={`visitor-test.part.${card.id}`} accessibilityLabel={title} activeTabId={kind} onSelectTab={onKind}
                tabs={card.kinds.map((id) => ({ id, label: t(KIND_WORDS[id]) }))} />}>
            <VersionColumns label={t(KIND_WORDS[kind])} choices={choices} columnPx={columnPx} replaced={replaced} />
            {part.status !== 'ready' || part.rows.length === 0 ? (
                <View style={styles.state}>
                    {part.status === 'loading' ? null : <Text variant="body" style={styles.quiet}>{t(part.status === 'gone' ? 'visitorVersions.partsGone' : part.status === 'unavailable' ? 'visitorVersions.partsUnavailable' : 'visitorVersions.partsEmpty')}</Text>}
                    {part.status === 'unavailable' && part.retry ? <TextLinkButton label={t('common.retry')} tone="strong" size="body" onPress={part.retry} /> : null}
                </View>
            ) : part.rows.map((row) => {
                const words = partRowWords(kind, row.key), visitors = visitorsOf(row);
                const figures = choices.map((choice) => partVersionFigure(row, choice.id, measure));
                const canOpenProduct = !!onOpenProduct && !(kind === 'referrer' && row.key === ANALYTICS_DIRECT_SOURCE_KEY);
                return (
                    <Pressable key={row.key ?? ''} testID={`visitor-test.part.${card.id}.row.${row.key ?? ''}`} disabled={!canOpenProduct} onPress={() => canOpenProduct && onOpenProduct?.({ kind, key: row.key })} accessibilityRole={canOpenProduct ? 'button' : undefined}
                        accessibilityLabel={`${words}. ${t('visitorVersions.people', { people: formatWithCachedNumberFormatter(visitors) })}. ${figures.join(', ')}`} style={styles.row}>
                        {({ hovered }: Readonly<{ pressed: boolean; hovered?: boolean }>) => <>
                            <View style={styles.label}>
                                <View style={[styles.bar, hovered && onOpenProduct ? styles.barHover : null, { width: `${Math.max(2, visitors / most * 100)}%` }]} />
                                <Text variant="body" emphasis="medium" style={styles.strong} numberOfLines={1}>{words}</Text>
                            </View>
                            {figures.map((figure, index) => <Text key={choices[index]!.id} variant="body" style={[styles.cell, { width: columnPx }]} numberOfLines={1}>{figure}</Text>)}
                        </>}
                    </Pressable>
                );
            })}
            {onOpenProduct ? <View style={styles.foot}><TextLinkButton label={t('visitorVersions.openInProduct')} trailingIcon="arrow-right" size="body" onPress={() => onOpenProduct()} /></View> : null}
        </TestCard>
    );
});

const styles = StyleSheet.create((theme) => ({
    row: { flexDirection: 'row', alignItems: 'center', minHeight: 36 },
    label: { flex: 1, minWidth: 0, justifyContent: 'center', minHeight: 30, paddingHorizontal: theme.space.s8 },
    bar: { position: 'absolute', left: 0, top: 2, bottom: 2, borderRadius: theme.borderRadius.sm, backgroundColor: theme.colors.surface.inset },
    barHover: { backgroundColor: theme.colors.surface.selected },
    cell: { textAlign: 'right', color: theme.colors.text.primary, fontVariant: ['tabular-nums'] },
    state: { minHeight: 72, alignItems: 'flex-start', justifyContent: 'center', gap: theme.space.s6 },
    foot: { flexDirection: 'row', paddingTop: theme.space.s8, paddingBottom: theme.space.s4 },
    strong: { color: theme.colors.text.primary },
    quiet: { color: theme.colors.text.secondary },
}));
