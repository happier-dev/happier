import { ANALYTICS_VIEWS_PLUGIN_ID } from '../artifacts/artifactActionIdsV1.js';
import type { QualifiedPluginActionId } from '../plugins/actions/qualifiedActionId.js';

export const HOSTED_DATA_VIEW_DELIVER_ACTION_ID_V1 =
    `${ANALYTICS_VIEWS_PLUGIN_ID}/actions/hosted-delivery` satisfies QualifiedPluginActionId;

export const HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1 = 'dataViews.hosted.invalidate' as const;
export const HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1 = 'dataViews.hosted.result.read' as const;
export const HOSTED_DATA_VIEW_REMOVE_ACTION_ID_V1 = 'dataViews.hosted.remove' as const;
export const HOSTED_DATA_VIEW_PREPARE_DELIVERY_ACTION_ID_V1 = 'dataViews.hosted.delivery.prepare' as const;
export const HOSTED_DATA_VIEW_ACTION_IDS_V1 = [
  HOSTED_DATA_VIEW_REMOVE_ACTION_ID_V1,
  HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1, HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1,
  HOSTED_DATA_VIEW_PREPARE_DELIVERY_ACTION_ID_V1,
] as const;
