import type { ActiveProjectAccountRowsSnapshot } from './projectAccountRows';

export function createPlainProjectAccountRowsSnapshotFixture(
  snapshot: Omit<ActiveProjectAccountRowsSnapshot, 'source' | 'accountMode'>,
): ActiveProjectAccountRowsSnapshot {
  return { ...snapshot, source: 'network', accountMode: 'plain' };
}
