import { definePlugin, type PluginContributionRef } from '@happier-dev/plugin-sdk';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import {
    ANALYTICS_VIEW_DETAIL_ID, ANALYTICS_VIEW_DETAIL_RENDERER_ID, ANALYTICS_VIEW_DETAIL_RESOURCE_ID,
    ANALYTICS_VIEW_DETAIL_UI_ARTIFACT_ID,
    ANALYTICS_VIEW_DOCUMENT_ID, ANALYTICS_VIEW_OPEN_ACTION_ID, ANALYTICS_VIEW_WIDGET_ID, ANALYTICS_VIEWS_PLUGIN_ID,
} from './actionIds.js';
import { createAnalyticsViewActions } from './viewActions.js';
import { openAnalyticsViewAction } from './viewDetail.js';
import { AnalyticsViewWidgetInputV1Schema } from './viewInput.js';
import { analyticsViewDetailResource, analyticsViewDocumentResource } from './viewWidget.js';

const renderer = 'saved-view-document';
const widgetInputSchema = AnalyticsViewWidgetInputV1Schema.jsonSchema;
const artifactInput = {
    path: 'artifactId', title: 'Saved view', widget: 'select', required: true,
    optionsSourceId: ANALYTICS_VIEW_ARTIFACT_KIND_V1,
} as const;

export function defineAnalyticsViewsPlugin(queryReadAction: PluginContributionRef, connectionReadAction: PluginContributionRef) {
    return definePlugin({
        id: ANALYTICS_VIEWS_PLUGIN_ID,
        version: '0.0.0',
        displayName: 'Analytics Views',
        description: 'Read saved queries and place results on existing work boards.',
        entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
        actions: { ...createAnalyticsViewActions(queryReadAction, connectionReadAction),
            [ANALYTICS_VIEW_OPEN_ACTION_ID]: openAnalyticsViewAction },
        ui: {
            renderers: [{
                id: renderer, kind: 'declarative',
                root: { kind: 'stack', children: [] },
                documentSource: { kind: 'resource', resourceId: ANALYTICS_VIEW_DOCUMENT_ID },
            }, {
                id: ANALYTICS_VIEW_DETAIL_RENDERER_ID, kind: 'reactNative', artifact: ANALYTICS_VIEW_DETAIL_UI_ARTIFACT_ID,
                requiredHostMethods: [
                    'readResource', 'watchResource', 'openSideChat', 'publishCurrentUiContext',
                    'executeAction', 'actionControl', 'notify',
                ],
            }],
            views: [{
                id: ANALYTICS_VIEW_WIDGET_ID, container: 'widget', target: { kind: 'app' },
                title: 'Analytics view', renderer,
                home: { default: 'available' },
                sizeDeclaration: { sizes: ['wide'], defaultSize: 'wide' },
                inputs: { fields: [artifactInput,
                    { path: 'range', title: 'Period', widget: 'date_range' },
                    { path: 'parameters', title: 'Query parameters', widget: 'database_values' },
                ] },
                inputSchema: widgetInputSchema,
            }, {
                id: ANALYTICS_VIEW_DETAIL_ID, container: 'appPage', target: { kind: 'app' },
                title: 'Saved view', renderer: ANALYTICS_VIEW_DETAIL_RENDERER_ID,
            }],
        },
        resources: {
            [ANALYTICS_VIEW_DOCUMENT_ID]: analyticsViewDocumentResource,
            [ANALYTICS_VIEW_DETAIL_RESOURCE_ID]: analyticsViewDetailResource,
        },
    });
}
