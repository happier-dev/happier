import { describe, expect, it } from 'vitest';

import { HAPPIER_CLOUD_FREE_LIMITS_V1, HAPPIER_CLOUD_PLANS_CONFIG_V1 } from './happierCloudPlansCatalog.js';
import { PLAN_FACT_LIMIT_KEY, planCompareFactIds, planPrintFactIds } from './planFactIds.js';

const cloudLimits = [HAPPIER_CLOUD_FREE_LIMITS_V1, ...HAPPIER_CLOUD_PLANS_CONFIG_V1.plans.map((plan) => plan.limits)];

describe('plan fact rows', () => {
  it('prints the seven facts every Cloud plan shares, in the ladder order', () => {
    expect(planPrintFactIds(cloudLimits)).toEqual(['history', 'files', 'pins', 'cloudComputers', 'servers', 'monitors', 'voice']);
  });

  it('compares every limit the Cloud catalog carries, the print facts included', () => {
    const ids = planCompareFactIds(cloudLimits);
    expect(ids).toEqual([
      'history', 'subagents', 'toolOutputs', 'pins', 'files', 'machines', 'agents', 'cloudComputers', 'servers', 'monitors',
      'alwaysOnEvents', 'voice', 'voiceSessions', 'automationRuns', 'analytics', 'crawl', 'searchConsole', 'social',
    ]);
    for (const id of planPrintFactIds(cloudLimits)) expect(ids).toContain(id);
  });

  it('leaves out a hosted allowance no plan runs, and names the limit each fact reads', () => {
    const none = [{ ...HAPPIER_CLOUD_FREE_LIMITS_V1, hostedIngressEventsPerMonth: 0, growthCrawlPagesPerMonth: 0 }];
    expect(planCompareFactIds(none)).not.toContain('alwaysOnEvents');
    expect(PLAN_FACT_LIMIT_KEY.crawl).toBe('growthCrawlPagesPerMonth');
  });
});
