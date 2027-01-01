import * as React from 'react';
import { View } from 'react-native';
import { HappierPressable } from '@happier-dev/plugin-ui/presentation';
import { HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE } from '@happier-dev/plugin-ui/environment';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';

import { SurfaceAsOfLabel } from '@/components/ui/surfaces/SurfaceAsOfLabel';
import { SurfaceFreshnessLine, SurfaceFreshnessOnSheetProvider } from '@/components/ui/surfaces/SurfaceFreshnessLine';
import { Icon } from '@/components/ui/icons/Icon';
import { StatusDot } from '@/components/ui/status/StatusDot';
import { Text } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';

const PageUsageAsOf = React.createContext<number | null>(null);
const PageUsageStale = React.createContext(false);

export function ConnectedServicesUsageFreshness({ asOf, staleAt, now, children }: React.PropsWithChildren<Readonly<{
    asOf: number | null;
    staleAt?: number | null;
    now: number;
}>>) {
    // The title reads the timestamp. Rows only need to know whether the page already explains staleness.
    return <PageUsageStale.Provider value={staleAt != null && now > staleAt}>
        <PageUsageAsOf.Provider value={asOf}>{children}</PageUsageAsOf.Provider>
    </PageUsageStale.Provider>;
}

export function useConnectedAccountIndexUsage<T extends Readonly<{ staleSince: number | null }>>(facts: T): T {
    if (facts.staleSince === null || !React.use(PageUsageStale)) return facts;
    return { ...facts, staleSince: null };
}

export function ConnectedServicesIndexSummary({ compact, ...summary }: Omit<
    React.ComponentProps<typeof ConnectedServicesSummaryLine>, 'asOf' | 'stale'
> & Readonly<{ compact: boolean }>) {
    const asOf = React.useContext(PageUsageAsOf);
    const stale = React.useContext(PageUsageStale);
    if (compact && !stale) return null;
    return <ConnectedServicesSummaryLine {...summary} asOf={asOf} stale={stale} compact={compact}
        onRefreshAll={compact ? undefined : summary.onRefreshAll} />;
}

/**
 * The page's present in one quiet line: how many accounts and pools, how many need you, when usage was
 * read and "Refresh all" ("7 accounts  2 pools  ● 1 needs you … As of 10:40  ↻ Refresh all"). Healthy
 * stays quiet: the "needs you" part only appears when an account needs a new sign-in.
 */
export const ConnectedServicesSummaryLine = React.memo(function ConnectedServicesSummaryLine(props: Readonly<{
    accountCount: number;
    poolCount?: number;
    needsYouCount: number;
    asOf: number | null;
    /** Some shown usage is older than its producer's window: said here once for every row it covers. */
    stale?: boolean;
    /** A phone: old usage takes its own full line and wraps there, never cut at the edge. */
    compact?: boolean;
    /** Reads every account's usage again (each account's own refresh). */
    onRefreshAll?: () => void;
}>) {
    const { theme } = useUnistyles();
    return (
        <View testID="connected-services-summary" style={stylesheet.row} accessibilityRole="summary">
            <Text style={stylesheet.text}>{t('connectedServicesSettings.accountCount', { count: props.accountCount })}</Text>
            {props.poolCount ? (
                <Text style={stylesheet.text}>{t('connectedServicesSettings.poolCount', { count: props.poolCount })}</Text>
            ) : null}
            {props.needsYouCount > 0 ? (
                <View style={stylesheet.part} testID="connected-services-summary-needs-you">
                    <StatusDot color={theme.colors.state.warning.foreground} size={6} />
                    <Text style={stylesheet.text}>{t('connectedServicesSettings.needsYouCount', { count: props.needsYouCount })}</Text>
                </View>
            ) : null}
            {/* Takes the first line's free space so "As of" sits right beside the counts; once "As of" wraps
                onto its own line it starts at the left edge, like every page facts line. */}
            <View style={stylesheet.push} />
            <View style={[stylesheet.asOf, props.compact ? stylesheet.asOfOwnLine : null]}>
                {props.asOf !== null && props.stale ? (
                    <View style={props.compact ? stylesheet.staleOwnLine : stylesheet.stale}>
                        <SurfaceFreshnessOnSheetProvider>
                            <SurfaceFreshnessLine testID="connected-services-summary-stale" presentation={props.compact ? 'line' : 'inline'} glyph="clock"
                                asOf={props.asOf} reason={t('connectedServicesCollection.railUsageStale')} />
                        </SurfaceFreshnessOnSheetProvider>
                    </View>
                ) : props.asOf !== null ? <SurfaceAsOfLabel at={props.asOf} testID="connected-services-summary-as-of" /> : null}
                {props.onRefreshAll ? (
                    <HappierPressable
                        testID="connected-services-summary-refresh-all"
                        accessibilityRole="button"
                        hitTarget={HAPPIER_POINTER_MINIMUM_INTERACTIVE_TARGET_SIZE}
                        onPress={props.onRefreshAll}
                        style={stylesheet.refresh}
                    >
                        <Icon name="arrows-clockwise" size={13} color={theme.colors.text.primary} />
                        <Text style={stylesheet.refreshLabel}>{t('connectedServicesCollection.refreshAll')}</Text>
                    </HappierPressable>
                ) : null}
            </View>
        </View>
    );
});

const stylesheet = StyleSheet.create((theme) => ({
    row: {
        flexDirection: 'row',
        alignItems: 'center',
        flexWrap: 'wrap',
        columnGap: 14,
        rowGap: theme.space.s4,
    },
    part: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s6,
    },
    text: {
        ...Typography.variant('body'),
        color: theme.colors.text.secondary,
    },
    push: {
        flexGrow: 1,
    },
    asOf: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s16,
        flexShrink: 1,
        minWidth: 0,
    },
    asOfOwnLine: {
        width: '100%',
    },
    stale: {
        flexShrink: 1,
        minWidth: 0,
    },
    staleOwnLine: {
        flex: 1,
        minWidth: 0,
    },
    refresh: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: theme.space.s4,
    },
    refreshLabel: {
        ...Typography.variant('body', 'semiBold'),
        color: theme.colors.text.primary,
    },
}));
