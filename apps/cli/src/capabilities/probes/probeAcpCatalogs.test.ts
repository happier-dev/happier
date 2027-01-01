import { writeCommittedLocalPathPluginFixture } from '@/plugins/store/state.testkit';
import { createLocalPathPluginDistributionIdentity, createPluginTrustRecord } from '@/plugins/store/install/trustIdentity';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { projectManifestAgentContribution } from '@/plugins/projection/registry/projectManifestAgentContribution';
import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { resolvePluginStorePaths } from '@/plugins/store/paths';
import { createPluginStorageOwner } from '@/plugins/runtime/context/storage';
import { PLUGIN_SETTINGS_STORAGE_KEY } from '@/plugins/runtime/invocation/services/settings';
import { projectNativeAgentCliRuntimeDescriptor } from '@/plugins/projection/registry/agentCliRuntimeDescriptor';
import { readCurrentCommittedPluginGenerations } from '@/plugins/store/registry/generationStore';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { PluginAgentContributionV2Schema, PluginManifestV2Schema } from '@happier-dev/protocol';
import { AgentConfigOptionsProbeObservationSchema, AgentModelsProbeObservationSchema } from '@happier-dev/protocol/capabilities';
import { CURSOR_PLUGIN } from '@happier-dev/plugins-cursor';
import { OH_MY_PI_PLUGIN } from '@happier-dev/plugins-ohmypi';
import { GEMINI_PLUGIN } from '@happier-dev/plugins-gemini';
import { CODEX_PREFLIGHT_SESSION_CONTROLS } from '../../../../../packages/plugins/codex/src/agent/lifecycle/preflight/sessionControls';
import { OPENCODE_PREFLIGHT_SESSION_CONTROLS } from '../../../../../packages/plugins/opencode/src/agent/preflight/models';
import { COPILOT_PREFLIGHT_SESSION_CONTROLS } from '../../../../../packages/plugins/copilot/src/agent/acp/preflight';
import { PLUGIN_MANIFEST as COPILOT_MANIFEST } from '../../../../../packages/plugins/copilot/src/manifest';
import { KIMI_PREFLIGHT_SESSION_CONTROLS } from '../../../../../packages/plugins/kimi/src/agent/acp/preflight';
import { GROK_PREFLIGHT_SESSION_CONTROLS } from '../../../../../packages/plugins/grok/src/agent/preflight/models';
import { ANTIGRAVITY_PREFLIGHT_SESSION_CONTROLS } from '../../../../../packages/plugins/antigravity/src/agent/runtime/preflight';

import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { projectAgentPreflightSessionControlsCatalogEntry } from '@/plugins/projection/registry/agentCatalogEntryHooks';

import { writeAcpTestAgentScript } from '@/agent/acp/testkit/subprocessHarness';
import { createFxConfigOptionsFixture } from '@/agent/acp/testkit/fxConfigOptionsFixture';
import { createStablePluginExecService } from '@/plugins/runtime/invocation/services/exec';
import { withTempDir } from '@/testkit/fs/tempDir';

import { probeAcpCatalogs, probeAcpSessionControls, probeAcpSessionControlsFromBackend } from './probeAcpCatalogs';
import { probeAgentModelsBestEffort } from './agentModelsProbe';
import { probeModelsFromAcpBackend } from './agentModelsProbe';
import { AcpBackend } from '@/agent/acp/AcpBackend';
import { probeAgentModesBestEffort } from './agentModesProbe';
import { probeAgentConfigOptionsBestEffort } from './agentConfigOptionsProbe';

const commands = [{ name: 'review', description: 'Review the project', input: { hint: 'target' } }];
const ANTIGRAVITY_FIXTURE_THOUGHT_LEVELS: Readonly<Record<string, readonly string[]>> = {
  'gemini-pro': ['low', 'high'],
  'gemini-flash': ['minimal', 'low', 'medium', 'high'],
  'claude-sonnet': [],
};

it.each(['controlsWithoutCatalog', 'emptyControls'] as const)('reads the Codex ACP native model catalog (%s) without probing app-server or waiting for commands', async scenario => {
  await withTempDir('codex-acp-native-models-', async dir => {
    const fixture = writeFixture(dir, scenario);
    const ref = { kind: 'managedDependency' as const, id: 'codex-acp' };
    const projected = projectAgentPreflightSessionControlsCatalogEntry({
      agentId: 'codex', preflightSessionControls: CODEX_PREFLIGHT_SESSION_CONTROLS, systemTools: [],
      managedExecutableRefs: [ref], resolveReadyManagedExecutable: async () => ({ command: process.execPath,
        args: [fixture.script], release() {} }),
      retirementSignal: new AbortController().signal, isCurrent: () => true,
    });
    const adapter = await projected.getPreflightSessionControlsProbeAdapter!();
    expect(await adapter?.probeModelsRaw?.({ cwd: dir, timeoutMs: 10_000, accountSettings: { codexBackendMode: 'acp' } }))
      .toEqual(scenario === 'emptyControls' ? [] : expect.arrayContaining([expect.objectContaining({ id: 'selected-model', name: 'Selected native model' })]));
    if (scenario === 'emptyControls') {
      expect(await adapter?.probeModesRaw?.({ cwd: dir, timeoutMs: 10_000, accountSettings: { codexBackendMode: 'acp' } })).toEqual([]);
    }
    const evidence = readFileSync(fixture.evidencePath, 'utf8');
    expect(evidence).toContain('session/close');
    expect(evidence).not.toContain('session/prompt');
    expect(evidence).not.toContain('model/list');
  });
});

afterEach(() => vi.unstubAllEnvs());

function writeFixture(dir: string, scenario: 'before' | 'after' | 'empty' | 'absent' | 'auth' | 'authMissing' | 'exit' | 'exitWithCommands' | 'closeRejected' | 'closeRejectedControls' | 'ohmypi' | 'cursor' | 'antigravity' | 'authRequired' | 'copilotModels' | 'controlsWithoutCatalog' | 'emptyControls' | 'configControls' | 'declaredConfigControls' | 'fxControls' | 'fxScopeSwitch' | 'fxScopeAuthError' | 'fxCustomScopeSwitch' | 'scopeWithdraw' | 'scopeWithdrawThenError' | 'scopeLegacy' | 'scopeUnobserved' | 'scopeUnobservedError' | 'kimiWorkflow' | 'grokWorkflow' | 'grokWithoutSetter' | 'antigravityModels', agentVersion?: string, sessionOpenError?: Readonly<{ code: number; message: string }>) {
  const evidencePath = join(dir, 'requests.jsonl');
  const script = writeAcpTestAgentScript({ dir, fileName: 'catalog-agent.mjs', source: `
    import { appendFileSync } from 'node:fs';
    const scenario = ${JSON.stringify(scenario)};
    const sessionOpenError = ${JSON.stringify(sessionOpenError) ?? 'undefined'};
    if (scenario === 'ohmypi' && JSON.stringify(process.argv.slice(2)) !== JSON.stringify(['acp'])) process.exit(2);
    if (scenario === 'cursor' && JSON.stringify(process.argv.slice(2)) !== JSON.stringify(['-e', 'https://cursor.fixture.invalid', 'acp'])) process.exit(2);
    const record = (method, params) => appendFileSync(${JSON.stringify(evidencePath)}, JSON.stringify({ method, params }) + '\\n');
    const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\\n');
    const publish = (sessionId, availableCommands) => send({ method: 'session/update', params: {
      sessionId, update: { sessionUpdate: 'available_commands_update', availableCommands },
    } });
    // Native agy shape: family models in \`model\`, \`thought_level\` only for the selected family.
    const antigravityThoughtLevels = ${JSON.stringify(ANTIGRAVITY_FIXTURE_THOUGHT_LEVELS)};
    let antigravityModel = 'gemini-pro';
    const antigravityConfigOptions = () => [
      { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: antigravityModel,
        options: Object.keys(antigravityThoughtLevels).map(value => ({ value, name: value })) },
      ...(antigravityThoughtLevels[antigravityModel].length > 0 ? [{ id: 'thought_level', name: 'Thinking', category: 'thought_level',
        type: 'select', currentValue: antigravityThoughtLevels[antigravityModel][0],
        options: antigravityThoughtLevels[antigravityModel].map(value => ({ value, name: value })) }] : []),
    ];
    let buffer = '';
    process.stdin.on('data', chunk => {
      buffer += chunk;
      const lines = buffer.split('\\n'); buffer = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        const request = JSON.parse(line);
        if (request.method) record(request.method, request.params);
        if (request.id === 'permission') { record('permission-result', request.result); continue; }
        if (request.method === 'initialize') send({ id: request.id, result: {
          protocolVersion: 1, agentCapabilities: { sessionCapabilities: { close: {} } },
          ...(scenario.startsWith('grok') ? { _meta: { grokShell: true, agentVersion: '2.0.15' } } : {}),
          ${agentVersion === undefined ? '' : `agentInfo: ${JSON.stringify({ name: 'Kimi Code', version: agentVersion })},`}
          authMethods: (scenario === 'antigravity' || scenario === 'authRequired') ? [{ id: 'oauth-personal', name: 'Antigravity cached login' }] : scenario === 'auth' ? [{ id: 'fixture-native', name: 'Fixture native auth' }] : scenario === 'cursor' ? [{ id: 'cursor_login', name: 'Cursor cached login' }] : [],
        } });
        else if (request.method === 'authenticate') send({ id: request.id, result: {} });
        else if (request.method === 'session/new') {
          if (sessionOpenError) { send({ id: request.id, error: sessionOpenError }); continue; }
          if (scenario === 'authRequired') { send({ id: request.id, error: { code: -32000, message: 'Authentication required' } }); continue; }
          if (!scenario.startsWith('exit')) send({ id: 'permission', method: 'session/request_permission', params: { sessionId: 'native-session', toolCall: { toolCallId: 'fixture' }, options: [] } });
          if (scenario === 'before' || scenario === 'empty' || scenario === 'auth' || scenario === 'ohmypi' || scenario === 'cursor' || scenario === 'antigravity') {
            publish('native-session', scenario === 'empty' ? [] : ${JSON.stringify(commands)});
            publish('different-session', [{ name: 'wrong', description: 'Wrong session' }]);
          }
          send({ id: request.id, result: { sessionId: 'native-session', ...(scenario.startsWith('scope') ? {
            ...(scenario === 'scopeLegacy' ? { models: { currentModelId: 'legacy-native', availableModels: [{ modelId: 'legacy-native', name: 'Legacy native model' }] } } : {}),
            configOptions: scenario === 'scopeWithdraw' || scenario === 'scopeWithdrawThenError'
              ? ${JSON.stringify(createFxConfigOptionsFixture())}
              : ${JSON.stringify(createFxConfigOptionsFixture().filter((option) => option.id === 'provider'))},
          } : scenario === 'fxCustomScopeSwitch' ? {
            configOptions: ${JSON.stringify(createFxConfigOptionsFixture().map((option) => option.id === 'model'
              ? { ...option, id: 'engine-choice', name: 'Engine' } : option).sort((left, right) => left.id === 'engine-choice' ? -1 : right.id === 'engine-choice' ? 1 : 0))},
          } : ['fxControls', 'fxScopeSwitch', 'fxScopeAuthError'].includes(scenario) ? {
            configOptions: ${JSON.stringify(createFxConfigOptionsFixture())},
          } : scenario === 'declaredConfigControls' ? {
            configOptions: ${JSON.stringify(createFxConfigOptionsFixture().map((option) => option.id === 'model' ? {
              ...option, id: 'engine-choice', name: 'Engine', currentValue: ` ${option.currentValue} `,
              options: [{ group: 'native', name: 'Native', options: option.options.map((choice) => ({ ...choice, value: ` ${choice.value} `, name: ` ${choice.name} ` })) }],
            } : option))},
          } : scenario === 'copilotModels' ? {
            models: { currentModelId: 'selected-model', availableModels: [
              { modelId: 'selected-model', name: 'Selected native model' },
              { modelId: 'other-model', name: 'Other native model' },
            ] },
            configOptions: [
              { id: 'reasoning_effort', name: 'Effort', category: 'thought_level',
                type: 'select', currentValue: 'high', options: [{ value: 'high', name: 'High' }] },
              { id: 'allow_all', name: 'Permissions', category: 'permissions', type: 'select', currentValue: 'off',
                options: [{ value: 'off', name: 'Manual' }, { value: 'on', name: 'Allow All' }] },
            ],
          } : scenario === 'cursor' ? {
            models: { currentModelId: 'fixture-cursor-model', availableModels: [{ modelId: 'fixture-cursor-model', name: 'Selected Endpoint Model' }] },
          } : (scenario === 'controlsWithoutCatalog' || scenario === 'closeRejectedControls') ? {
            models: { currentModelId: 'selected-model', availableModels: [{ modelId: 'selected-model', name: 'Selected native model' }] },
            modes: { currentModeId: 'plan', availableModes: [{ id: 'plan', name: 'Plan', description: 'Native planning mode' }] },
          } : scenario === 'antigravityModels' ? {
            // agy 1.5.25 (observed 2026-12-07) also reports its flat effort-suffixed legacy list.
            models: { currentModelId: 'gemini-pro-low', availableModels: Object.entries(antigravityThoughtLevels)
              .flatMap(([family, levels]) => levels.length > 0 ? levels.map(level => ({ modelId: family + '-' + level, name: family + ' ' + level })) : [{ modelId: family, name: family }]) },
            configOptions: antigravityConfigOptions(),
          } : scenario === 'kimiWorkflow' ? {
            modes: { currentModeId: 'default', availableModes: [
              { id: 'default', name: 'Default' }, { id: 'yolo', name: 'YOLO' }, { id: 'plan', name: 'Plan' },
            ] },
            configOptions: [
              { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'selected-model', options: [{ value: 'selected-model', name: 'Model' }] },
              { id: 'approval_mode', name: 'Mode', type: 'select', currentValue: 'default', options: [{ value: 'yolo', name: 'YOLO' }] },
            ],
          } : scenario === 'emptyControls' ? { models: { availableModels: [] }, modes: { availableModes: [] } } : scenario === 'configControls' ? {
            models: { availableModels: [] }, modes: { availableModes: [] },
            configOptions: [
              { id: 'model', name: 'Model', type: 'select', currentValue: 'config-model', options: [{ value: 'config-model', name: 'Config native model' }] },
              { id: 'mode', name: 'Mode', type: 'select', currentValue: 'plan', options: [{ value: 'plan', name: 'Plan', description: 'Configuration planning mode' }] },
            ],
          } : {}) } });
          if (scenario === 'after') setTimeout(() => { publish('different-session', []); publish('native-session', ${JSON.stringify(commands)}); }, 100);
          if (scenario === 'exitWithCommands') publish('native-session', ${JSON.stringify(commands)});
          if (scenario.startsWith('exit')) process.stdout.write('', () => process.exit(7));
          if (scenario === 'closeRejected') publish('native-session', ${JSON.stringify(commands)});
        }
        else if (request.method === 'session/set_mode' && scenario.startsWith('grok')) {
          if (scenario === 'grokWithoutSetter' || request.params.sessionId !== 'native-session' || request.params.modeId !== 'default') {
            send({ id: request.id, error: { code: -32601, message: 'Method not found' } });
          } else send({ id: request.id, result: {} });
        }
        else if (request.method === 'session/set_config_option' && scenario === 'antigravityModels') {
          if (request.params.configId === 'model') antigravityModel = request.params.value;
          send({ id: request.id, result: { configOptions: antigravityConfigOptions() } });
        }
        else if (request.method === 'session/set_config_option' && scenario.startsWith('scope')) {
          // Synthetic neighboring ACP contracts: explicit withdrawal, independent
          // legacy models and a later refused standalone setter after withdrawal.
          if (scenario === 'scopeUnobservedError') send({ id: request.id, error: { code: -32600, message: 'Native scope selection refused' } });
          else if (request.params.configId === 'region') send({ id: request.id, error: { code: -32600, message: 'Native region selection refused' } });
          else send({ id: request.id, result: { configOptions: scenario === 'scopeWithdrawThenError'
            ? [{ id: 'region', name: 'Region', type: 'select', currentValue: 'initial', options: [{ value: 'next', name: 'Next' }] }]
            : scenario === 'scopeLegacy'
              ? [{ id: 'provider', name: 'Provider', type: 'select', currentValue: 'gateway', options: [{ value: 'gateway', name: 'Gateway' }] }]
              : [] } });
        }
        else if (request.method === 'session/set_config_option' && ['fxScopeSwitch', 'fxScopeAuthError', 'fxCustomScopeSwitch'].includes(scenario)) {
          // Initial options and auth errors are captured FX 0.0.14 (2026-10-27).
          // Successful alternate scope is synthetic: the live capture had no Gateway credential.
          if (scenario === 'fxScopeAuthError') {
            send({ id: request.id, error: { code: -32600, message: 'fx needs access to Vercel AI Gateway. Run fx login to sign in, fx setup to use an API key, or set AI_GATEWAY_API_KEY.' } });
          } else {
            send({ id: request.id, result: { configOptions: [
              { id: 'provider', name: 'Provider', category: 'model', type: 'select', currentValue: 'gateway', options: [{ value: 'gateway', name: 'Vercel AI Gateway' }] },
              { id: scenario === 'fxCustomScopeSwitch' ? 'engine-choice' : 'model', name: scenario === 'fxCustomScopeSwitch' ? 'Engine' : 'Model', category: 'model', type: 'select', currentValue: 'gateway/native-model', options: [{ value: 'gateway/native-model', name: 'Gateway model' }] },
              { id: 'effort', name: 'Reasoning Effort', category: 'thought_level', type: 'select', currentValue: 'auto', options: [{ value: 'auto', name: 'default' }] },
            ] } });
          }
        }
        else if (request.method === 'session/close' && scenario.startsWith('closeRejected')) {
          send({ id: request.id, error: { code: -32601, message: 'Session close declined' } });
        }
        else if (request.id !== undefined) send({ id: request.id, result: {} });
      }
    });
  ` });
  // Model probes also resolve the native CLI before opening the managed ACP
  // fixture. Declare that OS dependency here instead of borrowing host Codex.
  const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
  const nativeCli = writeExecutableShimSync({
    dir, fileName: process.platform === 'win32' ? 'codex.cmd' : 'codex',
    contents: process.platform === 'win32'
      ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
      : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`,
  });
  vi.stubEnv('HAPPIER_CODEX_PATH', nativeCli);
  return { script, evidencePath };
}

async function runProbe(
  dir: string,
  scenario: Parameters<typeof writeFixture>[1],
  configOptionOverrides?: Readonly<Record<string, string>>,
  resolveSessionModeIds?: Parameters<typeof probeAcpSessionControls>[0]['resolveSessionModeIds'],
) {
  const fixture = writeFixture(dir, scenario);
  const controller = new AbortController();
  // The fixture owns this cancellation budget, as the preflight host does in production.
  const timer = setTimeout(() => controller.abort(new Error('Fixture probe deadline')), scenario === 'absent' ? 1_500 : 10_000);
  const executable = { kind: 'systemTool' as const, id: 'fixture-acp' };
  const service = createStablePluginExecService({ signal: controller.signal, isOccurrenceCurrent: () => true,
    resolveExecutable: async () => ({ command: process.execPath, args: [fixture.script] }),
    resolvePath: async () => dir,
  });
  const handle = await service.clients.spawn({
    kind: 'jsonRpc', launch: { executable, cwd: { root: 'workspace', relativePath: '' } },
    framing: 'jsonLines', maxFrameBytes: 65_536, requestTimeoutMs: 10_000,
  }, { signal: controller.signal });
  const disposers: Array<ReturnType<typeof vi.fn>> = [];
  function track(registration: { dispose(): void | Promise<void> }) {
    const dispose = vi.fn(() => registration.dispose());
    disposers.push(dispose);
    return { dispose };
  }
  const client: typeof handle.client = {
    ...handle.client,
    onNotification: (...args) => track(handle.client.onNotification(...args)),
    onRequest: (...args) => track(handle.client.onRequest(...args)),
  };
  try {
    if (configOptionOverrides || scenario === 'closeRejectedControls') return await probeAcpSessionControls({ client, cwd: dir,
      signal: controller.signal, modelConfigOptionId: 'model', configOptionOverrides, resolveSessionModeIds,
      ...(scenario.startsWith('grok') ? { sessionModesWhenOmitted: GROK_PREFLIGHT_SESSION_CONTROLS.catalogs.sessionModesWhenOmitted } : {}) });
    return await probeAcpCatalogs({
      client, cwd: dir, signal: controller.signal,
      ...((scenario === 'auth' || scenario === 'authMissing') ? { authenticationMethodId: 'fixture-native' } : {}),
    });
  } finally {
    clearTimeout(timer);
    await handle.dispose();
    if (scenario.startsWith('closeRejected')) {
      expect(disposers).toHaveLength(2);
      for (const dispose of disposers) expect(dispose).toHaveBeenCalledTimes(1);
      expect((await handle.wait()).termination.requestedBy).toEqual({ kind: 'dispose', reason: 'caller' });
    }
  }
}

describe('ACP preflight catalogs through the host JSON-RPC process owner', () => {
  it.each([
    { scenario: 'grokWorkflow', ids: ['default', 'plan', 'ask'] },
    { scenario: 'grokWithoutSetter', ids: [] },
  ] as const)('only offers Grok workflow modes after the preflight peer acknowledges its mode ($scenario)', async ({ scenario, ids }) => {
    await withTempDir('acp-preflight-workflow-', async dir => {
      const observed = await runProbe(dir, scenario, {});
      expect('modes' in observed && Array.isArray(observed.modes) && observed.modes.map(mode => mode.id)).toEqual(ids);
    });
  });

  it.each(['before', 'after'] as const)('observes the matching native session update %s session/new resolves', async (scenario) => {
    await withTempDir('acp-preflight-catalog-', async (dir) => {
      await expect(runProbe(dir, scenario)).resolves.toEqual({ commands, skills: null });
      const evidence = readFileSync(join(dir, 'requests.jsonl'), 'utf8');
      expect(evidence).toContain('"method":"session/close"');
      expect(evidence).toContain('"outcome":"cancelled"');
      expect(evidence).not.toContain('session/prompt');
    });
  });

  it('preserves an observed empty snapshot', async () => {
    await withTempDir('acp-preflight-empty-', async (dir) => {
      await expect(runProbe(dir, 'empty')).resolves.toEqual({ commands: [], skills: null });
    });
  });

  it('treats an absent update as unavailable when the host cancels', async () => {
    await withTempDir('acp-preflight-absent-', async (dir) => {
      await expect(runProbe(dir, 'absent')).rejects.toThrow(/Fixture probe deadline/);
    });
  });

  it('authenticates only through the explicitly declared and advertised native method', async () => {
    await withTempDir('acp-preflight-auth-', async (dir) => {
      await expect(runProbe(dir, 'auth')).resolves.toEqual({ commands, skills: null });
      expect(readFileSync(join(dir, 'requests.jsonl'), 'utf8')).toContain('"method":"authenticate","params":{"methodId":"fixture-native"}');
    });
    await withTempDir('acp-preflight-auth-missing-', async (dir) => {
      await expect(runProbe(dir, 'authMissing')).rejects.toThrow(/advertis/i);
      expect(readFileSync(join(dir, 'requests.jsonl'), 'utf8')).not.toContain('"method":"authenticate"');
    });
  });
});


it.each(['exit', 'exitWithCommands'] as const)('settles native command discovery on process completion (%s)', async scenario => {
  await withTempDir('acp-catalog-completion-', async dir => {
    const fixture = writeFixture(dir, scenario);
    const ref = { kind: 'managedDependency' as const, id: 'codex-acp' };
    const projected = projectAgentPreflightSessionControlsCatalogEntry({
      agentId: 'codex',
      preflightSessionControls: { catalogs: { kind: 'acp', command: { executable: ref, args: [] } } },
      systemTools: [], managedExecutableRefs: [ref],
      resolveReadyManagedExecutable: async () => ({ command: process.execPath, args: [fixture.script], release() {} }),
      retirementSignal: new AbortController().signal, isCurrent: () => true,
    });
    const adapter = await projected.getPreflightSessionControlsProbeAdapter!();
    const result = adapter!.probeCatalogsRaw!({ cwd: dir, timeoutMs: 4_000 });
    if (scenario === 'exit') {
      await expect(result).rejects.toMatchObject({ code: 'PLUGIN_EXEC_CLIENT_EXITED' });
    } else {
      await expect(result).resolves.toMatchObject({ commands });
    }
  });
}, 10_000);

it.each(['closeRejected', 'closeRejectedControls'] as const)('keeps observations when native Session close is declined (%s)', async scenario => {
  await withTempDir('acp-preflight-close-', async dir => {
    if (scenario === 'closeRejected') await expect(runProbe(dir, scenario)).resolves.toEqual({ commands, skills: null });
    else await expect(runProbe(dir, scenario)).resolves.toMatchObject({ modes: [expect.objectContaining({ id: 'plan' })] });
    expect(readFileSync(join(dir, 'requests.jsonl'), 'utf8')).toContain('"method":"session/close"');
  });
});

it('keeps the original inspection failure when native Session close is declined', async () => {
  await withTempDir('acp-preflight-close-error-', async dir => {
    const refusal = new Error('Native mode inspection declined');
    await expect(runProbe(dir, 'closeRejectedControls', undefined, () => { throw refusal; })).rejects.toBe(refusal);
    expect(readFileSync(join(dir, 'requests.jsonl'), 'utf8')).toContain('"method":"session/close"');
  });
});

describe('Oh My Pi preflight catalog registration through host execution', () => {
  it('discovers native commands using the declared ACP startup', async () => {
    const plugin = await createPluginTestkit({ manifest: OH_MY_PI_PLUGIN.manifest, module: { activate: OH_MY_PI_PLUGIN.activate } });
    try {
      const preflight = plugin.registration('agents', 'ohmypi')?.preflightSessionControls;
      expect(preflight).toBeDefined();
      await withTempDir('ohmypi-preflight-catalog-', async (dir) => {
        const fixture = writeFixture(dir, 'ohmypi');
        const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
        const executable = writeExecutableShimSync({
          dir, fileName: process.platform === 'win32' ? 'omp.cmd' : 'omp',
          contents: process.platform === 'win32'
            ? `@echo off\r\n"${process.execPath}" "${fixture.script}" %*\r\n`
            : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixture.script)} "$@"\n`,
        });
        const projected = projectAgentPreflightSessionControlsCatalogEntry({
          agentId: 'ohmypi', preflightSessionControls: preflight!,
          systemTools: [{ id: 'ohmypi-cli', title: 'Oh My Pi', executableNames: [executable] }],
          retirementSignal: new AbortController().signal, isCurrent: () => true,
        });
        const adapter = await projected.getPreflightSessionControlsProbeAdapter?.();
        expect(adapter?.probeCatalogsRaw).toBeTypeOf('function');
        await expect(adapter?.probeCatalogsRaw?.({ cwd: dir, timeoutMs: 10_000 })).resolves.toEqual({ commands, skills: null });
        const evidence = readFileSync(fixture.evidencePath, 'utf8');
        expect(evidence).toContain('"method":"session/close"');
        expect(evidence).not.toContain('session/prompt');
      });
    } finally {
      await plugin.dispose();
    }
  });
});


describe('Cursor daemon-selected preflight ACP launch', () => {
  it('uses the owning daemon settings for its binary, endpoint, fallback and authentication', async () => {
    const plugin = await createPluginTestkit({ manifest: CURSOR_PLUGIN.manifest, module: { activate: CURSOR_PLUGIN.activate } });
    try {
      const preflight = plugin.registration('agents', 'cursor')?.preflightSessionControls;
      expect(preflight).toBeDefined();
      await withTempDir('cursor-preflight-catalog-', async (dir) => {
        const fixture = writeFixture(dir, 'cursor');
        const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
        const executable = writeExecutableShimSync({
          dir, fileName: process.platform === 'win32' ? 'cursor-selected.cmd' : 'cursor-selected',
          contents: process.platform === 'win32'
            ? `@echo off\r\n"${process.execPath}" "${fixture.script}" %*\r\n`
            : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixture.script)} "$@"\n`,
        });
        const contribution = PluginManifestV2Schema.parse(CURSOR_PLUGIN.manifest).contributes.agents[0]!;
        const daemonSettings = { cursorBinaryPath: executable, cursorAgentFallbackEnabled: false, cursorApiEndpoint: 'https://cursor.fixture.invalid' };
        const env = { ...process.env, HAPPIER_HOME_DIR: dir };
        await createPluginStorageOwner({ pluginId: CURSOR_PLUGIN.manifest.id, paths: resolvePluginStorePaths({ happyHomeDir: dir }) }).daemon
          .set(PLUGIN_SETTINGS_STORAGE_KEY, { t: 'happier_plugin_settings_record_v1', revision: 1, values: daemonSettings });
        const projected = projectAgentPreflightSessionControlsCatalogEntry({
          runtimeSpec: projectNativeAgentCliRuntimeDescriptor({ agentId: 'cursor', pluginId: CURSOR_PLUGIN.manifest.id, title: contribution.title, cli: contribution.cli! }),
          agentCliSystemTool: { toolId: 'cursor-agent' },
          agentId: 'cursor', preflightSessionControls: preflight!,
          systemTools: ['cursor-agent', 'cursor-agent-no-fallback'].map((id) => ({ id, title: id, executableNames: ['missing-cursor-fixture'] })),
          resolvePluginSettings: async () => ({ daemon: daemonSettings, account: { cursorBinaryPath: '/wrong-account-path' } }),
          retirementSignal: new AbortController().signal, isCurrent: () => true,
        });
        const adapter = await projected.getPreflightSessionControlsProbeAdapter?.();
        expect(adapter?.probeCatalogsRaw).toBeTypeOf('function');
        await expect(adapter?.probeCatalogsRaw?.({ cwd: dir, env, timeoutMs: 10_000 })).resolves.toEqual({ commands, skills: null });
        expect(readFileSync(fixture.evidencePath, 'utf8')).toContain('"method":"authenticate","params":{"methodId":"cursor_login"}');
        await expect(adapter?.probeModelsRaw?.({ cwd: dir, env, timeoutMs: 10_000, pluginSettings: await projected.resolveProbePluginSettings?.() ?? undefined })).resolves.toContainEqual(
          expect.objectContaining({ id: 'fixture-cursor-model', name: 'Selected Endpoint Model' }),
        );
      });
    } finally { await plugin.dispose(); }
  });
});





async function commitNativePluginFixture(params: Readonly<{ happyHomeDir: string; pluginId: string; pluginRoot: string }>) {
    const distribution = await createLocalPathPluginDistributionIdentity(params.pluginRoot);
    return await writeCommittedLocalPathPluginFixture({
        happyHomeDir: params.happyHomeDir, pluginId: params.pluginId, sourceRootPath: params.pluginRoot,
        plugin: {
            source: { kind: 'path', locator: params.pluginRoot, trustPolicy: 'local_trusted', installPolicy: 'link',
                resolvedPath: params.pluginRoot, manifestPath: join(params.pluginRoot, '.happier-plugin', 'plugin.json') },
            compatibility: { status: 'unknown', diagnostics: [] },
            install: { mode: 'link', manifestVersion: '1.0.0', installedPath: null,
                trust: createPluginTrustRecord({ pluginId: params.pluginId, distribution, approvedAtMs: 1 }) },
            state: { enabled: true },
        },
    });
}

describe('admitted declarative ACP catalog producer', () => {
  it.each([
    { state: 'signed in', message: undefined, expected: { source: 'dynamic', availableModels: expect.arrayContaining([expect.objectContaining({ id: 'selected-model' })]) } },
    { state: 'signed out', message: 'Authentication required', expected: {
      source: 'unavailable', availableModels: [], failureCause: {
        phase: 'authentication', code: 'agent_signed_out', failureReason: 'authentication_required',
      },
    } },
    { state: 'unreadable configuration', message: 'Authentication required: Unable to read Kimi configuration', expected: {
      source: 'unavailable', availableModels: [], failureCause: { phase: 'client_start', failureReason: 'unknown' },
    } },
  ])('lists Kimi models when $state', async ({ state, message, expected }) => {
    await withTempDir('kimi-acp-model-sign-in-', async dir => {
      const fixture = writeFixture(dir, 'kimiWorkflow', '2.9.0', message ? { code: -32000, message } : undefined);
      const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
      const executable = writeExecutableShimSync({
        dir, fileName: process.platform === 'win32' ? 'kimi.cmd' : 'kimi',
        contents: process.platform === 'win32'
          ? '@echo off\r\n"' + process.execPath + '" "' + fixture.script + '" %*\r\n'
          : '#!/bin/sh\nexec ' + quote(process.execPath) + ' ' + quote(fixture.script) + ' "$@"\n',
      });
      const projected = projectAgentPreflightSessionControlsCatalogEntry({
        agentId: 'kimi', preflightSessionControls: KIMI_PREFLIGHT_SESSION_CONTROLS,
        systemTools: [{ id: 'kimi-cli', title: 'Kimi Code CLI', executableNames: [executable] }],
        retirementSignal: new AbortController().signal, isCurrent: () => true,
      });
      const result = await probeAgentModelsBestEffort({ agentId: 'kimi',
        catalogEntry: { id: 'kimi', cliSubcommand: 'kimi', vendorResumeSupport: 'unsupported', ...projected },
        cwd: dir, timeoutMs: 10_000 });
      expect(AgentModelsProbeObservationSchema.parse(result)).toMatchObject(expected);
      if (state === 'unreadable configuration') {
        const adapter = await projected.getPreflightSessionControlsProbeAdapter?.();
        await expect(adapter?.probeModelsRaw?.({ cwd: dir, timeoutMs: 10_000 }))
          .rejects.toMatchObject({ code: -32000, message });
      }
    });
  });

  it.each([
    ['2.9.0', ['default', 'plan']],
    ['2.8.1', ['default']],
    [undefined, ['default']],
  ] as const)('reports only verified Kimi workflow modes in preflight (%s)', async (version, modeIds) => {
    await withTempDir('kimi-acp-workflow-preflight-', async dir => {
      const fixture = writeFixture(dir, 'kimiWorkflow', version);
      const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
      const executable = writeExecutableShimSync({
        dir, fileName: process.platform === 'win32' ? 'kimi.cmd' : 'kimi',
        contents: process.platform === 'win32'
          ? `@echo off\r\n"${process.execPath}" "${fixture.script}" %*\r\n`
          : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixture.script)} "$@"\n`,
      });
      const projected = projectAgentPreflightSessionControlsCatalogEntry({
        agentId: 'kimi', preflightSessionControls: KIMI_PREFLIGHT_SESSION_CONTROLS,
        systemTools: [{ id: 'kimi-cli', title: 'Kimi Code CLI', executableNames: [executable] }],
        retirementSignal: new AbortController().signal, isCurrent: () => true,
      });
      const adapter = await projected.getPreflightSessionControlsProbeAdapter?.();
      const input = { cwd: dir, timeoutMs: 10_000 };
      await expect(adapter?.probeModesRaw?.(input)).resolves.toEqual(modeIds.map(id => expect.objectContaining({ id })));
      await expect(adapter?.probeConfigOptionsRaw?.({ ...input, configOptionOverrides: { approval_mode: 'yolo' } }))
        .resolves.toMatchObject({ configOptions: [expect.objectContaining({ id: 'model' })] });
      expect(readFileSync(fixture.evidencePath, 'utf8')).not.toContain('session/set_config_option');
    });
  });

  it('closes the Copilot preflight Session and attaches effort only to the selected native model', async () => {
    await withTempDir('copilot-acp-model-controls-', async (dir) => {
      const fixture = writeFixture(dir, 'copilotModels');
      const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
      const executable = writeExecutableShimSync({
        dir, fileName: process.platform === 'win32' ? 'copilot.cmd' : 'copilot',
        contents: process.platform === 'win32'
          ? `@echo off\r\n"${process.execPath}" "${fixture.script}" %*\r\n`
          : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixture.script)} "$@"\n`,
      });
      const projected = projectAgentPreflightSessionControlsCatalogEntry({
        agentId: 'copilot', preflightSessionControls: COPILOT_PREFLIGHT_SESSION_CONTROLS,
        agentDefinition: PluginAgentContributionV2Schema.parse(COPILOT_MANIFEST.contributes.agents?.find(agent => agent.id === 'copilot')),
        systemTools: [{ id: 'copilot-cli', title: 'Copilot', executableNames: [executable] }],
        retirementSignal: new AbortController().signal, isCurrent: () => true,
      });
      const adapter = await projected.getPreflightSessionControlsProbeAdapter?.();
      const result = await adapter?.probeModelsRaw?.({ cwd: dir, timeoutMs: 10_000 });
      expect(result).toEqual(expect.arrayContaining([
        expect.objectContaining({ name: 'Selected native model', modelOptions: [
          expect.objectContaining({ id: 'reasoning_effort', currentValue: 'high' }),
        ] }),
        expect.objectContaining({ name: 'Other native model' }),
      ]));
      expect(Array.isArray(result) && result.find((model) => model.name === 'Other native model')).not.toHaveProperty('modelOptions');
      const options = await adapter?.probeConfigOptionsRaw?.({ cwd: dir, timeoutMs: 10_000,
        configOptionOverrides: { allow_all: 'on' } });
      const evidence = readFileSync(fixture.evidencePath, 'utf8');
      expect(evidence).toContain('"method":"session/close"');
      expect(evidence).not.toContain('"method":"session/set_config_option"');
      expect(options).toMatchObject({ configOptions: [expect.objectContaining({ id: 'reasoning_effort' })] });
    });
  });

  it('discovers Antigravity effort levels for every native model in its preflight Session and restores the selection', async () => {
    await withTempDir('antigravity-acp-model-effort-', async (dir) => {
      const fixture = writeFixture(dir, 'antigravityModels');
      const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
      const executable = writeExecutableShimSync({
        dir, fileName: process.platform === 'win32' ? 'agy.cmd' : 'agy',
        contents: process.platform === 'win32'
          ? `@echo off\r\n"${process.execPath}" "${fixture.script}" %*\r\n`
          : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixture.script)} "$@"\n`,
      });
      const projected = projectAgentPreflightSessionControlsCatalogEntry({
        agentId: 'antigravity', preflightSessionControls: ANTIGRAVITY_PREFLIGHT_SESSION_CONTROLS,
        systemTools: [{ id: 'antigravity-cli', title: 'Antigravity CLI', executableNames: [executable] }],
        retirementSignal: new AbortController().signal, isCurrent: () => true,
      });
      const adapter = await projected.getPreflightSessionControlsProbeAdapter?.();
      const result = await adapter?.probeModelsRaw?.({ cwd: dir, timeoutMs: 10_000 });
      const effortOf = (id: string) => (Array.isArray(result) ? result : []).find((model) => model.id === id)?.modelOptions
        ?.find((option: { id: string }) => option.id === 'thought_level')?.options?.map((choice: { value: string }) => choice.value);
      // The declared `model` selector owns membership, as in the opened Session.
      expect((Array.isArray(result) ? result : []).map((model) => model.id)).toEqual(['default', 'gemini-pro', 'gemini-flash', 'claude-sonnet']);
      expect(effortOf('gemini-pro')).toEqual(['low', 'high']);
      expect(effortOf('gemini-flash')).toEqual(['minimal', 'low', 'medium', 'high']);
      expect(effortOf('claude-sonnet')).toBeUndefined();
      const requests = readFileSync(fixture.evidencePath, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { method: string; params?: { value?: unknown } });
      expect(requests.filter((request) => request.method === 'session/set_config_option').map((request) => request.params?.value))
        .toEqual(['gemini-flash', 'claude-sonnet', 'gemini-pro']);
      expect(requests.map((request) => request.method)).toContain('session/close');
      expect(requests.map((request) => request.method)).not.toContain('session/prompt');

      // Only the models read pays for the selection cycle.
      await adapter?.probeModesRaw?.({ cwd: dir, timeoutMs: 10_000 });
      expect(readFileSync(fixture.evidencePath, 'utf8').trim().split('\n')
        .filter((line) => line.includes('session/set_config_option'))).toHaveLength(3);
    });
  });

  it.each(['models', 'config'] as const)('retains the cause when a %s probe cannot open its native session', async (kind) => {
    await withTempDir('draft-acp-config-startup-refusal-', async (dir) => {
      const fixture = kind === 'models'
        ? writeFixture(dir, 'before', undefined, { code: -32603,
          message: 'Cannot verify the computer certificate at /tmp/private-ca.pem. Bearer fixture-private-value' })
        : writeFixture(dir, 'authRequired');
      const managedExecutable = { kind: 'managedDependency', id: 'fixture-acp' } as const;
      const projected = projectAgentPreflightSessionControlsCatalogEntry({ agentId: 'generic',
        preflightSessionControls: {
          catalogs: { kind: 'acp', command: { executable: managedExecutable, args: [] } },
          jsonRpcCommands: [{ executable: managedExecutable, args: [] }],
        },
        systemTools: [], managedExecutableRefs: [managedExecutable],
        resolveReadyManagedExecutable: async () => ({ command: process.execPath, args: [fixture.script], release() {} }),
        retirementSignal: new AbortController().signal, isCurrent: () => true,
      });
      const params = { agentId: 'generic', cwd: dir,
        catalogEntry: { id: 'generic', cliSubcommand: 'generic', vendorResumeSupport: 'unsupported', ...projected },
        timeoutMs: 10_000 } as const;
      const result = kind === 'models' ? await probeAgentModelsBestEffort(params) : await probeAgentConfigOptionsBestEffort(params);
      expect(result).toMatchObject({ source: 'unavailable', failureCause: {
        phase: 'client_start', actionCause: { phase: kind === 'models' ? 'capabilities.preflight.models' : 'capabilities.preflight.config',
          errorClass: 'JsonRpcApplicationError', errorCode: kind === 'models' ? '-32603' : '-32000' },
      } });
      const observation = kind === 'models' ? AgentModelsProbeObservationSchema.parse(result) : AgentConfigOptionsProbeObservationSchema.parse(result);
      expect(observation).toMatchObject({ failureCause: result.failureCause });
      if (kind === 'models') {
        expect(observation).toMatchObject({ refreshError: true, refreshErrorMessage: expect.stringContaining('Cannot verify the computer certificate') });
        expect(JSON.stringify(observation)).not.toMatch(/private-ca\.pem|fixture-private-value/);
      }
    });
  });

  it.each(['generic', 'codex', 'opencode'] as const)('keeps a rejected scope with no observed model catalog unavailable (%s)', async (agentId) => {
    await withTempDir('draft-acp-unknown-error-', async (dir) => {
      const fixture = writeFixture(dir, 'scopeUnobservedError');
      const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
      const executable = writeExecutableShimSync({ dir, fileName: process.platform === 'win32' ? 'scope-acp.cmd' : 'scope-acp',
        contents: process.platform === 'win32' ? `@echo off\r\n"${process.execPath}" "${fixture.script}" %*\r\n`
          : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixture.script)} "$@"\n` });
      const managedExecutable = { kind: 'managedDependency', id: 'codex-acp' } as const;
      const genericPreflight = { catalogs: { kind: 'acp', command: { executable: managedExecutable, args: [] } },
        jsonRpcCommands: [{ executable: managedExecutable, args: [] }] } as const;
      const projected = projectAgentPreflightSessionControlsCatalogEntry({ agentId, modelConfigOptionId: 'model',
        preflightSessionControls: agentId === 'codex' ? CODEX_PREFLIGHT_SESSION_CONTROLS
          : agentId === 'opencode' ? OPENCODE_PREFLIGHT_SESSION_CONTROLS : genericPreflight,
        systemTools: agentId === 'opencode' ? ['opencode-cli', 'opencode-cli-stable', 'opencode-cli-v2']
          .map((id) => ({ id, title: id, executableNames: [executable] })) : [],
        managedExecutableRefs: [managedExecutable],
        resolveReadyManagedExecutable: async () => ({ command: process.execPath, args: [fixture.script], release() {} }),
        retirementSignal: new AbortController().signal, isCurrent: () => true,
      });
      const result = await probeAgentModelsBestEffort({ agentId,
        catalogEntry: { id: agentId, cliSubcommand: agentId, vendorResumeSupport: 'unsupported', ...projected },
        cwd: dir, timeoutMs: 10_000, accountSettings: { codexBackendMode: 'acp', opencodeBackendMode: 'acp' },
        configOptionOverrides: { provider: 'gateway' } });
      expect(result).toMatchObject({ source: 'unavailable', availableModels: [], refreshError: true,
        refreshErrorMessage: 'Native scope selection refused', failureCause: { phase: 'client_start', actionCause: {
          phase: 'capabilities.preflight.config', errorClass: 'JsonRpcApplicationError', errorCode: '-32600',
        } } });
      expect(AgentModelsProbeObservationSchema.parse(result)).toMatchObject({ failureCause: result.failureCause });
    });
  });

  it.each((['raw', 'backend'] as const).flatMap((surface) =>
    (['scopeWithdraw', 'scopeWithdrawThenError', 'scopeLegacy', 'scopeUnobserved'] as const).map((scenario) => ({ surface, scenario })),
  ))('preserves observed model ownership across accepted config snapshots ($surface, $scenario)', async ({ surface, scenario }) => {
      await withTempDir('draft-acp-model-ownership-', async (dir) => {
        const overrides = { provider: 'gateway', region: 'next' };
        const fixture = writeFixture(dir, scenario);
        const backend = surface === 'backend' ? new AcpBackend({ agentName: 'fixture', cwd: dir,
          command: process.execPath, args: [fixture.script], modelConfigOptionId: 'model' }) : null;
        try {
          const controls = backend
            ? await probeAcpSessionControlsFromBackend({ backend, timeoutMs: 10_000, configOptionOverrides: overrides })
            : await runProbe(dir, scenario, overrides);
          if (!('models' in controls)) throw new Error('Expected session controls');
          expect(controls.models, scenario).toEqual(scenario === 'scopeUnobserved' ? null
            : scenario === 'scopeLegacy' ? [{ id: 'legacy-native', name: 'Legacy native model' }] : []);
          if (scenario === 'scopeWithdrawThenError') {
            expect(controls).toMatchObject({ refreshError: true, refreshErrorMessage: 'Native region selection refused',
              configOptions: [{ id: 'region', currentValue: 'initial' }], failureCause: { phase: 'client_start', actionCause: {
                phase: 'capabilities.preflight.config', errorCode: surface === 'raw' ? '-32600' : null,
              } } });
          } else {
            expect(controls.refreshError, scenario).not.toBe(true);
          }
          if (scenario === 'scopeWithdraw' || scenario === 'scopeUnobserved') expect(controls.configOptions).toEqual([]);
        } finally { await backend?.dispose(); }
      });
  });

  it('publishes an authoritative empty catalog after a successful draft scope withdrawal', async () => {
    await withTempDir('draft-acp-withdraw-models-', async (dir) => {
      const fixture = writeFixture(dir, 'scopeWithdraw');
      const projected = projectAgentPreflightSessionControlsCatalogEntry({
        agentId: 'codex', preflightSessionControls: CODEX_PREFLIGHT_SESSION_CONTROLS, modelConfigOptionId: 'model', systemTools: [],
        managedExecutableRefs: [{ kind: 'managedDependency', id: 'codex-acp' }],
        resolveReadyManagedExecutable: async () => ({ command: process.execPath, args: [fixture.script], release() {} }),
        retirementSignal: new AbortController().signal, isCurrent: () => true,
      });
      const result = await probeAgentModelsBestEffort({ agentId: 'codex',
        catalogEntry: { id: 'codex', cliSubcommand: 'codex', vendorResumeSupport: 'unsupported', ...projected },
        cwd: dir, timeoutMs: 10_000, accountSettings: { codexBackendMode: 'acp' }, configOptionOverrides: { provider: 'gateway' } });
      expect(result).toMatchObject({ source: 'dynamic', availableModels: [] });
      expect(result.refreshError).not.toBe(true);
    });
  });

  it('retains a newer accepted withdrawal when a later setter fails during a cached scope refresh', async () => {
    await withTempDir('draft-acp-cached-withdrawal-', async (dir) => {
      const fixture = writeFixture(dir, 'fxScopeSwitch');
      const projected = projectAgentPreflightSessionControlsCatalogEntry({
        agentId: 'codex', preflightSessionControls: CODEX_PREFLIGHT_SESSION_CONTROLS, modelConfigOptionId: 'model', systemTools: [],
        managedExecutableRefs: [{ kind: 'managedDependency', id: 'codex-acp' }],
        resolveReadyManagedExecutable: async () => ({ command: process.execPath, args: [fixture.script], release() {} }),
        retirementSignal: new AbortController().signal, isCurrent: () => true,
      });
      const params = { agentId: 'codex',
        catalogEntry: { id: 'codex', cliSubcommand: 'codex', vendorResumeSupport: 'unsupported' as const, ...projected },
        cwd: dir, timeoutMs: 10_000, accountSettings: { codexBackendMode: 'acp' },
        configOptionOverrides: { provider: 'gateway', region: 'next' }, bypassCache: true };
      const initial = await probeAgentModelsBestEffort(params);
      expect(initial.availableModels.map((model) => model.id)).toEqual(['default', 'gateway/native-model']);
      writeFixture(dir, 'scopeWithdrawThenError');
      const refreshed = await probeAgentModelsBestEffort(params);
      expect(refreshed).toMatchObject({ source: 'dynamic', availableModels: [], refreshError: true,
        refreshErrorMessage: 'Native region selection refused' });
    });
  });

  it('does not send a native setter for an already accepted standalone selection', async () => {
    await withTempDir('draft-acp-unchanged-scope-', async (dir) => {
      const fixture = writeFixture(dir, 'fxControls');
      const projected = projectAgentPreflightSessionControlsCatalogEntry({
        agentId: 'codex', preflightSessionControls: CODEX_PREFLIGHT_SESSION_CONTROLS, systemTools: [],
        managedExecutableRefs: [{ kind: 'managedDependency', id: 'codex-acp' }],
        resolveReadyManagedExecutable: async () => ({ command: process.execPath, args: [fixture.script], release() {} }),
        retirementSignal: new AbortController().signal, isCurrent: () => true,
      });
      const result = await probeAgentConfigOptionsBestEffort({ agentId: 'codex',
        catalogEntry: { id: 'codex', cliSubcommand: 'codex', vendorResumeSupport: 'unsupported', ...projected },
        cwd: dir, timeoutMs: 10_000, accountSettings: { codexBackendMode: 'acp' }, configOptionOverrides: { provider: 'codex' } });
      expect(result).toMatchObject({ source: 'dynamic', configOptions: createFxConfigOptionsFixture() });
      expect(readFileSync(fixture.evidencePath, 'utf8')).not.toContain('session/set_config_option');
    });
  });

  it('uses the configured backend declared selector identity before applying reordered standalone fields', async () => {
    await withTempDir('configured-draft-declared-selector-', async (dir) => {
      const fixture = writeFixture(dir, 'fxCustomScopeSwitch');
      const backend = new AcpBackend({ agentName: 'fixture', cwd: dir, command: process.execPath,
        args: [fixture.script], modelConfigOptionId: 'engine-choice' });
      try {
        const controls = await probeAcpSessionControlsFromBackend({ backend, timeoutMs: 10_000,
          configOptionOverrides: { 'engine-choice': 'gpt-6-astra', effort: 'ultra', provider: 'gateway' } });
        expect(controls).toMatchObject({ modelConfigOptionId: 'engine-choice',
          models: [{ id: 'gateway/native-model', name: 'Gateway model' }] });
        const setters = readFileSync(fixture.evidencePath, 'utf8').trim().split('\n')
          .map((line) => JSON.parse(line) as { method: string; params: unknown })
          .filter((request) => request.method === 'session/set_config_option');
        expect(setters.map((request) => request.params)).toEqual([
          { sessionId: 'native-session', configId: 'provider', value: 'gateway' },
        ]);
      } finally { await backend.dispose(); }
    });
  });

  it('retains the OpenCode native-server static configuration observation', async () => {
    const projected = projectAgentPreflightSessionControlsCatalogEntry({
      agentId: 'opencode', preflightSessionControls: OPENCODE_PREFLIGHT_SESSION_CONTROLS,
      systemTools: ['opencode-cli', 'opencode-cli-stable', 'opencode-cli-v2'].map((id) => ({ id, title: id, executableNames: [process.execPath] })),
      retirementSignal: new AbortController().signal, isCurrent: () => true,
    });
    const result = await probeAgentConfigOptionsBestEffort({ agentId: 'opencode',
      catalogEntry: { id: 'opencode', cliSubcommand: 'opencode', vendorResumeSupport: 'unsupported', ...projected },
      cwd: '/native-server-config-observation', accountSettings: { opencodeBackendMode: 'server' } });
    expect(result).toEqual({ agentId: 'opencode', source: 'static', configOptions: [] });
  });

  it('refreshes a configured ACP backend probe through its existing native setter', async () => {
    await withTempDir('configured-draft-acp-scope-', async (dir) => {
      const fixture = writeFixture(dir, 'fxScopeSwitch');
      const backend = new AcpBackend({ agentName: 'fixture', cwd: dir, command: process.execPath, args: [fixture.script] });
      try {
        const models = await probeModelsFromAcpBackend({ backend, timeoutMs: 10_000,
          configOptionOverrides: { provider: 'gateway', effort: 'ultra' } });
        expect(models?.map((model) => model.id)).toEqual(['default', 'gateway/native-model']);
      } finally { await backend.dispose(); }
    });
  });

  it.each(['fxScopeSwitch', 'fxScopeAuthError'] as const)('refreshes the draft dependent catalog and preserves accepted state on failure (%s)', async (scenario) => {
    await withTempDir('draft-acp-scope-', async (dir) => {
      const fixture = writeFixture(dir, scenario);
      const projected = projectAgentPreflightSessionControlsCatalogEntry({
        agentId: 'codex', preflightSessionControls: CODEX_PREFLIGHT_SESSION_CONTROLS, systemTools: [],
        managedExecutableRefs: [{ kind: 'managedDependency', id: 'codex-acp' }],
        resolveReadyManagedExecutable: async () => ({ command: process.execPath, args: [fixture.script], release() {} }),
        retirementSignal: new AbortController().signal, isCurrent: () => true,
      });
      const params = {
        agentId: 'codex', catalogEntry: { id: 'codex', cliSubcommand: 'codex', vendorResumeSupport: 'unsupported' as const, ...projected },
        cwd: dir, timeoutMs: 10_000, accountSettings: { codexBackendMode: 'acp' },
        // Stale model-scoped input must never precede or follow the standalone scope swap.
        configOptionOverrides: { effort: 'ultra', model: 'gpt-6.1-sol', provider: 'gateway' },
      };
      const config = await probeAgentConfigOptionsBestEffort(params);
      const models = await probeAgentModelsBestEffort({ ...params, bypassCache: true });
      if (scenario === 'fxScopeAuthError') {
        const refreshErrorMessage = 'fx needs access to Vercel AI Gateway. Run fx login to sign in, fx setup to use an API key, or set AI_GATEWAY_API_KEY.';
        expect(config).toMatchObject({ source: 'dynamic', refreshError: true, refreshErrorMessage, configOptions: createFxConfigOptionsFixture(),
          failureCause: { phase: 'client_start', actionCause: { phase: 'capabilities.preflight.config', errorCode: '-32600' } } });
        expect(models).toMatchObject({ source: 'dynamic', refreshError: true, refreshErrorMessage,
          failureCause: { phase: 'client_start', actionCause: { phase: 'capabilities.preflight.config', errorCode: '-32600' } } });
        expect(AgentConfigOptionsProbeObservationSchema.parse(config)).toMatchObject({ failureCause: config.failureCause });
        expect(models.availableModels.some((model) => model.id === 'gpt-6.1-sol')).toBe(true);
      } else {
        expect(config).toMatchObject({ source: 'dynamic', configOptions: [
          { id: 'provider', currentValue: 'gateway' }, { id: 'model', currentValue: 'gateway/native-model' },
          { id: 'effort', options: [{ value: 'auto', name: 'default' }] },
        ] });
        expect(models.availableModels.map((model) => model.id)).toEqual(['default', 'gateway/native-model']);
        expect(config.configOptions.some((option) => option.id === 'fast')).toBe(false);
      }
      const requests = readFileSync(fixture.evidencePath, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as { method: string; params: unknown });
      expect(requests.filter((request) => request.method === 'session/set_config_option').map((request) => request.params)).toEqual([
        { sessionId: 'native-session', configId: 'provider', value: 'gateway' },
        { sessionId: 'native-session', configId: 'provider', value: 'gateway' },
      ]);
      expect(requests.filter((request) => request.method === 'session/close')).toHaveLength(2);
      expect(requests.some((request) => request.method === 'session/prompt')).toBe(false);
    });
  });

  it.each(['codex', 'opencode'] as const)('carries the full %s ACP catalog and canonical selector through its plugin preflight', async (agentId) => {
    await withTempDir('switchable-acp-config-catalog-', async (dir) => {
      const fixture = writeFixture(dir, 'fxControls');
      const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
      const executable = writeExecutableShimSync({
        dir, fileName: process.platform === 'win32' ? 'selected-acp.cmd' : 'selected-acp',
        contents: process.platform === 'win32'
          ? `@echo off\r\n"${process.execPath}" "${fixture.script}" %*\r\n`
          : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixture.script)} "$@"\n`,
      });
      const tools = ['opencode-cli', 'opencode-cli-stable', 'opencode-cli-v2'].map((id) => ({
        id, title: id, executableNames: [executable],
      }));
      const projected = projectAgentPreflightSessionControlsCatalogEntry({
        agentId, preflightSessionControls: agentId === 'codex' ? CODEX_PREFLIGHT_SESSION_CONTROLS : OPENCODE_PREFLIGHT_SESSION_CONTROLS,
        systemTools: agentId === 'codex' ? [] : tools,
        managedExecutableRefs: [{ kind: 'managedDependency', id: 'codex-acp' }],
        resolveReadyManagedExecutable: async () => ({ command: process.execPath, args: [fixture.script], release() {} }),
        retirementSignal: new AbortController().signal, isCurrent: () => true,
      });
      const result = await probeAgentConfigOptionsBestEffort({
        agentId, catalogEntry: { id: agentId, cliSubcommand: agentId, vendorResumeSupport: 'unsupported', ...projected },
        cwd: dir, timeoutMs: 10_000, accountSettings: { codexBackendMode: 'acp', opencodeBackendMode: 'acp' },
      });
      expect(result).toMatchObject({ source: 'dynamic', modelConfigOptionId: 'model', configOptions: createFxConfigOptionsFixture() });
    });
  });

  it('projects the native manifest into an invoked OS ACP probe without plugin runtime registration', async () => {
    await withTempDir('declarative-native-catalog-', async (dir) => {
      const pluginId = 'acme.declarative-catalog';
      const fixture = writeFixture(dir, 'before');
      const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
      const executable = writeExecutableShimSync({
        dir, fileName: process.platform === 'win32' ? 'native-acp.cmd' : 'native-acp',
        contents: process.platform === 'win32'
          ? `@echo off\r\n"${process.execPath}" "${fixture.script}" %*\r\n`
          : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(fixture.script)} "$@"\n`,
      });
      const pluginRoot = join(dir, 'plugin');
      const happyHomeDir = join(dir, 'home');
      const manifest = PluginManifestV2Schema.parse(createPluginManifestV2Fixture({
        id: pluginId, entrypoints: undefined,
        hostAccess: { required: [{ id: 'process', capability: 'process', reason: 'Run native ACP fixture', scope: { executables: [{ kind: 'systemTool', id: 'native-acp' }] } }], optional: [] },
        contributes: {
          agents: [{ id: 'native', title: 'Native fixture', primary: 'sessions',
            runtime: { kind: 'acp', transport: { kind: 'stdio', executable: { kind: 'systemTool', id: 'native-acp' }, preferredPath: executable, args: [] }, definition: { modelConfigOptionId: 'engine-choice' } },
            capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
          }],
          systemTools: [{ id: 'native-acp', title: 'Native ACP fixture', executableNames: ['missing-native-acp'] }],
        },
      }));
      await mkdir(join(pluginRoot, '.happier-plugin'), { recursive: true });
      await writeFile(join(pluginRoot, '.happier-plugin', 'plugin.json'), JSON.stringify(manifest));
      await commitNativePluginFixture({ happyHomeDir, pluginId, pluginRoot });
      const sourceSpec = { kind: 'path' as const, locator: pluginRoot, trustPolicy: 'local_trusted' as const, installPolicy: 'link' as const };
      const systemTools = manifest.contributes!.systemTools!;
      const agent = projectManifestAgentContribution({
        definition: manifest.contributes!.agents![0]!, pluginId, provenance: 'external', source: { kind: 'path' },
        systemTools, hostAccess: manifest.hostAccess, sourceSpec,
      });
      const contributes = createResolvedContributionRegistry({
        agents: [agent], activationTargets: [], systemTools: systemTools.map((definition) => ({ provenance: 'external' as const, source: { kind: 'path' as const }, pluginId, sourceSpec, definition })),
      });
      const registry = await resolveExecutablePluginRuntimeRegistry({
        happyHomeDir, contributes, generation: 1,
        generationAuthority: await readCurrentCommittedPluginGenerations(resolvePluginStorePaths({ happyHomeDir })) ?? undefined,
      });
      try {
        const catalog = registry.contributes.agents.find((entry) => entry.id === agent.id)?.catalogEntry;
        const adapter = await catalog?.getPreflightSessionControlsProbeAdapter?.();
        expect(adapter?.probeCatalogsRaw).toBeTypeOf('function');
        await expect(adapter?.probeCatalogsRaw?.({ cwd: dir, timeoutMs: 10_000 })).resolves.toEqual({ commands, skills: null });
        expect(readFileSync(fixture.evidencePath, 'utf8')).toContain('"method":"session/new"');
        expect(readFileSync(fixture.evidencePath, 'utf8')).not.toContain('"method":"session/prompt"');
        writeFixture(dir, 'declaredConfigControls');
        const models = await adapter?.probeModelsRaw?.({ cwd: dir, timeoutMs: 10_000 });
        expect(models).toMatchObject([
          { id: 'default' },
          { id: ' gpt-6.1-sol ', name: ' gpt-6.1-sol ', modelOptions: [{ id: 'effort', category: 'thought_level' }, { id: 'fast', category: 'model' }] },
          { id: ' gpt-6-astra ' }, { id: ' gpt-6.1-terra ' }, { id: ' gpt-6-sol ' },
          { id: ' gpt-6-luna ' }, { id: ' gpt-5.6-sol ' }, { id: ' gpt-5.6-terra ' }, { id: ' gpt-5.6-luna ' },
        ]);
        const configOptions = await adapter?.probeConfigOptionsRaw?.({ cwd: dir, timeoutMs: 10_000 });
        const observedModels = await probeAgentModelsBestEffort({
          agentId: agent.id, catalogEntry: catalog, cwd: dir, timeoutMs: 10_000,
        });
        expect(observedModels.availableModels[1]).toMatchObject({ id: ' gpt-6.1-sol ', name: ' gpt-6.1-sol ' });
        expect(configOptions).toMatchObject({ modelConfigOptionId: 'engine-choice', configOptions: [
          { id: 'provider', category: 'model', currentValue: 'codex' },
          { id: 'engine-choice', groups: [{ id: 'native', name: 'Native' }], currentValue: ' gpt-6.1-sol ' },
          { id: 'mode' }, { id: 'effort' }, { id: 'fast' },
        ] });
      } finally { await registry.dispose(); }
    });
  });
});


describe('Gemini preflight authentication through native execution', () => {
  function fixture(dir: string, authentication: 'cached' | 'missing') {
    const browserPath = join(dir, 'browser-opened');
    const pidPath = join(dir, 'native-pid');
    const script = writeAcpTestAgentScript({ dir, fileName: 'gemini-catalog.mjs', source: `
      import { writeFileSync } from 'node:fs';
      if (process.argv.includes('--help')) { process.stdout.write('Usage: gemini --acp'); process.exit(0); }
      writeFileSync(${JSON.stringify(pidPath)}, String(process.pid));
      const send = (message) => process.stdout.write(JSON.stringify({jsonrpc:'2.0',...message})+'\\n');
      const refuseAuthentication = (id) => {
        // Gemini v0.38.2 and v0.63.0 suppress browser authentication when CI is nonempty.
        if (!process.env.CI) writeFileSync(${JSON.stringify(browserPath)}, 'opened');
        send({id,error:{code:-32000,message:'Authentication required'}});
      };
      let buffer='';
      process.stdin.on('data',chunk=>{
        buffer+=chunk;const lines=buffer.split('\\n');buffer=lines.pop()||'';
        for(const line of lines){
          if(!line.trim())continue;const request=JSON.parse(line);
          if(request.method==='initialize')send({id:request.id,result:{protocolVersion:1,
            agentCapabilities:{sessionCapabilities:{close:{}}},authMethods:[{id:'oauth-personal',name:'Native login'}]}});
          else if(request.method==='authenticate')refuseAuthentication(request.id);
          else if(request.method==='session/new'){
            if(${JSON.stringify(authentication)}==='missing'){refuseAuthentication(request.id);continue;}
            send({method:'session/update',params:{sessionId:'native-session',update:{
              sessionUpdate:'available_commands_update',availableCommands:${JSON.stringify(commands)}}}});
            send({id:request.id,result:{sessionId:'native-session'}});
          }else if(request.id!==undefined)send({id:request.id,result:{}});
        }
      });
    ` });
    const quote = (value: string) => `'${value.replace(/'/g, `'\\''`)}'`;
    const executable = writeExecutableShimSync({
      dir, fileName: process.platform === 'win32' ? 'gemini.cmd' : 'gemini',
      contents: process.platform === 'win32'
        ? `@echo off\r\n"${process.execPath}" "${script}" %*\r\n`
        : `#!/bin/sh\nexec ${quote(process.execPath)} ${quote(script)} "$@"\n`,
    });
    return { browserPath, pidPath, script, executable };
  }

  it.each(['cached', 'missing'] as const)('does not open a browser during catalog discovery with %s authentication', async (authentication) => {
    const plugin = await createPluginTestkit({ manifest: GEMINI_PLUGIN.manifest, module: { activate: GEMINI_PLUGIN.activate } });
    try {
      const preflight = plugin.registration('agents', 'gemini')?.preflightSessionControls;
      expect(preflight).toBeDefined();
      await withTempDir('gemini-catalog-auth-', async (dir) => {
        const f = fixture(dir, authentication);
        const projected = projectAgentPreflightSessionControlsCatalogEntry({
          agentId: 'gemini', preflightSessionControls: preflight!,
          systemTools: [{ id: 'gemini-cli', title: 'Gemini', executableNames: [f.executable] }],
          retirementSignal: new AbortController().signal, isCurrent: () => true,
        });
        const adapter = (await projected.getPreflightSessionControlsProbeAdapter!())!;
        const discovery = adapter.probeCatalogsRaw!({ cwd: dir, timeoutMs: 10_000, env: { ...process.env, CI: '' } });
        if (authentication === 'cached') await expect(discovery).resolves.toEqual({ commands, skills: null });
        else await expect(discovery).rejects.toThrow();
        expect(existsSync(f.browserPath)).toBe(false);
        expect(() => process.kill(Number(readFileSync(f.pidPath, 'utf8')), 0)).toThrow();
      });
    } finally { await plugin.dispose(); }
  });

  it('keeps browser authentication available for an ordinary native ACP launch', async () => {
    await withTempDir('gemini-ordinary-auth-', async (dir) => {
      const f = fixture(dir, 'missing');
      const executable = { kind: 'systemTool' as const, id: 'gemini-cli' };
      const service = createStablePluginExecService({ environment: { CI: '' },
        signal: new AbortController().signal, isOccurrenceCurrent: () => true,
        resolveExecutable: async () => ({ command: process.execPath, args: [f.script, '--acp'] }),
        resolvePath: async () => dir,
      });
      const handle = await service.clients.spawn({ kind: 'jsonRpc', launch: { executable },
        framing: 'jsonLines', maxFrameBytes: 65_536, requestTimeoutMs: 10_000 });
      try {
        await handle.client.request('initialize', { protocolVersion: 1 });
        await expect(handle.client.request('authenticate', { methodId: 'oauth-personal' })).rejects.toThrow();
        expect(existsSync(f.browserPath)).toBe(true);
      } finally { await handle.dispose(); }
      expect(() => process.kill(Number(readFileSync(f.pidPath, 'utf8')), 0)).toThrow();
    });
  });
});
