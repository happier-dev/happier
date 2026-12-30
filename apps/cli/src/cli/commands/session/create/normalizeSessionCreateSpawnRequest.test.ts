import { afterEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import * as persistence from '@/persistence';
import { getActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { MCP_SERVER_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/mcp/servers/serverRowsV1';
import { ACP_CATALOG_ROWS_ROUTE_V1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 } from '@happier-dev/protocol/agents/executionTargetV1';
import { admitSessionSpawnNewActionInputV2 } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { parseSessionCreateSpawnOptions } from './parseSessionCreateSpawnOptions';
import { tmpdir } from 'node:os';
import { withConfiguredDaemonTestHome, writeDaemonSettingsFixture } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { readMachineRegistration, resolveRegisteredMachineId } from '@/daemon/machineIdentity/machineRegistrationStore';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import { RpcHandlerManager } from '@/api/rpc/RpcHandlerManager';
import { registerSessionCreationTargetPreparationRpc } from '@/session/creation/registerSessionCreationTargetPreparationRpc';
import * as machineRpc from '@/session/transport/rpc/machineRpc';

afterEach(() => vi.restoreAllMocks());

vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>();
  const { createBundledPluginPublicationFsFixture } = await import('@/plugins/projection/registry/builtIn/locators.testkit');
  return createBundledPluginPublicationFsFixture(actual);
});

import {
  normalizeSessionCreateSpawnRequest,
  type SessionCreateSpawnRequestNormalizerDeps,
} from './normalizeSessionCreateSpawnRequest';

function createDeps(
  overrides: Partial<SessionCreateSpawnRequestNormalizerDeps> = {},
): SessionCreateSpawnRequestNormalizerDeps {
  return {
    activeServerId: 'server-1',
    defaultAgentId: 'claude',
    readMachineIdForHome: async () => 'machine-account-current',
    readAgentDefinitions: () => [
      {
        id: 'claude',
        identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
      },
      {
        id: 'review-bot',
        identity: { pluginId: 'com.acme.review', localId: 'review-bot' },
      },
    ],
    now: () => 100,
    ...overrides,
  };
}

describe('normalizeSessionCreateSpawnRequest', () => {
  it('preserves the selected work directory in the typed spawn request', async () => {
    await expect(normalizeSessionCreateSpawnRequest({ directory: '/repo/project ', backendTargetKey: null }, createDeps()))
      .resolves.toMatchObject({ input: { directory: { kind: 'path', path: '/repo/project ' } } });
  });

  it('leaves the Work Preset Agent open and qualifies a CLI model against the admitted Agent', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-session-create-work-' }, async () => {
      const { spawnRequest } = parseSessionCreateSpawnOptions(['create', '--path', '/repo/project',
        '--profile', 'builtin:work', '--model', 'selected-model']);
      const result = await normalizeSessionCreateSpawnRequest(spawnRequest, createDeps({
        readAgentDefinitions: () => { throw new Error('The receiving Machine resolves the Preset Agent'); },
      }));
      expect(result.input).not.toHaveProperty('agentTarget');
      expect(result.input).toMatchObject({
        profileId: 'builtin:work',
        modelSelectionInput: { modelId: 'selected-model', updatedAt: 100 },
      });
    });
  });

  it('authors an exact Agent and model without opening the local Agent catalog', async () => {
    const { spawnRequest } = parseSessionCreateSpawnOptions(['create', '--path', '/repo/project',
      '--agent', 'agent:happier.agent.muse/muse', '--model', 'meta/muse-spark-1.3-contributor']);
    await expect(normalizeSessionCreateSpawnRequest(spawnRequest, createDeps({
      readAgentDefinitions: () => { throw new Error('Exact Agent authoring needs no local catalog'); },
    }))).resolves.toMatchObject({
      input: {
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.muse', localId: 'muse' } },
        modelSelection: { ref: {
          agentTargetKey: 'agent:happier.agent.muse/muse', modelId: 'meta/muse-spark-1.3-contributor',
        } },
      },
    });
  });


  it.each([{ agentArgs: [] }, { agentArgs: ['--agent', 'agent:happier.agent.muse/muse'] }])(
    'rejects padded Provider model argv through session create with Agent arguments $agentArgs', async ({ agentArgs }) => {
      const parsed = parseSessionCreateSpawnOptions(['create', '--path', '/repo/project',
        '--model', 'Vendor/Model With Space\r\n', '--provider-connection', 'pc_work', ...agentArgs]);
      await expect(normalizeSessionCreateSpawnRequest(parsed.spawnRequest, createDeps())).rejects.toThrow('Invalid session create argument');
    },
  );

  it.each([
    ['not-a-target', 'claude', [], 'agent_target_parse_failed', 'not-a-target'],
    ['backend:installed-agent', 'installed-agent', [{ id: 'installed-agent' }], 'agent_identity_unavailable', '"installed-agent"'],
    [null, 'custom-acp', [{ id: 'custom-acp', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1 }], 'agent_execution_target_unavailable', 'custom-acp'],
  ] as const)('names the Agent it refuses %s / %s', async (backendTargetKey, defaultAgentId, definitions, reason, named) => {
    await expect(normalizeSessionCreateSpawnRequest({ directory: '/repo/project', backendTargetKey }, createDeps({
      defaultAgentId, readAgentDefinitions: () => definitions,
    }))).rejects.toMatchObject({
      message: expect.stringContaining(named),
      details: { reason },
    });
  });

  it('resolves a saved ACP short name to its configured definition for Session creation', async () => {
    await withConfiguredDaemonTestHome({ prefix: 'happier-session-create-alias-' }, async () => {
      const token = `e30.${Buffer.from(JSON.stringify({ sub: 'create-alias-account' })).toString('base64url')}.signature`;
      const credentials = { token, encryption: null };
      vi.spyOn(axios, 'get').mockImplementation(async url => {
        const path = new URL(String(url)).pathname;
        if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
          mode: 'plain', version: 1, settingsVersion: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
        } };
        if (path === '/v2/account/settings') return { status: 200, data: { version: 1, content: { t: 'plain', v: {} } } };
        if (path === ACP_CATALOG_ROWS_ROUTE_V1) return { status: 200, data: {
          status: 'present', revision: 1, content: { t: 'plain', v: { v: 1, definitions: [{
            id: 'my-configured-agent', name: 'local-review', title: 'Local review Agent',
            launch: { kind: 'command', command: 'review-fixture' }, createdAt: 1, updatedAt: 1,
          }] } },
        } };
        throw new Error(`Unexpected Home request: ${path}`);
      });
      const { spawnRequest } = parseSessionCreateSpawnOptions(['create', '--path', '/workspace',
        '--agent', 'local-review', '--model', 'selected-model']);
      const result = await runWithServerHttpBaseUrl('https://create-alias.example.test', () =>
        normalizeSessionCreateSpawnRequest(spawnRequest, createDeps(), { credentials }));
      expect(result.input).toMatchObject({
        agentTarget: { kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'my-configured-agent' },
        modelSelection: { ref: { agentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:my-configured-agent',
          modelId: 'selected-model' } },
      });
    });
  });

  it.each(['pi', 'opencode'])('normalizes the real catalog Agent selected by --agent %s', async agentId => {
    const parsed = parseSessionCreateSpawnOptions(['create', '--path', '/repo/project', '--agent', agentId]);
    const normalized = await normalizeSessionCreateSpawnRequest(parsed.spawnRequest, createDeps({
      readAgentDefinitions: () => readAgentCatalogSnapshot().agentDefinitionsById.values(),
    }));
    expect(normalized.agentId).toBe(agentId);
    expect(normalized.input.agentTarget).toMatchObject({ kind: 'agent', identity: { localId: agentId } });
  });

  it.each(['approval-delivery-1110', 'qa-fixtures-1103-a'])('seals the current Home before the %s CLI recipe reaches another daemon profile', async identity => {
    const activeServerId = `stack_agent-qa-servers-deploy__id_${identity}`;
    const serverIdentityId = 'srv_niq7wbpMyJviL4EtO5YlTEd0Us0Ou0nN';
    const machineId = 'target-machine';
    await withConfiguredDaemonTestHome({ prefix: 'happier-session-create-home-',
      env: { HAPPIER_ACTIVE_SERVER_ID: activeServerId } }, async ({ homeDir }) => {
      await writeDaemonSettingsFixture(homeDir, { activeServerId,
        servers: { [activeServerId]: { id: activeServerId, name: identity,
          serverUrl: 'https://home.test', webappUrl: 'https://home.test', createdAt: 0, updatedAt: 0, lastUsedAt: 0,
          homeConnectionDescriptorAuthority: 'exact', homeConnectionDescriptor: { v: 1,
            homeServerIdentityId: serverIdentityId, canonicalServerUrl: 'https://home.test', revision: 1,
            endpoints: [{ kind: 'https', url: 'https://home.test' }] } } },
        machineIdByServerIdByAccountId: { [activeServerId]: { owner: machineId } },
        lastTokenSubByServerId: { [activeServerId]: 'owner' },
      });
      const rpc = new RpcHandlerManager({ scopePrefix: machineId, encryptionMode: 'plain', logger() {} });
      registerSessionCreationTargetPreparationRpc({ rpcHandlerManager: rpc });
      vi.spyOn(machineRpc, 'callExactMachineRpc').mockImplementation(async request =>
        rpc.invokeLocal(request.method, request.request, { signal: request.signal }));
      // Only the receiving Machine transport is substituted. Profile identity
      // resolution, argv normalization and target preparation remain real.
      const receiver = createCliActionDeps({ token: 'fixture-token', credentials: { token: 'fixture-token', encryption: null },
        sessionId: '', mode: 'plain', ctx: null, serverId: 'different-daemon-profile', serverIdentityId,
        serverHttpBaseUrl: 'https://home.test', machineActionDirectTargetTransport: { machineId,
          invoke: (method, request, options) => rpc.invokeLocal(method, request, { signal: options?.signal }) } });
      const preflight = receiver.sessionSpawnNewDirectoryApprovalPreflight;
      if (!preflight) throw new Error('Missing Session target preparation');
      for (const selectedServerId of [undefined, activeServerId, serverIdentityId]) {
        const parsed = parseSessionCreateSpawnOptions(['create', '--path', tmpdir(), '--agent', 'claude',
          ...(selectedServerId ? ['--server-id', selectedServerId] : [])]);
        const normalized = await normalizeSessionCreateSpawnRequest(parsed.spawnRequest,
          createDeps({ activeServerId, readMachineIdForHome: async serverId => resolveRegisteredMachineId(await readMachineRegistration(serverId)) }));
        expect(normalized.input.executionTarget).toEqual({ serverId: serverIdentityId, machineId });
        const exactInput = admitSessionSpawnNewActionInputV2(normalized.input);
        const prepared = await preflight({ input: exactInput });
        expect(prepared, JSON.stringify(prepared)).toMatchObject({ type: 'not_required' });
        await expect(preflight({ input: { ...exactInput,
          executionTarget: { serverId: activeServerId, machineId } } })).resolves.toEqual({ type: 'error',
          result: { type: 'error', code: 'target_unavailable', retryable: false } });
      }
      await expect(normalizeSessionCreateSpawnRequest({ directory: tmpdir(), backendTargetKey: null, serverId: 'srv_other_home' },
        createDeps({ activeServerId, readMachineIdForHome: async serverId => resolveRegisteredMachineId(await readMachineRegistration(serverId)) }))).rejects.toMatchObject({ details: { field: 'serverId' } });
    });
  });
  it('admits the P0-DATA no-prompt Codex recipe with read-only permission and low effort', async () => {
    const serverId = 'srv_niq7wbpMyJviL4EtO5YlTEd0Us0Ou0nN';
    const machineId = '3ca2700f-c0a8-440f-be06-cb4f3f51cb01';
    const parsed = parseSessionCreateSpawnOptions([
      'create', '--path', '/tmp/forge-qa-pr54-20261024', '--agent', 'codex',
      '--model', 'gpt-5.6-luna', '--reasoning-effort', 'low',
      '--permission-mode', 'read-only', '--auth', 'default',
      '--machine-id', machineId, '--server-id', serverId,
      '--title', 'P0-DATA — Investigate checkout recovery', '--json',
    ]);
    const activeServerId = 'stack_agent-qa-prs-issues__id_default';
    const deps = createDeps({
      activeServerId,
      readAgentDefinitions: () => readAgentCatalogSnapshot().agentDefinitionsById.values(),
    });
    await expect(normalizeSessionCreateSpawnRequest(parsed.spawnRequest, deps)).rejects.toMatchObject({
      details: { field: 'serverId', allowedValues: [activeServerId] },
    });
    const { serverId: _serverId, ...correctedRequest } = parsed.spawnRequest;
    const normalized = await normalizeSessionCreateSpawnRequest(correctedRequest, deps);
    expect(normalized.input).toMatchObject({
      executionTarget: { serverId: activeServerId, machineId },
      directory: { kind: 'path', path: '/tmp/forge-qa-pr54-20261024' },
      agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
      permissionMode: 'read-only',
      modelSelection: { ref: { modelId: 'gpt-5.6-luna' } },
      configuration: { options: { reasoning_effort: { value: 'low', updatedAtMs: 100 } } },
    });
    expect(normalized.input).not.toHaveProperty('initialInput');
    expect(parsed.spawnRequest.connectedServicesAuthIntent).toEqual({ kind: 'default' });
  });
  it('resolves a named MCP server from Home without first loading Account Settings', async () => {
    const token = `e30.${Buffer.from(JSON.stringify({ sub: 'mcp-create-account' })).toString('base64url')}.signature`;
    vi.spyOn(persistence, 'readStoredCredentials').mockResolvedValue({ token, encryption: null });
    vi.spyOn(axios, 'get').mockImplementation(async url => {
      const path = new URL(String(url)).pathname;
      if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
        mode: 'plain', version: 1, settingsVersion: 7, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
      } };
      if (path === MCP_SERVER_CATALOG_ROWS_ROUTE_V1) return { status: 200, data: {
        status: 'present', revision: 1, content: { t: 'plain', v: { v: 1,
          servers: [{ id: 'server-docs', name: 'docs', transport: 'stdio',
            stdio: { command: 'echo', args: [] }, env: {}, createdAt: 1, updatedAt: 1 }],
          bindings: [],
        } },
      } };
      throw new Error(`Unexpected Home request: ${path}`);
    });
    expect(getActiveAccountSettingsSnapshot()).toBeNull();
    const result = await runWithServerHttpBaseUrl('https://mcp-create.example.test', () =>
      normalizeSessionCreateSpawnRequest({
        directory: '/workspace', backendTargetKey: 'agent:happier.agent.muse/muse',
        capabilitySelectionNames: { mcp: { include: ['docs'], exclude: [] }, skills: { include: [], exclude: [] } },
      }, createDeps()));
    expect(result.input.capabilitySelection?.mcp?.forceIncludeServerIds).toEqual(['server-docs']);
    expect(getActiveAccountSettingsSnapshot()).toBeNull();
  });

  it('resolves repeated capability names to catalog IDs and rejects missing names with not_found', async () => {
    const deps = {
      ...createDeps(),
      readCapabilityCatalogs: async () => ({
        mcp: [{ id: 'server-docs', name: 'docs' }, { id: 'server-linear', name: 'linear' }],
        skills: [{ id: 'skill-lint', name: 'lint' }, { id: 'skill-review', name: 'review' }],
      }),
    };
    const request = {
      directory: '/workspace', backendTargetKey: null,
      capabilitySelectionNames: { skills: { include: ['lint', 'lint'], exclude: ['review'] }, mcp: { include: ['docs'], exclude: ['linear'] } },
    };
    const resolved = await normalizeSessionCreateSpawnRequest(request, deps);
    expect(resolved.input).toMatchObject({ capabilitySelection: {
      mcp: { v: 1, managedServersEnabled: true, forceIncludeServerIds: ['server-docs'], forceExcludeServerIds: ['server-linear'] },
      skills: { v: 1, forceIncludeSkillIds: ['skill-lint'], forceExcludeSkillIds: ['skill-review'], excludeNativeSkillNames: [] },
    } });
    expect(resolved.input).not.toHaveProperty('capabilitySelectionNames');
    await expect(normalizeSessionCreateSpawnRequest({ ...request,
      capabilitySelectionNames: { skills: { include: ['missing'], exclude: [] }, mcp: { include: [], exclude: [] } },
    }, deps)).rejects.toMatchObject({ code: 'not_found', kind: 'skill', name: 'missing' });
  });
  it.each([
    'acpBackend:chosen',
    'agent:happier.agent.custom-acp/custom-acp:definition:chosen',
    'backend:chosen:configured:chosen',
  ])('preserves the configured definition through ordinary Session spawn admission: %s', async (backendTargetKey) => {
    const normalized = await normalizeSessionCreateSpawnRequest({
      directory: '/repo/project', backendTargetKey, modelId: 'chosen-model',
    }, createDeps({ readAgentDefinitions: () => readAgentCatalogSnapshot().agentDefinitionsById.values() }));
    expect(normalized.input.agentTarget).toEqual({
      kind: 'agent', identity: CUSTOM_ACP_AGENT_CONTRIBUTION_IDENTITY_V1, definitionId: 'chosen',
    });
    expect(normalized.input.modelSelection?.ref).toMatchObject({
      agentTargetKey: 'agent:happier.agent.custom-acp/custom-acp:definition:chosen', modelId: 'chosen-model',
    });
  });

  it.each([
    ['--agent', 'claude'],
    ['--backend', 'agent:claude'],
    ['--backend', 'agent:happier.agent.claude/claude'],
  ])('normalizes the parsed bundled Agent selection to its declared identity: %s %s', async (flag, selection) => {
    const parsed = parseSessionCreateSpawnOptions([
      'create', '--path', '/repo/project', flag, selection,
      '--model', 'claude-sonnet-4-6', '--reasoning-effort', 'low',
    ]);
    const normalized = await normalizeSessionCreateSpawnRequest(parsed.spawnRequest,
      createDeps({ readAgentDefinitions: () => readAgentCatalogSnapshot().agentDefinitionsById.values() }));
    expect(normalized.input.agentTarget).toEqual({
      kind: 'agent', identity: { pluginId: 'happier.agent.claude', localId: 'claude' },
    });
    expect(normalized.input.modelSelection?.ref).toMatchObject({
      agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'claude-sonnet-4-6',
    });
    expect(normalized.input.configuration?.options.reasoning_effort).toEqual({ value: 'low', updatedAtMs: 100 });
  });
  it('normalizes permission aliases and rejects unknown modes before Action dispatch', async () => {
    const normalized = await normalizeSessionCreateSpawnRequest({
      directory: '/repo/project',
      backendTargetKey: null,
      permissionMode: 'read_only',
    }, createDeps());

    expect(normalized.input.permissionMode).toBe('read-only');
    await expect(normalizeSessionCreateSpawnRequest({
      directory: '/repo/project',
      backendTargetKey: null,
      permissionMode: 'surprise-me',
    }, createDeps())).rejects.toThrow(/permission mode/i);
  });

  it('keeps a Provider-bound literal model named default while native default still resets', async () => {
    const providerBound = await normalizeSessionCreateSpawnRequest({
      directory: '/repo/project',
      backendTargetKey: null,
      modelId: 'default',
      providerConnectionId: 'provider-1',
    }, createDeps());

    expect(providerBound.input.modelSelection).toMatchObject({
      v: 1,
      ref: {
        agentTargetKey: 'agent:happier.agent.claude/claude',
        providerConnectionId: 'provider-1',
        modelId: 'default',
      },
    });

    const nativeDefault = await normalizeSessionCreateSpawnRequest({
      directory: '/repo/project',
      projectContext: { projectRef: { serverId: 'server-1', projectKey: 'project-1' } },
      backendTargetKey: 'backend:claude',
      modelId: 'default',
    }, createDeps());

    expect(nativeDefault.input.modelSelection).toBeUndefined();
    expect(nativeDefault.input.modelSelectionInput).toEqual({ modelId: 'default', updatedAt: 100 });
  });

  it('emits one strict V2 request with the exact target and contributed external Agent identity', async () => {
    const normalized = await normalizeSessionCreateSpawnRequest({
      directory: '/repo/project',
      backendTargetKey: 'backend:review-bot',
      modelId: 'review-model',
      providerConnectionId: 'provider-1',
      permissionMode: 'safe-yolo',
      agentModeId: 'plan',
      configOptions: { reasoning_effort: 'high' },
      title: 'Review',
      initialInput: { text: 'Please review this branch.' },
    }, createDeps());

    expect(normalized).toEqual({
      agentId: 'review-bot',
      input: {
        executionTarget: { serverId: 'server-1', machineId: 'machine-account-current' },
        directory: { kind: 'path', path: '/repo/project' },
        agentTarget: {
          kind: 'agent',
          identity: { pluginId: 'com.acme.review', localId: 'review-bot' },
        },
        modelSelection: {
          v: 1,
          updatedAt: 100,
          ref: {
            agentTargetKey: 'agent:com.acme.review/review-bot',
            providerConnectionId: 'provider-1',
            modelId: 'review-model',
          },
        },
        permissionMode: 'safe-yolo',
        agentModeId: 'plan',
        configuration: {
          mode: { value: null, updatedAtMs: 100 },
          model: { value: null, updatedAtMs: 100 },
          permissionIntent: { value: null, updatedAtMs: 100 },
          options: {
            reasoning_effort: { value: 'high', updatedAtMs: 100 },
          },
        },
        title: 'Review',
        initialInput: { text: 'Please review this branch.' },
      },
    });
  });

  it('authors a qualified external Agent and model for the receiving Machine', async () => {
    const normalized = await normalizeSessionCreateSpawnRequest({
      directory: '/repo/project',
      backendTargetKey: 'agent:com.acme.review/review-bot',
      modelId: 'review-model',
    }, createDeps({
      readAgentDefinitions: () => [
        {
          id: 'com.acme.review/review-bot',
          identity: { pluginId: 'com.acme.review', localId: 'review-bot' },
        },
      ],
    }));

    expect(normalized.input.agentTarget).toEqual({
      kind: 'agent',
      identity: { pluginId: 'com.acme.review', localId: 'review-bot' },
    });
    expect(normalized.input.modelSelection?.ref).toMatchObject({
      agentTargetKey: 'agent:com.acme.review/review-bot',
      modelId: 'review-model',
    });
  });

  it('preserves a qualified Agent target for the receiving Machine when absent locally', async () => {
    const { spawnRequest } = parseSessionCreateSpawnOptions(['create', '--path', '/repo/project',
      '--machine-id', 'plugin-machine', '--agent', 'agent:qa.w15-media/native-media']);
    await expect(normalizeSessionCreateSpawnRequest(spawnRequest, createDeps())).resolves.toMatchObject({
      input: { executionTarget: { machineId: 'plugin-machine' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'qa.w15-media', localId: 'native-media' } } },
    });
  });

  it('preserves the catalog refusal when the selected Agent is unavailable', async () => {
    await expect(normalizeSessionCreateSpawnRequest({
      directory: '/repo/project',
      backendTargetKey: 'backend:installed-agent',
    }, createDeps({
      readAgentDefinitions: () => ({
        definitions: [],
        unavailableAgentPluginsByBackendId: {
          'installed-agent': { pluginId: 'com.acme.review', code: 'plugin_account_execution_unavailable', unavailableCause: { phase: 'plugins.account_census', errorClass: 'AxiosError', errorCode: 'ECONNRESET', httpStatus: null } },
        },
      }),
    }))).rejects.toMatchObject({
      details: { reason: 'plugin_account_execution_unavailable' },
      failureCause: { phase: 'plugins.account_census', errorCode: 'ECONNRESET' },
    });
  });

  it('normalizes explicit environment variables into the strict V2 Action input', async () => {
    await expect(normalizeSessionCreateSpawnRequest({
      directory: '/repo/project',
      backendTargetKey: null,
      environmentVariables: { TOKEN: 'secret', camelCase: 'daemon-compatible' },
    }, createDeps())).resolves.toMatchObject({
      input: {
        environmentVariables: { TOKEN: 'secret', camelCase: 'daemon-compatible' },
      },
    });
  });

  it('rejects conflicting configuration aliases before Action dispatch', async () => {
    await expect(normalizeSessionCreateSpawnRequest({
      directory: '/repo/project',
      backendTargetKey: null,
      sessionConfigOptionOverrides: {
        v: 1,
        updatedAt: 10,
        overrides: {
          reasoning_effort: { updatedAt: 10, value: 'low' },
        },
      },
      configOptions: { reasoning_effort: 'high' },
    }, createDeps())).rejects.toThrow(/conflicts/);
  });
});
