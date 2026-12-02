import { describe, expect, it } from 'vitest';

import { firstDeployCardServes } from './DeploymentFirstDeployCard';

describe('firstDeployCardServes (R8 D2)', () => {
  it('keeps the earlier deploy serving after the person cancels a redeploy, and nothing after a canceled first deploy', () => {
    // Vercel read CANCELED on the redeploy while the earlier READY deploy stayed active.
    expect(firstDeployCardServes({ phase: 'cancelled', latestId: 'redeploy', activeId: 'earlier', activeReceipt: true })).toBe(true);
    // A canceled first deploy: nothing is active.
    expect(firstDeployCardServes({ phase: 'cancelled', latestId: 'first', activeId: null, activeReceipt: false })).toBe(false);
    // The active deployment is the canceled one itself: it serves nothing new.
    expect(firstDeployCardServes({ phase: 'cancelled', latestId: 'first', activeId: 'first', activeReceipt: true })).toBe(false);
    expect(firstDeployCardServes({ phase: 'live', latestId: 'first', activeId: 'first', activeReceipt: true })).toBe(true);
    expect(firstDeployCardServes({ phase: 'failed', latestId: 'redeploy', activeId: 'earlier', activeReceipt: true })).toBe(false);
  });
});
