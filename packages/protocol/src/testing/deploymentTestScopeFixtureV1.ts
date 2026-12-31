// The complete Start Action input driven by the App and replayed against SQLite.
export const scopedVisitorStartNow = 1_900_000_000_000;
const dayMs = 86_400_000;
export const scopedVisitorStartInput = {
    serverId: `srv_${'c'.repeat(32)}`, environmentId: 'env-production', key: 'basket-button', expectedRevision: 1,
    ruleId: 'original', shares: [{ versionId: 'original', percent: 50 }, { versionId: 'a', percent: 50 }],
    newVisitorsUntilMs: scopedVisitorStartNow + 14 * dayMs, resultOnMs: scopedVisitorStartNow + 21 * dayMs,
    participation: 10, groupIds: ['trade'],
};
