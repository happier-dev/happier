import { describe, expect, it } from 'vitest';

import { PluginAgentContributionV2Schema, PluginAgentRuntimeAcpV2Schema } from './agentContributionV2.js';

const engine = {
  id: 'review', title: 'Review', primary: 'executionRuns', runtime: { kind: 'custom' },
  capabilities: { executionRuns: { open: ['create'], checkpoint: false, stop: true } },
};

describe('Agent runner declarations', () => {
  it('retains executable runner identities and contributed Provider protocols', () => {
    const declaration = { ...engine, runnerSelection: 'perMember', runnerAgents: [{
      agentTarget: { kind: 'agent', identity: { pluginId: 'acme.runner', localId: 'reviewer' } },
      providerProtocols: ['acme-protocol'],
      connectedAccountPurposes: ['model_upstream'],
    }] };
    expect(PluginAgentContributionV2Schema.parse(declaration)).toEqual(declaration);
  });

  it('rejects unresolved runner ids and malformed configured targets at manifest admission', () => {
    for (const agentTarget of ['codex', { kind: 'agent', identity: { pluginId: 'acme.runner', localId: 'reviewer' }, definitionId: 'unexpected' }]) {
      expect(PluginAgentContributionV2Schema.safeParse({ ...engine,
        runnerAgents: [{ agentTarget, providerProtocols: [] }],
      }).success).toBe(false);
    }
  });
});

describe('ACP Agent delivery declarations', () => {
  const localTransport = { kind: 'stdio', executable: { kind: 'systemTool', id: 'runner' } };
  const inBand = { permissionModeMapping: { default: 'normal' }, mcp: { policy: 'pass_through' } };
  const nativeMcp = { policy: 'drop', nativeSessionConfig: {
    configRootEnvKey: { posix: 'CONFIG_ROOT', win32: 'CONFIG_ROOT' },
    homeRelativeConfigRoot: { posix: ['.config'], win32: ['AppData'] },
    directory: 'runner', fileName: 'mcp.json', serversKey: 'servers',
  } };

  it.each([
    { kind: 'tcp', host: 'localhost', port: 8100 },
    { kind: 'webSocket', url: 'wss://runner.example' },
  ])('admits only applicable declarations for $kind', transport => {
    const runtime = { kind: 'acp', transport };
    expect(PluginAgentRuntimeAcpV2Schema.parse({ ...runtime, definition: inBand }).definition).toEqual(inBand);
    const processOnly = [
      { definition: { permissionModeArgv: { flag: '--permission-mode', map: { default: 'normal' } } },
        issuePath: ['definition', 'permissionModeArgv'] },
      { definition: { mcp: nativeMcp }, issuePath: ['definition', 'mcp', 'nativeSessionConfig'] },
      { definition: { mcp: nativeMcp, skills: { sessionDelivery: { kind: 'native_config_skills_dir', subdirectory: 'skills' } } },
        issuePath: ['definition', 'skills', 'sessionDelivery'] },
    ];
    for (const { definition, issuePath } of processOnly) {
      expect(PluginAgentRuntimeAcpV2Schema.parse({ ...runtime, transport: localTransport, definition }).definition)
        .toEqual(definition);
      const rejected = PluginAgentRuntimeAcpV2Schema.safeParse({ ...runtime, definition });
      expect(rejected.success).toBe(false);
      if (!rejected.success) expect(rejected.error.issues.map(issue => issue.path)).toContainEqual(issuePath);
    }
  });
});
