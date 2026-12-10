import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

const tracker = vi.hoisted(() => ({
  active: 0,
  peak: 0,
  trackReads: false,
}));

vi.mock('../privateBearerFile', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../privateBearerFile')>();
  return {
    ...actual,
    readPrivateOwnerFile: async (...args: Parameters<typeof actual.readPrivateOwnerFile>) => {
      if (tracker.trackReads) {
        tracker.active += 1;
        tracker.peak = Math.max(tracker.peak, tracker.active);
        await delay(20);
        try {
          return await actual.readPrivateOwnerFile(...args);
        } finally {
          tracker.active -= 1;
        }
      }
      return await actual.readPrivateOwnerFile(...args);
    },
  };
});

import {
  retainWorkflowRequesterCredentials,
  settleWorkflowAutomationRequesterRetirement,
} from './requesterCustody';

describe('W69 requesterCustody parallel multi-scope retirement read cost contract', () => {
  afterEach(() => {
    tracker.active = 0;
    tracker.peak = 0;
    tracker.trackReads = false;
  });

  it('reads all automation trigger custody bindings concurrently in settleWorkflowAutomationRequesterRetirement', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'w69-custody-retire-'));
    const attribution = {
      serverId: 'home',
      accountId: 'guest-w69',
      machineId: 'mach-w69',
      installationId: 'inst-w69',
    };
    const automationId = '11111111-1111-4111-8111-111111111111';
    const scopeIds = ['trig-1', 'trig-2', 'trig-3', 'trig-4'];
    try {
      for (const scopeId of scopeIds) {
        await retainWorkflowRequesterCredentials({
          scopeId,
          automationId,
          attribution,
          happyHomeDir: dir,
          credentials: { token: 'guest-token', encryption: null },
        });
      }

      tracker.active = 0;
      tracker.peak = 0;
      tracker.trackReads = true;

      await settleWorkflowAutomationRequesterRetirement({
        happyHomeDir: dir,
        serverId: attribution.serverId,
        machineId: attribution.machineId,
        installationId: attribution.installationId,
        accountId: attribution.accountId,
        automationId,
      });

      // Before fix: 4 scope binding files read serially in for-of loop (peak === 1).
      // After fix: all 4 binding files read concurrently via Promise.all (peak === 4).
      expect(tracker.peak).toBe(4);
    } finally {
      tracker.trackReads = false;
      await rm(dir, { recursive: true, force: true });
    }
  });
});
