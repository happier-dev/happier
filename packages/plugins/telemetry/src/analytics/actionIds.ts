export const analyticsReadActionIds = {
    webVitals: 'events/web-vitals',
    referralChannels: 'events/referral-channels',
} as const;

export type AnalyticsReadActionId = typeof analyticsReadActionIds[keyof typeof analyticsReadActionIds];
