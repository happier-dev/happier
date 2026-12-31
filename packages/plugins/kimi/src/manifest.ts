import { createKimiAgentRuntime } from './agent/runtime/factory.js';
import { projectAgentCapabilitiesV2FromDefinition } from '@happier-dev/plugin-sdk/agents';
import { ANTHROPIC_NATIVE_CREDENTIAL_TRANSPORTS_V1 } from '@happier-dev/plugin-sdk/providers';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { buildQualifiedPluginContributionKey } from '@happier-dev/plugin-sdk';

import { AGENT_DEFINITION } from './agent/definition.js';
import { KIMI_ACP_COMMAND, KIMI_PREFLIGHT_SESSION_CONTROLS } from './agent/acp/preflight.js';
import { KIMI_PERMISSION_MODE_MAPPING } from './agent/acp/permissionModes.js';
import { KIMI_SYSTEM_TOOL_READINESS } from './agent/readiness/declaration.js';
import { kimiExternalSessionObservation, kimiExternalSessionsContribution } from './agent/externalSessions/contribution.js';
import { KIMI_CONNECTED_ACCOUNT_LAUNCH } from './agent/connectedAccount.js';
import { createKimiNativeConnectedAccountRuntime } from './connectedAccounts/nativeRuntime.js';
import { kimiPortableAccountRuntime } from './connectedAccounts/runtime.js';
import { KIMI_PROVIDER_BINDING_ADAPTER_V1, KIMI_PROVIDER_OWNED_ENV_KEYS } from './agent/providerBinding.js';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1, CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';

/** What a Kimi sign-in lends: the access token, its expiry, and the API kind, base and device id it was issued for. Never the refresh token or the person's config.toml. */
const KIMI_ACCESS_ONLY_EXPORT = { contractVersion: CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1,
  accessTokenKey: 'accessToken', expiresAtMsKey: 'expiresAtMs', metadataKeys: ['credentialKind', 'apiKind', 'apiBase', 'deviceId'] } as const;

const KIMI_CODE_CONNECTED_SERVICE_ID = buildQualifiedPluginContributionKey({ pluginId: 'happier.agent.kimi', localId: 'kimi-code' });

const regionConfiguration = {
  scope: 'account', changeBehavior: 'reconnect', fields: [{
    id: 'region', title: { key: 'plugins.kimi.text.kimiRegion', fallback: 'Kimi region' }, secret: false, required: true, default: 'cn',
    schema: { type: 'string', enum: ['cn', 'global'] },
  }],
} as const;


export const KIMI_PLUGIN = definePlugin({
  id: 'happier.agent.kimi',
  version: '0.0.0',
  displayName: 'Kimi', entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: {
    required: [{
      id: 'kimi-native-history',
      capability: 'filesystem',
      reason: 'Read native Kimi Code conversation history.',
      scope: { locations: [{ root: 'workspace' }], access: ['read'] },
    }, {
      id: 'kimi-process',
      capability: 'process',
      reason: 'Run the declared Kimi CLI executable.',
      scope: {
        executables: [{ kind: 'systemTool', id: KIMI_ACP_COMMAND.toolId }],
        envKeys: [...new Set(['KIMI_CODE_HOME', ...KIMI_PROVIDER_OWNED_ENV_KEYS, ...KIMI_CONNECTED_ACCOUNT_LAUNCH.environmentUnsetUses.map(use => use.environmentKey)])],
      },
    }, {
      id: 'kimi-account-network', capability: 'network',
      reason: 'Connect the selected Kimi account and read its models, identity and usage.',
      scope: { targets: [
        { kind: 'fixedOrigin', origin: 'https://auth.kimi.com' },
        { kind: 'fixedOrigin', origin: 'https://auth.kimi.ai' },
        { kind: 'fixedOrigin', origin: 'https://api.kimi.com' },
        { kind: 'fixedOrigin', origin: 'https://api.kimi.ai' },
        { kind: 'fixedOrigin', origin: 'https://api.moonshot.cn' },
        { kind: 'fixedOrigin', origin: 'https://api.moonshot.ai' },
      ], methods: ['GET', 'POST'] },
    }],
  },
  connectedAccountDescriptors: {
    'kimi-code': {
      declaration: {
        title: 'Kimi Code',
        capabilities: ['usage', 'keyCheckedAtFirstUse'],
        accountQuota: true,
        requiresMachineInBrowser: true,
        ui: { iconResourceId: 'agent-mark' },
        authentication: {
          account: { artifactId: 'connected-account-authentication', exportName: 'activate' },
          native: { systemTool: KIMI_ACP_COMMAND.toolId },
          defaultModeId: 'device',
          modes: [{
            id: 'device', kind: 'oauthDeviceCode', title: { key: 'plugins.kimi.text.signInWithKimi', fallback: 'Sign in with Kimi' },
            accessOnlyExport: KIMI_ACCESS_ONLY_EXPORT,
            browserReachability: 'unreachable', outcomeReconciliation: 'none', scopes: [],
            configuration: regionConfiguration,
          }, {
            id: 'api-key', kind: 'manual', apiKey: true, title: { key: 'bundledPlugins.shared.apiKey', fallback: 'API key' }, outcomeReconciliation: 'none',
            directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
            credentialOrigin: 'authentication',
            fields: [{ id: 'token', title: { key: 'bundledPlugins.shared.apiKey', fallback: 'API key' }, secret: true, schema: { type: 'string', minLength: 1 } }],
            configuration: { ...regionConfiguration, fields: [...regionConfiguration.fields, {
              id: 'apiKind', title: 'API', secret: false, required: true, default: 'code',
              schema: { type: 'string', enum: ['code', 'platform'] },
            }] },
          }, {
            id: 'native-import', kind: 'manual', title: { key: 'plugins.kimi.text.importKimiLogin', fallback: 'Import Kimi login' },
            accessOnlyExport: KIMI_ACCESS_ONLY_EXPORT,
            browserReachability: 'unreachable', credentialOrigin: 'native_import', outcomeReconciliation: 'none',
            fields: [{ id: 'source', title: { key: 'bundledPlugins.shared.source', fallback: 'Source' }, secret: false, default: 'native', schema: { type: 'string', enum: ['native'] } }],
          }],
        },
      },
      runtime: createKimiNativeConnectedAccountRuntime(),
      accountRuntime: kimiPortableAccountRuntime,
    },
  },
  agents: {
    kimi: {
      declaration: {
        title: { key: 'agentInput.agent.kimi', fallback: 'Kimi' },
        description: { key: 'profiles.aiBackend.kimiSubtitleExperimental', fallback: 'Kimi CLI (experimental)' },
        runtime: { kind: 'custom', permissionModeMapping: KIMI_PERMISSION_MODE_MAPPING },
        providerRequirements: {
          acceptsProtocols: ['openai-chat', 'openai-responses', 'anthropic'],
          required: { streaming: true, toolRoundTrips: true },
          requiresModelContextWindow: true,
          credentialSupport: { supportsNoAuth: false, apiKeyTransports: [
            { protocol: 'openai-chat', destination: { kind: 'httpHeader', names: ['authorization'], formats: ['bearer'] } },
            { protocol: 'openai-responses', destination: { kind: 'httpHeader', names: ['authorization'], formats: ['bearer'] } },
            ANTHROPIC_NATIVE_CREDENTIAL_TRANSPORTS_V1.apiKey,
          ] },
          authIsolation: { suppressConnectedServiceIds: [KIMI_CODE_CONNECTED_SERVICE_ID], ownedEnvKeys: [...KIMI_PROVIDER_OWNED_ENV_KEYS] },
          materialization: 'configFile', applyPolicy: 'restart_session', supportsFreeformModelIds: true,
        },
        cli: {
          displayName: 'Kimi Code CLI',
          executable: {
            binaryName: 'kimi',
            knownUserBinDirSuffixes: ['.local/bin', '.kimi-code/bin'],
            sourcePreference: 'system-first',
            systemCommandResolutionStrategy: 'path-first',
          },
          install: {
            managed: null,
            manual: {
              kind: 'vendor_recipe',
              recipes: {
                darwin: [{ cmd: 'bash', args: ['-lc', 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash'] }],
                linux: [{ cmd: 'bash', args: ['-lc', 'curl -fsSL https://code.kimi.com/kimi-code/install.sh | bash'] }],
                win32: [{
                  cmd: 'powershell.exe',
                  args: [
                    '-NoProfile',
                    '-ExecutionPolicy',
                    'Bypass',
                    '-Command',
                    'Invoke-RestMethod https://code.kimi.com/kimi-code/install.ps1 | Invoke-Expression',
                  ],
                }],
              },
            },
            guideUrl: 'https://moonshotai.github.io/kimi-code/docs/en/reference/kimi-command.html',
            docsUrl: 'https://moonshotai.github.io/kimi-code/',
          },
          auth: {
            support: 'login_terminal',
            loginLaunches: [{ kind: 'primary', args: ['login'] }],
          },
        },
        sessionModeDescriptor: AGENT_DEFINITION.sessionModeDescriptor,
        primary: 'sessions',
        connectedAccounts: [{ purpose: 'primary', service: 'kimi-code', required: false,
          materializationKinds: ['files', 'environment'], credentialKinds: ['oauth', 'token'] }],
        catalog: {
          agentCliSystemTool: { toolId: KIMI_ACP_COMMAND.toolId },
          acpRegistryIds: [...AGENT_DEFINITION.acpRegistryIds],
          vendorResume: { support: AGENT_DEFINITION.core.resume.vendorResume },
        },
        surfaces: {
          externalSession: {
            sources: [{
              sourceKind: 'kimiCodeHome',
              contentSearch: true,
              schema: { fields: [
                { kind: 'literal', name: 'kind', value: 'kimiCodeHome' },
                { kind: 'string', name: 'homeDir', nullish: true },
                { kind: 'string', name: 'sessionDirectory', nullish: true },
              ] },
              key: { segments: [{ kind: 'literal', value: 'kimiCodeHome' }] },
              instances: [{ kind: 'default', constants: {} }],
            }],
          },
        },
        capabilities: projectAgentCapabilitiesV2FromDefinition(AGENT_DEFINITION.core, {
          skills: { delivery: 'none', nativeDisable: 'unsupported', liveReload: 'unsupported',
            nativeRoots: { user: [['.config', 'agents', 'skills'], ['.agents', 'skills'], ['.kimi', 'skills'], ['.claude', 'skills'], ['.codex', 'skills']], project: [['.agents', 'skills'], ['.kimi', 'skills'], ['.claude', 'skills'], ['.codex', 'skills']] } },
          surfaces: ['externalSessions'],
          sessions: {
            stopScope: { smallHelpers: 'ends', backgroundCommands: 'ends' },
            open: ['create', 'resume'],
            delivery: ['newTurn', 'followUp'],
            cancel: true,
            configuration: true,
            executionRunContext: { versions: [1] },
          },
        }),
      },
      factory: createKimiAgentRuntime,
      providerBinding: KIMI_PROVIDER_BINDING_ADAPTER_V1,
      connectedAccountLaunch: KIMI_CONNECTED_ACCOUNT_LAUNCH,
      preflightSessionControls: KIMI_PREFLIGHT_SESSION_CONTROLS,
      externalSessions: kimiExternalSessionsContribution,
      externalSessionObservation: kimiExternalSessionObservation,
      sessionRunnerFactory: {
        module: './agent/runtime/factory', export: 'createKimiAgentRuntime',
        externalSessionsExport: 'kimiExternalSessionsContribution', runtimeApiVersion: 1,
      },
    },
  },
  systemTools: {
    // Kimi Code installs one executable, `kimi`. The superseded Python
    // `kimi-cli` binary name is deliberately not resolvable: launching it would give
    // a runtime that negotiates neither the session controls nor the MCP
    // transport this Agent declares, and the host would then fail one operation
    // at a time instead of the install being visibly wrong. `kimi-cli` survives
    // only as a session `flavorAlias`, so existing Sessions still resolve.
    //
    // Selection is by observed command behavior, never by version output:
    // retired `kimi-cli` releases sort above current Kimi Code releases, and a
    // legacy install may even own the `kimi` name while answering `kimi acp`
    // without the `migrate` command surface. The host probes every runnable
    // `kimi` candidate with an ACP initialize fingerprint plus `migrate --help`,
    // selects the first current fingerprint, and otherwise fails with the
    // provider-owned guidance below. `kimi-cli` names only inform the legacy
    // diagnostic; they are never granted or launched. The declaration lives in
    // `agent/readiness/declaration.ts` so it stays independently testable.
    [KIMI_ACP_COMMAND.toolId]: {
      title: 'Kimi Code CLI',
      executableNames: ['kimi'],
      readiness: KIMI_SYSTEM_TOOL_READINESS,
    },
  },
  ui: { translations: [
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
  ] },
  resources: {
    'agent-mark': { kind: 'asset', path: 'assets/agent-mark.svg', contentType: 'image/svg+xml' },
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

export const PLUGIN_MANIFEST = KIMI_PLUGIN.manifest;
