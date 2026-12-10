import { definePlugin, type PluginContributionRef } from '@happier-dev/plugin-sdk';
import type { PluginActionResultById } from '@happier-dev/plugin-sdk/actions';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import {
    ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEW_DETAIL_ID, ANALYTICS_VIEW_DETAIL_RENDERER_ID, ANALYTICS_VIEW_DETAIL_RESOURCE_ID,
    ANALYTICS_VIEW_DETAIL_UI_ARTIFACT_ID,
    ANALYTICS_VIEW_DOCUMENT_ID, ANALYTICS_VIEW_OPEN_ACTION_ID, ANALYTICS_VIEW_WIDGET_ID, ANALYTICS_VIEWS_PLUGIN_ID,
} from './actionIds.js';
import { createAnalyticsViewActions } from './viewActions.js';
import { openAnalyticsViewAction } from './viewDetail.js';
import { AnalyticsViewArtifactIdV1Schema, AnalyticsViewWidgetInputV1Schema } from './viewInput.js';
import { analyticsViewDetailResource, analyticsViewDocumentResource } from './viewWidget.js';

const renderer = 'saved-view-document';
const savedViewInputType = 'saved-view-reference';
const savedViewOptions = 'saved-view-options';
const widgetInputSchema = AnalyticsViewWidgetInputV1Schema.jsonSchema;
const savedViewIdSchema = AnalyticsViewArtifactIdV1Schema.jsonSchema;
const artifactInput = {
    path: 'artifactId', title: 'Saved view', widget: 'select', required: true,
    inputType: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: savedViewInputType },
} as const;
const listViews = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.list };

export function defineAnalyticsViewsPlugin(queryReadAction: PluginContributionRef, connectionReadAction: PluginContributionRef) {
    return definePlugin({
        id: ANALYTICS_VIEWS_PLUGIN_ID,
        version: '0.0.0',
        displayName: 'Analytics Views',
        description: 'Read saved queries and place results on existing work boards.',
        entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
        actions: { ...createAnalyticsViewActions(queryReadAction, connectionReadAction),
            [ANALYTICS_VIEW_OPEN_ACTION_ID]: openAnalyticsViewAction },
        inputTypes: {
            [savedViewInputType]: { title: artifactInput.title, semantic: 'analytics-view',
                valueSchema: savedViewIdSchema, options: { resource: savedViewOptions } },
        },
        ui: {
            renderers: [{
                id: renderer, kind: 'declarative',
                root: { kind: 'text', text: 'Choose a saved view.' },
                documentSource: { kind: 'resource', resourceId: ANALYTICS_VIEW_DOCUMENT_ID },
            }, {
                id: ANALYTICS_VIEW_DETAIL_RENDERER_ID, kind: 'reactNative', artifact: ANALYTICS_VIEW_DETAIL_UI_ARTIFACT_ID,
                requiredHostMethods: ['readResource', 'watchResource', 'openSideChat', 'publishCurrentUiContext'],
            }],
            views: [{
                id: ANALYTICS_VIEW_WIDGET_ID, container: 'widget', target: { kind: 'app' },
                title: 'Analytics view', renderer,
                home: { default: 'available' },
                sizeDeclaration: { sizes: ['wide'], defaultSize: 'wide' },
                inputs: { fields: [artifactInput,
                    { path: 'range', title: 'Period', widget: 'json' },
                    { path: 'parameters', title: 'Query parameters', widget: 'json' },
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
            [savedViewOptions]: {
                source: 'dynamic', kind: 'config', contentType: 'application/json', scope: 'global',
                execution: { target: 'daemon' }, optionsAction: listViews.localId,
                runtime: {
                    async read({ readAction, query, signal }) {
                        const outcome = await readAction(listViews, query?.cursor ? { cursor: query.cursor } : {}, { signal });
                        if (!outcome.ok) throw new PluginError({
                            code: outcome.errorCode, message: outcome.error, failureCause: outcome.failureCause,
                            effectAttempted: outcome.effectAttempted,
                            details: outcome.details === undefined ? undefined : projectNativeJsonValueForTransport(outcome.details),
                        });
                        // Analytics Views returns the result already admitted by the Artifact list Action.
                        const { items, nextCursor } = outcome.result as PluginActionResultById['artifact.list'];
                        const options = items.flatMap(({ artifactId, header: { title } }) =>
                            typeof title === 'string' ? [{ value: artifactId, label: title }] : []);
                        return JSON.stringify({ options, nextCursor });
                    },
                    observe: () => ({ dispose() {} }),
                },
            },
        },
    });
}
