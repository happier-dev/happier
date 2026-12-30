import type { AgentSessionConfigurationSnapshot, AgentSessionRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import { PluginAgentContributionV2Schema, PluginConnectedAccountDescriptorContributionV2Schema } from '@happier-dev/protocol';
import { CONNECTED_ACCOUNT_USAGE_READS_SETTING_KEY } from '@happier-dev/protocol/connect/connectedAccountUsageReads';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createAcpSessionRuntimeContextFixture } from '@/agent/acp/testkit/runtimeContextFixture';
import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createNativeAgentSessionPublications } from '@/agent/runtime/registry/engineRegistry/nativeAgentSessionPublications';
import { createNativeAgentSessionOperations } from '@/agent/runtime/registry/engineRegistry/nativeAgentSession';
import { createForegroundPurposeOwnerFixture } from '@/daemon/agentRuntime/prepareForegroundAdmission.connectedServices.testkit';
import { materializeConnectedServicesForSpawn } from '@/daemon/connectedServices/materialize/materializeConnectedServicesForSpawn';
import { resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn } from '@/daemon/connectedServices/requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectBuiltInAgents } from '@/plugins/projection/registry/builtIn/agents';
import { loadEnabledBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS } from '@/plugins/projection/registry/sources/generatedBundledPlugins';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { readAgentSessionCapabilities } from '@/plugins/projection/registry/agentContributionDefinition';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { createStableManagedExecutableResolver } from '@/plugins/runtime/invocation/services/managedExecutableResolver';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { withTempDir } from '@/testkit/fs/tempDir';

import { COPILOT_GITHUB_PURPOSE_ID } from '../../../../../../../packages/plugins/copilot/src/agent/auth/services/accountPurposes';
import { createCopilotAgentRuntime } from '../../../../../../../packages/plugins/copilot/src/agent/runtime/factory';
import { COPILOT_PLUGIN } from '../../../../../../../packages/plugins/copilot/src/manifest';
import { GITHUB_PLUGIN } from '../../../../../../../packages/plugins/scm-github/src/manifest';
import { createPublicAcpSession } from './createPublicAcpSession';

const { notifySnapshot } = vi.hoisted(() => ({ notifySnapshot: vi.fn() }));
vi.mock('@/daemon/controlClient', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/daemon/controlClient')>(),
  notifyDaemonProviderAccountUsageSnapshot: notifySnapshot,
}));

describe('Copilot account allowance on the active Session', () => {
  let admitted: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;

  beforeAll(async () => {
    const copilot = COPILOT_PLUGIN.manifest;
    const github = GITHUB_PLUGIN.manifest;
    const githubDescriptors = github.contributes.connectedAccountDescriptors;
    if (!githubDescriptors?.length) throw new Error('Expected the bundled GitHub account descriptor');
    const provenance = { provenance: 'first_party', source: { kind: 'bundled' } } as const;
    const pluginIds = [copilot.id, github.id];
    const bundled = loadEnabledBundledPluginLocatorResult({ pluginIds: [copilot.id] });
    const projected = projectLoadedPluginContributes({
      loadResult: { loadedPlugins: bundled.loadedPlugins, diagnosticsByPluginId: {} },
      provenance: 'first_party', admittedGraph: bundled.admittedGraph,
    });
    const contributes = createResolvedContributionRegistry({
      ...projected,
      managedDependencies: [],
      agents: projectBuiltInAgents({
        manifestAgents: projected.agents ?? [],
        registrationBindings: BUNDLED_FIRST_PARTY_AGENT_REGISTRATION_BINDINGS,
      }),
      connectedAccountDescriptors: githubDescriptors.map(definition => ({
        ...provenance, pluginId: github.id, definition: PluginConnectedAccountDescriptorContributionV2Schema.parse(definition),
      })),
    });
    admitted = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController, runtimeOptions: { contributes, pluginIds },
    });
  });
  afterAll(async () => { await admitted?.dispose(); });

  it.each(['positive', 'exhausted-chat', 'signed-out', 'old-peer', 'malformed', 'no-consent'] as const)('uses the admitted account and native quota contract: %s', async scenario => {
    await withTempDir('copilot-quota-', async dir => {
      notifySnapshot.mockReset();
      notifySnapshot.mockResolvedValue({ ok: true, result: { status: 'snapshot_advanced' } });
      const peer = writeAcpTestAgentScript({ dir, fileName: 'copilot-quota.mjs', source: String.raw`
        import { strict as assert } from 'node:assert';
        import { createInterface } from 'node:readline';
        const [scenario, ...args] = process.argv.slice(2);
        const send = (id, value) => ({ jsonrpc: '2.0', id, ...value });
        if (args.includes('--headless')) {
          assert.deepEqual(args, ['--headless', '--stdio', '--no-auto-update']);
          assert.equal(process.env.COPILOT_GITHUB_TOKEN, 'gho_synthetic_subject');
          assert.equal(process.env.GH_TOKEN, 'gho_synthetic_subject');
          assert.equal(process.env.COPILOT_GH_HOST, 'github.com');
          assert.equal(process.env.COPILOT_HOME, process.cwd());
          let bytes = Buffer.alloc(0);
          process.stdin.on('data', chunk => {
            bytes = Buffer.concat([bytes, chunk]);
            const end = bytes.indexOf('\r\n\r\n');
            if (end < 0) return;
            const count = Number(bytes.subarray(0, end).toString().slice('Content-Length: '.length));
            if (bytes.length < end + 4 + count) return;
            const request = JSON.parse(bytes.subarray(end + 4, end + 4 + count).toString());
            assert.equal(request.method, 'account.getQuota');
            assert.deepEqual(request.params, {});
            const cap = { usedRequests: 60, entitlementRequests: 60, remainingPercentage: 0,
              usageAllowedWithExhaustedQuota: true, isUnlimitedEntitlement: false, resetDate: '2027-01-01T00:00:00.000Z' };
            const reply = scenario === 'signed-out' ? { error: { code: -32603, message: 'Not authenticated. Please authenticate first.' } }
              : scenario === 'old-peer' ? { error: { code: -32601, message: 'Unhandled method account.getQuota' } }
              : scenario === 'malformed' ? { result: { quotaSnapshots: { chat: { usedRequests: 'bad' } } } }
              : { result: { quotaSnapshots: {
                premium_interactions: cap,
                chat: scenario === 'exhausted-chat' ? { ...cap, usageAllowedWithExhaustedQuota: false }
                  : { ...cap, isUnlimitedEntitlement: true, entitlementRequests: -1 },
                completions: { ...cap, usageAllowedWithExhaustedQuota: false },
              } } };
            const response = JSON.stringify(send(request.id, reply));
            process.stdout.write('Content-Length: ' + Buffer.byteLength(response) + '\r\n\r\n' + response);
          });
        } else {
          for await (const line of createInterface({ input: process.stdin })) {
            const { id, method } = JSON.parse(line);
            if (id === undefined) continue;
            const result = method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {} }
              : method === 'session/new' ? { sessionId: 'native-copilot' }
              : method === 'session/prompt' ? { stopReason: 'end_turn' } : {};
            process.stdout.write(JSON.stringify(send(id, { result })) + '\n');
          }
        }
      ` });
      const agent = PluginAgentContributionV2Schema.parse(COPILOT_PLUGIN.manifest.contributes.agents?.find(entry => entry.id === 'copilot'));
      const plugin = { id: COPILOT_PLUGIN.manifest.id, version: COPILOT_PLUGIN.manifest.version };
      const sessionId = 'copilot-quota';
      const abort = new AbortController();
      const signal = abort.signal;
      const service = { pluginId: 'happier.scm.forge.github', localId: 'github-account' };
      const profileId = 'selected-github';
      const serviceId = 'happier.scm.forge.github/github-account';
      const declaration = resolveQualifiedPurposeDeclarationSnapshotForAgentSpawn({
        agentId: 'copilot', contributions: admitted.registry.contributes,
      });
      const purpose = declaration?.purposes.find(entry => entry.purpose === COPILOT_GITHUB_PURPOSE_ID);
      if (!declaration || !purpose) throw new Error('Expected the Copilot GitHub purpose');
      const fixture = createForegroundPurposeOwnerFixture({
        ...purpose, service, accountId: profileId,
        // The Account-store boundary supplies the selected credential.
        materializeAccount: async () => ({ kind: 'environment', env: { COPILOT_GITHUB_TOKEN: 'gho_synthetic_subject' } }),
      });
      const bindings = [fixture.binding];
      const bindingLease = fixture.owner.activateSessionPurposeBindings({ sessionId, purposes: declaration.purposes, bindings });
      let materialized: Awaited<ReturnType<typeof materializeConnectedServicesForSpawn>>;
      try {
        materialized = await materializeConnectedServicesForSpawn({
          agentId: 'copilot', materializationKey: sessionId, purposeBindingSessionId: sessionId,
          activeServerDir: join(dir, 'server'), baseDir: join(dir, 'materialized'), recordsByServiceId: new Map(),
          selectionsByServiceId: new Map([[serviceId, { kind: 'profile', serviceId, profileId }]]),
          connectedAccountsOwner: fixture.owner,
          connectedAccountMaterializationAuthority: { kind: 'qualified', purposeBindings: bindings, requestAuthPurposeBindings: [] },
          qualifiedPurposeBindingSnapshot: { ...declaration, bindings },
          processEnv: {}, allowNativeAccountState: false,
          accountSettings: { [CONNECTED_ACCOUNT_USAGE_READS_SETTING_KEY]: {
            [serviceId]: scenario !== 'no-consent',
          } },
        });
      } finally {
        bindingLease.dispose();
      }
      if (!materialized?.sessionConnectedAccounts) throw new Error('Expected an admitted GitHub account');
      const connectedAccounts = materialized.sessionConnectedAccounts;
      const launchEnvironment = { values: materialized.env, unset: materialized.unsetEnvKeys ?? [] };
      const configuration: AgentSessionConfigurationSnapshot = { mode: { value: null, updatedAtMs: 1 },
        model: { value: null, updatedAtMs: 1 }, permissionIntent: { value: 'default', updatedAtMs: 1 }, options: {} };
      const publications = createNativeAgentSessionPublications({ agentId: agent.id, session: null, signal,
        isCurrent: () => !signal.aborted, supportsInFlightSteer: false });
      const unavailable = createUnavailablePluginServices();
      const resolveQuotaExecutable = vi.fn(async ({ toolId }: { toolId: string }) => ({ toolId, command: process.execPath, args: [peer, scenario] }));
      const resolveTool = createStableManagedExecutableResolver({
        systemTools: [{ pluginId: plugin.id, provenance: 'external', source: { kind: 'bundled' },
          definition: { id: 'copilot-cli', title: 'Copilot CLI', executableNames: ['copilot'] } }],
        managedDependencies: { resolveExecutable: async () => { throw new Error('Unexpected dependency lookup'); } },
        resolveSystemTool: resolveQuotaExecutable,
      });
      const loaded = createAcpSessionRuntimeContextFixture({ agent, pluginId: plugin.id, sessionId, directory: dir, signal, publications,
        services: { ...unavailable, connectedAccounts: { ...unavailable.connectedAccounts, getBinding: async () => null },
          logger: { debug() {}, info() {}, warn() {}, error() {}, diagnostic() {} },
          exec: createStablePluginExecService({ signal, isOccurrenceCurrent: () => !signal.aborted,
            resolveExecutable: ref => resolveTool(ref, plugin.id), resolvePath: async () => dir,
          }),
        }, protocols: { acp: { open: (request, options) => createPublicAcpSession(request, options, {
          pluginId: plugin.id, agentId: agent.id, signal, isCurrent: () => !signal.aborted,
          systemTools: { resolve: async () => ({ toolId: 'copilot-cli', launch: { kind: 'binary', executablePath: process.execPath, args: [peer, scenario] } }) },
          interactions: { async request() { throw new Error('Unexpected interaction'); } },
          media: { async registerSourceRoot() { throw new Error('Unexpected media'); } },
          models: publications.services.models, modes: publications.services.modes,
        }), async openExecutionRunConversationV1() { throw new Error('Unexpected execution run'); } } },
      });
      let session: AgentSessionRuntime | undefined;
      try {
        const runtime = await createCopilotAgentRuntime({ plugin, agent: { id: agent.id }, signal });
        session = await runtime.sessions!.open({ kind: 'create', cwd: dir, sessionId, configuration, launchEnvironment,
          connectedAccounts }, loaded.context);
        const operations = createNativeAgentSessionOperations(session, sessionId, undefined, undefined, undefined, configuration, undefined, {
          context: loaded.context, cwd: dir, connectedAccounts, launchEnvironment,
          capabilities: readAgentSessionCapabilities(agent)!, cancellation: { declared: false }, compaction: { capability: null },
          configuration: { declared: false },
        }, publications);
        if (scenario === 'positive') {
          await vi.waitFor(() => expect(notifySnapshot).toHaveBeenCalledTimes(1));
          await operations.sendTurnPrompt('OK', { localId: 'test-input', turnId: 'test-turn' });
          await vi.waitFor(() => expect(notifySnapshot).toHaveBeenCalledTimes(2));
        } else if (scenario === 'no-consent') {
          await operations.sendTurnPrompt('OK', { localId: 'test-input', turnId: 'test-turn' });
        }
        const result = await operations.checkUsageLimitRecoveryNow?.({ sessionId });
        if (scenario === 'positive') {
          expect(result).toEqual({ status: 'ready' });
          expect(notifySnapshot).toHaveBeenCalledTimes(3);
          expect(notifySnapshot).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId,
            source: { serviceId, profileId, bindingKind: 'profile' }, snapshot: expect.objectContaining({ meters: [
              expect.objectContaining({ meterId: 'premium_interactions', limit: 60, remaining: 0, isExhausted: false, isSoftLimited: true }),
              expect.objectContaining({ meterId: 'chat', limit: null, remaining: null, isExhausted: false }),
              expect.objectContaining({ meterId: 'completions', isExhausted: true }),
            ] }),
          }), expect.anything());
        } else if (scenario === 'exhausted-chat') {
          expect(result).toMatchObject({ status: 'waiting', retryAfterMs: expect.any(Number) });
        } else {
          expect(result).toMatchObject({ ok: false, errorCode: {
            'signed-out': 'auth_failure', 'old-peer': 'agent_cli_update_required', malformed: 'malformed', 'no-consent': 'missing_auth',
          }[scenario] });
          expect(notifySnapshot).not.toHaveBeenCalled();
          if (scenario === 'no-consent') expect(resolveQuotaExecutable).not.toHaveBeenCalled();
        }
      } finally {
        abort.abort();
        try { await session?.dispose(); } finally {
          try { await loaded.dispose(); } finally { await materialized.cleanupOnExit?.(); }
        }
      }
    });
  });
});
