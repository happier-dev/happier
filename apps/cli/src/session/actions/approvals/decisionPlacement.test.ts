import { describe, expect, it } from 'vitest';
import { ApprovalRequestV2Schema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { normalizeUsageQuery } from '@happier-dev/protocol/inputs/usageQuery';
import { USAGE_COACH_APPLY_ACTION_ID } from '@happier-dev/protocol/usage/usageActionIdsV1';
import { resolveCliApprovalDecisionPlacement } from './decisionPlacement';

const sessionCaller = {
  kind: 'session',
  sessionId: 'origin-session',
  starterDepth: 0,
  turnDepth: 0,
} as const;
// The Machine-signed carrier a forwarded Session Ask retains (the W17 `session.list` shape).
const authorization = {
  v: 1,
  token: 'carrier-token',
  binding: {
    accountId: 'owner',
    authentication: { kind: 'account', tokenEpoch: 1 },
    serverIdentityId: 'srv_home',
    machineId: 'origin-machine',
    installationId: 'installation',
    custodianAccountId: 'owner',
    accountEncryptionMode: 'plain',
    actionId: 'session.list',
    requestId: 'forwarded-request',
    requestEnvelopeDigest: 'a'.repeat(43),
    target: { kind: 'machine', machineId: 'origin-machine' },
    sessionActionOrigin: {
      v: 1,
      caller: sessionCaller,
      sourceTurnId: 'turn-1',
      callerPermissionMode: 'read-only',
      requestId: 'forwarded-request',
    },
    sessionActionSource: {
      machineId: 'origin-machine',
      installationId: 'installation',
    },
  },
};

function sessionListAsk(signed: boolean) {
  const parsed = ApprovalRequestV2Schema.safeParse({
    v: 2,
    status: 'open',
    createdAtMs: 1,
    updatedAtMs: 1,
    createdBy: { surface: 'agent', sessionId: 'origin-session' },
    requestedSurface: 'agent',
    approval: { flow: 'deferred', result: 'required' },
    actionId: 'session.list',
    actionArgs: {},
    summary: 'List sessions',
    executionOriginV1: {
      v: 1,
      authority: 'account_automation',
      surface: 'agent',
      caller: sessionCaller,
      serverId: 'home',
      serverIdentityId: 'srv_home',
      accountId: 'owner',
      machineId: 'origin-machine',
      target: { kind: 'machine', machineId: 'origin-machine' },
      actionId: 'session.list',
      requestId: 'forwarded-request',
      sessionListAccess: 'led_subtree',
      sessionId: 'origin-session',
      callerPermissionMode: 'read-only',
      sessionInputSource: {
        sourceSessionId: 'origin-session',
        sourceTurnId: 'turn-1',
        via: 'action',
      },
      ...(signed
        ? { externalActionExecutionAuthorization: authorization }
        : {}),
    },
  });
  if (!parsed.success) throw new Error(`fixture: ${parsed.error.message}`);
  return parsed.data;
}

describe('where a deciding CLI carries an approved decision', () => {
  it('resumes a terminal Coach remedy on the terminal that supports its headless execution', () => {
    const request = ApprovalRequestV2Schema.parse({
      v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface: 'cli' }, requestedSurface: 'cli',
      approval: { flow: 'deferred', result: 'required' },
      actionId: USAGE_COACH_APPLY_ACTION_ID,
      actionArgs: { evidenceKey: 'mcp-overhead-evidence', query: normalizeUsageQuery({
        session: ['fixture-session'], period: { startMs: 100, endMs: 200 }, includeCoach: true,
      }) },
      summary: 'Apply the witnessed Coach remedy',
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home', serverIdentityId: 'srv_home', accountId: 'owner',
        actionId: USAGE_COACH_APPLY_ACTION_ID, requestId: 'coach-apply' },
    });
    const terminal = { hostsMachineExecution: false, hasClientPort: false };
    expect(resolveCliApprovalDecisionPlacement({ ...terminal, request })).toEqual({ kind: 'local' });
    expect(resolveCliApprovalDecisionPlacement({ ...terminal, request: {
      ...request, executionOriginV1: { ...request.executionOriginV1, authority: 'account_automation' },
    } })).toEqual({ kind: 'unavailable' });
  });

  it('hands a forwarded Session Ask to its origin daemon instead of executing under the Machine carrier', () => {
    expect(
      resolveCliApprovalDecisionPlacement({
        request: sessionListAsk(true),
        hostsMachineExecution: false,
        hasClientPort: false,
      }),
    ).toEqual({ kind: 'origin', machineId: 'origin-machine', executor: 'app' });
  });

  it('keeps an unsigned app-placed Ask in the deciding process', () => {
    expect(
      resolveCliApprovalDecisionPlacement({
        request: sessionListAsk(false),
        hostsMachineExecution: false,
        hasClientPort: false,
      }),
    ).toEqual({ kind: 'local' });
  });

  it('lets the origin daemon itself execute the forwarded Ask it receives', () => {
    expect(
      resolveCliApprovalDecisionPlacement({
        request: sessionListAsk(true),
        hostsMachineExecution: true,
        hasClientPort: false,
      }),
    ).toEqual({ kind: 'local' });
  });

  // A person's own terminal confirmation of their own Account deletion. The
  // effect is client-placed, so without a terminal executor it had no owner.
  function accountDeleteAsk(origin: Readonly<Record<string, unknown>> = {}) {
    const surface = origin.surface ?? 'cli';
    const parsed = ApprovalRequestV2Schema.safeParse({
      v: 2, status: 'open', createdAtMs: 1, updatedAtMs: 1,
      createdBy: { surface }, requestedSurface: surface,
      approval: { flow: 'deferred', result: 'required' },
      actionId: 'account.delete', actionArgs: { serverId: 'home', accountId: 'owner' },
      summary: 'Delete your Account on this Home',
      executionOriginV1: { v: 1, authority: 'present_user', surface: 'cli', caller: { kind: 'host' },
        serverId: 'home', serverIdentityId: 'srv_home', accountId: 'owner',
        actionId: 'account.delete', requestId: 'delete-request', ...origin },
    });
    if (!parsed.success) throw new Error(`fixture: ${parsed.error.message}`);
    return parsed.data;
  }
  const terminal = { hostsMachineExecution: false, hasClientPort: false,
    executesTerminalClientAction: (actionId: string) => actionId === 'account.delete' };

  it('performs a terminal-confirmed self-deletion in the terminal that executes it', () => {
    expect(resolveCliApprovalDecisionPlacement({ request: accountDeleteAsk(), ...terminal })).toEqual({ kind: 'local' });
  });

  it.each([
    ['without a terminal executor', {}, { executesTerminalClientAction: undefined }],
    ['for an automation-authority origin', { authority: 'account_automation' }, {}],
    ['for an MCP-originated Ask', { surface: 'mcp' }, {}],
    ['for an API-token principal origin', { principalId: 'principal-1', credentialId: 'token-1' }, {}],
  ] as const)('keeps a client-placed deletion unavailable %s', (_label, origin, overrides) => {
    expect(resolveCliApprovalDecisionPlacement({ request: accountDeleteAsk(origin), ...terminal, ...overrides }))
      .toEqual({ kind: 'unavailable' });
  });
});
