export const HOSTED_DATA_VIEW_PUBLISH_ACTION_ID_V1 = 'dataViews.hosted.publish' as const;
export const HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1 = 'dataViews.hosted.invalidate' as const;
export const HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1 = 'dataViews.hosted.result.read' as const;
export const HOSTED_DATA_VIEW_REMOVE_ACTION_ID_V1 = 'dataViews.hosted.remove' as const;
export const HOSTED_DATA_VIEW_PREPARE_DELIVERY_ACTION_ID_V1 = 'dataViews.hosted.delivery.prepare' as const;
export const HOSTED_DATA_VIEW_ACTION_IDS_V1 = [
  HOSTED_DATA_VIEW_REMOVE_ACTION_ID_V1,
  HOSTED_DATA_VIEW_PUBLISH_ACTION_ID_V1, HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1, HOSTED_DATA_VIEW_READ_RESULT_ACTION_ID_V1,
  HOSTED_DATA_VIEW_PREPARE_DELIVERY_ACTION_ID_V1,
] as const;
