import {
    ANALYTICS_SELECTION_READING_ACTION_V1, ANALYTICS_VIEW_DETAIL_RESOURCE_ID_V1, ANALYTICS_VIEW_DETAIL_SURFACE_V1, ANALYTICS_VIEW_SOURCE_PLACEMENT_ACTION_V1,
} from '@happier-dev/database-protocol/v1';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import { DATABASE_PLUGIN_ID_V1, DATABASE_STATEMENT_RUN_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/database';
import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/plugin-sdk/protocol';
import { ANALYTICS_VIEW_ACTION_IDS as artifactActionIds } from '@happier-dev/plugin-sdk/resources';

export const ANALYTICS_VIEW_ACTION_IDS = {
    ...artifactActionIds,
    readSeries: WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1.localId,
    readAnalyticsSelection: ANALYTICS_SELECTION_READING_ACTION_V1.localId,
    sourcePlacement: ANALYTICS_VIEW_SOURCE_PLACEMENT_ACTION_V1.localId,
    readHosted: 'read-hosted',
} as const;

export { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_DOCUMENT_ID, ANALYTICS_VIEW_WIDGET_ID } from '@happier-dev/plugin-sdk/resources';
export const ANALYTICS_VIEW_DETAIL_ID = ANALYTICS_VIEW_DETAIL_SURFACE_V1.localId;
export const ANALYTICS_VIEW_DETAIL_RENDERER_ID = 'saved-view-renderer';
export const ANALYTICS_VIEW_DETAIL_RESOURCE_ID = ANALYTICS_VIEW_DETAIL_RESOURCE_ID_V1;
export const ANALYTICS_VIEW_DETAIL_UI_ARTIFACT_ID = 'saved-view-native';
export const ANALYTICS_VIEW_OPEN_ACTION_ID = 'open-view';

export const runViewStatement = {
    pluginId: DATABASE_PLUGIN_ID_V1,
    localId: databaseActionLocalIdV1(DATABASE_STATEMENT_RUN_ACTION_ID_V1),
};
