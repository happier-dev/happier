import { projectAgentCapabilitiesV2FromDefinition } from '@happier-dev/plugin-sdk/agents';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { DEVIN_DEFAULT_API_SERVER } from './connectedAccounts/nativeCredentials.js';
import { devinNativeConnectedAccountRuntime } from './connectedAccounts/nativeRuntime.js';
import { DEVIN_PERSONAL_ACCESS_TOKEN_KEY, DEVIN_PERSONAL_ACCESS_TOKEN_MODE } from './connectedAccounts/runtime.js';
import { DEVIN_CONNECTED_ACCOUNT_LAUNCH, DEVIN_NATIVE_ACCOUNT, DEVIN_NATIVE_PURPOSE } from './agent/connectedAccount.js';
import { devinAccountAuthentication } from './connectedAccounts/account.js';
import { devinCloudAccountAuthentication, devinCloudAccountRuntime } from './connectedAccounts/cloudAccount.js';
import { createDevinCloudRuntime } from './agent/cloud/runtime.js';
import { DEVIN_CLOUD_ACCOUNT, DEVIN_CLOUD_PLUGIN, DEVIN_REST_PURPOSE } from './agent/cloud/selection.js';
import { DEVIN_REST_ORIGIN } from './agent/cloud/rest.js';

import { detectDevinCliAuthStatus } from './agent/auth/status.js';
import { DEVIN_ACP_RUNTIME_DECLARATION } from './agent/acp/runtimeDeclaration.js';
import { DEVIN_ACP_COMMAND } from './agent/acp/preflight.js';
import { AGENT_DEFINITION } from './agent/definition.js';
import { DEVIN_TERMINAL_SURFACE } from './agent/terminal/contribution.js';
import { DEVIN_AGENT_SETTINGS_CONTRIBUTION } from './agentSettings/definition.js';

import { DEVIN_CLOUD_SOURCE_KIND } from './agent/externalSessions/cloud.js';
import { devinExternalSessionsContribution } from './agent/externalSessions/contribution.js';
import { CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1, CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';

const {
  id: DEVIN_AGENT_SETTINGS_CONTRIBUTION_ID,
  ...DEVIN_AGENT_SETTINGS_DECLARATION
} = DEVIN_AGENT_SETTINGS_CONTRIBUTION;

/** Devin gives one session token, without an expiry and without a way to renew it. */
const DEVIN_SESSION_EXPORT = { contractVersion: CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1, accessTokenKey: 'sessionToken',
  expiresAtMsKey: 'expiresAtMs', expiryOptional: true, metadataKeys: ['credentialMode', 'apiServerUrl', 'nativeGeneration', 'nativeMetadata'] } as const;
const DEVIN_SECRET_CREDENTIAL_KEYS = ['sessionToken', 'seatToken', DEVIN_PERSONAL_ACCESS_TOKEN_KEY] as const;

export const DEVIN_PLUGIN = definePlugin({
  id: DEVIN_CLOUD_PLUGIN,
  version: '0.0.0',
  displayName: 'Devin',
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: {
    required: [{
      id: 'devin-oauth',
      capability: 'network',
      reason: 'Authenticate Devin accounts and operate Sessions through the Devin Cloud API.',
      scope: { targets: [{ kind: 'fixedOrigin', origin: DEVIN_REST_ORIGIN }], methods: ['GET', 'POST'] },
    }, {
      id: 'devin-usage',
      capability: 'network',
      reason: 'Read usage limits for the selected Devin CLI account.',
      scope: { targets: [{ kind: 'fixedOrigin', origin: DEVIN_DEFAULT_API_SERVER }], methods: ['POST'] },
    }, {
      id: 'devin-process',
      capability: 'process',
      reason: 'Run the declared Devin CLI executable.',
      scope: {
        executables: [{ kind: 'systemTool', id: DEVIN_ACP_COMMAND.toolId }],
        envKeys: ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'APPDATA', 'WINDSURF_API_KEY', 'HAPPIER_DEVIN_NATIVE_DATA_HOME'],
      },
    }, {
      id: 'devin-native-history',
      capability: 'filesystem',
      reason: 'Read native Devin history as bytes and query a private disposable copy.',
      scope: { locations: [{ root: 'workspace' }], access: ['read'] },
    }],
    optional: [],
  },
  connectedAccountDescriptors: {
    [DEVIN_CLOUD_ACCOUNT]: {
      declaration: {
        title: 'Devin Cloud',
        ui: { iconResourceId: 'agent-mark' },
        authentication: {
          account: { artifactId: 'connected-account-authentication', exportName: 'activate' },
          defaultModeId: 'token',
          modes: [{
            id: 'token', kind: 'manual', title: { key: 'plugins.devin.text.organizationServiceUserKey', fallback: 'Organization service-user key' },
            directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
            outcomeReconciliation: 'none', browserReachability: 'unreachable', secretCredentialKeys: ['token'],
            credentialFieldKeys: { token: 'token' },
            setup: {
              url: 'https://docs.devin.ai/api-reference/authentication',
              checklist: [{ key: 'plugins.devin.text.createAServiceUserApiKeyFor', fallback: 'Create a service-user API key for the organization where Devin should work.' }],
              createKeyTitle: { key: 'plugins.devin.text.readDevinApiAuthenticationInstructions', fallback: 'Read Devin API authentication instructions' },
            },
            fields: [{ id: 'token', title: { key: 'plugins.devin.text.serviceUserApiKey', fallback: 'Service-user API key' }, secret: true, schema: { type: 'string', minLength: 1 } }],
          }],
        },
      },
      runtime: devinCloudAccountRuntime,
      accountRuntime: devinCloudAccountAuthentication,
    },
    [DEVIN_NATIVE_ACCOUNT]: {
      declaration: {
        title: 'Devin',
        capabilities: ['usage'],
        accountQuota: true,
        accountStatusConsent: {
          notice: {
            key: 'connectedServices.accountStatusConsent.devinNoticeBody',
            fallback: "Sends your Devin CLI sign-in credential to Devin’s account service to read usage limits.",
          },
          learnMoreUrl: 'https://docs.devin.ai/cli/enterprise/devin-auth',
        },
        ui: { iconResourceId: 'agent-mark' },
        authentication: {
          account: { artifactId: 'connected-account-authentication', exportName: 'activate' },
          native: { systemTool: DEVIN_ACP_COMMAND.toolId },
          defaultModeId: 'browser-session',
          modes: [{
            id: 'browser-session', kind: 'oauthAuthorizationCode', title: { key: 'plugins.devin.text.signInWithDevin', fallback: 'Sign in with Devin' },
            callbackUrl: 'https://app.happier.dev/oauth/mcp/callback',
            scopes: [], pkce: 'required', allowRawAuthorizationCode: true, outcomeReconciliation: 'none',
            accessOnlyExport: DEVIN_SESSION_EXPORT,
            secretCredentialKeys: [...DEVIN_SECRET_CREDENTIAL_KEYS],
          }, {
            id: 'enterprise-seat', kind: 'manual', title: { key: 'plugins.devin.text.enterpriseSeatCredential', fallback: 'Enterprise seat credential' }, outcomeReconciliation: 'none',
            directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
            secretCredentialKeys: [...DEVIN_SECRET_CREDENTIAL_KEYS],
            setup: {
              url: 'https://docs.devin.ai/cli/enterprise/devin-auth',
              checklist: [{ key: 'plugins.devin.text.yourEnterpriseAdministratorMustGrantTheUse', fallback: 'Your enterprise administrator must grant the Use Devin CLI role.' }, { key: 'plugins.devin.text.useTheNativeEnterpriseSeatCredentialAnd', fallback: 'Use the native enterprise seat credential and its matching API server.' }],
              createKeyTitle: { key: 'plugins.devin.text.readEnterpriseSignInInstructions', fallback: 'Read enterprise sign-in instructions' },
            },
            fields: [
              { id: 'seatToken', title: { key: 'plugins.devin.text.enterpriseSeatCredential', fallback: 'Enterprise seat credential' }, secret: true, schema: { type: 'string', minLength: 1 } },
              { id: 'apiServerUrl', title: { key: 'plugins.devin.text.apiServerUrl', fallback: 'API server URL' }, secret: false, schema: { type: 'string', minLength: 1 } },
            ],
          }, {
            id: DEVIN_PERSONAL_ACCESS_TOKEN_MODE, kind: 'manual', title: { key: 'bundledPlugins.shared.personalAccessToken', fallback: 'Personal access token' }, outcomeReconciliation: 'none',
            // Devin /v3/self returns HTTP 400 without allow-origin on browser preflight (2026-12-18 zero-Machine web QA).
            browserReachability: 'unreachable',
            directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
            secretCredentialKeys: [...DEVIN_SECRET_CREDENTIAL_KEYS],
            credentialFieldKeys: { [DEVIN_PERSONAL_ACCESS_TOKEN_KEY]: DEVIN_PERSONAL_ACCESS_TOKEN_KEY },
            setup: {
              url: 'https://docs.devin.ai/api-reference/personal-access-tokens',
              checklist: [{ key: 'plugins.devin.text.createAPersonalAccessTokenInDevin', fallback: 'Create a personal access token in Devin under Settings → Devin API → PATs.' }],
              createKeyTitle: { key: 'plugins.devin.text.readPersonalAccessTokenInstructions', fallback: 'Read personal access token instructions' },
            },
            fields: [{ id: DEVIN_PERSONAL_ACCESS_TOKEN_KEY, title: { key: 'bundledPlugins.shared.personalAccessToken', fallback: 'Personal access token' }, secret: true, schema: { type: 'string', minLength: 1 } }],
          }, {
            id: 'native-import', kind: 'manual', title: { key: 'bundledPlugins.shared.importNativeLogin', fallback: 'Import native login' }, credentialOrigin: 'native_import',
            directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
            accessOnlyExport: DEVIN_SESSION_EXPORT,
            browserReachability: 'unreachable', outcomeReconciliation: 'none',
            secretCredentialKeys: [...DEVIN_SECRET_CREDENTIAL_KEYS],
            fields: [{ id: 'source', title: { key: 'bundledPlugins.shared.source', fallback: 'Source' }, secret: false, default: 'native',
              schema: { type: 'string', enum: ['native'] } }],
          }],
        },
      },
      runtime: devinNativeConnectedAccountRuntime,
      accountRuntime: devinAccountAuthentication,
    },
  },
  agents: {
    devin: {
      declaration: {
        title: { key: 'agentInput.agent.devin', fallback: 'Devin' },
        description: {
          key: 'profiles.aiBackend.devinSubtitleExperimental',
          fallback: 'Devin CLI (experimental)',
        },
        runtime: { ...DEVIN_ACP_RUNTIME_DECLARATION, cloud: true },
        cli: {
          displayName: 'Devin CLI',
          executable: {
            binaryName: 'devin',
            knownUserBinDirSuffixes: ['.local/bin'],
            knownEnvironmentBinDirs: [{ envVar: 'LOCALAPPDATA', relativeDir: 'devin/cli/bin' }],
            sourcePreference: 'system-first',
            systemCommandResolutionStrategy: 'path-first',
          },
          install: {
            managed: null,
            manual: {
              kind: 'vendor_recipe',
              recipes: {
                darwin: [{ cmd: 'bash', args: ['-o', 'pipefail', '-c', 'curl -fsSL https://cli.devin.ai/install.sh | bash'] }],
                linux: [{ cmd: 'bash', args: ['-o', 'pipefail', '-c', 'curl -fsSL https://cli.devin.ai/install.sh | bash'] }],
                win32: [{
                  cmd: 'powershell.exe',
                  args: ['-NoProfile', '-NonInteractive', '-Command', 'Invoke-RestMethod https://static.devin.ai/cli/setup.ps1 | Invoke-Expression'],
                }],
              },
            },
            guideUrl: 'https://docs.devin.ai/work-with-devin/devin-cli',
            docsUrl: 'https://docs.devin.ai/work-with-devin/devin-cli',
          },
          auth: {
            support: 'login_terminal',
            nonInteractiveStatusProbe: true,
            loginLaunches: [{ kind: 'primary', args: ['auth', 'login'] }],
          },
        },
        sessionModeDescriptor: AGENT_DEFINITION.sessionModeDescriptor,
        primary: 'sessions',
        connectedAccounts: [{ purpose: DEVIN_NATIVE_PURPOSE, service: DEVIN_NATIVE_ACCOUNT,
          materializationKinds: ['files'], credentialKinds: ['oauth', 'token'], required: false }, {
          purpose: DEVIN_REST_PURPOSE, service: DEVIN_CLOUD_ACCOUNT, sessionSource: 'cloud',
          materializationKinds: ['httpHeaders'], credentialKinds: ['token'], required: false,
        }],
        catalog: {
          agentCliSystemTool: { toolId: DEVIN_ACP_COMMAND.toolId },
          acpRegistryIds: [...AGENT_DEFINITION.acpRegistryIds],
          vendorResume: { support: AGENT_DEFINITION.core.resume.vendorResume },
        },
        capabilities: projectAgentCapabilitiesV2FromDefinition(AGENT_DEFINITION.core, {
          surfaces: ['externalSessions'],
          skills: { delivery: 'session_dir', nativeDisable: 'unsupported', liveReload: 'unsupported',
            nativeRoots: { user: [['.config', 'devin', 'skills'], ['.config', 'cognition', 'skills'], ['.agents', 'skills']], project: [['.devin', 'skills'], ['.cognition', 'skills'], ['.agents', 'skills'], ['.windsurf', 'skills']] } },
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
            externalLinkedTakeover: { writerSafety: 'unsupported' },
            sources: [{
              sourceKind: 'devinHome',
              contentSearch: true,
              schema: { fields: [
                { kind: 'literal', name: 'kind', value: 'devinHome' },
                { kind: 'string', name: 'devinHome', min: 1, nullish: true },
              ] },
              key: { segments: [{ kind: 'literal', value: 'devinHome' }, { kind: 'field', field: 'devinHome' }] },
              instances: [{ kind: 'default', constants: {} }],
            }, {
              sourceKind: DEVIN_CLOUD_SOURCE_KIND,
              transcriptPaging: 'forward',
              schema: { fields: [
                { kind: 'literal', name: 'kind', value: DEVIN_CLOUD_SOURCE_KIND },
                { kind: 'string', name: 'accountId', min: 1 },
              ] },
              key: { segments: [{ kind: 'literal', value: DEVIN_CLOUD_SOURCE_KIND }, { kind: 'field', field: 'accountId' }] },
              instances: [{
                kind: 'qualifiedConnectedAccounts',
                service: { pluginId: DEVIN_CLOUD_PLUGIN, localId: DEVIN_CLOUD_ACCOUNT }, field: 'accountId',
                authenticationModeId: 'token', purpose: DEVIN_REST_PURPOSE,
                materialization: { kind: 'httpHeaders', origin: DEVIN_REST_ORIGIN, headerNames: ['authorization'] },
                constants: {},
              }],
            }],
          },
        },
      },
      factory: createDevinCloudRuntime,
      sessionRunnerFactory: { module: './agent/cloud/runtime', export: 'createDevinCloudRuntime', runtimeApiVersion: 1 },
      connectedAccountLaunch: {
        ...DEVIN_CONNECTED_ACCOUNT_LAUNCH,
        requestAuthUses: [{
          purpose: DEVIN_REST_PURPOSE, materialization: { kind: 'httpHeaders', origin: DEVIN_REST_ORIGIN, headerNames: ['authorization'] },
        }],
      },
      externalSessions: devinExternalSessionsContribution,
      cliAuth: {
        detectAuthStatus: async ({ runDeclaredSystemToolCommand }) =>
          await detectDevinCliAuthStatus({
            runCommand: async (args, options) => await runDeclaredSystemToolCommand({
              toolId: DEVIN_ACP_COMMAND.toolId,
              args,
              ...(options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
            }),
          }),
      },
      terminal: DEVIN_TERMINAL_SURFACE,
    },
  },
  systemTools: {
    [DEVIN_ACP_COMMAND.toolId]: { title: 'Devin CLI', executableNames: ['devin'] },
  },
  settings: {
    [DEVIN_AGENT_SETTINGS_CONTRIBUTION_ID]: DEVIN_AGENT_SETTINGS_DECLARATION,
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

export const PLUGIN_MANIFEST = DEVIN_PLUGIN.manifest;
