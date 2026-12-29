import { useMemo, useState } from 'react';
import { DATABASE_WORKBENCH_CHART_EDITOR_V1, readAnalyticsViewDetailLocationV1 } from '@happier-dev/database-protocol/v1';
import {
    Action, Button, defineUiSurface, EmptyState, ErrorState, FreshnessLine, LoadingState, Screen, ScrollArea, Stack,
    usePluginTheme, usePluginTranslation, usePublishCurrentUiContext,
} from '@happier-dev/plugin-ui';
import { renderDeclarativeView } from '@happier-dev/plugin-ui/declarative';
import { projectPluginActionRejectionV1, type PluginActionExecution } from '@happier-dev/plugin-ui/hostApi';

import { activateAnalyticsViewDetail, analyticsViewContext, databaseViewQueryFailure } from './viewDetail.js';
import { useAnalyticsViewDetail } from './viewDetailRead.js';
import { AnalyticsViewWidgetInputV1Schema } from './viewInput.js';

export const activate = activateAnalyticsViewDetail;

const labels = { success: 'Success', warning: 'Warning', error: 'Error', incomplete: 'Some results are unavailable.' };

export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(function SavedViewSurface({ hostApi, launchInput, subPath }) {
    const theme = usePluginTheme();
    const t = usePluginTranslation();
    const input = useMemo(() => {
        const addressed = readAnalyticsViewDetailLocationV1(subPath);
        if (addressed) return addressed;
        const launched = AnalyticsViewWidgetInputV1Schema.safeParse(launchInput);
        return launched.success ? launched.data : undefined;
    }, [launchInput, subPath]);
    const { value: result, error, refresh, readPage } = useAnalyticsViewDetail(input);
    const enrichment = useMemo(() => input && result && !result.queryFailed ? analyticsViewContext(input, result.detail) : null,
        [input, result]);
    usePublishCurrentUiContext(hostApi, enrichment);
    const [opening, setOpening] = useState(false);
    const [sideChatFailed, setSideChatFailed] = useState(false);
    const [chartOpenFailure, setChartOpenFailure] = useState<PluginActionExecution>({ status: 'idle' });

    if (!input) return <ErrorState title="Choose a Data View from a Board" />;
    if (error?.code === 'analytics_view_source_approval_required') {
        return <EmptyState titleKey="happier.plugin-ui.approvalPending.title" title="Waiting for approval" />;
    }
    const queryFailed = result?.queryFailed
        ?? (error?.code === databaseViewQueryFailure.code || error?.diagnostics?.includes(databaseViewQueryFailure.code));
    const queryFailure = queryFailed ? <ErrorState titleKey={databaseViewQueryFailure.title.key}
        title={databaseViewQueryFailure.title.fallback} onRetry={refresh} /> : null;
    if (!result && error) return queryFailure ?? <ErrorState title="Couldn’t open this Data View" resourceError={error} onRetry={refresh} />;
    if (!result) return <LoadingState title="Opening Data View" />;
    return <Screen><ScrollArea><Stack gap="medium">
        {error && !queryFailed ? <FreshnessLine tone="warning" reasonKey="happier.plugin-ui.state.stale" reason="Plugin content may be out of date"
            action={{ label: t('happier.plugin-ui.state.retry', 'Retry'), onPress: () => { void refresh(); } }} /> : null}
        {queryFailure ?? renderDeclarativeView(result.root, theme, labels, !error && readPage ? {
            read: readPage,
            more: t('widgetDefinition.moreInSource', 'More results are available from the source.'),
            loadMore: t('common.loadMore', 'Load more'),
            failed: t('common.error', 'Couldn’t load more results.'),
        } : undefined)}
        {error || queryFailed ? null : <Button title={t('plugins.database.refresh', 'Refresh')} variant="secondary" onPress={refresh} />}
        {result.canEditChart && result.detail.sourceKind === 'database-query' && result.detail.chartSelection ? <>
            <Button title={t('plugins.database.savedQuery.editViewChart', 'Edit chart')} variant="secondary"
                onPress={async () => {
                    setChartOpenFailure({ status: 'idle' });
                    try {
                        const chart = { editChartArtifactId: input.artifactId };
                        try {
                            await hostApi.openSurface(DATABASE_WORKBENCH_CHART_EDITOR_V1, chart, { presentation: 'temporary' });
                        } catch (error) {
                            // An App from before temporary pages refuses the request unread. It opens the editor as any page.
                            if (!(error instanceof Error && 'code' in error && error.code === 'invalid_payload')) throw error;
                            await hostApi.openSurface(DATABASE_WORKBENCH_CHART_EDITOR_V1, chart);
                        }
                    } catch (error) {
                        setChartOpenFailure(projectPluginActionRejectionV1(error, t));
                    }
                }} />
            <Action.Failure execution={chartOpenFailure} />
        </> : null}
        {queryFailed ? null : <Button title="Ask agent" variant="secondary" disabled={opening} onPress={async () => {
            setOpening(true);
            setSideChatFailed(false);
            try {
                await hostApi.openSideChat({ kind: 'seed', seed: { prompt: 'Help me understand this Data View.' } });
            } catch {
                setSideChatFailed(true);
            } finally {
                setOpening(false);
            }
        }} />}
        {!queryFailed && sideChatFailed ? <ErrorState layout="line" title="Couldn’t open Side Chat" /> : null}
    </Stack></ScrollArea></Screen>;
});
