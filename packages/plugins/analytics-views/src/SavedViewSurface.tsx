import { useMemo, useState } from 'react';
import { isDatabaseQueryAnalyticsViewV1, openAnalyticsViewArtifact } from '@happier-dev/database-protocol/v1';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { SavedQueryViewForm, type SavedQueryViewChartEdit } from '@happier-dev/plugins-database-workbench/saved-query-view-form';
import {
    Action, Button, defineUiSurface, ErrorState, LoadingState, Screen, ScrollArea, Stack, Text,
    useLivePluginResourceProjection, usePluginTheme, usePluginTranslation, usePublishCurrentUiContext,
} from '@happier-dev/plugin-ui';
import { renderInertDeclarativeView } from '@happier-dev/plugin-ui/declarative';
import { projectPluginActionRejectionV1, useExecutePluginAction, type PluginActionExecution } from '@happier-dev/plugin-ui/hostApi';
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
    const artifactRead = useExecutePluginAction('artifact.get');
    const chartEdit = useMemo<PluginActionExecution<SavedQueryViewChartEdit>>(() => {
        if (artifactRead.execution.status !== 'success') return artifactRead.execution;
        try {
            const read = artifactRead.execution.result;
            if (isPluginActionApprovalRequestCreated(read)) {
                throw new PluginError({ code: 'analytics_view_artifact_approval_required', details: read });
            }
            const view = openAnalyticsViewArtifact(read.artifact);
            if (view.access !== 'owner' && view.access !== 'edit') throw new PluginError({ code: 'permission_denied' });
            if (!isDatabaseQueryAnalyticsViewV1(view) || view.presentation.kind !== 'chart') {
                throw new PluginError({ code: 'analytics_view_invalid' });
            }
            const { artifactId, revision, title, source, presentation, parameters } = view;
            return { status: 'success', result: { artifactId, expectedRevision: revision, title, source, presentation,
                ...(parameters === undefined ? {} : { parameters }) } };
        } catch (error) {
            return projectPluginActionRejectionV1(error, t);
        }
    }, [artifactRead.execution, t]);

    if (!input.success) return <ErrorState title="Choose a saved view from a Board" />;
    if (chartEdit.status === 'success' && chartEdit.result.artifactId === input.data.artifactId) {
        return <Screen><ScrollArea><Stack gap="medium">
            <Text value={chartEdit.result.title} />
            <SavedQueryViewForm edit={chartEdit.result} onDone={artifactRead.reset} />
            <Button title={t('plugins.database.savedQuery.cancelViewEdit', 'Cancel')} variant="secondary" onPress={artifactRead.reset} />
        </Stack></ScrollArea></Screen>;
    }
    if (resource.error) return <ErrorState title="Couldn’t open this saved view" resourceError={resource.error} onRetry={refresh} />;
    if (!result) return <LoadingState title="Opening saved view" />;
    return <Screen><ScrollArea><Stack gap="medium">
        {renderInertDeclarativeView(result.root, theme, labels)}
        {result.detail.sourceKind === 'database-query' && result.detail.chartSelection ? <>
            <Button title={t('plugins.database.savedQuery.editViewChart', 'Edit chart')} variant="secondary"
                busy={chartEdit.status === 'pending'} onPress={() => void artifactRead.execute({ artifactId: input.data.artifactId })} />
            <Action.Failure execution={chartEdit} />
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
