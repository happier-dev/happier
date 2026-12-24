import { describe, expect, it } from 'vitest';
import { MachineSecurityInspectResultV1Schema } from '@happier-dev/protocol/machines/security/machineSecurityInspectV1';
import { projectMachineSecurity } from './projectMachineSecurity';

const target = { machineId: 'machine' };
const safeInputs = {
  ...target, canManage: true,
  updates: { status: 'satisfied', pendingAll: 1, pendingSecurity: 0, rebootNeeded: false },
  host: { kind: 'observed', nonLoopbackListener: false, firewall: { kind: 'effective' }, ssh: { kind: 'no_reachable_listener' } },
  isolation: { kind: 'not_applicable' },
  privateRoutes: { coverage: 'complete', routes: [{ kind: 'gated' }] },
} as const;

describe('Machine Security rubric', () => {
  it('projects update and restart risk from their respective grade penalties', () => {
    const result = MachineSecurityInspectResultV1Schema.parse(projectMachineSecurity({
      ...safeInputs, updates: { status: 'drifted', pendingAll: 1, pendingSecurity: 1, rebootNeeded: true },
    }));
    expect(result.grade).toEqual({ kind: 'graded', band: 'D' });
    expect(result.rows.filter(row => row.state === 'fail')).toEqual([
      expect.objectContaining({ check: 'osUpdates', risk: 'gap' }),
      expect.objectContaining({ check: 'rebootRequired', risk: 'maintenance' }),
    ]);
  });

  it('names why the operating system was not read when only an outdated tool is known', () => {
    const result = MachineSecurityInspectResultV1Schema.parse(projectMachineSecurity({
      ...safeInputs, updates: { status: 'drifted', reason: 'needs_admin_to_check', pendingAll: 1 },
    }));
    expect(result.rows.find(row => row.check === 'osUpdates')).toMatchObject({
      state: 'unread', reason: 'needs_admin_to_check', recovery: { actionId: 'machines.setup.adminAccess.set' } });
  });

  it('passes a Home-gated loopback share', () => {
    const result = MachineSecurityInspectResultV1Schema.parse(projectMachineSecurity(safeInputs));
    expect(result.grade).toEqual({ kind: 'graded', band: 'A' });
    expect(result.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ check: 'privateExposure', state: 'pass' }),
      expect.objectContaining({ check: 'sshRootCredential', state: 'inapplicable' }),
      expect.objectContaining({ check: 'firewall', state: 'inapplicable' }),
      expect.objectContaining({ check: 'isolation', state: 'inapplicable' }),
    ]));
  });

  it('scopes the firewall to a public production route without penalizing the route itself', () => {
    const result = MachineSecurityInspectResultV1Schema.parse(projectMachineSecurity({ ...safeInputs,
      privateRoutes: { coverage: 'complete', routes: [{ kind: 'publicApplication' }] },
    }));
    expect(result.grade).toEqual({ kind: 'graded', band: 'A' });
    expect(result.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ check: 'privateExposure', state: 'pass' }),
      expect.objectContaining({ check: 'firewall', state: 'pass' }),
    ]));
  });

  it('keeps F and both failing reviews alongside an unread private-route gap', () => {
    const repairs = ['one', 'two'].map(exposureId => ({ actionId: 'localServices.publicPreview.revoke',
      target: { ...target, sessionId: 'session', previewId: 'preview', exposureId } } as const));
    const params = { ...safeInputs, privateRoutes: { coverage: 'complete' as const, routes: [
      { kind: 'restricted' as const }, ...repairs.map(repair => ({ kind: 'unrestricted' as const, repair })),
    ] } };
    const result = MachineSecurityInspectResultV1Schema.parse(projectMachineSecurity(params));
    expect(result.grade).toEqual({ kind: 'graded', band: 'F' });
    expect(result.rows.filter(row => row.check === 'privateExposure')).toEqual([
      ...repairs.map(repair => ({ check: 'privateExposure', state: 'fail', risk: 'direct', repair })),
      { check: 'privateExposure', state: 'unread', reason: 'private_routes_restricted' },
    ]);
  });

  it('grades what this computer can read and names the public addresses it leaves out', () => {
    const local = { ...safeInputs, privateRoutes: { coverage: 'local', routes: [] } } as const;
    const result = MachineSecurityInspectResultV1Schema.parse(projectMachineSecurity(local));
    expect(result.grade).toEqual({ kind: 'graded', band: 'A' });
    expect(result.rows).toContainEqual({ check: 'privateExposure', state: 'unread', reason: 'public_addresses_not_included' });
    // A read that failed, or services outside the requester's access, still hold the grade back.
    for (const privateRoutes of [undefined, { coverage: 'local' as const, routes: [{ kind: 'restricted' as const }] }]) {
      expect(projectMachineSecurity({ ...local, privateRoutes }).grade).toEqual({ kind: 'incomplete', lowerBand: 'A', upperBand: 'F' });
    }
    // An open private service this computer does see still counts.
    expect(projectMachineSecurity({ ...local, privateRoutes: { coverage: 'local', routes: [{ kind: 'unrestricted' }] } }).grade)
      .toEqual({ kind: 'graded', band: 'F' });
  });

  it('names missing package lists and still reads the restart', () => {
    const result = MachineSecurityInspectResultV1Schema.parse(projectMachineSecurity({ ...safeInputs,
      updates: { status: 'unavailable', reason: 'package_lists_missing', rebootNeeded: false } }));
    expect(result.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ check: 'osUpdates', state: 'unread', reason: 'package_lists_missing' }),
      { check: 'rebootRequired', state: 'pass', evidence: { rebootNeeded: false } },
    ]));
  });

  it('counts root and password as one family and offers admin review only to Manage', () => {
    const exposed = { ...safeInputs, host: { kind: 'observed', nonLoopbackListener: true, firewall: { kind: 'effective' },
      ssh: { kind: 'observed', rootCredentialAllowed: true, passwordAllowed: true } } } as const;
    const fail = MachineSecurityInspectResultV1Schema.parse(projectMachineSecurity(exposed));
    expect(fail.grade).toEqual({ kind: 'graded', band: 'F' });
    expect(fail.rows.filter(row => row.check === 'sshRootCredential' || row.check === 'sshPassword')
      .map(row => [row.check, row.state, row.state === 'fail' && row.risk])).toEqual([
        ['sshRootCredential', 'fail', 'direct'], ['sshPassword', 'fail', 'gap'],
      ]);
    const ask = { ...exposed, host: { ...exposed.host, ssh: { kind: 'unread', reason: 'needs_admin_to_check' } } } as const;
    for (const canManage of [false, true]) {
      const result = MachineSecurityInspectResultV1Schema.parse(projectMachineSecurity({ ...ask, canManage }));
      expect(result.grade).toEqual({ kind: 'incomplete', lowerBand: 'A', upperBand: 'F' });
      expect(result.rows.find(row => row.check === 'sshRootCredential')).toEqual({
        check: 'sshRootCredential', state: 'unread', reason: 'needs_admin_to_check',
        ...(canManage ? { recovery: { actionId: 'machines.setup.adminAccess.set', target } } : {}),
      });
    }
  });
});
