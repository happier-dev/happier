import { updateMachineRegistration } from '@/daemon/machineIdentity/machineRegistrationStore';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { SOCKET_RPC_EVENTS } from '@happier-dev/protocol/socketRpc';
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { AutomationDefinitionCreateRequestSchema, AutomationDefinitionDetailsRequestSchema } from '@happier-dev/protocol/automations/automationApiV3';
import { emptyPromptLibraryRecordV1 } from '@happier-dev/protocol/prompts/library/promptLibraryCatalogV1';
import { PromptLibraryCatalogKeyV1Schema } from '@happier-dev/protocol/prompts/library/promptLibraryRowsV1';
import { ApiSessionClient } from '@/api/session/sessionClient';
import { createTestApiSessionClient } from '@/testkit/backends/createTestApiSessionClient';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { createPlainPublishedMachineFixture } from '@/testkit/apiMachineTransport';
import { createAccountEncryptionCurrentnessFixture, createPlainSessionFixture, createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createCliActionDeps } from './createCliActionDeps';

const boundary = vi.hoisted(() => ({
  dispatch: null as ((method: string, request: unknown, signal?: AbortSignal) => Promise<unknown>) | null,
  onEnter: null as (() => void) | null,
}));
// Replace only socket I/O. Real RPC budgets, capability handlers, initial
// controls readiness, Action dependencies and trigger admission remain wired.
vi.mock('@/api/session/sockets', () => ({
  createUserScopedSocket: () => createApiSessionSocketStub({ connected: true }),
  createUserScopedSocketConnection: (options: Readonly<{ signal?: AbortSignal }>) => {
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: async (event, raw) => {
      if (event !== SOCKET_RPC_EVENTS.CALL || !raw || typeof raw !== 'object' || !('method' in raw)
        || typeof raw.method !== 'string' || !('params' in raw) || !boundary.dispatch) throw new Error('Unexpected RPC boundary');
      const method = raw.method.slice(raw.method.indexOf(':') + 1);
      // Before the save, the Workflow's computer names an Agent that can judge the Goal.
      if (method === RPC_METHODS.DAEMON_MERGED_CONTRIBUTION_REGISTRY_PROJECTION_DESCRIBE) return { ok: true,
        result: { protocolVersion: 1, projection: { v: 2, generation: 1, agentsById: { codex: {
          id: 'codex', identity: { pluginId: 'happier.agent.codex', localId: 'codex' },
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
        } }, actionsById: {} } } };
      if (method === RPC_METHODS.CAPABILITIES_DETECT) return { ok: true, result: { protocolVersion: 1, results: {
        'cli.codex': { ok: true, data: { installed: true, version: '1', latestVersion: null,
          update: { supported: false, command: null }, signIn: { status: 'signedOut', loginSupport: 'unsupported' },
          platform: { supported: true }, install: { available: false, mode: 'none', sizeBytes: null, guideUrl: null }, dependencies: [] } },
        'tool.executionRuns': { ok: true, data: { available: true, features: { detachedScope: true }, backends: { codex: { available: true } } } },
      } } };
      vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
      boundary.onEnter?.();
      return { ok: true, result: await boundary.dispatch(method, raw.params, options.signal) };
    } });
    return { socket, transport: { connect: async () => {}, destroy: async () => {},
      onDisconnected: () => () => {} } };
  },
}));
vi.mock('@/api/session/connection/createSessionSocketTransport', () => ({
  createSessionSocketTransport: () => {
    const socket = createApiSessionSocketStub({ connected: true });
    return { socket, transport: { connect: async () => {}, disconnect: async () => {}, destroy: async () => {},
      isConnected: () => true, onConnected: () => () => {}, onDisconnected: () => () => {}, onError: () => () => {} } };
  },
}));

describe('Keep going capability discovery during native controls installation', () => {
  let client: ApiSessionClient | null = null;
  afterEach(async () => {
    vi.useRealTimers();
    client?.setSessionRuntimeControls(null);
    await client?.close();
    client = null;
    boundary.dispatch = null;
    boundary.onEnter = null;
    vi.restoreAllMocks();
  });

  it.each(['disabled', 'unavailable'] as const)('keeps native Goal cleanup within the Workflow owner when its service is %s', async state => {
    // Server feature observation and HTTP are genuine transport boundaries.
    // A disabled service retains its triggers; it must not prevent native Goals.
    const reads: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      reads.push(String(url));
      throw new Error('Unavailable Workflow service must not receive trigger reads');
    });
    vi.spyOn(axios, 'request').mockImplementation(async config => {
      reads.push(String(config.url));
      throw new Error('Unavailable Workflow service must not receive trigger writes');
    });
    const deps = createCliActionDeps({ token: 'tok', credentials: { token: 'tok', encryption: null },
      sessionId: 'c123456789012345678901234', mode: 'plain', ctx: null,
      resolveServerFeaturesSnapshot: () => state === 'disabled'
        ? { status: 'ready', provenance: 'authenticated', features: FeaturesResponseSchema.parse({
          features: { automations: { enabled: true }, workflows: { enabled: false } }, capabilities: {},
        }) }
        : { status: 'error', reason: 'network' },
    });
    if (state === 'disabled') await expect(deps.prepareNativeGoalOwner()).resolves.toBeUndefined();
    else await expect(deps.prepareNativeGoalOwner()).rejects.toMatchObject({ code: 'storage_unavailable' });
    expect(reads).toEqual([]);
  });

  it.each(['native', 'unsupported', 'abort'] as const)('retains caller lifetime until %s installation', async scenario => {
    const sessionId = 'c123456789012345678901234';
    const rawSession = createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain', active: true,
      machineId: 'goal-machine', metadata: JSON.stringify({ machineId: 'goal-machine', path: '/repo' }) });
    await updateMachineRegistration(() => ({ machineId: 'goal-machine' }));
    const writes: string[] = [];
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      if (String(url).endsWith('/v1/account/encryption/currentness')) return { status: 200, data: createAccountEncryptionCurrentnessFixture() };
      if (String(url).includes(`/v2/sessions/${sessionId}`)) return { status: 200, data: { session: rawSession } };
      if (String(url).endsWith('/v1/machines/goal-machine')) return { status: 200, data: { machine: createPlainPublishedMachineFixture({
        id: 'goal-machine', kind: 'persistent', active: true, accessClass: 'full',
        access: { custodian: { accountId: 'account-owner', displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
      }) } };
      if (String(url).endsWith('/v1/account/entity-rows/prompt-library')) return { status: 200, data: { status: 'listed',
        rows: PromptLibraryCatalogKeyV1Schema.options.map(key => ({ key, revision: 1, content: { t: 'plain', v: emptyPromptLibraryRecordV1(key) } })) } };
      if (String(url).endsWith('/v2/account/settings')) return { status: 200, data: { content: null, version: 0 } };
      if (String(url).includes('/v3/automations?')) return { status: 200, data: { automations: [], nextCursor: null } };
      throw new Error(`Unexpected HTTP read: ${url}`);
    });
    vi.spyOn(axios, 'post').mockImplementation(async (url, body) => {
      if (new URL(String(url)).pathname === '/v3/automations/query') {
        AutomationDefinitionDetailsRequestSchema.parse(body);
        return { status: 200, data: { automations: [], nextCursor: null } };
      }
      if (String(url).endsWith('/v1/account/project-rows/list')) return { status: 200, data: { status: 'listed', coverage: 'complete', rows: [] } };
      throw new Error(`Unexpected HTTP post: ${url}`);
    });
    vi.spyOn(axios, 'request').mockImplementation(async config => {
      if (config.method !== 'POST' || new URL(String(config.url)).pathname !== '/v3/automations') throw new Error(`Unexpected trigger mutation: ${config.method} ${config.url}`);
      const input = AutomationDefinitionCreateRequestSchema.parse(config.data);
      writes.push(input.automationId);
      return { status: 200, data: { id: input.automationId, name: input.name, description: null,
        enabled: input.enabled, targetType: null, existingSessionId: null, templateVersion: 1,
        lastRunAt: null, createdAt: 1, updatedAt: 1, workflowDefinitionId: input.workflowDefinitionId,
        scopeSessionId: input.scopeSessionId, executionRecipe: input.executionRecipe,
        assignments: (input.assignments ?? []).map(item => ({ ...item, enabled: true, priority: 0, updatedAt: 1 })),
        triggers: input.triggers.map(item => ({ ...item.trigger, id: item.triggerId, revision: 0,
          createdAt: 1, updatedAt: 1, nextRunAt: 2, triggerDefinitionEnvelope: null })),
      } };
    });
    // A new Session client asks Home for the Account's encryption at once, so Home answers first.
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'account-owner', tokenEpoch: 0 })).toString('base64url')}.signature`;
    client = createTestApiSessionClient(ApiSessionClient, token, createPlainSessionFixture({ id: sessionId }));
    const session = client;
    boundary.dispatch = (method, request, signal) => session.rpcHandlerManager.invokeLocal(method, request, { signal });
    const deps = createCliActionDeps({ token, credentials: { token, encryption: null, credentialProvenance: 'stored_session' }, sessionId,
      mode: 'plain', ctx: null,
      resolveServerFeaturesSnapshot: () => ({ status: 'ready', provenance: 'authenticated', features: FeaturesResponseSchema.parse({
        features: { automations: { enabled: true }, workflows: { enabled: true } }, capabilities: {},
      }) }),
    });
    const controller = new AbortController();
    let settled = false;
    const entered = new Promise<void>(resolve => { boundary.onEnter = resolve; });
    const outcome = deps.workflowAction!({ actionId: 'workflow.trigger.add', input: { lifetimeSession: { sessionId }, target: { kind: 'workflow', ref: 'builtin:keep-going' },
      trigger: { kind: 'schedule', enabled: true,
        schedule: { kind: 'interval', everyMs: 60_000, scheduleExpr: null, timezone: null } } },
      context: { surface: 'cli', authority: 'present_user', signal: controller.signal } }).catch((error: unknown) => error)
      .then(value => { settled = true; return value; });
    await Promise.race([entered, outcome.then(() => { throw new Error('Trigger admission settled before capability discovery'); })]);
    // Advance the real transport's omitted-option 20 s deadline; no wall-clock
    // sleep or test-owned replacement timeout is involved.
    await vi.advanceTimersByTimeAsync(20_001);
    expect(settled, 'capability discovery must retain controls-readiness lifetime').toBe(false);
    if (scenario === 'abort') {
      controller.abort();
      await Promise.resolve();
      await Promise.resolve();
      await vi.waitFor(() => expect(settled).toBe(true));
    }
    session.setSessionRuntimeControls(scenario === 'unsupported' ? {} : {
      refreshGoal: () => undefined, setGoal: () => undefined, clearGoal: () => undefined,
    });
    await expect(outcome).resolves.toMatchObject(scenario === 'unsupported'
      ? { set: { health: 'available', scopeSessionId: sessionId } }
      // Whether a withdrawn save was written stays unknown to its caller, so it isn't reported as an unavailable target.
      : { ok: false, errorCode: scenario === 'native' ? 'native_goal_owner' : 'storage_unavailable' });
    expect(writes).toHaveLength(scenario === 'unsupported' ? 1 : 0);
  });
});
