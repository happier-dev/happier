import { WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/plugin-sdk/protocol';
import { ANALYTICS_VIEW_ACTION_IDS as artifactActionIds } from '@happier-dev/plugin-sdk/resources';

export const ANALYTICS_VIEW_ACTION_IDS = {
    ...artifactActionIds, readSeries: WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1.localId,
} as const;

export { ANALYTICS_VIEWS_PLUGIN_ID } from '@happier-dev/plugin-sdk/resources';

export const ANALYTICS_VIEW_WIDGET_ID = 'saved-view';
export const ANALYTICS_VIEW_DOCUMENT_ID = 'view-document';
