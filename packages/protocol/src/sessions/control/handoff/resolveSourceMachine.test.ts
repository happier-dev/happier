import { describe, expect, it } from 'vitest';

import { resolveSessionHandoffSourceMachine } from './resolveSourceMachine.js';

const claudeLink = {
  v: 1,
  machineId: ' machine-linked ',
  remoteSessionId: 'claude-1',
  source: { kind: 'claudeConfig', configDir: '/home/alice/.claude' },
};

describe('resolveSessionHandoffSourceMachine', () => {
  it.each([
    { externalSessionV1: { ...claudeLink, agentId: 'claude' } },
    { directSessionV1: { ...claudeLink, providerId: 'claude' } },
  ])('prefers the linked Machine over stale attribution for stored link %j', metadata => {
    expect(resolveSessionHandoffSourceMachine(metadata, () => 'machine-stale'))
      .toMatchObject({ ok: true, transcriptStorage: 'direct', sourceMachineId: 'machine-linked' });
  });

  it('uses the existing route for an unlinked Session', () => {
    expect(resolveSessionHandoffSourceMachine({}, () => 'machine-persisted'))
      .toEqual({ ok: true, transcriptStorage: 'persisted', sourceMachineId: 'machine-persisted' });
  });

  it('passes the canonical refusal through when stored links disagree', () => {
    expect(resolveSessionHandoffSourceMachine({
      externalSessionV1: { ...claudeLink, agentId: 'claude' },
      directSessionV1: { ...claudeLink, providerId: 'claude', machineId: 'machine-legacy' },
    }, () => 'machine-stale')).toEqual({
      ok: false,
      error: 'linked_session_reconciliation_required',
      reason: 'identity_conflict',
    });
  });
});
