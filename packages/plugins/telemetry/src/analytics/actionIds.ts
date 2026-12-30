import { TELEMETRY_EVENTS_BOT_TRAFFIC_ACTION_ID_V1 } from '@happier-dev/plugin-sdk/database';

export const analyticsReadActionIds = {
    webVitals: 'events/web-vitals',
    referralChannels: 'events/referral-channels',
} as const;

export type AnalyticsReadActionId = typeof analyticsReadActionIds[keyof typeof analyticsReadActionIds];
export type AnalyticsCaptureReadActionId = AnalyticsReadActionId | typeof TELEMETRY_EVENTS_BOT_TRAFFIC_ACTION_ID_V1;
