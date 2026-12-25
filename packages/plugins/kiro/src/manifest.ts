import { projectAgentCapabilitiesV2FromDefinition } from '@happier-dev/plugin-sdk/agents';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { createAcpSessionLoadResumeReachabilityProbe } from '@happier-dev/plugin-sdk/agents/runtime';
import { CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';

import { detectKiroCliAuthStatus } from './agent/auth/status.js';
import { AGENT_DEFINITION, AGENT_STATE_SHARING_DESCRIPTOR, KIRO_API_KEY_ENV } from './agent/definition.js';
import { KIRO_ACP_COMMAND } from './agent/acp/preflight.js';
import { KIRO_AGENT_SETTINGS_CONTRIBUTION } from './agentSettings/definition.js';
import { KIRO_LOCAL_ACP_HISTORY } from './agent/externalSessions/acpHistory.js';
import { kiroExternalSessionObservation, kiroExternalSessionsContribution } from './agent/externalSessions/contribution.js';
import { KIRO_LEGACY_CHAT_SOURCE_KIND } from './agent/externalSessions/sourceKinds.js';
import { createKiroAgentRuntime } from './agent/runtime/factory.js';
import { KIRO_ACCOUNT_PURPOSE, KIRO_EXPIRES_AT_MS_KEY, KIRO_NATIVE_IMPORT_MODE, kiroConnectedAccountRuntime } from './connectedAccounts/runtime.js';

const {
  id: KIRO_AGENT_SETTINGS_CONTRIBUTION_ID,
  ...KIRO_AGENT_SETTINGS_DECLARATION
} = KIRO_AGENT_SETTINGS_CONTRIBUTION;

export const KIRO_PLUGIN = definePlugin({
  id: 'happier.agent.kiro',
  version: '0.0.0',
  displayName: 'Kiro',
  description: { key: 'bundledPlugins.kiro.description', fallback: 'Kiro coding agent.' },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: {
    required: [{
      id: 'kiro-process',
      capability: 'process',
      reason: 'Run the declared Kiro CLI executable.',
      scope: { executables: [{ kind: 'systemTool', id: KIRO_ACP_COMMAND.toolId }], envKeys: [KIRO_API_KEY_ENV, 'XDG_DATA_HOME', 'HOME', 'USERPROFILE'] },
    }, {
      id: 'kiro-native-history',
      capability: 'filesystem',
      reason: 'Read the admitted Kiro native v1 chat history.',
      scope: { locations: [{ root: 'workspace' }], access: ['read'] },
    }],
    optional: [],
  },
  connectedAccountDescriptors: {
    'kiro-account': {
      declaration: {
        title: 'Kiro',
        authentication: {
          native: { systemTool: KIRO_ACP_COMMAND.toolId },
          defaultModeId: KIRO_NATIVE_IMPORT_MODE,
          modes: [{
            id: KIRO_NATIVE_IMPORT_MODE, kind: 'manual', title: { key: 'bundledPlugins.kiro.text.importKiroCliSignIn', fallback: 'Import Kiro CLI sign-in' },
            // The CLI keeps the only refresh grant; a lent copy is the access token, its end and the profile it targets.
            accessOnlyExport: { contractVersion: CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1, accessTokenKey: 'accessToken',
              expiresAtMsKey: KIRO_EXPIRES_AT_MS_KEY, metadataKeys: ['expiresAt', 'profileArn', 'provider'] },
            credentialKind: 'oauth', credentialOrigin: 'native_import', outcomeReconciliation: 'none',
            fields: [{ id: 'source', title: { key: 'bundledPlugins.shared.source', fallback: 'Source' }, secret: false, default: 'native', schema: { type: 'string', enum: ['native'] } }],
          }],
        },
      },
      runtime: kiroConnectedAccountRuntime,
    },
  },
  agents: {
    kiro: {
      declaration: {
        title: 'Kiro',
        connectedAccounts: [{ purpose: KIRO_ACCOUNT_PURPOSE, service: 'kiro-account', required: false,
          materializationKinds: ['environment'], credentialKinds: ['oauth'] }],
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
            environmentVariables: [KIRO_API_KEY_ENV],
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
            configuration: true,
            executionRunContext: { versions: [1] },
          },
        }),
        surfaces: {
          externalSession: {
            sources: [{
              sourceKind: KIRO_LOCAL_ACP_HISTORY.sourceKind,
              schema: { fields: [
                { kind: 'literal', name: 'kind', value: KIRO_LOCAL_ACP_HISTORY.sourceKind },
              ] },
              key: { segments: [{ kind: 'literal', value: KIRO_LOCAL_ACP_HISTORY.sourceKind }] },
              instances: [{ kind: 'default', constants: {} }],
            }, {
              sourceKind: KIRO_LEGACY_CHAT_SOURCE_KIND,
              contentSearch: true,
              schema: { fields: [
                { kind: 'literal', name: 'kind', value: KIRO_LEGACY_CHAT_SOURCE_KIND },
                { kind: 'string', name: 'kiroHome', min: 1, max: 10_000, nullish: true },
              ] },
              key: { segments: [{ kind: 'literal', value: KIRO_LEGACY_CHAT_SOURCE_KIND }, { kind: 'field', field: 'kiroHome' }] },
              instances: [{ kind: 'default', constants: {} }],
            }],
          },
        },
      },
      factory: createKiroAgentRuntime,
      connectedAccountLaunch: {
        stateSharingDescriptor: AGENT_STATE_SHARING_DESCRIPTOR,
        switchContinuity: { continuityMode: 'restart_same_home', supportedTransitions: ['connected_to_connected'] },
        continuity: {
          verifyResumeReachable: createAcpSessionLoadResumeReachabilityProbe(KIRO_ACP_COMMAND, {
            inspectionUnavailable: 'kiro_resume_inspection_unavailable',
            unreachable: 'kiro_resume_unreachable',
          }),
        },
      },
      sessionRunnerFactory: { module: './agent/runtime/factory', export: 'createKiroAgentRuntime', runtimeApiVersion: 1,
        externalSessionsExport: 'kiroExternalSessionsContribution' },
      preflightSessionControls: { catalogs: { kind: 'acp', command: KIRO_ACP_COMMAND, modelConfigOptionId: 'model' } },
      externalSessions: kiroExternalSessionsContribution,
      externalSessionObservation: kiroExternalSessionObservation,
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
