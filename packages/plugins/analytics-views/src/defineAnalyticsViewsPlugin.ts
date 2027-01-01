import { definePlugin, type DefinedPlugin, type PluginContributionRef } from '@happier-dev/plugin-sdk';
import type { ActionContract } from '@happier-dev/plugin-sdk/actions';
import { ANALYTICS_VIEW_ARTIFACT_KIND_V1 } from '@happier-dev/plugin-sdk/resources';
import {
    ANALYTICS_VIEW_DETAIL_ID, ANALYTICS_VIEW_DETAIL_RENDERER_ID, ANALYTICS_VIEW_DETAIL_RESOURCE_ID,
    ANALYTICS_VIEW_DETAIL_UI_ARTIFACT_ID,
    ANALYTICS_VIEW_DOCUMENT_ID, ANALYTICS_VIEW_OPEN_ACTION_ID, ANALYTICS_VIEW_WIDGET_ID, ANALYTICS_VIEWS_PLUGIN_ID,
} from './actionIds.js';
import { createAnalyticsViewAccountActions } from './viewAccountActions.js';
import { createAnalyticsViewActions } from './viewActions.js';
import { openAnalyticsViewAction } from './viewDetail.js';
import { AnalyticsViewWidgetInputV1Schema } from './viewInput.js';
import { analyticsViewDetailResource, analyticsViewDocumentResource, analyticsViewHostedResources } from './viewWidget.js';

const renderer = 'saved-view-document';
const widgetInputSchema = AnalyticsViewWidgetInputV1Schema.jsonSchema;
const artifactInput = {
    path: 'artifactId', title: { key: 'plugins.analyticsViews.text.dataView', fallback: 'Data View' }, widget: 'select', required: true,
    optionsSourceId: ANALYTICS_VIEW_ARTIFACT_KIND_V1,
} as const;

export function defineAnalyticsViewsPlugin(queryReadAction: PluginContributionRef, connectionReadAction: PluginContributionRef):
    DefinedPlugin<string, Readonly<Record<string, ActionContract>>, Readonly<Record<string, readonly unknown[]>>> {
    return definePlugin({
        id: ANALYTICS_VIEWS_PLUGIN_ID,
        version: '0.0.0',
        displayName: { key: 'plugin.analyticsViews.name', fallback: 'Data Views' },
        description: { key: 'plugin.analyticsViews.description', fallback: 'Read saved queries and place results on existing work boards.' },
        entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
        actions: {
            ...createAnalyticsViewActions(queryReadAction, connectionReadAction),
            ...createAnalyticsViewAccountActions(queryReadAction),
            [ANALYTICS_VIEW_OPEN_ACTION_ID]: openAnalyticsViewAction,
        },
        ui: { translations: [
          { locale: 'en', resourceId: 'i18n-en' },
          { locale: 'de', resourceId: 'i18n-de' },
          { locale: 'es', resourceId: 'i18n-es' },
          { locale: 'fr', resourceId: 'i18n-fr' },
          { locale: 'it', resourceId: 'i18n-it' },
          { locale: 'pt', resourceId: 'i18n-pt' },
          { locale: 'ca', resourceId: 'i18n-ca' },
          { locale: 'ru', resourceId: 'i18n-ru' },
          { locale: 'pl', resourceId: 'i18n-pl' },
          { locale: 'ja', resourceId: 'i18n-ja' },
          { locale: 'zh-Hans', resourceId: 'i18n-zh-hans' },
          { locale: 'zh-Hant', resourceId: 'i18n-zh-hant' },
        ],
            renderers: [{
                id: renderer, kind: 'declarative',
                root: { kind: 'stack', children: [] },
                documentSource: { kind: 'resource', resourceId: ANALYTICS_VIEW_DOCUMENT_ID },
            }, {
                id: ANALYTICS_VIEW_DETAIL_RENDERER_ID, kind: 'reactNative', artifact: ANALYTICS_VIEW_DETAIL_UI_ARTIFACT_ID,
                requiredHostMethods: [
                    'readResource', 'watchResource', 'openSideChat', 'publishCurrentUiContext',
                    'openSurface',
                    'executeAction',
                ],
            }],
            views: [{
                id: ANALYTICS_VIEW_WIDGET_ID, container: 'widget', target: { kind: 'app' },
                title: { key: 'plugin.analyticsViews.widget', fallback: 'Data View' }, renderer,
                description: { key: 'plugins.analytics-views.widget.description', fallback: 'The results of a saved query, for the period you choose.' },
                home: { default: 'available' },
                sizeDeclaration: { sizes: ['wide', 'full', 'large'], defaultSize: 'full' },
                inputs: { fields: [artifactInput,
                    { path: 'range', title: { key: 'plugins.analyticsViews.text.period', fallback: 'Period' }, widget: 'date_range' },
                    { path: 'parameters', title: { key: 'plugins.analyticsViews.text.queryParameters', fallback: 'Query parameters' }, widget: 'database_values' },
                ] },
                inputSchema: widgetInputSchema,
            }, {
                id: ANALYTICS_VIEW_DETAIL_ID, container: 'appPage', target: { kind: 'app' },
                title: { key: 'plugin.analyticsViews.savedView', fallback: 'Data View' }, icon: 'chart', renderer: ANALYTICS_VIEW_DETAIL_RENDERER_ID,
            }],
        },
        resources: {
          'i18n-en': { kind: 'asset', path: 'src/i18n/en.json', contentType: 'application/json' },
          'i18n-de': { kind: 'asset', path: 'src/i18n/de.json', contentType: 'application/json' },
          'i18n-es': { kind: 'asset', path: 'src/i18n/es.json', contentType: 'application/json' },
          'i18n-fr': { kind: 'asset', path: 'src/i18n/fr.json', contentType: 'application/json' },
          'i18n-it': { kind: 'asset', path: 'src/i18n/it.json', contentType: 'application/json' },
          'i18n-pt': { kind: 'asset', path: 'src/i18n/pt.json', contentType: 'application/json' },
          'i18n-ca': { kind: 'asset', path: 'src/i18n/ca.json', contentType: 'application/json' },
          'i18n-ru': { kind: 'asset', path: 'src/i18n/ru.json', contentType: 'application/json' },
          'i18n-pl': { kind: 'asset', path: 'src/i18n/pl.json', contentType: 'application/json' },
          'i18n-ja': { kind: 'asset', path: 'src/i18n/ja.json', contentType: 'application/json' },
          'i18n-zh-hans': { kind: 'asset', path: 'src/i18n/zh-Hans.json', contentType: 'application/json' },
          'i18n-zh-hant': { kind: 'asset', path: 'src/i18n/zh-Hant.json', contentType: 'application/json' },

            [ANALYTICS_VIEW_DOCUMENT_ID]: analyticsViewDocumentResource,
            [ANALYTICS_VIEW_DETAIL_RESOURCE_ID]: analyticsViewDetailResource,
            ...analyticsViewHostedResources,
        },
    });
}
