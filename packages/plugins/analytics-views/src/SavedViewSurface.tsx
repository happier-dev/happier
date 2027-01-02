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
import { hasIncompleteTable, localizeAnalyticsViewData, type AnalyticsViewPageNotice } from './viewPage.js';

export const activate = activateAnalyticsViewDetail;

function noticeText(notice: AnalyticsViewPageNotice, canEditChart: boolean, t: PluginTranslate): string {
    switch (notice) {
        case 'moreAtSource': return t('plugins.analyticsViews.page.moreAtSource', 'More results are available from the source.');
        // Edit chart can narrow what the View asks for.
        case 'cut': return canEditChart
            ? t('plugins.analyticsViews.page.cutNarrowQuery', 'Only part of the results is shown. Narrow the query to see the rest.')
            : t('plugins.analyticsViews.page.cut', 'Only part of the results is shown.');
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

function resourceFailureText(error: PluginUiResourceError | undefined, t: PluginTranslate): string | undefined {
    if (!error) return undefined;
    const cause = error.failureCause;
    for (const code of [cause && 'nativeErrorReason' in cause ? cause.nativeErrorReason : undefined, cause?.errorCode, error.code, ...(error.diagnostics ?? [])]) {
        if (!code) continue;
        const message = t(`happier.plugin-ui.resource.failure.${code}`);
        if (message) return message;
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
    const [sideChatFailure, setSideChatFailure] = useState<PluginActionExecution>({ status: 'idle' });
    const [unopened, setUnopened] = useState<'schedule' | 'check' | null>(null);
    const [chartOpenFailure, setChartOpenFailure] = useState<PluginActionExecution>({ status: 'idle' });
    const name = result?.page.title;
    useHappierPageName(name);
    const localize = useMemo(() => createDeclarativeTextResolver(t), [t]);
    const nodes = result?.page.children;
    // One value per answer: the rows a person already loaded belong to it, and stay until the next answer.
    const content = useMemo(() => nodes && stackOf(localizeAnalyticsViewData(nodes, locale, t)), [nodes, locale, t]);
    // The answer whose last loaded page was cut. The next answer starts without it.
    const [cutWhileLoading, setCutWhileLoading] = useState<typeof nodes>();
    const readRows = useMemo(() => readPage && (async (next: JsonValue, signal: AbortSignal) => {
        const loaded = await readPage(next, signal);
        if (loaded.notice === 'cut' && !signal.aborted) setCutWhileLoading(nodes);
        return stackOf(localizeAnalyticsViewData(loaded.children, locale, t, true));
    }), [readPage, nodes, locale, t]);
    const canEditChart = result?.canEditChart === true && result.detail.sourceKind === 'database-query' && result.detail.chartSelection !== undefined;
    const cut = result?.page.notice === 'cut' || (nodes !== undefined && cutWhileLoading === nodes);
    const labels = {
        success: t('plugins.analyticsViews.page.success', 'Success'), warning: t('plugins.analyticsViews.page.warning', 'Warning'),
        error: t('plugins.analyticsViews.page.error', 'Error'), incomplete: noticeText(cut ? 'cut' : 'incomplete', canEditChart, t),
    };

    if (!input) return <ErrorState title={t('plugins.analyticsViews.page.choose', 'Choose a Data View from a Board')} />;
    if (error?.code === 'analytics_view_source_approval_required') {
        return <EmptyState titleKey="happier.plugin-ui.approvalPending.title" title="Waiting for approval" />;
    }
    const queryFailed = result?.queryFailed
        || error?.code === databaseViewQueryFailure.code || error?.diagnostics?.includes(databaseViewQueryFailure.code);
    const queryFailure = queryFailed ? <ErrorState titleKey={databaseViewQueryFailure.title.key}
        title={databaseViewQueryFailure.title.fallback} onRetry={refresh} /> : null;
    const resourceFailure = resourceFailureText(error, t);
    if (!result && error) return queryFailure ?? <ErrorState title={t('plugins.analyticsViews.page.openFailed', 'Couldn’t open this Data View')}
        description={resourceFailure} resourceError={error} onRetry={refresh} />;
    if (!result) return <LoadingState title={t('plugins.analyticsViews.page.opening', 'Opening Data View')} />;
    const { page, detail } = result;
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
        setSideChatFailure({ status: 'idle' });
        try {
            await hostApi.openSideChat({ kind: 'seed', seed: { prompt: t('plugins.analyticsViews.page.askPrompt', 'Help me understand this Data View.') } });
        } catch (error) {
            setSideChatFailure(projectPluginActionRejectionV1(error, t));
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
        {!queryFailed ? <Action.Failure execution={sideChatFailure} /> : null}
        {!queryFailed && unopened === 'schedule' ? <ErrorState layout="line" title={t('plugins.analyticsViews.page.scheduleFailed',
            'Couldn’t open the schedule here. In Workflows, choose New schedule.')} /> : null}
        {!queryFailed && unopened === 'check' ? <ErrorState layout="line" title={t('plugins.analyticsViews.page.checkFailed',
            'This App can’t open checks yet. Update it, then try again.')} /> : null}
        {error && !queryFailed ? <FreshnessLine tone="warning" reasonKey={resourceFailure === undefined ? 'happier.plugin-ui.state.stale' : undefined}
            reason={resourceFailure ?? 'Plugin content may be out of date'}
            action={{ label: t('happier.plugin-ui.state.retry', 'Retry'), onPress: () => { void refresh(); } }} /> : null}
        {queryFailure ?? <>
            {page.notice && !(page.notice === 'cut' && hasIncompleteTable(page.children)) ? <ContentInset><Text tone="secondary" value={noticeText(page.notice, canEditChart, t)} /></ContentInset> : null}
            {page.children.length === 0 ? null : <ContentInset>{renderDeclarativeView(content, theme, labels, !error && readRows ? {
                read: readRows,
                more: t('plugins.analyticsViews.page.moreAtSource', 'More results are available from the source.'),
                loadMore: t('plugins.analyticsViews.page.loadMore', 'Load more'),
                failed: error => resourceFailureText(error, t)
                    ?? t('plugins.analyticsViews.page.loadMoreFailed', 'Couldn’t load more results.'),
            } : undefined, localize)}</ContentInset>}
            {page.described && detail.sourceRevision !== undefined ? <ContentInset><Text variant="meta" tone="secondary"
                value={t('plugins.analyticsViews.page.revision', 'Saved query revision {revision}', { revision: String(detail.sourceRevision) })} /></ContentInset> : null}
        </>}
    </Stack></ScrollArea></Screen>;
});
