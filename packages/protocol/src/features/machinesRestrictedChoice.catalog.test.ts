import { describe, expect, it } from 'vitest';
import { FEATURE_CATALOG, isFeatureId } from './catalog.js';
import { FeaturesResponseSchema } from './payload/featuresResponseSchema.js';
import { readServerEnabledBit } from './serverEnabledBit.js';
import { evaluateServerFeatureDecisions } from './featureDecisionEngine.js';

describe('machines.restrictedChoice (PQ Round 7 Decision 2)', () => {
  it('declares one fail-closed choice feature dependent on machines', () => {
    expect(isFeatureId('machines.restrictedChoice')).toBe(true);
    expect(FEATURE_CATALOG['machines.restrictedChoice']).toMatchObject({
      representation: 'server', defaultFailMode: 'fail_closed', dependencies: ['machines'],
    });
  });

  it.each([undefined, null, { enabled: 'true' }, { enabled: false }, { enabled: true }])(
    'defaults absent/malformed support off and accepts only explicit support: %j', restrictedChoice => {
      const payload = FeaturesResponseSchema.parse({ features: { machines: { enabled: true, restrictedChoice } }, capabilities: {} });
      expect(readServerEnabledBit(payload, 'machines.restrictedChoice')).toBe(restrictedChoice?.enabled === true);
    },
  );

  it('lets the canonical dependency decision disable the choice when machines is disabled', () => {
    const payload = FeaturesResponseSchema.parse({ features: { machines: { enabled: false, restrictedChoice: { enabled: true } } }, capabilities: {} });
    expect(evaluateServerFeatureDecisions({ serverPayload: payload }).get('machines.restrictedChoice')).toMatchObject({
      state: 'disabled', blockedBy: 'dependency', blockingDependencyId: 'machines',
    });
  });
});
