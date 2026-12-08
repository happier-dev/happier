import { describe, expect, it } from 'vitest';
import {
  admitMachineMaintenanceJobV1,
  DEFAULT_MACHINE_MAINTENANCE_POLICY_V1,
  evaluateMaintenanceWindowV1,
  MachineMaintenancePolicyV1Schema,
  MaintenanceWindowV1Schema,
  type MachineMaintenancePolicyV1,
  type MaintenanceWindowV1,
} from './maintenanceWindowV1.js';

describe('maintenanceWindowV1 schema and occurrence evaluation', () => {
  it('validates once, daily, and weekly schedules and rejects malformed calendar dates, zero-length windows, duplicate weekdays, and unknown time zones', () => {
    expect(MaintenanceWindowV1Schema.safeParse({
      v: 1,
      schedule: { kind: 'once', date: '2026-12-08', startTime: '02:00', endTime: '04:00', timeZone: 'UTC' },
    }).success).toBe(true);
    expect(MaintenanceWindowV1Schema.safeParse({
      v: 1,
      schedule: { kind: 'daily', startTime: '23:00', endTime: '02:00', timeZone: 'Europe/Zurich' },
    }).success).toBe(true);
    expect(MaintenanceWindowV1Schema.safeParse({
      v: 1,
      schedule: { kind: 'weekly', daysOfWeek: ['sat', 'sun'], startTime: '01:00', endTime: '05:00', timeZone: 'America/New_York' },
    }).success).toBe(true);

    // Invalid calendar date (Feb 30)
    expect(MaintenanceWindowV1Schema.safeParse({
      v: 1,
      schedule: { kind: 'once', date: '2026-02-30', startTime: '02:00', endTime: '04:00', timeZone: 'UTC' },
    }).success).toBe(false);

    // Zero-length window
    expect(MaintenanceWindowV1Schema.safeParse({
      v: 1,
      schedule: { kind: 'daily', startTime: '02:00', endTime: '02:00', timeZone: 'UTC' },
    }).success).toBe(false);

    // Duplicate weekdays
    expect(MaintenanceWindowV1Schema.safeParse({
      v: 1,
      schedule: { kind: 'weekly', daysOfWeek: ['sun', 'sun'], startTime: '01:00', endTime: '05:00', timeZone: 'UTC' },
    }).success).toBe(false);

    // Unknown time zone
    expect(MaintenanceWindowV1Schema.safeParse({
      v: 1,
      schedule: { kind: 'daily', startTime: '01:00', endTime: '03:00', timeZone: 'Mars/Olympus_Mons' },
    }).success).toBe(false);
  });

  it('evaluates same-day once, daily, and weekly windows in the configured IANA time zone', () => {
    const onceWindow: MaintenanceWindowV1 = {
      v: 1,
      schedule: { kind: 'once', date: '2026-12-08', startTime: '02:00', endTime: '04:00', timeZone: 'America/New_York' },
    };
    // 2026-12-08 02:30 EST = 2026-12-08T07:30:00Z
    expect(evaluateMaintenanceWindowV1(onceWindow, Date.parse('2026-12-08T07:30:00Z'))).toEqual({
      inWindow: true,
      occurrenceStartDate: '2026-12-08',
      timeZone: 'America/New_York',
      localDate: '2026-12-08',
      localTime: '02:30',
    });
    // End boundary is exclusive (04:00 EST = 09:00Z)
    expect(evaluateMaintenanceWindowV1(onceWindow, Date.parse('2026-12-08T09:00:00Z'))).toMatchObject({
      inWindow: false,
      reason: 'outside_window',
    });

    const weeklyWindow: MaintenanceWindowV1 = {
      v: 1,
      schedule: { kind: 'weekly', daysOfWeek: ['tue'], startTime: '10:00', endTime: '12:00', timeZone: 'UTC' },
    };
    // 2026-12-08 is a Tuesday
    expect(evaluateMaintenanceWindowV1(weeklyWindow, Date.parse('2026-12-08T10:00:00Z'))).toMatchObject({
      inWindow: true,
      occurrenceStartDate: '2026-12-08',
    });
    // 2026-12-09 is a Wednesday
    expect(evaluateMaintenanceWindowV1(weeklyWindow, Date.parse('2026-12-09T10:30:00Z'))).toMatchObject({
      inWindow: false,
      reason: 'outside_window',
    });
  });

  it('identifies overnight window occurrences by their local start date, including across month/year boundaries', () => {
    const weeklyOvernight: MaintenanceWindowV1 = {
      v: 1,
      schedule: { kind: 'weekly', daysOfWeek: ['sun'], startTime: '23:00', endTime: '02:00', timeZone: 'UTC' },
    };
    // Sunday 2026-12-06 23:30 UTC -> occurrence started 2026-12-06
    expect(evaluateMaintenanceWindowV1(weeklyOvernight, Date.parse('2026-12-06T23:30:00Z'))).toMatchObject({
      inWindow: true,
      occurrenceStartDate: '2026-12-06',
    });
    // Monday 2026-12-07 01:15 UTC -> still same occurrence started Sunday 2026-12-06
    expect(evaluateMaintenanceWindowV1(weeklyOvernight, Date.parse('2026-12-07T01:15:00Z'))).toMatchObject({
      inWindow: true,
      occurrenceStartDate: '2026-12-06',
      localDate: '2026-12-07',
      localTime: '01:15',
    });
    // Monday 2026-12-07 02:00 UTC -> outside window
    expect(evaluateMaintenanceWindowV1(weeklyOvernight, Date.parse('2026-12-07T02:00:00Z'))).toMatchObject({
      inWindow: false,
      reason: 'outside_window',
    });

    // Across year boundary: once on 2026-12-31 23:00..01:00 -> active on 2027-01-01 00:30 with start date 2026-12-31
    const nyeWindow: MaintenanceWindowV1 = {
      v: 1,
      schedule: { kind: 'once', date: '2026-12-31', startTime: '23:00', endTime: '01:00', timeZone: 'UTC' },
    };
    expect(evaluateMaintenanceWindowV1(nyeWindow, Date.parse('2027-01-01T00:30:00Z'))).toMatchObject({
      inWindow: true,
      occurrenceStartDate: '2026-12-31',
      localDate: '2027-01-01',
    });
  });

  it('enforces per-job policy modes, fail-closed missing window, and once-per-occurrence consumption', () => {
    expect(MachineMaintenancePolicyV1Schema.parse(DEFAULT_MACHINE_MAINTENANCE_POLICY_V1)).toEqual(
      DEFAULT_MACHINE_MAINTENANCE_POLICY_V1,
    );

    const policy: MachineMaintenancePolicyV1 = {
      v: 1,
      window: {
        v: 1,
        schedule: { kind: 'daily', startTime: '23:00', endTime: '02:00', timeZone: 'UTC' },
      },
      grants: {
        reboot: 'automatic',
        osUpdates: 'ask',
        happierUpdates: 'off',
      },
    };

    const insideOvernightMs = Date.parse('2026-12-08T01:10:00Z'); // occurrenceStartDate = 2026-12-07
    const outsideMs = Date.parse('2026-12-08T12:00:00Z');

    // Off -> policy_off
    expect(admitMachineMaintenanceJobV1({ policy, job: 'happierUpdates', atMs: insideOvernightMs })).toEqual({
      admitted: false,
      mode: 'off',
      reason: 'policy_off',
    });

    // Ask -> approval_required
    expect(admitMachineMaintenanceJobV1({ policy, job: 'osUpdates', atMs: insideOvernightMs })).toEqual({
      admitted: false,
      mode: 'ask',
      reason: 'approval_required',
    });

    // Automatic without configured window -> fail closed
    expect(admitMachineMaintenanceJobV1({
      policy: { ...policy, window: null },
      job: 'reboot',
      atMs: insideOvernightMs,
    })).toEqual({
      admitted: false,
      mode: 'automatic',
      reason: 'window_not_configured',
    });

    // Automatic outside window -> outside_window
    expect(admitMachineMaintenanceJobV1({ policy, job: 'reboot', atMs: outsideMs })).toMatchObject({
      admitted: false,
      mode: 'automatic',
      reason: 'outside_window',
    });

    // Automatic inside window -> admitted with occurrenceStartDate = '2026-12-07'
    expect(admitMachineMaintenanceJobV1({ policy, job: 'reboot', atMs: insideOvernightMs })).toMatchObject({
      admitted: true,
      mode: 'automatic',
      occurrenceStartDate: '2026-12-07',
    });

    // Once per occurrence -> second attempt in same overnight occurrence is refused
    expect(admitMachineMaintenanceJobV1({
      policy,
      job: 'reboot',
      atMs: insideOvernightMs,
      consumedOccurrenceStartDates: ['2026-12-07'],
    })).toMatchObject({
      admitted: false,
      mode: 'automatic',
      reason: 'occurrence_already_consumed',
      occurrenceStartDate: '2026-12-07',
    });
  });
});
