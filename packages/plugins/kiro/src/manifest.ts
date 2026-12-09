import { projectAgentCapabilitiesV2FromDefinition } from '@happier-dev/plugin-sdk/agents';
import { definePlugin } from '@happier-dev/plugin-sdk';

import { detectKiroCliAuthStatus } from './agent/auth/status.js';
import { AGENT_DEFINITION } from './agent/definition.js';
import { KIRO_ACP_COMMAND } from './agent/acp/preflight.js';
import { KIRO_AGENT_SETTINGS_CONTRIBUTION } from './agentSettings/definition.js';
import { kiroExternalSessionsContribution } from './agent/externalSessions/contribution.js';
import { createKiroAgentRuntime } from './agent/runtime/factory.js';

const {
  id: KIRO_AGENT_SETTINGS_CONTRIBUTION_ID,
  ...KIRO_AGENT_SETTINGS_DECLARATION
} = KIRO_AGENT_SETTINGS_CONTRIBUTION;

export const KIRO_PLUGIN = definePlugin({
  id: 'happier.agent.kiro',
  version: '0.0.0',
  displayName: 'Kiro',
  description: 'Kiro coding agent.',
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: {
    required: [{
      id: 'kiro-process',
      capability: 'process',
      reason: 'Run the declared Kiro CLI executable.',
      scope: { executables: [{ kind: 'systemTool', id: KIRO_ACP_COMMAND.toolId }] },
    }, {
      id: 'kiro-native-history',
      capability: 'filesystem',
      reason: 'Read the admitted Kiro native v1 chat history.',
      scope: { locations: [{ root: 'workspace' }], access: ['read'] },
    }],
    optional: [],
  },
  agents: {
    kiro: {
      declaration: {
        title: 'Kiro',
        connectedAccounts: [],
        runtime: { kind: 'custom' },
        cli: {
          displayName: 'Kiro CLI',
          executable: {
            binaryName: 'kiro-cli',
            knownUserBinDirSuffixes: null,
            sourcePreference: 'system-first',
          },
          install: {
            managed: null,
            manual: { kind: 'command' },
            docsUrl: 'https://kiro.dev/docs/cli/acp/',
          },
          auth: {
            support: 'login_terminal',
            nonInteractiveStatusProbe: true,
            loginLaunches: [
              { kind: 'primary', args: ['login'] },
              { kind: 'device_code', args: ['login', '--use-device-flow'] },
            ],
          },
        },
        sessionModeDescriptor: AGENT_DEFINITION.sessionModeDescriptor,
        primary: 'sessions',
        catalog: {
          agentCliSystemTool: { toolId: KIRO_ACP_COMMAND.toolId },
          vendorResume: { support: AGENT_DEFINITION.core.resume.vendorResume },
        },
        capabilities: projectAgentCapabilitiesV2FromDefinition(AGENT_DEFINITION.core, {
          surfaces: ['externalSessions'],
          skills: { delivery: 'none', nativeDisable: 'unsupported', liveReload: 'unsupported',
            nativeRoots: { user: [['.kiro', 'skills']], project: [['.kiro', 'skills']] } },
          sessions: {
            open: ['create', 'resume'],
            delivery: ['newTurn', 'steer', 'followUp'],
            cancel: true,
            executionRunContext: { versions: [1] },
          },
        }),
        surfaces: {
          externalSession: {
            externalLinkedTakeover: { writerSafety: 'unsupported' },
            sources: [{
              sourceKind: 'kiroChatStore',
              contentSearch: true,
              schema: { fields: [
                { kind: 'literal', name: 'kind', value: 'kiroChatStore' },
                { kind: 'string', name: 'kiroHome', min: 1, max: 10_000, nullish: true },
              ] },
              key: { segments: [{ kind: 'literal', value: 'kiroChatStore' }, { kind: 'field', field: 'kiroHome' }] },
              instances: [{ kind: 'default', constants: {} }],
            }],
          },
        },
      },
      factory: createKiroAgentRuntime,
      sessionRunnerFactory: { module: './agent/runtime/factory', export: 'createKiroAgentRuntime', runtimeApiVersion: 1,
        externalSessionsExport: 'kiroExternalSessionsContribution' },
      preflightSessionControls: { catalogs: { kind: 'acp', command: KIRO_ACP_COMMAND, modelConfigOptionId: 'model' } },
      externalSessions: kiroExternalSessionsContribution,
      cliAuth: {
        detectAuthStatus: async ({ runDeclaredSystemToolCommand }) =>
          await detectKiroCliAuthStatus({
            runCommand: async (args, options) => await runDeclaredSystemToolCommand({
              toolId: 'kiro-cli',
              args,
              ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
            }),
          }),
      },
    },
  },
  systemTools: {
    'kiro-cli': { title: 'Kiro CLI', executableNames: ['kiro-cli'] },
  },
  settings: {
    [KIRO_AGENT_SETTINGS_CONTRIBUTION_ID]: KIRO_AGENT_SETTINGS_DECLARATION,
  },
});

export const PLUGIN_MANIFEST = KIRO_PLUGIN.manifest;
