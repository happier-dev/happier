import { definePlugin, type PluginContributionRef } from '@happier-dev/plugin-sdk';
import { ANALYTICS_VIEW_DOCUMENT_ID, ANALYTICS_VIEW_WIDGET_ID, ANALYTICS_VIEWS_PLUGIN_ID } from './actionIds.js';
import { createAnalyticsViewActions } from './viewActions.js';
import type { HostedAnalyticsViewsTransport } from './viewStorage.js';
import { analyticsViewDocumentResource } from './viewWidget.js';

const renderer = 'saved-view-document';
const artifactInput = { path: 'artifactId', title: 'Saved view', widget: 'text', required: true } as const;

export function defineAnalyticsViewsPlugin(queryReadAction: PluginContributionRef, hosted?: HostedAnalyticsViewsTransport) {
    return definePlugin({
        id: ANALYTICS_VIEWS_PLUGIN_ID,
        version: '0.0.0',
        displayName: 'Analytics Views',
        description: 'Read saved queries and place results on existing work boards.',
        entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
        actions: createAnalyticsViewActions(queryReadAction, hosted),
        ui: {
            renderers: [{
                id: renderer, kind: 'declarative',
                root: { kind: 'text', text: 'Choose a saved view.' },
                documentSource: { kind: 'resource', resourceId: ANALYTICS_VIEW_DOCUMENT_ID },
            }],
            views: [{
                id: ANALYTICS_VIEW_WIDGET_ID, container: 'widget', target: { kind: 'app' },
                title: 'Analytics view', renderer,
                home: { default: 'available' },
                sizeDeclaration: { sizes: ['wide'], defaultSize: 'wide' },
                inputs: { fields: [artifactInput] },
                inputSchema: {
                    type: 'object', additionalProperties: false, required: ['artifactId'],
                    properties: { artifactId: { type: 'string', minLength: 1 } },
                },
            }],
        },
        resources: { [ANALYTICS_VIEW_DOCUMENT_ID]: analyticsViewDocumentResource },
    });
}
