import { describe, expect, it } from 'vitest';
import { describeApprovalActionFields, projectTargetActionApprovalOperandRows } from './actionApprovalPresentation.js';
import { getActionSpec } from './actionSpecs.js';
import { buildApprovalPreviewSummary } from './executor/approvalPreparation.js';
import { ApprovalRequestV2Schema } from '../approvals/approvalRequestV1.js';
import { settleApprovalRequestReplayInputs } from '../approvals/approvalRequestTransition.js';

describe('approval principal references', () => {
  it.each(['teams.members.remove', 'teams.members.role.set', 'teams.members.suspend', 'teams.members.reactivate',
    'teams.members.management.set'])('identifies the exact Team membership operand for %s', actionId => {
    const rows = describeApprovalActionFields({ actionId,
      actionArgs: { v: 1, teamId: 'team-1', membershipId: 'membership-1', role: 'member', management: { kind: 'native' } } }).rows;
    expect(rows.find(row => row.path === 'membershipId')).toHaveProperty('reference',
      { kind: 'teamMembership', id: 'membership-1', teamId: 'team-1' });
  });

  it.each(['account', 'team', 'group'])('identifies %s access principals without borrowing a Session identity', (kind) => {
    const principal = { kind, ...(kind === 'group' ? { teamId: 'team-1' } : {}), [`${kind}Id`]: 'session-shaped-id' };
    const rows = describeApprovalActionFields({ actionId: 'machines.access.grant.set',
      actionArgs: { serverId: 'home', machineId: 'machine', principal, level: 'view' } }).rows;
    expect(rows.find(row => row.path === 'principal')).toMatchObject({ kind: 'value', path: 'principal', value: JSON.stringify(principal) });
    expect(rows.find(row => row.path === 'principal')).toHaveProperty('reference', {
      kind, id: 'session-shaped-id', ...(kind === 'group' ? { teamId: 'team-1' } : {}),
    });
  });

  it('still says whose access to which Machine a finished request changed', () => {
    const actionId = 'machines.access.grant.remove';
    const actionArgs = { serverId: 'home', machineId: 'machine', principal: { kind: 'account', accountId: 'bob' } };
    const open = ApprovalRequestV2Schema.parse({ v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1, createdBy: { surface: 'cli' },
      requestedSurface: 'cli', summary: 'Remove access', actionId, actionArgs, approval: { flow: 'deferred', result: 'required' },
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' }, serverId: 'home',
        serverIdentityId: 'srv_home', accountId: 'alice', actionId, requestId: 'request' } });
    const settled = settleApprovalRequestReplayInputs(open);
    const read = (input: unknown) => describeApprovalActionFields({ actionId, actionArgs: input, status: 'failed' });
    expect(read(settled.actionArgs).rows).toEqual(describeApprovalActionFields({ actionId, actionArgs }).rows);
    expect(read(settled.actionArgs).rows.find(row => row.path === 'principal')).toHaveProperty('reference', { kind: 'account', id: 'bob' });
    // Requests that finished earlier kept nothing: they say nothing, never that the values are unavailable.
    expect(read(null)).toEqual({ rows: [], unrepresentable: null });
    expect(describeApprovalActionFields({ actionId: 'machines.access.prepareKeys', actionArgs: null, status: 'failed' }).rows).toEqual([]);
  });

  it.each([[['team-1']], [['team-1', 'team-2']]])('names the Teams a plugin Action shares with: %j', teamGrants => {
    const [row] = projectTargetActionApprovalOperandRows({ input: { audience: { teamGrants } }, confidentialPaths: [] },
      [{ path: 'audience.teamGrants.[]', title: 'Team' }]);
    expect(row?.entries?.map(entry => entry.reference) ?? [row?.reference]).toEqual(teamGrants.map(id => ({ kind: 'team', id })));
  });

  it('projects each public preview audience principal as one readable reference', () => {
    const audience = [{ kind: 'account', accountId: 'person' }, { kind: 'team', teamId: 'team' },
      { kind: 'group', teamId: 'team', groupId: 'group' }];
    const row = describeApprovalActionFields({ actionId: 'localServices.publicPreview.create', actionArgs: {
      machineId: 'machine', sessionId: 'session', previewId: 'preview', mode: 'people', audience,
      ttlMs: 600_000, confirmation: { acknowledged: true },
    } }).rows.find(row => row.path === 'audience');
    expect(row?.kind === 'value' && row.entries?.map(entry => entry.reference)).toEqual([
      { kind: 'account', id: 'person' }, { kind: 'team', id: 'team' }, { kind: 'group', id: 'group', teamId: 'team' },
    ]);
  });

  it('says who may open a shared service and for how long, and keeps its routing in Technical details', () => {
    const actionId = 'localServices.publicPreview.create';
    const request = { machineId: 'machine', sessionId: 'session', previewId: 'preview', confirmation: { acknowledged: true } };
    const read = (input: object) => {
      const actionArgs = getActionSpec(actionId).inputSchema.parse({ ...request, ...input });
      return { summary: buildApprovalPreviewSummary(getActionSpec(actionId), actionArgs),
        shown: describeApprovalActionFields({ actionId, actionArgs }).rows
          .filter(row => row.kind === 'value' && !row.technical).map(row => row.path) };
    };
    const link = read({ mode: 'secret_link', ttlMs: 86_400_000 });
    expect(link).toEqual({ summary: 'Anyone with the link, for 24 hours.', shown: ['machineId', 'sessionId', 'mode', 'ttlMs'] });
    const named = getActionSpec(actionId).inputSchema.parse({ machineId: 'worker', previewId: 'preview', mode: 'secret_link', ttlMs: 600_000,
      serviceTarget: { kind: 'managed_service', managedServiceId: 'managed-a', machineId: 'worker', cwd: '/repo',
        declaration: { workspaceRefId: 'checkout', selection: { kind: 'manifest', name: 'web' } } } });
    expect(buildApprovalPreviewSummary(getActionSpec(actionId), named)).toBe('Share web. Anyone with the link, for 10 minutes.');
    // The chosen people read by name in their own row, so the mode does not repeat them.
    const people = read({ mode: 'people', audience: [{ kind: 'account', accountId: 'anna' }], ttlMs: 3_600_000 });
    expect(people).toEqual({ summary: 'Only the people you choose, for 1 hour.', shown: ['machineId', 'sessionId', 'audience', 'ttlMs'] });
    expect(getActionSpec(actionId).title).not.toMatch(/public/i);
  });

  it('names the Team and Group a Team membership Action acts in, so their raw ids leave Details', () => {
    const rows = describeApprovalActionFields({ actionId: 'teams.groups.members.remove',
      actionArgs: { v: 1, teamId: 'team-1', groupId: 'group-1', accountId: 'account-1' } }).rows;
    expect(rows.find(row => row.path === 'teamId')).toMatchObject({ reference: { kind: 'team', id: 'team-1' },
      // The Group reads with its Team, so the Team row moves to Technical details rather than repeating it.
      technical: true });
    expect(rows.find(row => row.path === 'groupId')).toHaveProperty('reference', { kind: 'group', id: 'group-1', teamId: 'team-1' });
    expect(rows.find(row => row.path === 'accountId')).toHaveProperty('reference', { kind: 'account', id: 'account-1' });
    // `groupId` is not a Team Group outside Team Actions (a widget group, a paused commit).
    const commitRow = describeApprovalActionFields({ actionId: 'scm.diffSummary.commitPlan.includeHookChanges',
      actionArgs: { cwd: '/repo', resultId: 'result', expectedRevision: 2, groupId: 'first', teamId: 'team-1',
        beforeTreeOid: '1'.repeat(40), afterTreeOid: '2'.repeat(40) } }).rows.find(row => row.path === 'groupId');
    expect(commitRow).not.toHaveProperty('reference');
  });
});
