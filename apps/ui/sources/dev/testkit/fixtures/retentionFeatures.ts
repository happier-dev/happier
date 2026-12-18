import { createRootLayoutFeaturesResponse } from './featureFixtures';

export function retentionFeatures(startsAt: number, inactivityDays: number, keepForever = false, plans = false) {
    const base = createRootLayoutFeaturesResponse({ features: { plans: { enabled: plans } } });
    return {
        ...base,
        capabilities: {
            ...base.capabilities,
            server: {
                ...base.capabilities.server,
                retention: {
                    policyVersion: 1,
                    startsAt,
                    noticeDays: 7,
                    enabled: true,
                    sessions: keepForever ? { mode: 'keep_forever' } : { mode: 'remove_cloud_copy', inactivityDays },
                    accountChanges: { mode: 'keep_forever' },
                    voiceSessionLeases: { mode: 'keep_forever' },
                    userFeedItems: { mode: 'keep_forever' },
                    sessionShareAccessLogs: { mode: 'keep_forever' },
                    publicShareAccessLogs: { mode: 'keep_forever' },
                    terminalAuthRequests: { mode: 'keep_forever' },
                    accountAuthRequests: { mode: 'keep_forever' },
                    authPairingSessions: { mode: 'keep_forever' },
                    repeatKeys: { mode: 'keep_forever' },
                    globalLocks: { mode: 'keep_forever' },
                    automationRuns: { mode: 'keep_forever' },
                    automationRunEvents: { mode: 'keep_forever' },
                },
            },
        },
    };
}
