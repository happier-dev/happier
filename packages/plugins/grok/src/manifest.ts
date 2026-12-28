import { GROK_CONNECTED_ACCOUNT_SERVICE } from './connectedAccounts/service.js';
import { projectAgentCapabilitiesV2FromDefinition } from '@happier-dev/plugin-sdk/agents';
import { buildQualifiedPluginContributionKey, definePlugin } from '@happier-dev/plugin-sdk';
import { ANTHROPIC_NATIVE_CREDENTIAL_TRANSPORTS_V1, OPENAI_RESPONSES_BEARER_TRANSPORT_V1 } from '@happier-dev/plugin-sdk/providers';

import { XAI_DEVICE_SCOPES, xaiConnectedAccountRuntime } from './connectedAccounts/runtime.js';

import { AGENT_DEFINITION } from './agent/definition.js';
import { GROK_CONNECTED_ACCOUNT_LAUNCH } from './agent/connectedAccount.js';
import { GROK_PREFLIGHT_SESSION_CONTROLS } from './agent/preflight/models.js';
import { createGrokAgentRuntime } from './agent/runtime/factory.js';
import { grokExternalSessionObservation, grokExternalSessionsContribution } from './agent/externalSessions/contribution.js';
import { GROK_PROVIDER_BINDING_ADAPTER_V1, GROK_PROVIDER_OWNED_ENV_KEYS } from './agent/providerBinding.js';
import { CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1, CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';

// A subscription lends its flat access projection (portableRuntime.ts writeXaiCredential): never the refresh token,
// email or subject. issuer and clientId name the sign-in's OAuth client; they are not secrets.
const XAI_SUBSCRIPTION_ACCESS_ONLY_EXPORT = { contractVersion: CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1,
  accessTokenKey: 'accessToken', expiresAtMsKey: 'expiresAtMs', metadataKeys: ['issuer', 'clientId'] } as const;

const XAI_API_KEY_DIRECT_EXPORT = { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } as const;

const installScript = 'curl -fsSL https://x.ai/cli/unified/install.sh | GROK_CHANNEL=stable bash';

const GROK_MODEL_SOURCE_ACCOUNTS = [
  { purpose: 'primary', service: GROK_CONNECTED_ACCOUNT_SERVICE, required: false,
    materializationKinds: ['files' as const, 'environment' as const], credentialKinds: ['oauth' as const, 'token' as const] },
];

export const { manifest: PLUGIN_MANIFEST, activate } = definePlugin({
  id: GROK_CONNECTED_ACCOUNT_SERVICE.pluginId,
  version: '0.0.0',
  displayName: 'Grok',
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: {
    required: [{
      id: 'grok-workspace', capability: 'filesystem',
      reason: 'Observe the linked native session transcript.',
      scope: { locations: [{ root: 'workspace' }], access: ['read'] },
    }, {
      id: 'grok-process',
      capability: 'process',
      reason: 'Run the declared Grok CLI executable with its declared xAI API-key environment.',
      scope: {
        executables: [{ kind: 'systemTool', id: 'grok-cli' }],
        envKeys: [...new Set([
          ...GROK_PROVIDER_OWNED_ENV_KEYS,
          ...GROK_CONNECTED_ACCOUNT_LAUNCH.environmentUses.map(use => use.environmentKey),
          ...GROK_CONNECTED_ACCOUNT_LAUNCH.environmentUnsetUses.map(use => use.environmentKey),
          GROK_CONNECTED_ACCOUNT_LAUNCH.stateSharingDescriptor.nativeHome.environmentKey,
          GROK_CONNECTED_ACCOUNT_LAUNCH.stateSharingDescriptor.nativeHome.sourceEnvironmentKey,
        ])],
      },
    }, {
      id: 'xai-account-network', capability: 'network',
      reason: 'Connect the selected xAI account and read its identity and usage.',
      scope: { targets: [
        { kind: 'fixedOrigin', origin: 'https://auth.x.ai' },
        { kind: 'fixedOrigin', origin: 'https://api.x.ai' },
        { kind: 'fixedOrigin', origin: 'https://cli-chat-proxy.grok.com' },
      ], methods: ['GET', 'POST'] },
    }],
    optional: [],
  },
  connectedAccountDescriptors: {
    [GROK_CONNECTED_ACCOUNT_SERVICE.localId]: {
      declaration: {
        title: 'Grok / xAI',
        capabilities: ['usage'],
        accountQuota: true,
        requiresMachineInBrowser: true,
        ui: { iconResourceId: 'agent-mark' },
        authentication: {
          account: { artifactId: 'connected-account-authentication', exportName: 'activate' },
          native: { systemTool: 'grok-cli' },
          defaultModeId: 'device',
          modes: [{
            id: 'device', kind: 'oauthDeviceCode', title: { key: 'plugins.grok.text.signInWithGrok', fallback: 'Sign in with Grok' },
            browserReachability: 'unreachable', outcomeReconciliation: 'none',
            scopes: [...XAI_DEVICE_SCOPES],
            accessOnlyExport: XAI_SUBSCRIPTION_ACCESS_ONLY_EXPORT,
          }, {
            id: 'api-key', kind: 'manual', apiKey: true, title: { key: 'plugins.grok.text.xaiApiKey', fallback: 'xAI API key' },
            directExport: XAI_API_KEY_DIRECT_EXPORT,
            credentialOrigin: 'authentication', outcomeReconciliation: 'none',
            fields: [{ id: 'apiKey', title: { key: 'bundledPlugins.shared.xaiApiKey', fallback: 'xAI API key' }, secret: true, schema: { type: 'string', minLength: 1 } }],
          }, {
            id: 'native-import', kind: 'manual', title: { key: 'plugins.grok.text.importGrokLogin', fallback: 'Import Grok login' },
            // The recorded kind selects the static key or the subscription's access projection.
            directExport: XAI_API_KEY_DIRECT_EXPORT,
            accessOnlyExport: XAI_SUBSCRIPTION_ACCESS_ONLY_EXPORT,
            credentialOrigin: 'native_import', outcomeReconciliation: 'none',
            fields: [{ id: 'source', title: { key: 'bundledPlugins.shared.source', fallback: 'Source' }, secret: false, default: 'native', schema: { type: 'string', enum: ['native'] } }],
          }],
        },
      },
      runtime: xaiConnectedAccountRuntime,
    },
  },
  agents: {
    grok: {
      declaration: {
        title: { key: 'agentInput.agent.grok', fallback: 'Grok' },
        description: {
          key: 'profiles.aiBackend.grokSubtitleExperimental',
          fallback: 'Grok Build CLI (experimental)',
        },
        connectedAccounts: GROK_MODEL_SOURCE_ACCOUNTS,
        runtime: { kind: 'custom' },
        providerRequirements: {
          acceptsProtocols: ['openai-chat', 'openai-responses', 'anthropic'],
          required: { streaming: true, toolRoundTrips: true },
          credentialSupport: { supportsNoAuth: false, apiKeyTransports: [
            { protocol: 'openai-chat', destination: { kind: 'httpHeader', names: ['authorization'], formats: ['bearer'] } },
            // Grok sends a model's key as a bearer only, so an Anthropic connection that wants it in x-api-key is not offered.
            OPENAI_RESPONSES_BEARER_TRANSPORT_V1, ANTHROPIC_NATIVE_CREDENTIAL_TRANSPORTS_V1.authToken,
          ] },
          authIsolation: {
            suppressConnectedServiceIds: GROK_MODEL_SOURCE_ACCOUNTS.map(({ service }) => buildQualifiedPluginContributionKey(service)),
            ownedEnvKeys: [...GROK_PROVIDER_OWNED_ENV_KEYS],
          },
          materialization: 'configFile', applyPolicy: 'restart_session', supportsFreeformModelIds: true,
        },
        sessionModeDescriptor: AGENT_DEFINITION.sessionModeDescriptor,
        primary: 'sessions',
        catalog: {
          agentCliSystemTool: { toolId: 'grok-cli' },
          acpRegistryIds: [...AGENT_DEFINITION.acpRegistryIds],
          vendorResume: { support: AGENT_DEFINITION.core.resume.vendorResume },
        },
        surfaces: {
          externalSession: {
            sources: [{
              sourceKind: 'grokHome', contentSearch: true,
              schema: { fields: [
                { kind: 'literal', name: 'kind', value: 'grokHome' },
                { kind: 'string', name: 'agentHostHome', min: 1, nullish: true },
                { kind: 'string', name: 'homeDir', min: 1, nullish: true },
              ] },
              key: { segments: [{ kind: 'literal', value: 'grokHome' }, { kind: 'field', field: 'agentHostHome' }] },
              instances: [{ kind: 'default', constants: {} }],
            }],
          },
        },
        capabilities: projectAgentCapabilitiesV2FromDefinition(AGENT_DEFINITION.core, {
          surfaces: ['externalSessions'],
          skills: {
            delivery: 'session_dir', nativeDisable: 'unsupported', liveReload: 'unsupported',
            nativeRoots: {
              user: [['.grok', 'skills'], ['.claude', 'skills'], ['.cursor', 'skills']],
              project: [['.grok', 'skills'], ['.agents', 'skills'], ['.claude', 'skills'], ['.cursor', 'skills']],
            },
          },
          sessions: {
            open: ['create', 'resume'],
            delivery: ['newTurn', 'followUp'],
            cancel: true,
            configuration: true,
            executionRunContext: { versions: [1] },
            // Grok is a plain ACP stdio Agent: neither its runtime nor the
            // shared ACP protocol emits `runtime-activity-snapshot`, so
            // claiming the capability would pin `runtime.activity` at
            // `unknown` for the whole Session instead of settling at `idle`.
            workStateSources: [{ id: 'goals', itemKinds: ['goal'] }],
          },
        }),
        cli: {
          executable: {
            binaryName: 'grok',
            knownUserBinDirSuffixes: ['.grok/bin', '.local/bin'],
            sourcePreference: 'system-first',
            systemCommandResolutionStrategy: 'path-first',
          },
          install: {
            managed: null,
            manual: {
              kind: 'vendor_recipe',
              recipes: {
                darwin: [{ cmd: 'bash', args: ['-lc', installScript] }],
                linux: [{ cmd: 'bash', args: ['-lc', installScript] }],
                win32: [{
                  cmd: 'powershell.exe',
                  args: [
                    '-NoProfile',
                    '-ExecutionPolicy',
                    'Bypass',
                    '-Command',
                    "$env:GROK_CHANNEL = 'stable'; irm https://x.ai/cli/unified/install.ps1 | iex",
                  ],
                }],
              },
            },
            // Legacy public installs can use the unified recipe before any native sign-in.
            nativeUpdate: { recipe: true, installPaths: ['.grok'] },
            stableVersionEndpoint: { url: 'https://x.ai/cli/unified/latest' },
            guideUrl: 'https://docs.grok.com/build/overview',
            docsUrl: 'https://x.ai',
          },
          auth: {
            support: 'login_terminal',
            environmentVariables: ['XAI_API_KEY'],
            missingCredentialState: 'unknown',
            loginLaunches: [
              { kind: 'primary', args: ['login'] },
              { kind: 'device_code', args: ['login', '--device-auth'] },
            ],
          },
        },
      },
      factory: createGrokAgentRuntime,
      providerBinding: GROK_PROVIDER_BINDING_ADAPTER_V1,
      connectedAccountLaunch: GROK_CONNECTED_ACCOUNT_LAUNCH,
      externalSessions: grokExternalSessionsContribution,
      externalSessionObservation: grokExternalSessionObservation,
      preflightSessionControls: GROK_PREFLIGHT_SESSION_CONTROLS,
      sessionRunnerFactory: {
        module: './agent/runtime/factory',
        export: 'createGrokAgentRuntime',
        externalSessionsExport: 'grokExternalSessionsContribution',
        runtimeApiVersion: 1,
      },
    },
  },
  systemTools: {
    'grok-cli': {
      title: 'Grok Build CLI',
      executableNames: ['grok'],
    },
  },
  ui: {
    translations: [
      { locale: "en", resourceId: "i18n-en" },
      { locale: "de", resourceId: "i18n-de" },
      { locale: "ru", resourceId: "i18n-ru" },
      { locale: "pl", resourceId: "i18n-pl" },
      { locale: "es", resourceId: "i18n-es" },
      { locale: "fr", resourceId: "i18n-fr" },
      { locale: "it", resourceId: "i18n-it" },
      { locale: "pt", resourceId: "i18n-pt" },
      { locale: "ca", resourceId: "i18n-ca" },
      { locale: "zh-Hans", resourceId: "i18n-zh-hans" },
      { locale: "zh-Hant", resourceId: "i18n-zh-hant" },
      { locale: "ja", resourceId: "i18n-ja" },
    ],
  },
  resources: {
    "agent-mark": { kind: 'asset', path: "assets/agent-mark.svg", contentType: 'image/svg+xml' },
    "i18n-en": { kind: 'asset', path: "assets/i18n/en.json", contentType: 'application/json' },
    "i18n-de": { kind: 'asset', path: "assets/i18n/de.json", contentType: 'application/json' },
    "i18n-ru": { kind: 'asset', path: "assets/i18n/ru.json", contentType: 'application/json' },
    "i18n-pl": { kind: 'asset', path: "assets/i18n/pl.json", contentType: 'application/json' },
    "i18n-es": { kind: 'asset', path: "assets/i18n/es.json", contentType: 'application/json' },
    "i18n-fr": { kind: 'asset', path: "assets/i18n/fr.json", contentType: 'application/json' },
    "i18n-it": { kind: 'asset', path: "assets/i18n/it.json", contentType: 'application/json' },
    "i18n-pt": { kind: 'asset', path: "assets/i18n/pt.json", contentType: 'application/json' },
    "i18n-ca": { kind: 'asset', path: "assets/i18n/ca.json", contentType: 'application/json' },
    "i18n-zh-hans": { kind: 'asset', path: "assets/i18n/zh-Hans.json", contentType: 'application/json' },
    "i18n-zh-hant": { kind: 'asset', path: "assets/i18n/zh-Hant.json", contentType: 'application/json' },
    "i18n-ja": { kind: 'asset', path: "assets/i18n/ja.json", contentType: 'application/json' },
  },
});
