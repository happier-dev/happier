export const SETTLE_INCIDENTS_LOCAL_ID = 'capture/regressions/settle-incidents';
export const SETTLE_INCIDENTS_ACTION_ID = `happier.telemetry/actions/${SETTLE_INCIDENTS_LOCAL_ID}` as const;
export const SENTRY_LIST_INSTANCES_ACTION = { pluginId: 'happier.sentry', localId: 'sentry/list-instances' } as const;
export const SENTRY_ISSUE_STATUS_ACTION = { pluginId: 'happier.sentry', localId: 'sentry/resolve-issue' } as const;
export const PUBLISH_COMPARISON_LOCAL_ID = 'capture/regressions/publish';
export const PUBLISH_COMPARISON_ACTION_ID = `happier.telemetry/actions/${PUBLISH_COMPARISON_LOCAL_ID}` as const;
