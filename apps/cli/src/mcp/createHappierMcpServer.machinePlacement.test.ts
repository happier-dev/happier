import { afterEach, describe, expect, it, vi } from 'vitest';
import { accountSettingsParse, getActionSpec, type ActionId } from '@happier-dev/protocol';
import { refuseAgentActionWithoutRequesterSignInV1 } from '@happier-dev/protocol/auth/restrictedMachineCredentialScope';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { createHappierMcpServer } from './createHappierMcpServer';
import { createSessionDaemonAuthorityFixture } from './runtime/sessionDaemonAuthority.testkit';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

describe('restricted Session MCP Machine placement', () => {
  it.each([
    ['session.message.send', { sessionId: 'target-session', message: 'Continue' }],
    ['session.handoff', { sessionId: 'source-session', targetMachineId: 'target-machine', workspaceAction: { kind: 'none' } }],
  ] satisfies ReadonlyArray<readonly [ActionId, unknown]>)('refuses %s when current daemon Machine reach policy is unavailable', async (actionId, input) => {
    const sessionId = 'source-session';
    const daemon = await createSessionDaemonAuthorityFixture({ sessionId,
      execute: async () => ({ ok: false, errorCode: 'fixture_effect', error: 'fixture_effect' }),
    });
    const runtime = createHappierMcpServer({ sessionId,
      getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://machine-placement.test' }),
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }), updateMetadata() {},
      getWorkDepth: () => 0, getHostTurnWorkDepth: () => 0,
      getActiveTurnPermissionWitness: () => ({ turnId: 'machine-turn', causalPermissionAuthority: {
        kind: 'admittedSessionInputV1', admittedPermissionCeiling: 'read-only' } }),
      getActiveTurnAdmissionWitness: () => ({ turnId: 'machine-turn', inputId: 'machine-input',
        userMessageSeq: 1, userMessageSeqs: [1],
        agentStartCaller: { kind: 'session', sessionId, starterDepth: 0, turnDepth: 0 } }),
    }, { authorityScope: 'session', sessionCredentials: { token: 'session-only-fixture', encryption: null },
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }), getAccountSettings: () => null },
    });
    try {
      await expect(runtime.executeTool({ toolName: 'action_execute', args: { actionId, input } }))
        .rejects.toMatchObject({ code: 'native_agent_privileged_effect_authority_unavailable',
          kind: 'authority_unavailable_before_effect' });
      expect(daemon.actionRequestCount).toBe(0);
    } finally {
      await runtime.mcp.close();
      await daemon.close();
    }
  });

  it('tells the Agent of a Session without its person’s sign-in who can end the work', async () => {
    const sessionId = 'guest-session';
    const daemon = await createSessionDaemonAuthorityFixture({ sessionId,
      execute: async () => ({ ok: false, errorCode: 'fixture_effect', error: 'fixture_effect' }),
    });
    const runtime = createHappierMcpServer({ sessionId,
      getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://machine-placement.test' }),
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }), updateMetadata() {},
      hasOwnerMetadataAuthority: () => false,
      getWorkDepth: () => 0, getHostTurnWorkDepth: () => 0,
      getActiveTurnAdmissionWitness: () => ({ turnId: 'machine-turn', inputId: 'machine-input',
        userMessageSeq: 1, userMessageSeqs: [1] }),
    }, { authorityScope: 'session', sessionCredentials: { token: 'session-only-fixture', encryption: null },
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }), getAccountSettings: () => null },
    });
    try {
      expect(await runtime.executeTool({ toolName: 'action_execute', args: { actionId: 'machines.processes.stop',
        input: { machineId: 'shared-machine', targets: [{ ref: 'other-work', expect: { level: 'proven' } }] } } }))
        .toMatchObject(refuseAgentActionWithoutRequesterSignInV1());
      expect(daemon.actionRequestCount).toBe(0);
    } finally {
      await runtime.mcp.close();
      await daemon.close();
    }
  });

  it.each([
    ['localServices.inventory.list', { machineId: 'target-machine', projection: 'count' },
      { summary: { v: 1, state: 'ready', runningCount: 0 } }],
    ['localServices.actions.stopManaged', { requestId: 'stop-service', action: 'stop_managed',
      target: { kind: 'managed_service', managedServiceId: 'service', machineId: 'target-machine' } }, null],
    ['localServices.publicPreview.status', { machineId: 'target-machine' }, null],
    ['machines.provisioners.check', { homeId: 'home', controller: { machineId: 'target-machine', installationId: 'installation' },
      contribution: { pluginId: 'happier.provisioner.devcontainer', localId: 'devcontainer' } }, null],
    ['machines.managed.inspect', { homeId: 'home', managedId: 'devcontainer' }, null],
    ['machines.managed.list', { homeId: 'home' }, { machines: [] }],
  ] satisfies ReadonlyArray<readonly [ActionId, unknown, unknown]>)('keeps %s in daemon custody with exact operands and admission lifetime', async (actionId, rawInput, rawResult) => {
    const sessionId = 'machine-placement-session';
    const spec = getActionSpec(actionId);
    const input = spec.inputSchema.parse(rawInput);
    const requests: unknown[] = [];
    const denied = { ok: false as const, errorCode: 'permission_denied', error: 'permission_denied' };
    const outputSchema = spec.outputSchema;
    if (rawResult && !outputSchema) throw new Error('Expected an Action output schema');
    const outcome = rawResult && outputSchema ? { ok: true as const, result: outputSchema.parse(rawResult) } : denied;
    let refuse = false;
    // The remote daemon is a process/network boundary. Its strict request parser,
    // capability file, TCP transport and the entire Session MCP composition stay real.
    // stopManaged drives the Machine, so the host reads the current Agent policy first (blocker 45).
    const daemon = await createSessionDaemonAuthorityFixture({ sessionId, agentStartPolicy: accountSettingsParse({}), execute: async operation => {
      requests.push(operation);
      expect(operation).toMatchObject({ kind: 'action.execute', actionId, input, surface: 'agent',
        witness: { turnId: 'machine-turn', inputId: 'machine-input' } });
      return refuse ? denied : outcome;
    } });
    let current = true;
    const lifetime = new AbortController();
    const runtime = createHappierMcpServer({ sessionId,
      getServerBinding: () => ({ serverId: 'home', serverUrl: 'https://machine-placement.test' }),
      rpcHandlerManager: new RpcHandlerManager({ scopePrefix: sessionId, encryptionMode: 'plain' }), updateMetadata() {},
      getWorkDepth: () => 0, getHostTurnWorkDepth: () => 0,
      getRuntimeLifetimeSignal: () => lifetime.signal,
      getActiveTurnAdmissionWitness: () => current ? { turnId: 'machine-turn', inputId: 'machine-input',
        userMessageSeq: 1, userMessageSeqs: [1] } : null,
    }, { authorityScope: 'session', sessionCredentials: { token: 'session-only-fixture', encryption: null },
      actionsSettingsProvider: { getActionsSettings: () => normalizeActionsSettingsV1({ v: 1 }), getAccountSettings: () => null },
    });
    const invoke = () => runtime.executeTool({ toolName: 'action_execute', args: { actionId, input } });
    try {
      expect(await invoke()).toEqual(outcome);
      expect(requests).toHaveLength(1);
      refuse = true;
      expect(await invoke()).toEqual(denied);
      expect(requests).toHaveLength(2);
      current = false;
      expect(await invoke()).toMatchObject({ ok: false, errorCode: 'target_unavailable' });
      current = true;
      lifetime.abort();
      expect(await invoke()).toMatchObject({ ok: false, errorCode: 'cancelled' });
      expect(requests).toHaveLength(2);
    } finally {
      await runtime.mcp.close();
      await daemon.close();
    }
  });
});
