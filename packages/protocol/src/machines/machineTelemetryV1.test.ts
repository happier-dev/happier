import { describe, expect, it } from 'vitest';

import {
  MachineSleepInhibitionExtendRequestV1Schema,
  MachineTelemetryV1Schema,
  readMachineTelemetryV1,
} from './machineTelemetryV1.js';

describe('machine telemetry V1', () => {
  it('reads a complete heartbeat snapshot', () => {
    const telemetry = readMachineTelemetryV1({
      telemetryV1: {
        sampledAtMs: 1_000,
        cpuPercent: 12.5,
        lastInteractionAtMs: 900,
        sleepInhibition: {
          active: true,
          provider: 'caffeinate',
          startedAtMs: 500,
          expiresAtMs: null,
        },
      },
    });
    expect(telemetry?.cpuPercent).toBe(12.5);
    expect(telemetry?.sleepInhibition.provider).toBe('caffeinate');
  });

  it('returns null for older or malformed daemon state', () => {
    expect(readMachineTelemetryV1(null)).toBeNull();
    expect(readMachineTelemetryV1({})).toBeNull();
    expect(readMachineTelemetryV1({ telemetryV1: { sampledAtMs: 'soon' } })).toBeNull();
  });

  it('bounds CPU readings and sleep-inhibition extension requests', () => {
    expect(MachineTelemetryV1Schema.safeParse({
      sampledAtMs: 1,
      cpuPercent: 140,
      sleepInhibition: { active: false, provider: 'none' },
    }).success).toBe(false);
    expect(MachineSleepInhibitionExtendRequestV1Schema.safeParse({ minutes: 0 }).success).toBe(false);
    expect(MachineSleepInhibitionExtendRequestV1Schema.safeParse({ minutes: 120 }).success).toBe(true);
  });
});
