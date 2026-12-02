import { describe, expect, it } from 'vitest';

import { machinePageTabCounts } from './machinePageTabCounts';

const updates = (pendingSecurity: number) => ({
  status: 'drifted' as const,
  backend: 'apt',
  pendingSecurity,
  pendingAll: pendingSecurity + 4,
});

describe('Machine page tab counts (lab mOv "Services 9", siaGrade "Security • 2")', () => {
  it('counts the services quietly and the Security fixes as needing the person, not the packages', () => {
    const counts = machinePageTabCounts({
      online: true,
      managedServices: { running: 9, failing: 0 },
      updates: updates(3),
    });
    expect(counts.get('services')).toEqual({ count: '9' });
    // 3 security updates are one thing to fix (one "Review updates…" row), never "3".
    expect(counts.get('security')).toEqual({
      count: '1',
      countTone: 'warning',
    });
  });

  it('counts a waiting restart as its own fix beside the security updates', () => {
    const counts = machinePageTabCounts({
      online: true,
      managedServices: null,
      updates: { ...updates(16), rebootNeeded: true },
    });
    expect(counts.get('security')).toEqual({ count: '2', countTone: 'warning' });
    expect(machinePageTabCounts({ online: true, managedServices: null, updates: { ...updates(0), rebootNeeded: true } })
      .get('security')).toEqual({ count: '1', countTone: 'warning' });
  });

  it('says how many services fail, as the needs-you count, when some do', () => {
    const counts = machinePageTabCounts({
      online: true,
      managedServices: { running: 2, failing: 1 },
      updates: null,
    });
    expect(counts.get('services')).toEqual({ count: '1', countTone: 'danger' });
    expect(counts.has('security')).toBe(false);
  });

  it("shows no count it cannot stand behind: nothing reported, nothing waiting, or an offline Machine's last answer", () => {
    expect(
      machinePageTabCounts({
        online: true,
        managedServices: null,
        updates: updates(0),
      }).size,
    ).toBe(0);
    expect(
      machinePageTabCounts({
        online: true,
        managedServices: { running: 0, failing: 0 },
        updates: null,
      }).size,
    ).toBe(0);
    expect(
      machinePageTabCounts({
        online: false,
        managedServices: { running: 9, failing: 1 },
        updates: updates(3),
      }).size,
    ).toBe(0);
  });
});
