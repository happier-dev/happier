import { useMemo, useState } from 'react';
import { DATABASE_WORKBENCH_CHART_EDITOR_V1, readAnalyticsViewDetailLocationV1 } from '@happier-dev/database-protocol/v1';
import {
    Action, Button, ContentInset, defineUiSurface, EmptyState, ErrorState, formatHappierAsOfTime, FreshnessLine, LoadingState, PageHeader,
    Screen, ScrollArea, Stack, Text, useHappierPageName, usePluginTheme, usePluginTranslation, usePublishCurrentUiContext, useSurfaceContext,
    type PluginTranslate,
} from '@happier-dev/plugin-ui';
import { createDeclarativeTextResolver, renderDeclarativeView } from '@happier-dev/plugin-ui/declarative';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { projectPluginActionRejectionV1, type PluginActionExecution, type PluginUiResourceError } from '@happier-dev/plugin-ui/hostApi';

import { activateAnalyticsViewDetail, analyticsViewContext, databaseViewQueryFailure } from './viewDetail.js';
import { useAnalyticsViewDetail } from './viewDetailRead.js';
import { AnalyticsViewWidgetInputV1Schema } from './viewInput.js';
import { localizeAnalyticsViewData, type AnalyticsViewPageNotice } from './viewPage.js';

export const activate = activateAnalyticsViewDetail;

function noticeText(notice: AnalyticsViewPageNotice, t: PluginTranslate): string {
    switch (notice) {
        case 'moreAtSource': return t('plugins.analyticsViews.page.moreAtSource', 'More results are available from the source.');
        case 'collectorElsewhere': return t('plugins.analyticsViews.page.collectorElsewhere', 'The Collector is on another Machine.');
        case 'incomplete':
        case 'unavailable': return t('plugins.analyticsViews.page.incomplete', 'Some results are unavailable.');
    }
}

/** Where the numbers come from and how far to trust them, in one fact. */
function sourceFact(sourceKind: 'database-query' | 'product-analytics', trustStatus: string | undefined, t: PluginTranslate): string {
    if (sourceKind === 'product-analytics') return t('plugins.analyticsViews.page.productAnalytics', 'Product Analytics');
    switch (trustStatus) {
        case 'verified': return t('plugins.analyticsViews.page.verifiedQuery', 'Verified query');
        case 'draft': return t('plugins.analyticsViews.page.draftQuery', 'Draft query');
        case 'deprecated': return t('plugins.analyticsViews.page.deprecatedQuery', 'Deprecated query');
        default: return t('plugins.analyticsViews.page.databaseQuery', 'Database query');
    }
}

function databaseFailureText(error: PluginUiResourceError | undefined, t: PluginTranslate): string | undefined {
    const cause = error?.failureCause?.errorCode;
    if (error?.code === 'database_connection_wrong_machine' || cause === 'database_connection_wrong_machine') {
        return t('plugins.analytics-views.failure.database_connection_wrong_machine',
            'This connection is saved on another computer. Choose the computer you used to save it.');
    }
    if (error?.code === 'database_connection_wrong_installation' || cause === 'database_connection_wrong_installation') {
        return t('plugins.analytics-views.failure.database_connection_wrong_installation',
            'This connection is saved in a different Happier CLI installation on this computer. Use the original installation or save the connection again.');
    }
    if (error?.code === 'database_target_unavailable' || cause === 'database_target_unavailable') {
        return t('plugins.analyticsViews.page.databaseUnavailable', 'This database isn’t available. Check its connection and its Machine, then try again.');
    }
    return undefined;
}

const stackOf = (children: readonly unknown[]) => ({ kind: 'stack', gap: 'large', children });

export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(function SavedViewSurface({ hostApi, launchInput, subPath }) {
    const theme = usePluginTheme();
    const t = usePluginTranslation();
    const { locale } = useSurfaceContext();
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
    const [unopened, setUnopened] = useState<'schedule' | 'check' | null>(null);
    const [chartOpenFailure, setChartOpenFailure] = useState<PluginActionExecution>({ status: 'idle' });
    const name = result?.page.title;
    useHappierPageName(name);
    const localize = useMemo(() => createDeclarativeTextResolver(t), [t]);
    const nodes = result?.page.children;
    // One value per answer: the rows a person already loaded belong to it, and stay until the next answer.
    const content = useMemo(() => nodes && stackOf(localizeAnalyticsViewData(nodes, locale, t)), [nodes, locale, t]);
    const readRows = useMemo(() => readPage && (async (next: JsonValue, signal: AbortSignal) =>
        stackOf(localizeAnalyticsViewData(await readPage(next, signal), locale, t, true))), [readPage, locale, t]);
    const labels = {
        success: t('plugins.analyticsViews.page.success', 'Success'), warning: t('plugins.analyticsViews.page.warning', 'Warning'),
        error: t('plugins.analyticsViews.page.error', 'Error'), incomplete: t('plugins.analyticsViews.page.incomplete', 'Some results are unavailable.'),
    };

    if (!input) return <ErrorState title={t('plugins.analyticsViews.page.choose', 'Choose a Data View from a Board')} />;
    if (error?.code === 'analytics_view_source_approval_required') {
        return <EmptyState titleKey="happier.plugin-ui.approvalPending.title" title="Waiting for approval" />;
    }
    const queryFailed = result?.queryFailed
        || error?.code === databaseViewQueryFailure.code || error?.diagnostics?.includes(databaseViewQueryFailure.code);
    const queryFailure = queryFailed ? <ErrorState titleKey={databaseViewQueryFailure.title.key}
        title={databaseViewQueryFailure.title.fallback} onRetry={refresh} /> : null;
    const databaseFailure = databaseFailureText(error, t);
    if (!result && error) return queryFailure ?? <ErrorState title={t('plugins.analyticsViews.page.openFailed', 'Couldn’t open this Data View')}
        description={databaseFailure} resourceError={error} onRetry={refresh} />;
    if (!result) return <LoadingState title={t('plugins.analyticsViews.page.opening', 'Opening Data View')} />;
    const { page, detail } = result;
    const canEditChart = result.canEditChart && detail.sourceKind === 'database-query' && detail.chartSelection !== undefined;
    const openChartEditor = async () => {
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
    };
    const askAgent = async () => {
        setOpening(true);
        setSideChatFailed(false);
        try {
            await hostApi.openSideChat({ kind: 'seed', seed: { prompt: t('plugins.analyticsViews.page.askPrompt', 'Help me understand this Data View.') } });
        } catch {
            setSideChatFailed(true);
        } finally {
            setOpening(false);
        }
    };
    const openForm = async (presentation: 'schedule' | 'check', view: string) => {
        setUnopened(null);
        try {
            await hostApi.openResource({ kind: 'artifact', artifactId: input.artifactId, presentation, name: view });
        } catch {
            // An App from before this request refuses it unread. The schedule form is also one press away in Workflows.
            setUnopened(presentation);
        }
    };
    return <Screen><ScrollArea><Stack gap="large">
        <PageHeader title={name ?? t('plugin.analyticsViews.savedView', 'Data View')}
            meta={page.described && !queryFailed ? [
                { key: 'source', text: sourceFact(detail.sourceKind, page.trustStatus, t) },
                ...(detail.observedAtMs === undefined ? [] : [{ key: 'as-of', text: t('plugins.analyticsViews.page.asOf', 'as of {time}',
                    { time: formatHappierAsOfTime(detail.observedAtMs, undefined, locale) }) }]),
            ] : undefined}
            actions={<>
                {error || queryFailed ? null : <Button title={t('plugins.analyticsViews.page.refresh', 'Refresh')} variant="secondary" onPress={refresh} />}
                {queryFailed ? null : <Button title={t('plugins.analyticsViews.page.askAgent', 'Ask agent')} variant="secondary" disabled={opening} onPress={askAgent} />}
                {queryFailed || name === undefined ? null : <>
                    {result.watchable ? <Button title={t('plugins.analyticsViews.page.check', 'Tell me when…')} variant="secondary"
                        onPress={() => openForm('check', name)} /> : null}
                    <Button title={t('plugins.analyticsViews.page.schedule', 'Schedule')} variant="secondary" onPress={() => openForm('schedule', name)} />
                </>}
                {canEditChart ? <Button title={t('plugins.analyticsViews.page.editChart', 'Edit chart')} variant="secondary" onPress={openChartEditor} /> : null}
            </>} />
        <Action.Failure execution={chartOpenFailure} />
        {!queryFailed && sideChatFailed ? <ErrorState layout="line" title={t('plugins.analyticsViews.page.sideChatFailed', 'Couldn’t open Side Chat')} /> : null}
        {!queryFailed && unopened === 'schedule' ? <ErrorState layout="line" title={t('plugins.analyticsViews.page.scheduleFailed',
            'Couldn’t open the schedule here. In Workflows, choose New schedule.')} /> : null}
        {!queryFailed && unopened === 'check' ? <ErrorState layout="line" title={t('plugins.analyticsViews.page.checkFailed',
            'This App can’t open checks yet. Update it, then try again.')} /> : null}
        {error && !queryFailed ? <FreshnessLine tone="warning" reasonKey={databaseFailure === undefined ? 'happier.plugin-ui.state.stale' : undefined}
            reason={databaseFailure ?? 'Plugin content may be out of date'}
            action={{ label: t('happier.plugin-ui.state.retry', 'Retry'), onPress: () => { void refresh(); } }} /> : null}
        {queryFailure ?? <>
            {page.notice ? <ContentInset><Text tone="secondary" value={noticeText(page.notice, t)} /></ContentInset> : null}
            {page.children.length === 0 ? null : <ContentInset>{renderDeclarativeView(content, theme, labels, !error && readRows ? {
                read: readRows,
                more: t('plugins.analyticsViews.page.moreAtSource', 'More results are available from the source.'),
                loadMore: t('plugins.analyticsViews.page.loadMore', 'Load more'),
                failed: t('plugins.analyticsViews.page.loadMoreFailed', 'Couldn’t load more results.'),
            } : undefined, localize)}</ContentInset>}
            {page.described && detail.sourceRevision !== undefined ? <ContentInset><Text variant="meta" tone="secondary"
                value={t('plugins.analyticsViews.page.revision', 'Saved query revision {revision}', { revision: String(detail.sourceRevision) })} /></ContentInset> : null}
        </>}
    </Stack></ScrollArea></Screen>;
});
