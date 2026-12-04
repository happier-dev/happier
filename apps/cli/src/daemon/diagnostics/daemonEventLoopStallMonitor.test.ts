import { describe, expect, it } from 'vitest';

import { createDaemonSelfVitalsReader } from './daemonEventLoopStallMonitor';

describe('createDaemonSelfVitalsReader', () => {
  it('projects process memory and measured busy share since the last sample', () => {
    const reader = createDaemonSelfVitalsReader();
    reader.sample();
    const until = performance.now() + 20;
    while (performance.now() < until) { /* Real event-loop work at the runtime boundary. */ }
    const self = reader.snapshot();
    expect(self.rssBytes).toBeGreaterThan(0);
    expect(self.heapUsedBytes).toBeGreaterThan(0);
    expect(self.heapTotalBytes).toBeGreaterThanOrEqual(self.heapUsedBytes);
    expect(self.eventLoopBusyFraction).toBeGreaterThan(0);
    expect(self.eventLoopBusyFraction).toBeLessThanOrEqual(1);
    expect(self.activeHandleCount).toBeGreaterThanOrEqual(0);
  });
});
