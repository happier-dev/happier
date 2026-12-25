import { expect, it } from 'vitest';
import { ApprovalRequestV2Schema, StoredApprovalRequestSchema } from './approvalRequestV1.js';
import { readApprovalExecutionFailure } from './approvalExecutionFailure.js';
import { projectSettledApprovalExecution } from '../actions/executor/approvalResults.js';
import { projectMachineRebootResultV1 } from '../actions/specs/machine/reboot.js';

it('keeps what held an approved restart back', () => {
  const request = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
    createdBy: { surface: 'cli' }, requestedSurface: 'cli', actionId: 'machines.reboot', summary: 'Restart',
    actionArgs: { serverId: 'home', machineId: 'machine', expectedInstallationId: 'installation' },
    executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
      serverId: 'home', accountId: 'account', machineId: 'machine', actionId: 'machines.reboot', requestId: 'request' } });
  const exec = projectMachineRebootResultV1({ kind: 'blocked', reasons: ['terminal', 'session'] });
  const settled = projectSettledApprovalExecution({ request, actionId: 'machines.reboot', exec, dispatchEffectAttempted: true, executedAtMs: 3 });
  const stored = StoredApprovalRequestSchema.parse({ ...settled.request, decision: { kind: 'approve', decidedAtMs: 2 } });
  expect(readApprovalExecutionFailure(stored)).toMatchObject({ ok: false, errorCode: 'machine_restart_blocked',
    error: 'machine_restart_blocked: terminal, session', details: { kind: 'blocked', reasons: ['terminal', 'session'] } });
});
