import { useMemo, useState } from 'react';
import {
    Button, defineUiSurface, ErrorState, LoadingState, Screen, ScrollArea, Stack,
    useLivePluginResourceProjection, usePluginTheme, usePublishCurrentUiContext,
} from '@happier-dev/plugin-ui';
import { renderInertDeclarativeView } from '@happier-dev/plugin-ui/declarative';
import type { PluginDeclarativeDocumentV1, ResourceContent } from '@happier-dev/plugin-sdk/ui';

import type { PluginClientApi } from '@happier-dev/plugin-sdk';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import type { PluginUiContextEnrichmentV1 } from '@happier-dev/plugin-sdk/ui';

import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEWS_PLUGIN_ID } from './actionIds.js';
import { AnalyticsViewWidgetInputV1Schema } from './viewActions.js';
import type { AnalyticsViewDefinitionInputV1, AnalyticsViewSeriesInputV1 } from './viewContract.js';

const ANALYTICS_VIEW_DETAIL_ID = 'saved-view-detail';
const ANALYTICS_VIEW_DETAIL_RESOURCE_ID = 'view-detail';
const ANALYTICS_VIEW_OPEN_ACTION_ID = 'open-view';

type AnalyticsViewDetail = Readonly<{
    sourceKind: AnalyticsViewDefinitionInputV1['source']['kind'];
    dimensions: readonly string[];
    period?: AnalyticsViewSeriesInputV1['range'];
}>;

function activateAnalyticsViewDetail(api: PluginClientApi): void {
    api.actions.register(ANALYTICS_VIEW_OPEN_ACTION_ID, async (raw, { ui, signal }) => {
        const input = AnalyticsViewWidgetInputV1Schema.parse(raw);
        await ui.openSurface(ANALYTICS_VIEW_DETAIL_ID, projectNativeJsonValueForTransport(input), { signal });
        return null;
    });
}

function analyticsViewContext(
    input: ReturnType<typeof AnalyticsViewWidgetInputV1Schema.parse>,
    detail: AnalyticsViewDetail,
): PluginUiContextEnrichmentV1 {
    return {
        recordRef: { kind: 'analytics-view', id: input.artifactId },
        detail: { viewId: input.artifactId, sourceKind: detail.sourceKind, dimensions: [...detail.dimensions],
            ...(detail.period ? { period: detail.period } : {}) },
        commands: [{ title: 'Read this saved view', command: {
            kind: 'executeAction', action: ANALYTICS_VIEW_ACTION_IDS.read,
            input: projectNativeJsonValueForTransport(input),
        } }],
    };
}

export const activate = activateAnalyticsViewDetail;

const detailResource = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_DETAIL_RESOURCE_ID } as const;
const detailProjection = {
    decode(content: ResourceContent): { document: PluginDeclarativeDocumentV1; detail: AnalyticsViewDetail } {
        // This is the plugin's admitted surface Resource, consumed through the mounted Resource owner.
        return JSON.parse(new TextDecoder().decode(content.bytes));
    },
};
const labels = { success: 'Success', warning: 'Warning', error: 'Error', incomplete: 'Some results are unavailable.' };

export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(function SavedViewSurface({ hostApi, launchInput }) {
    const theme = usePluginTheme();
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

    if (!input.success) return <ErrorState title="Choose a saved view from a Board" />;
    if (resource.error) return <ErrorState title="Couldn’t open this saved view" resourceError={resource.error} onRetry={refresh} />;
    if (!result) return <LoadingState title="Opening saved view" />;
    return <Screen><ScrollArea><Stack gap="medium">
        {renderInertDeclarativeView(result.document.root, theme, labels)}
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
