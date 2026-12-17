import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import { createDeferred } from '@/testkit/async/deferred';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MachineVitalsAlertTransitionV1 } from '@happier-dev/protocol/machines/vitals/evaluateMachineVitalsAlertsV1';
import { MachineVitalsAlertEpisodeV1Schema } from '@happier-dev/protocol/machines/vitals/machineVitalsHistoryV1';
import { createMachineResourcesPolicyRuntime } from '../../resources/machineResourcesPolicy';
import { createMachineVitalsSampler } from '../createMachineVitalsSampler';
import { createMinuteHistoryStore } from '../history/minuteHistoryStore';
import type { MachineVitalsReader } from '../readers/types';
import { createMachineVitalsAlerts } from './machineVitalsAlerts';

const roots: string[] = [];
afterEach(async () => { vi.useRealTimers(); await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

describe('machine vitals alert lifecycle', () => {
  it.each([
    { save: 'minute history', expectedRules: ['disk', 'memory'], sustainMs: 120_000 },
    { save: 'alert history', expectedRules: ['memory', 'disk'], sustainMs: 60_000 },
  ])('delivers once when saving $save keeps failing', async ({ save, expectedRules, sustainMs }) => {
    vi.useFakeTimers();
    const initialTime = Date.UTC(2026, 9, 10, 23, 59);
    vi.setSystemTime(initialTime);
    const directory = await mkdtemp(join(tmpdir(), 'happier-alert-save-failure-'));
    roots.push(directory);
    const minuteDirectory = join(directory, 'minutes');
    const history = await createMinuteHistoryStore({ directory: minuteDirectory });
    let alertHistory = history;
    if (save === 'minute history') {
      // Make the next day's journal partition unwritable even for a privileged test process.
      await mkdir(join(minuteDirectory, 'minutes-2026-10-11.jsonl'));
    } else {
      // Isolate rollover failure in the alert store while the sampler keeps writing valid minutes.
      const alertDirectory = join(directory, 'episodes');
      alertHistory = await createMinuteHistoryStore({ directory: alertDirectory });
      await rename(alertDirectory, join(directory, 'displaced-episodes'));
    }
    const reader: MachineVitalsReader = { read: async input => ({ state: 'reporting',
      host: { logicalCores: 4, memoryTotalBytes: 1000, bootedAt: initialTime - 1000 },
      sample: { v: 1, sampledAt: input.sampledAt, intervalMs: input.intervalMs,
        cpu: { reported: true, busyPct: 10 }, memory: { reported: true, totalBytes: 1000,
          usedBytes: 900, availableBytes: 100, pressure: { level: 'critical', source: 'events' } },
        disk: { reported: true, volumes: [{ id: 'home', label: 'Home', mount: '/', totalBytes: 1000, availableBytes: 10 }] },
        network: { reported: false, reason: 'unavailable' } },
      minuteCounters: { monotonicMs: input.monotonicMs, cpu: { busy: input.monotonicMs / 10, total: input.monotonicMs }, network: null },
    }) };
    const policy = createMachineResourcesPolicyRuntime({ port: {
      read: async () => ({ status: 'ready', metadataVersion: 1, metadata: { resourcesPolicyV1: { v: 1,
        alerts: { memory: { enabled: true, sustainMs }, disk: { enabled: true } } } } }),
      compareAndSwap: async () => ({ status: 'unavailable' }),
    } });
    await policy.reload();
    const minuteErrors = vi.fn<(error: unknown) => void>();
    const alertErrors = vi.fn<(error: unknown) => void>();
    const sampler = createMachineVitalsSampler({ readers: reader, historyStore: history,
      monotonicMs: () => Date.now() - initialTime, onError: minuteErrors });
    const events: MachineVitalsAlertTransitionV1[] = [];
    const deliveries: MachineVitalsAlertTransitionV1[] = [];
    const alerts = createMachineVitalsAlerts({ sampler, historyStore: alertHistory, policy,
      emit: transition => { events.push(transition); },
      notify: async transition => { deliveries.push(transition); }, onError: alertErrors });
    try {
      await sampler.start();
      for (let minute = 0; minute < 3; minute += 1) {
        await vi.advanceTimersByTimeAsync(60_000);
        await sampler.start();
      }
    } finally {
      await sampler.stop();
      await alerts.stop();
      policy.stop();
    }
    expect(deliveries.map(({ episode }) => [episode.rule, episode.state])).toEqual(
      expectedRules.map(rule => [rule, 'fired']),
    );
    expect(events).toEqual(deliveries);
    expect(alertHistory.alerts()).toEqual(events.map(({ episode }) => episode));
    expect(save === 'minute history' ? minuteErrors : alertErrors).toHaveBeenCalled();
    expect(save === 'minute history' ? alertErrors : minuteErrors).not.toHaveBeenCalled();
  });

  it('suppresses within one daemon lifetime, starts fresh after restart, applies metadata changes, and retires demand-free', async () => {
    vi.useFakeTimers();
    const initialTime = Date.UTC(2026, 9, 10);
    vi.setSystemTime(initialTime);
    const directory = await mkdtemp(join(tmpdir(), 'happier-alert-history-'));
    roots.push(directory);
    let pressure: 'calm' | 'critical' = 'critical';
    // Native reader is the OS boundary. All sampling, policy and history logic remains real.
    const reader: MachineVitalsReader = { read: async input => ({ state: 'reporting',
      host: { logicalCores: 4, memoryTotalBytes: 1000, bootedAt: initialTime - 1000 },
      sample: { v: 1, sampledAt: input.sampledAt, intervalMs: input.intervalMs,
        cpu: { reported: true, busyPct: 10 }, memory: { reported: true, totalBytes: 1000,
          usedBytes: 900, availableBytes: 100, pressure: { level: pressure, source: 'events' } },
        disk: { reported: false, reason: 'unavailable' }, network: { reported: false, reason: 'unavailable' } },
      minuteCounters: { monotonicMs: input.monotonicMs, cpu: { busy: input.monotonicMs / 10, total: input.monotonicMs }, network: null },
    }) };
    let enabled = true;
    const policy = createMachineResourcesPolicyRuntime({ port: {
      read: async () => ({ status: 'ready', metadataVersion: 1, metadata: { resourcesPolicyV1: { v: 1,
        alerts: { memory: { enabled, sustainMs: 60_000 } } } } }),
      compareAndSwap: async () => ({ status: 'unavailable' }),
    } });
    await policy.reload();
    let history = await createMinuteHistoryStore({ directory });
    const accountingStarted = createDeferred();
    const serviceAccounting = createDeferred();
    let sampler = createMachineVitalsSampler({ readers: reader, historyStore: history, monotonicMs: () => Date.now() - initialTime,
      async readServiceUsage() {
        accountingStarted.resolve();
        await serviceAccounting.promise;
        return [];
      },
    });
    const deliveries: MachineVitalsAlertTransitionV1[] = [];
    const events: MachineVitalsAlertTransitionV1[] = [];
    const emit = (transition: MachineVitalsAlertTransitionV1) => { events.push(transition); };
    // Notification delivery is an outward boundary; suppression is already in memory.
    const notify = async (transition: MachineVitalsAlertTransitionV1) => {
      expect(MachineVitalsAlertEpisodeV1Schema.parse(transition.episode)).toEqual(transition.episode);
      expect(history.alerts()).toContainEqual(transition.episode);
      deliveries.push(transition);
    };
    let alerts = createMachineVitalsAlerts({ sampler, historyStore: history, policy, notify, emit });
    await sampler.start();
    try {
      await vi.advanceTimersByTimeAsync(60_000);
      await accountingStarted.promise;
      expect(events).toHaveLength(0);
      expect(deliveries).toHaveLength(0);
    } finally { serviceAccounting.resolve(); }
    await sampler.start();
    await alerts.stop();
    await sampler.stop();
    expect(deliveries.map(value => value.episode.state)).toEqual(['fired']);
    // Owner-approved deletion: a new daemon has no persisted alert-suppression state.
    vi.setSystemTime(initialTime + 8 * 86_400_000);
    history = await createMinuteHistoryStore({ directory });
    sampler = createMachineVitalsSampler({ readers: reader, historyStore: history, monotonicMs: () => Date.now() - initialTime });
    alerts = createMachineVitalsAlerts({ sampler, historyStore: history, policy, notify, emit });
    await sampler.start();
    await vi.advanceTimersByTimeAsync(60_000);
    await sampler.start();
    expect(deliveries).toHaveLength(2);
    pressure = 'calm';
    await vi.advanceTimersByTimeAsync(60_000);
    await sampler.start();
    await alerts.stop();
    expect(deliveries.map(value => value.episode.state)).toEqual(['fired', 'fired', 'recovered']);
    enabled = false;
    await policy.reload();
    alerts = createMachineVitalsAlerts({ sampler, historyStore: history, policy, notify, emit });
    pressure = 'critical';
    await vi.advanceTimersByTimeAsync(60_000);
    await sampler.start();
    await alerts.stop();
    await vi.advanceTimersByTimeAsync(60_000);
    await sampler.stop();
    expect(deliveries).toHaveLength(3);
    expect(events).toEqual(deliveries);
    expect(sampler.latest()?.intervalMs).toBe(60_000);
    expect(history.alerts().map(value => value.state)).toEqual(['fired', 'recovered']);
    policy.stop();
  });
});
