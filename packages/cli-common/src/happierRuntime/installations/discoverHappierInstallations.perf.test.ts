import { describe, expect, it } from 'vitest';

import { discoverHappierInstallations } from './discoverHappierInstallations.js';

describe('discoverHappierInstallations bounded-concurrency cost contract', () => {
  it('overlaps independent managed and self-host filesystem probes with bounded concurrency', async () => {
    let inFlight = 0;
    let peakInFlight = 0;
    let accessCount = 0;

    const tick = () => new Promise<void>((resolve) => {
      setTimeout(resolve, 2);
    });

    const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });

    const fs = {
      access: async () => {
        accessCount += 1;
        inFlight += 1;
        if (inFlight > peakInFlight) peakInFlight = inFlight;
        try {
          await tick();
          throw enoent();
        } finally {
          inFlight -= 1;
        }
      },
      readFile: async () => {
        await tick();
        throw enoent();
      },
      realpath: async () => {
        await tick();
        throw enoent();
      },
    };

    const inventory = await discoverHappierInstallations({
      processEnv: {
        HAPPIER_HOME_DIR: '/tmp/nonexistent-happier-home-w30j',
        HOME: '/tmp/nonexistent-home-w30j',
        PATH: '',
      },
      fs: fs as never,
      commands: { run: () => null },
    });

    expect(inventory.installations).toEqual([]);
    expect(accessCount).toBeGreaterThan(10);
    // Serial loops keep peakInFlight === 1; bounded concurrency runs >= 4 in parallel while staying capped.
    expect(peakInFlight).toBeGreaterThanOrEqual(4);
    expect(peakInFlight).toBeLessThanOrEqual(16);
  });
});
