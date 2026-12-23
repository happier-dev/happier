import axios from 'axios';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import type { ActionId } from '@happier-dev/protocol';
import { refuseAgentActionWithoutRequesterSignInV1, SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import type { startDaemonControlServer } from '@/daemon/controlServer';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { logger } from '@/ui/logger';
import { writeDaemonSettingsFixture } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { reloadConfiguration } from '@/configuration';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// Only the private listener and Home HTTP are substituted. Runner custody,
// Session Action dispatch, Account preparation and failure projection are real.
vi.mock('@/daemon/controlServer', () => ({ startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
  boundary.control = input;
  return { port: 43129, stop: async () => {} };
} }));
afterEach(() => { vi.restoreAllMocks(); boundary.control = null; });
afterAll(() => pluginReloadController.shutdown());

it.each(['exception', 'database', 'carried refusal', 'unauthenticated Home', 'Home scope refusal'] as const)(
  'preserves the first cause of a Session Account Action %s instead of inventing a target refusal', async scenario => {
    const home = 'srv_session_action_failure';
    const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
      ordinaryAccountSession: true, externalActionAccountId: 'requester', homeServerIdentityId: home,
      resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: home, machineId: 'machine' }),
      agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
    });
    const serverId = h.f.bootstrap.attribution.serverId;
    await writeDaemonSettingsFixture(h.f.directory, { activeServerId: serverId,
      servers: { [serverId]: { id: serverId, name: 'Failure Home', serverUrl: 'https://session-home.test',
        webappUrl: 'https://session-home.test', createdAt: 0, updatedAt: 0, lastUsedAt: 0,
        homeConnectionDescriptorAuthority: 'exact', homeConnectionDescriptor: { v: 1, homeServerIdentityId: home,
          canonicalServerUrl: 'https://session-home.test', revision: 1,
          endpoints: [{ kind: 'https', url: 'https://session-home.test' }] },
      } }, machineIdByServerId: { [serverId]: 'machine' }, lastTokenSubByServerId: { [serverId]: 'requester' },
    });
    reloadConfiguration();
    const installed = await h.machine.resolveInstalledAccountObservationRuntime(h.signal);
    expect(installed?.accountId).toBe('requester');
    expect(await installed?.isCurrent()).toBe(true);
    const originalRead = vi.mocked(axios.get).getMockImplementation()!;
    const cause = scenario === 'exception' ? new TypeError('synthetic-private-input')
      : Object.assign(new Error('synthetic-private-query'), { name: 'PrismaClientKnownRequestError', code: 'P2028' });
    const carried = { ok: false as const, errorCode: 'target_unavailable', error: 'target_unavailable',
      details: { requiredFact: 'machine_installation_origin' } };
    const homeRefusal = scenario === 'unauthenticated Home'
      ? { status: 401, responseCode: 'synthetic-private-http-body', code: 'not_authenticated' }
      : scenario === 'Home scope refusal'
        ? { status: 403, responseCode: 'credential_scope_denied', code: 'credential_scope_denied' }
        : undefined;
    let failedRead = false;
    vi.mocked(axios.get).mockImplementation(async (...args) => {
      if (new URL(String(args[0])).pathname === '/v1/account/profile') {
        failedRead = true;
        if (homeRefusal) {
          return { status: homeRefusal.status, data: { error: homeRefusal.responseCode, message: 'synthetic-private-http-message' } };
        }
        throw scenario === 'carried refusal' ? new Error('synthetic-private-wrapper', { cause: carried }) : cause;
      }
      return originalRead(...args);
    });
    const warning = vi.spyOn(logger, 'warnLocalFile');
    const response = await h.dispatch({ kind: 'action.execute', surface: 'agent', actionId: 'artifact.delete',
      requestId: h.operationBase().requestId, input: { artifactId: 'own-draft', expectedRevision: { headerVersion: 1, bodyVersion: 1 } },
      witness: { turnId: 'failure-turn', inputId: 'failure-input', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0,
        agentStartCaller: { kind: 'session', sessionId: h.sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'default' },
    });
    expect(failedRead, JSON.stringify(response)).toBe(true);
    if (scenario === 'carried refusal') {
      expect(response).toMatchObject({ ok: true, result: { kind: 'action.execution', outcome: carried } });
    } else if (homeRefusal) {
      expect(response).toMatchObject({ ok: true, result: { kind: 'action.execution', outcome: {
        ok: false, errorCode: homeRefusal.code, error: homeRefusal.code,
        failureCause: { phase: 'session_account.credentialed_factory', errorCode: homeRefusal.code, httpStatus: homeRefusal.status },
      } } });
    } else {
      const failureCause = { phase: 'session_account.credentialed_factory',
        errorClass: scenario === 'exception' ? 'TypeError' : 'PrismaClientKnownRequestError',
        errorCode: scenario === 'exception' ? null : 'P2028', httpStatus: null };
      expect(response).toMatchObject({ ok: true, result: { kind: 'action.execution', outcome: {
        ok: false, errorCode: 'internal_error', error: 'internal_error', failureCause,
      } } });
      expect(warning).toHaveBeenCalledWith('[Session Account Action] Failed', expect.objectContaining({ failureCause }));
      expect(JSON.stringify(warning.mock.calls)).not.toContain('synthetic-private');
    }
    expect(JSON.stringify(response)).not.toContain('synthetic-private');
    expect(h.nativeEffects()).toBe(0);
  }, 120_000,
);

it('names the lost requester sign-in of another person’s Session instead of listing the installed Account’s Sessions', async () => {
  const home = 'srv_session_action_lost_requester';
  // The daemon restarted: the Session keeps its requester, whose retained sign-in no longer loads.
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    homeServerIdentityId: home, retainIncompleteRequesterCustody: true,
    credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.signature`, encryption: null },
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: home, machineId: 'machine' }),
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
  });
  expect(h.tracked.requesterWorkAttributionV1?.accountId).toBe('requester');
  const homePaths: string[] = [];
  for (const method of ['get', 'post'] as const) {
    const original = vi.mocked(axios[method]).getMockImplementation()!;
    vi.mocked(axios[method]).mockImplementation(async (...args: Parameters<typeof original>) => {
      homePaths.push(new URL(String(args[0])).pathname);
      return await original(...args);
    });
  }
  const response = await h.dispatch({ kind: 'action.execute', surface: 'agent', actionId: 'session.list',
    requestId: h.operationBase().requestId, input: { limit: 10, includeRows: true },
    witness: { turnId: 'list-turn', inputId: 'list-input', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0,
      agentStartCaller: { kind: 'session', sessionId: h.sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'default' },
  });
  expect(response, JSON.stringify(response)).toMatchObject({ ok: true, result: { kind: 'action.execution', outcome: {
    ok: false, errorCode: expect.stringMatching(/^requester_session_/u), failureCause: { phase: 'session_account.requester_runtime' },
  } } });
  expect(homePaths.filter(path => /^\/v[12]\/sessions(?:\/|$)|^\/v1\/actions\//u.test(path))).toEqual([]);
}, 120_000);

it('refuses the Agent of a Session without its person’s sign-in before the Machine owner’s credentials are used', async () => {
  const home = 'srv_session_action_scoped_guest';
  const h = await createInstalledProjectAgentDaemonFixture(() => boundary.control, undefined, true, undefined, undefined, {
    ordinaryAccountSession: true, externalActionAccountId: 'custodian', homeServerIdentityId: home,
    credentials: { token: `e30.${Buffer.from(JSON.stringify({ sub: 'custodian' })).toString('base64url')}.signature`, encryption: null },
    resolveCurrentMachineExecutionOriginContext: async () => ({ serverIdentityId: home, machineId: 'machine' }),
    agentIsolation: { read: () => ({ enabled: false, status: { kind: 'disabled' }, workspaceRoots: [] }) },
  });
  const homePaths: string[] = [];
  for (const method of ['get', 'post'] as const) {
    const original = vi.mocked(axios[method]).getMockImplementation()!;
    vi.mocked(axios[method]).mockImplementation(async (...args: Parameters<typeof original>) => {
      homePaths.push(new URL(String(args[0])).pathname);
      return await original(...args);
    });
  }
  const runFor = (accountId: string) => {
    h.tracked.scopedSessionRequester = { homeServerIdentityId: home,
      attribution: { ...h.f.bootstrap.attribution, serverId: home, accountId } };
  };
  const targets = [{ ref: 'other-work', expect: { level: 'proven' } }];
  const execute = async (actionId: ActionId, input: unknown) => await h.dispatch({ kind: 'action.execute', surface: 'agent', actionId,
    requestId: h.operationBase().requestId, input: StrictJsonValueSchema.parse(input),
    witness: { turnId: 'stop-turn', inputId: 'stop-input', userMessageSeq: 1, userMessageSeqs: [1], workDepth: 0,
      agentStartCaller: { kind: 'session', sessionId: h.sessionId, starterDepth: 0, turnDepth: 0 }, callerPermissionMode: 'default' },
  });

  runFor('guest');
  for (const [actionId, input] of [
    ['machines.processes.stop', { machineId: 'machine', targets }],
    ['machines.processes.kill', { machineId: 'machine', targets, tree: false }],
    ['machines.processes.leftBehind.cleanUp', { machineId: 'machine', refs: ['other-work'] }],
    ['session.stop', { sessionId: 'guest-other-session' }],
  ] satisfies ReadonlyArray<readonly [ActionId, unknown]>) {
    const response = await execute(actionId, input);
    expect(response, actionId).toMatchObject({ ok: true, result: { kind: 'action.execution', outcome: {
      ok: false, errorCode: 'requester_account_material_unavailable', error: refuseAgentActionWithoutRequesterSignInV1().error,
      effectAttempted: false, failureCause: { nativeErrorReason: SESSION_WITHOUT_REQUESTER_SIGN_IN_REASON_V1 },
    } } });
  }
  expect(homePaths).toEqual([]);

  // The Machine owner's own scoped Session still acts as that owner.
  runFor('custodian');
  await execute('session.stop', { sessionId: 'owner-other-session' });
  expect(homePaths).toContain(`/v2/sessions/${h.sessionId}`);
  expect(h.nativeEffects()).toBe(0);
}, 120_000);
