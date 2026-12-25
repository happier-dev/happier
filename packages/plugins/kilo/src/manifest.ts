import { createAcpSessionLoadResumeReachabilityProbe } from '@happier-dev/plugin-sdk/agents/runtime';
import { projectAgentCapabilitiesV2FromDefinition } from '@happier-dev/plugin-sdk/agents';
import { buildQualifiedPluginContributionKey, definePlugin } from '@happier-dev/plugin-sdk';
import { OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE } from '@happier-dev/plugin-sdk/connected-accounts';
import { ANTHROPIC_NATIVE_CREDENTIAL_TRANSPORTS_V1, OPENAI_RESPONSES_BEARER_TRANSPORT_V1 } from '@happier-dev/plugin-sdk/providers';

import { AGENT_DEFINITION, AGENT_STATE_SHARING_DESCRIPTOR } from './agent/definition.js';
import { KILO_ACP_COMMAND, KILO_NATIVE_STORE_ENV_KEYS, KILO_SERVER_PASSWORD_ENV, KILO_SERVER_USERNAME_ENV } from './agent/acp/command.js';
import { KILO_PERMISSION_ENV } from './agent/permissions/kiloPermissionPolicy.js';
import { KILO_CLOUD_ORGANIZATION_ENV } from './agent/runtime/cloud.js';
import { KILO_CLOUD_MODELS } from './agent/runtime/cloudModels.js';
import { detectKiloCloudReadiness } from './agent/runtime/cloudReadiness.js';
import { createKiloAgentRuntime } from './agent/runtime/factory.js';
import { KILO_AGENT_SETTINGS_CONTRIBUTION } from './agentSettings/definition.js';
import { kiloExternalSessionObservation, kiloExternalSessionsContribution } from './agent/externalSessions/contribution.js';
import { kiloNativeImportFormats } from './agent/externalSessions/importNativeSession.js';
import {
  KILO_PROVIDER_BINDING_ADAPTER_V1,
  KILO_PROVIDER_COMPANION_CAPACITY,
  KILO_PROVIDER_OWNED_ENV_KEYS,
} from './agent/providerBinding/adapter.js';
import { KILO_CODEX_PURPOSE, prepareKiloConnectedAccount } from './agent/runtime/connectedAccounts.js';
import { KILO_KEY_ACCOUNTS, KILO_KEY_DECLARATIONS, KILO_KEY_ENVIRONMENT_USES } from './agent/runtime/connectedAccountKeys.js';
import { CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV } from '@happier-dev/plugin-sdk/connected-accounts';
import { kiloCloudAccountDescriptor } from './connectedAccounts/cloudAccount.js';
import {
  KILO_CLOUD_ACCOUNT, KILO_CLOUD_GATEWAY_ORIGIN, KILO_CLOUD_KEY_ENV, KILO_CLOUD_ORIGIN,
  KILO_CLOUD_PURPOSE, KILO_CLOUD_SELECTED_KEY_ENV,
} from './connectedAccounts/cloudIdentity.js';
import { KILO_GATEWAY_PROVIDER_CONTRIBUTION } from './provider/contribution.js';
import { accountParsers, usageParsers } from './accountProviderParsers.js';

const {
  id: KILO_AGENT_SETTINGS_CONTRIBUTION_ID,
  ...KILO_AGENT_SETTINGS_DECLARATION
} = KILO_AGENT_SETTINGS_CONTRIBUTION;

const MODEL_SOURCE_ACCOUNTS = [{
  purpose: KILO_CODEX_PURPOSE,
  exclusiveGroup: 'model',
  service: OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE,
  nativeModelIdPrefix: 'openai/',
  materializationKinds: ['httpHeaders' as const], credentialKinds: ['oauth' as const],
}, ...KILO_KEY_DECLARATIONS];

export const KILO_PLUGIN = definePlugin({
  id: 'happier.agent.kilo',
  version: '0.0.0',
  displayName: 'Kilo',
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  providers: { 'kilo-gateway': { declaration: { ...KILO_GATEWAY_PROVIDER_CONTRIBUTION, accountParsers }, usageParsers } },
  connectedAccountDescriptors: { [KILO_CLOUD_ACCOUNT.localId]: kiloCloudAccountDescriptor },
  hostAccess: {
    required: [{
      id: 'kilo-workspace',
      capability: 'filesystem',
      reason: 'Use the admitted Agent workspace as the Kilo process working directory.',
      scope: { locations: [{ root: 'workspace' }], access: ['read'] },
    }, {
      id: 'kilo-process',
      capability: 'process',
      reason: 'Run the declared Kilo CLI executable.',
      scope: {
        executables: [{ kind: 'systemTool', id: 'kilo-cli' }],
        envKeys: [...new Set([
          ...KILO_NATIVE_STORE_ENV_KEYS, KILO_SERVER_USERNAME_ENV, KILO_SERVER_PASSWORD_ENV,
          KILO_PERMISSION_ENV, KILO_CLOUD_ORGANIZATION_ENV,
          KILO_CLOUD_KEY_ENV, ...Object.keys(KILO_CLOUD_SELECTED_KEY_ENV),
          ...KILO_PROVIDER_OWNED_ENV_KEYS,
          ...KILO_KEY_ENVIRONMENT_USES.map(use => use.environmentKey), CONNECTED_ACCOUNT_REQUEST_AUTH_CAPABILITY_PATH_ENV,
        ])],
      },
    }, {
      id: 'kilo-cloud-issuer',
      capability: 'network',
      reason: 'Verify the selected Kilo Cloud key with the Kilo token issuer.',
      scope: { targets: [{ kind: 'fixedOrigin', origin: KILO_CLOUD_ORIGIN }], methods: ['POST'] },
    }, {
      id: 'kilo-cloud-models',
      capability: 'network',
      reason: 'Read the hosted model catalog with the selected Kilo Cloud key.',
      scope: { targets: [{ kind: 'fixedOrigin', origin: KILO_CLOUD_GATEWAY_ORIGIN }], methods: ['GET'] },
    }],
    optional: [],
  },
  agents: {
    kilo: {
      declaration: {
        title: 'Kilo',
        runtime: { kind: 'custom', cloud: true },
        cli: {
          displayName: 'Kilo CLI',
          executable: {
            binaryName: 'kilo',
            knownUserBinDirSuffixes: null,
            sourcePreference: 'system-first',
          },
          install: {
            managed: {
              kind: 'managed_package',
              packageName: '@kilocode/cli',
              binaryName: 'kilo',
            },
            manual: { kind: 'command' },
            guideUrl: null,
            docsUrl: 'https://kilo.ai/docs/cli',
          },
          auth: {
            support: 'login_terminal',
            nonInteractiveStatusProbe: true,
            loginLaunches: [{ kind: 'primary', args: [], initialInput: '/connect\r' }],
          },
        },
        sessionModeDescriptor: AGENT_DEFINITION.sessionModeDescriptor,
        primary: 'sessions',
        connectedAccounts: [...MODEL_SOURCE_ACCOUNTS, {
          purpose: KILO_CLOUD_PURPOSE, service: KILO_CLOUD_ACCOUNT, title: 'Kilo Cloud', sessionSource: 'cloud',
          materializationKinds: ['httpHeaders'], credentialKinds: ['token'],
        }],
        providerRequirements: {
          acceptsProtocols: ['openai-chat', 'openai-responses', 'anthropic'],
          required: { streaming: true, toolRoundTrips: true },
          credentialSupport: {
            supportsNoAuth: true,
            supportsAdditionalCredentials: KILO_PROVIDER_COMPANION_CAPACITY,
            noAuthProtocols: ['openai-chat'],
            requiredApiKeyTransports: [
              OPENAI_RESPONSES_BEARER_TRANSPORT_V1,
              ...Object.values(ANTHROPIC_NATIVE_CREDENTIAL_TRANSPORTS_V1),
            ],
            apiKeyTransports: [
              { protocol: 'openai-chat', destination: { kind: 'httpHeader', names: 'anyValidated', formats: ['raw', 'bearer'] } },
              { protocol: 'openai-responses', destination: { kind: 'httpHeader', names: 'anyValidated', formats: ['raw', 'bearer'] } },
              { protocol: 'anthropic', destination: { kind: 'httpHeader', names: 'anyValidated', formats: ['raw', 'bearer'] } },
            ],
          },
          authIsolation: {
            suppressConnectedServiceIds: MODEL_SOURCE_ACCOUNTS.map(({ service }) => buildQualifiedPluginContributionKey(service)),
            ownedEnvKeys: [...KILO_PROVIDER_OWNED_ENV_KEYS],
          },
          materialization: 'spawnEnv', applyPolicy: 'restart_session', supportsFreeformModelIds: true,
        },
        catalog: {
          agentCliSystemTool: { toolId: 'kilo-cli' },
          acpRegistryIds: [...AGENT_DEFINITION.acpRegistryIds],
          vendorResume: { support: AGENT_DEFINITION.core.resume.vendorResume },
        },
        capabilities: projectAgentCapabilitiesV2FromDefinition(AGENT_DEFINITION.core, {
          surfaces: ['externalSessions'],
          skills: {
            delivery: 'none', nativeDisable: 'unsupported', liveReload: 'unsupported',
            nativeRoots: {
              user: [['.agents', 'skills'], ['.claude', 'skills'], ['.kilo', 'skills']],
              project: [['.agents', 'skills'], ['.claude', 'skills'], ['.kilo', 'skills'], ['.kilocode', 'skills']],
            },
          },
          sessions: {
            open: ['create', 'resume'],
            delivery: ['newTurn', 'followUp'],
            cancel: true,
            configuration: true,
            executionRunContext: { versions: [1] },
          },
        }),
        surfaces: {
          externalSession: {
            sources: [{ sourceKind: 'kiloStorage', contentSearch: true,
              nativeImportFrom: kiloNativeImportFormats.map(({ agent, sourceKind }) => ({ agent, sourceKind })),
              schema: { fields: [
                { kind: 'literal', name: 'kind', value: 'kiloStorage' },
                { kind: 'string', name: 'storageRoot', min: 1, nullish: true },
                { kind: 'string', name: 'databasePath', min: 1, nullish: true },
              ] },
              key: { segments: [{ kind: 'literal', value: 'kiloStorage' }, { kind: 'field', field: 'storageRoot' }] },
              instances: [{ kind: 'default', constants: {} }],
            }],
          },
        },
      },
      factory: createKiloAgentRuntime,
      connectedAccountLaunch: {
        stateSharingDescriptor: AGENT_STATE_SHARING_DESCRIPTOR,
        environmentUses: KILO_KEY_ENVIRONMENT_USES,
        requestAuthUses: [{ purpose: KILO_CODEX_PURPOSE, materialization: {
          kind: 'httpHeaders', origin: 'https://chatgpt.com', headerNames: ['authorization', 'chatgpt-account-id'],
        } }],
        switchContinuity: { continuityMode: 'restart_same_home', supportedTransitions: ['connected_to_connected'] },
        continuity: {
          verifyResumeReachable: createAcpSessionLoadResumeReachabilityProbe(KILO_ACP_COMMAND, {
            inspectionUnavailable: 'kilo_resume_inspection_unavailable',
            unreachable: 'kilo_resume_unreachable',
          }),
        },
      },
      providerBinding: KILO_PROVIDER_BINDING_ADAPTER_V1,
      preflightSessionControls: {
        cloudModels: KILO_CLOUD_MODELS,
        prepareLaunchEnvironment: async ({ environment, modelId, connectedAccounts, signal }) => {
          const bindings = await Promise.all([...KILO_KEY_ACCOUNTS.map(row => row.purpose), KILO_CODEX_PURPOSE]
              .map(purpose => connectedAccounts.getBinding(purpose, { signal })));
          const prepared = await prepareKiloConnectedAccount({ modelId, launchEnvironment: { values: environment, unset: [] },
            connectedAccounts: bindings.flatMap(binding => binding ? [{ purpose: binding.purpose, account: binding.account }] : []) });
          return { environment: prepared.launchEnvironment?.values ?? { ...environment, ...prepared.env },
            unset: prepared.launchEnvironment?.unset, catalogConfidence: prepared.models?.catalogConfidence, dispose() {} };
        },
        catalogs: { kind: 'acp', command: KILO_ACP_COMMAND },
        models: {
          command: {
            toolId: 'kilo-cli',
            args: ['models'],
          },
        },
      },
      sessionRunnerFactory: {
        module: './agent/runtime/factory',
        export: 'createKiloAgentRuntime',
        runtimeApiVersion: 1,
        externalSessionsExport: 'kiloExternalSessionsContribution',
      },
      externalSessions: kiloExternalSessionsContribution,
      externalSessionObservation: kiloExternalSessionObservation,
      cliAuth: { worksWithoutSignIn: true, detectAuthStatus: detectKiloCloudReadiness },
    },
  },
  systemTools: {
    'kilo-cli': { title: 'Kilo CLI', executableNames: ['kilo'] },
  },
  settings: {
    [KILO_AGENT_SETTINGS_CONTRIBUTION_ID]: KILO_AGENT_SETTINGS_DECLARATION,
  },
});

export const PLUGIN_MANIFEST = KILO_PLUGIN.manifest;
