import { describe, expect, it } from 'vitest';

import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';

import { matchApprovedPlainGuestSessionStart } from './readApprovedPlainGuestSessionStart';

describe('plain guest approval at the receiving computer', () => {
  const actionId = SESSION_SPAWN_NEW_ACTION_ID_V1;
  const target = { kind: 'machine', machineId: 'target-machine' } as const;
  const binding = { accountId: 'guest', custodianAccountId: 'computer-owner',
    serverIdentityId: 'signed-home', requestId: 'approved-start', target };
  const actionArgs = {
    creationKey: 'approved-child',
    executionTarget: { serverId: 'guest-home-profile', machineId: target.machineId },
    directory: { kind: 'path', path: '/approved/checkout' },
    organizationPlacement: { sectionId: null, tagIds: [] },
    agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    initialInput: { text: 'Write the approved report.' },
  };
  const ask = ApprovalRequestV2Schema.parse({
    v: 2, status: 'executing', createdAtMs: 1, updatedAtMs: 2,
    createdBy: { surface: 'agent' }, actionId, actionArgs, summary: 'Start a Session',
    executionOriginV1: {
      v: 1, authority: 'account_automation', surface: 'cli', actionId, requestId: binding.requestId,
      serverId: 'guest-home-profile', serverIdentityId: binding.serverIdentityId, accountId: binding.accountId,
      machineId: target.machineId, target, caller: { kind: 'session', sessionId: 'guest-lead', starterDepth: 1, turnDepth: 2 }, agentStartWorkDepth: 3,
    },
    preview: { requesterCredentialDisclosure: { custodian: { accountId: 'computer-owner' }, effectiveAccessClass: 'full' } },
    decision: { kind: 'approve', decidedAtMs: 2, authority: 'present_user', decidingAccountId: 'guest' },
  });
  const start = { ...actionArgs, executionTarget: { ...actionArgs.executionTarget, serverId: binding.serverIdentityId } };

  it('accepts the guest’s own approval for the same start', () => {
    expect(matchApprovedPlainGuestSessionStart(ask, binding, start))
      .toEqual({ sessionId: 'guest-lead', leadSessionId: 'guest-lead', workDepth: 3 });
  });

  it('accepts a field added by the guest’s App and honors the explicit lead', () => {
    expect(matchApprovedPlainGuestSessionStart(ask, binding, { ...start,
      keepRunningAsBot: false, manager: { sessionId: 'chosen-lead' },
    })).toEqual({ sessionId: 'guest-lead', leadSessionId: 'chosen-lead', workDepth: 3 });
  });

  it('refuses an Ask for another start request', () => {
    expect(matchApprovedPlainGuestSessionStart(ask, { ...binding, requestId: 'another-start' }, start)).toBeNull();
  });

  it('refuses a decision from a different person', () => {
    const anotherDecision = ApprovalRequestV2Schema.parse({ ...ask, decision: { ...ask.decision, decidingAccountId: 'another-person' } });
    expect(matchApprovedPlainGuestSessionStart(anotherDecision, binding, start)).toBeNull();
  });
});
