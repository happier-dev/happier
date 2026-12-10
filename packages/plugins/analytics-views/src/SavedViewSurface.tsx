import { useMemo, useState } from 'react';
import {
    Button, defineUiSurface, ErrorState, LoadingState, Screen, ScrollArea, Stack,
    useLivePluginResourceProjection, usePluginTheme, usePublishCurrentUiContext,
} from '@happier-dev/plugin-ui';
import { renderInertDeclarativeView } from '@happier-dev/plugin-ui/declarative';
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
        {renderInertDeclarativeView(result.root, theme, labels)}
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
