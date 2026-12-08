import { describe, expect, it } from 'vitest';

import { MachineSecurityInspectResultV1Schema } from './machineSecurityInspectV1.js';

describe('Machine Security inspect result', () => {
  const result = {
    grade: { kind: 'graded', band: 'F' },
    updates: { status: 'satisfied', pendingSecurity: 0, pendingAll: 0, rebootNeeded: false },
    rows: [{ check: 'privateExposure', state: 'fail' }],
  };

  it('accepts a legacy result without risk', () => {
    expect(MachineSecurityInspectResultV1Schema.parse(result)).toEqual(result);
  });

  it.each(['direct', 'gap', 'maintenance'])('preserves %s risk through the wire parser', risk => {
    const withRisk = { ...result, rows: [{ ...result.rows[0], risk }] };
    expect(MachineSecurityInspectResultV1Schema.parse(withRisk)).toEqual(withRisk);
  });

  it('rejects unknown risk values', () => {
    expect(MachineSecurityInspectResultV1Schema.safeParse({
      ...result, rows: [{ ...result.rows[0], risk: 'unknown' }],
    }).success).toBe(false);
  });
});
