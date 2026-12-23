import { useMemo, useState } from 'react';
import { DATABASE_WORKBENCH_CHART_EDITOR_V1 } from '@happier-dev/database-protocol/v1';
import {
    Action, Button, defineUiSurface, ErrorState, LoadingState, Screen, ScrollArea, Stack,
    useLivePluginResourceProjection, usePluginTheme, usePluginTranslation, usePublishCurrentUiContext,
} from '@happier-dev/plugin-ui';
import { renderInertDeclarativeView } from '@happier-dev/plugin-ui/declarative';
import { projectPluginActionRejectionV1, type PluginActionExecution } from '@happier-dev/plugin-ui/hostApi';
import type { ResourceContent } from '@happier-dev/plugin-sdk/ui';

import { ANALYTICS_VIEW_DETAIL_RESOURCE_ID, ANALYTICS_VIEWS_PLUGIN_ID } from './actionIds.js';
import { activateAnalyticsViewDetail, analyticsViewContext, AnalyticsViewDetailSchema } from './viewDetail.js';
import { AnalyticsViewWidgetInputV1Schema } from './viewInput.js';

export const activate = activateAnalyticsViewDetail;

const detailResource = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_DETAIL_RESOURCE_ID } as const;
const detailProjection = {
    decode(content: ResourceContent) {
        const contentValue: unknown = JSON.parse(new TextDecoder().decode(content.bytes));
        if (typeof contentValue !== 'object' || contentValue === null
            || !('document' in contentValue) || !('detail' in contentValue)) {
            throw new TypeError('Invalid saved view Resource');
        }
        const { document } = contentValue;
        if (typeof document !== 'object' || document === null || !('root' in document)
            || !('version' in document) || document.version !== 1) {
            throw new TypeError('Invalid saved view document');
        }
        return { root: document.root, detail: AnalyticsViewDetailSchema.parse(contentValue.detail) };
    },
};
const labels = { success: 'Success', warning: 'Warning', error: 'Error', incomplete: 'Some results are unavailable.' };

export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(function SavedViewSurface({ hostApi, launchInput }) {
    const theme = usePluginTheme();
    const t = usePluginTranslation();
    const input = useMemo(() => AnalyticsViewWidgetInputV1Schema.safeParse(launchInput), [launchInput]);
    const { value: resource, refresh } = useLivePluginResourceProjection(detailResource, detailProjection, snapshot => snapshot, {
        enabled: input.success,
    });
    const result = resource.freshness === 'fresh' ? resource.value : undefined;
    const enrichment = useMemo(() => input.success && result ? analyticsViewContext(input.data, result.detail) : null,
        [input, result]);
    usePublishCurrentUiContext(hostApi, enrichment);
    const [opening, setOpening] = useState(false);
    const [sideChatFailed, setSideChatFailed] = useState(false);
    const [chartOpenFailure, setChartOpenFailure] = useState<PluginActionExecution>({ status: 'idle' });

    if (!input.success) return <ErrorState title="Choose a saved view from a Board" />;
    if (resource.error) return <ErrorState title="Couldn’t open this saved view" resourceError={resource.error} onRetry={refresh} />;
    if (!result) return <LoadingState title="Opening saved view" />;
    return <Screen><ScrollArea><Stack gap="medium">
        {renderInertDeclarativeView(result.root, theme, labels)}
        {result.detail.sourceKind === 'database-query' && result.detail.chartSelection ? <>
            <Button title={t('plugins.database.savedQuery.editViewChart', 'Edit chart')} variant="secondary"
                onPress={async () => {
                    setChartOpenFailure({ status: 'idle' });
                    try {
                        const chart = { editChartArtifactId: input.data.artifactId };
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
        <Button title="Ask agent" variant="secondary" disabled={opening} onPress={async () => {
            setOpening(true);
            setSideChatFailed(false);
            try {
                await hostApi.openSideChat({ kind: 'seed', seed: { prompt: 'Help me understand this saved view.' } });
            } catch {
                setSideChatFailed(true);
            } finally {
                setOpening(false);
            }
        }} />
        {sideChatFailed ? <ErrorState layout="line" title="Couldn’t open Side Chat" /> : null}
    </Stack></ScrollArea></Screen>;
});
