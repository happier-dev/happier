import React, { useState, useEffect } from 'react';
import { View, ScrollView } from 'react-native';
import * as Localization from 'expo-localization';
import { Text } from '@/components/ui/text/Text';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { useAuth } from '@/auth/context/AuthContext';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { useSetting } from '@/sync/store/hooks';
import { UsageChart } from './UsageChart';
import { UsageBar } from './UsageBar';
import { getUsageForPeriod, calculateTotals, UsageDataPoint } from '@/sync/api/account/apiUsage';
import { HappyError } from '@/utils/errors/errors';
import { t } from '@/text';
import { ActivitySpinner } from '@/components/ui/feedback/ActivitySpinner';
import { Icon } from '@/components/ui/icons/Icon';
import { SegmentedTabBar, type SegmentedTab } from '@/components/ui/navigation/SegmentedTabBar';

type TimePeriod = 'today' | '7days' | '30days';
type ChartMetric = 'tokens' | 'cost';

const styles = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
    },
    periodSelector: {
        padding: 16,
    },
    statsContainer: {
        padding: 16,
        backgroundColor: theme.colors.surface.base,
        margin: 16,
        borderRadius: 12,
        gap: 12,
    },
    statRow: {
        flexDirection: 'row',
        justifyContent: 'space-between',
        alignItems: 'center',
    },
    statLabel: {
        fontSize: 16,
        color: theme.colors.text.primary,
    },
    statValue: {
        fontSize: 20,
        fontWeight: '700',
        color: theme.colors.text.primary,
    },
    chartSection: {
        marginTop: 16,
    },
    sectionTitle: {
        fontSize: 18,
        fontWeight: '600',
        color: theme.colors.text.primary,
        marginHorizontal: 16,
        marginBottom: 8,
    },
    loadingContainer: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        padding: 32,
    },
    errorContainer: {
        padding: 32,
        alignItems: 'center',
    },
    errorText: {
        fontSize: 14,
        color: theme.colors.status.error,
        textAlign: 'center',
    },
    metricToggle: {
        alignSelf: 'center',
        minWidth: 200,
        padding: 16,
    },
}));

export const UsagePanel: React.FC<{ sessionId?: string }> = ({ sessionId }) => {
    const { theme } = useUnistyles();
    const auth = useAuth();
    const preferredLanguage = useSetting('preferredLanguage');
    const [period, setPeriod] = useState<TimePeriod>('7days');
    const [chartMetric, setChartMetric] = useState<ChartMetric>('tokens');
    const [loading, setLoading] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [usageData, setUsageData] = useState<UsageDataPoint[]>([]);
    const [totals, setTotals] = useState({
        totalTokens: 0,
        totalCost: 0,
        tokensByModel: {} as Record<string, number>,
        costByModel: {} as Record<string, number>
    });
    const usageLocale =
        preferredLanguage ||
        Localization.getLocales()?.[0]?.languageTag ||
        Intl.DateTimeFormat().resolvedOptions().locale;
    
    useEffect(() => {
        loadUsageData();
    }, [period, sessionId]);
    
    const loadUsageData = async () => {
        if (!auth.credentials) {
            setError(t('usage.errors.notAuthenticated'));
            return;
        }
        
        setLoading(true);
        setError(null);
        
        try {
            const response = await getUsageForPeriod(auth.credentials, period, sessionId);
            setUsageData(response.usage || []);
            setTotals(calculateTotals(response.usage || []));
        } catch (err) {
            if (err instanceof HappyError) {
                setError(err.message);
            } else {
                setError(t('usage.errors.failedToLoad'));
            }
        } finally {
            setLoading(false);
        }
    };
    
    const formatTokens = (tokens: number): string => {
        if (tokens >= 1000000) {
            return `${(tokens / 1000000).toFixed(2)}M`;
        } else if (tokens >= 1000) {
            return `${(tokens / 1000).toFixed(1)}K`;
        }
        return tokens.toLocaleString();
    };
    
    const formatCost = (cost: number): string => {
        return `$${cost.toFixed(4)}`;
    };
    
    const periodTabs: ReadonlyArray<SegmentedTab<TimePeriod>> = [
        { id: 'today', label: t('usage.today') },
        { id: '7days', label: t('usage.last7Days') },
        { id: '30days', label: t('usage.last30Days') },
    ];
    const metricTabs: ReadonlyArray<SegmentedTab<ChartMetric>> = [
        { id: 'tokens', label: t('usage.tokens') },
        { id: 'cost', label: t('usage.cost') },
    ];
    
    if (loading) {
        return (
            <View style={styles.loadingContainer}>
                <ActivitySpinner size="large" color={theme.colors.accent.blue} />
            </View>
        );
    }
    
    if (error) {
        return (
            <View style={styles.errorContainer}>
                <Icon name="warning-circle" size={48} color={theme.colors.status.error} />
                <Text style={styles.errorText}>{error}</Text>
            </View>
        );
    }
    
    // Get top models by usage
    const topModels = Object.entries(totals.tokensByModel)
        .sort(([, a], [, b]) => b - a)
        .slice(0, 5);
    
    const maxModelTokens = Math.max(...Object.values(totals.tokensByModel), 1);
    
    return (
        <ScrollView style={styles.container}>
            {/* Period Selector */}
            <View style={styles.periodSelector}>
                <SegmentedTabBar
                    tabs={periodTabs}
                    activeTabId={period}
                    onSelectTab={setPeriod}
                    testIDPrefix="settings-usage-period"
                />
            </View>
            
            {/* Summary Stats */}
            <View style={styles.statsContainer}>
                <View style={styles.statRow}>
                    <Text style={styles.statLabel}>{t('usage.totalTokens')}</Text>
                    <Text style={styles.statValue}>{formatTokens(totals.totalTokens)}</Text>
                </View>
                <View style={styles.statRow}>
                    <Text style={styles.statLabel}>{t('usage.totalCost')}</Text>
                    <Text style={styles.statValue}>{formatCost(totals.totalCost)}</Text>
                </View>
            </View>
            
            {/* Usage Chart */}
            {usageData.length > 0 && (
                <View style={styles.chartSection}>
                    <Text style={styles.sectionTitle}>{t('usage.usageOverTime')}</Text>
                    
                    {/* Metric Toggle */}
                    <View style={styles.metricToggle}>
                        <SegmentedTabBar
                            tabs={metricTabs}
                            activeTabId={chartMetric}
                            onSelectTab={setChartMetric}
                            testIDPrefix="settings-usage-metric"
                        />
                    </View>
                    
                    <UsageChart 
                        data={usageData}
                        metric={chartMetric}
                        height={180}
                        locale={usageLocale}
                    />
                </View>
            )}
            
            {/* Usage by Model */}
            {topModels.length > 0 && (
                <ItemGroup title={t('usage.byModel')}>
                    <View style={{ padding: 16 }}>
                        {topModels.map(([model, tokens]) => (
                            <UsageBar
                                key={model}
                                label={model}
                                value={tokens}
                                maxValue={maxModelTokens}
                                color={theme.colors.accent.blue}
                            />
                        ))}
                    </View>
                </ItemGroup>
            )}
        </ScrollView>
    );
};
