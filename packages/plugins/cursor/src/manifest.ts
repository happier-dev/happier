import { projectAgentCapabilitiesV2FromDefinition } from '@happier-dev/plugin-sdk/agents';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1, CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';

import { AGENT_DEFINITION } from './agent/definition.js';
import { interpretCursorCliAuthCommand } from './agent/auth/status.js';
import { CURSOR_CLOUD_MODES } from './agent/cloudSessionOptions.js';
import { CURSOR_PREFLIGHT_SESSION_CONTROLS } from './agent/preflight/models.js';
import { cursorCloudEnvironmentActions, cursorCloudEnvironmentInputTypes, cursorCloudEnvironmentResources } from './agent/runtime/cloudEnvironments.js';
import { createCursorAgentRuntime } from './agent/runtime/engine.js';
import { CURSOR_AGENT_SETTINGS_CONTRIBUTION, CURSOR_BINARY_PATH_SETTING_ID } from './agent/settings.js';
import { CURSOR_CLI_NATIVE_IMPORT_EXCLUSION } from './agent/externalSessions/cliStore.js';
import { cursorExternalSessionObservation, cursorExternalSessionsContribution } from './agent/externalSessions/contribution.js';
import { CURSOR_ACCOUNT_DASHBOARD_URL, CURSOR_CLOUD_HISTORY_PURPOSE_ID, CURSOR_CLOUD_ORIGIN, CURSOR_CLOUD_SOURCE_KIND, CURSOR_CONNECTED_ACCOUNT_LAUNCH, CURSOR_NATIVE_PURPOSE_ID } from './agent/connectedAccount.js';
import { CURSOR_CLOUD_ACCOUNT_SERVICE, CURSOR_CLOUD_SESSION_PURPOSE } from './agent/cloudIdentity.js';
import { cursorConnectedAccountRuntime, cursorPortableAccountRuntime } from './connectedAccounts/runtime.js';

/** What a Cursor subscription sign-in lends: the access token, its expiry and its kind (which picks the subscription path). Never the refresh token. */
const CURSOR_SUBSCRIPTION_ACCESS_ONLY_EXPORT = { contractVersion: CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1,
  accessTokenKey: 'accessToken', expiresAtMsKey: 'expiresAtMs', metadataKeys: ['credentialKind'] } as const;

const {
  id: CURSOR_AGENT_SETTINGS_CONTRIBUTION_ID,
  ...CURSOR_AGENT_SETTINGS_DECLARATION
} = CURSOR_AGENT_SETTINGS_CONTRIBUTION;

/** The Home reads the cloud picture limits here; the App reads the same object through `ui/descriptor.ts`. */
export { CURSOR_CLOUD_UI } from './ui/cloud.js';

export const CURSOR_PLUGIN = definePlugin({
  ui: { translations: [
    { locale: 'en', resourceId: 'i18n-en' },
    { locale: 'de', resourceId: 'i18n-de' },
    { locale: 'es', resourceId: 'i18n-es' },
    { locale: 'fr', resourceId: 'i18n-fr' },
    { locale: 'it', resourceId: 'i18n-it' },
    { locale: 'pt', resourceId: 'i18n-pt' },
    { locale: 'ca', resourceId: 'i18n-ca' },
    { locale: 'ru', resourceId: 'i18n-ru' },
    { locale: 'pl', resourceId: 'i18n-pl' },
    { locale: 'ja', resourceId: 'i18n-ja' },
    { locale: 'zh-Hans', resourceId: 'i18n-zh-hans' },
    { locale: 'zh-Hant', resourceId: 'i18n-zh-hant' },
  ] },
  id: CURSOR_CLOUD_ACCOUNT_SERVICE.pluginId,
  version: '0.0.0',
  displayName: 'Cursor',
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: {
    required: [{
      id: 'cursor-workspace', capability: 'filesystem',
      reason: 'Observe the linked native session transcript.',
      scope: { locations: [{ root: 'workspace' }], access: ['read'] },
    }, {
      id: 'cursor-api-key',
      capability: 'environment',
      reason: 'Read CURSOR_API_KEY when environment-based Cursor authentication is selected.',
      scope: { keys: ['CURSOR_API_KEY'] },
    }, {
      id: 'cursor-process',
      capability: 'process',
      reason: 'Launch the user-installed Cursor Agent CLI.',
      scope: {
        executables: [
          { kind: 'systemTool', id: 'cursor-agent' },
          { kind: 'systemTool', id: 'cursor-agent-no-fallback' },
        ],
        envKeys: ['CURSOR_API_KEY', 'CURSOR_AUTH_TOKEN', 'AGENT_CLI_CREDENTIAL_STORE', 'HOME', 'USERPROFILE'],
      },
    }, {
      id: 'cursor-account-network', capability: 'network',
      reason: 'Sign in to the selected Cursor subscription and refresh its credentials.',
      scope: { targets: [{ kind: 'fixedOrigin', origin: 'https://api2.cursor.sh' }], methods: ['GET', 'POST'] },
    }, {
      id: 'cursor-cloud-history-network', capability: 'network',
      reason: 'Read cloud history with the selected Cursor API key.',
      scope: { targets: [{ kind: 'fixedOrigin', origin: CURSOR_CLOUD_ORIGIN }], methods: ['GET'] },
    }, {
      id: 'cursor-cloud-session-network', capability: 'network',
      reason: 'Start and continue Cursor Cloud Sessions with the requester’s selected API key.',
      scope: { targets: [{ kind: 'fixedOrigin', origin: CURSOR_CLOUD_ORIGIN }], methods: ['GET', 'POST'] },
    }, {
      id: CURSOR_CLOUD_SESSION_PURPOSE.purpose, capability: 'connectedAccounts',
      reason: 'List Cursor Cloud environments with the requester’s selected API key.',
      scope: { serviceRefs: [CURSOR_CLOUD_ACCOUNT_SERVICE.localId], operations: ['select', 'use'], materializationKinds: ['httpHeaders'] },
    }],
    optional: [],
  },
  connectedAccountDescriptors: {
    [CURSOR_CLOUD_ACCOUNT_SERVICE.localId]: {
      declaration: {
        title: 'Cursor',
        ui: { iconResourceId: 'agent-mark' },
        capabilities: ['usage'],
        accountQuota: true,
        requiresMachineInBrowser: true,
        authentication: {
          account: { artifactId: 'connected-account-authentication', exportName: 'activate' },
          defaultModeId: 'subscription',
          modes: [{
            // api2.cursor.sh/auth/poll omits browser CORS permission; native apps keep Account execution.
            id: 'subscription', kind: 'oauthDeviceCode', title: { key: 'plugins.cursor.text.signInWithCursor', fallback: 'Sign in with Cursor' }, scopes: [], outcomeReconciliation: 'none', browserReachability: 'unreachable',
            accessOnlyExport: CURSOR_SUBSCRIPTION_ACCESS_ONLY_EXPORT,
          }, {
            id: 'api-key', kind: 'manual', apiKey: true, title: { key: 'bundledPlugins.shared.apiKey', fallback: 'API key' },
            setup: {
              url: CURSOR_ACCOUNT_DASHBOARD_URL,
              checklist: [{ key: 'plugins.cursor.text.createAUserOrServiceApiKey', fallback: 'Create a user or service API key in [Cursor Dashboard → API Keys]. Admin keys are not supported.' }, { key: 'bundledPlugins.shared.copyTheKeyAndPasteItHere', fallback: 'Copy the key and paste it here.' }],
              createKeyTitle: { key: 'plugins.cursor.text.openCursorApiKeys', fallback: 'Open Cursor API keys' },
            },
            accountDirectSave: { fieldKeys: { token: 'apiKey' } },
            directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
            outcomeReconciliation: 'none',
            fields: [{ id: 'token', title: { key: 'plugins.cursor.text.cursorApiKey', fallback: 'Cursor API key' }, schema: { type: 'string', minLength: 1, pattern: '\\S' }, secret: true }],
          }, {
            id: 'native-import', kind: 'manual', title: { key: 'plugins.cursor.text.importCursorLogin', fallback: 'Import Cursor login' }, credentialOrigin: 'native_import', outcomeReconciliation: 'none',
            accessOnlyExport: CURSOR_SUBSCRIPTION_ACCESS_ONLY_EXPORT,
            setup: {
              url: 'https://forum.cursor.com/t/errsecitemnotfound-couldnt-find-your-saved-login-in-the-macos-keychain/167325/7',
              checklist: [
                { key: 'plugins.cursor.text.signInOnTheConnectedMachineYou', fallback: 'Sign in on the connected Machine you want to import from. On macOS, run cursor-agent login. On Linux, run AGENT_CLI_CREDENTIAL_STORE=file cursor-agent login. On Windows, set $env:AGENT_CLI_CREDENTIAL_STORE = \'file\' in PowerShell, then run cursor-agent login in that window.' },
                { key: 'plugins.cursor.text.completeTheSignInThenSelectThat', fallback: 'Complete the sign-in, then select that Machine to import the login.' },
              ],
              createKeyTitle: { key: 'plugins.cursor.text.aboutCursorCliFileStorage', fallback: 'About Cursor CLI file storage' },
            },
            fields: [{ id: 'source', title: { key: 'bundledPlugins.shared.source', fallback: 'Source' }, description: { key: 'plugins.cursor.text.requiresTheMachineWhereYouSignedIn', fallback: 'Requires the Machine where you signed in to Cursor Agent.' }, secret: false, default: 'native', schema: { type: 'string', enum: ['native'] } }],
          }],
        },
      },
      runtime: cursorConnectedAccountRuntime,
      accountRuntime: cursorPortableAccountRuntime,
    },
  },
  agents: {
    cursor: {
      declaration: {
        title: 'Cursor',
        runtime: { kind: 'custom', cloud: true },
        cli: {
          displayName: 'Cursor Agent CLI',
          executable: {
            binaryName: 'cursor-agent',
            alternativeBinaryNames: ['agent'],
            alternativeBinaryFallbackEnabledEnvVar: 'HAPPIER_CURSOR_AGENT_FALLBACK_ENABLED',
            knownUserBinDirSuffixes: ['.local/bin'],
            knownEnvironmentBinDirs: [{ envVar: 'LOCALAPPDATA', relativeDir: 'cursor-agent' }],
            sourcePreference: 'system-first',
            programPathSetting: CURSOR_BINARY_PATH_SETTING_ID,
          },
          install: {
            managed: null,
            manual: {
              kind: 'vendor_recipe',
              recipes: {
                darwin: [{ cmd: 'bash', args: ['-lc', 'curl -fsSL https://cursor.com/install | bash'] }],
                linux: [{ cmd: 'bash', args: ['-lc', 'curl -fsSL https://cursor.com/install | bash'] }],
                win32: [{
                  cmd: 'powershell.exe',
                  args: ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', "irm 'https://cursor.com/install?win32=true' | iex"],
                }],
              },
            },
            guideUrl: 'https://cursor.com/docs/cli/installation',
            docsUrl: 'https://cursor.com/docs/cli',
            stableVersionEndpoint: {
              url: 'https://cursor.com/install',
              versionPattern: 'https://downloads\\.cursor\\.com/lab/([^/]+)/',
            },
            // https://docs.grok.com/build/whats-new#how-to-update documents the standalone cursor channel.
            nativeUpdate: {
              args: ['update', '--channel', 'cursor'],
              installPaths: ['.local/share/cursor-agent', 'AppData/Local/cursor-agent'],
            },
          },
          auth: {
            support: 'status_only',
            environmentVariables: ['CURSOR_API_KEY'],
            nonInteractiveStatusProbe: true,
            loginLaunches: [],
          },
        },
        sessionModeDescriptor: AGENT_DEFINITION.sessionModeDescriptor,
        primary: 'sessions',
        connectedAccounts: [{
          purpose: CURSOR_NATIVE_PURPOSE_ID, service: CURSOR_CLOUD_ACCOUNT_SERVICE.localId, required: false,
          credentialKinds: ['token', 'oauth'], materializationKinds: ['environment'],
        }, {
          purpose: CURSOR_CLOUD_SESSION_PURPOSE.purpose, service: CURSOR_CLOUD_ACCOUNT_SERVICE.localId, required: false, sessionSource: 'cloud',
          title: 'Cursor Cloud',
          credentialKinds: ['token'], materializationKinds: ['httpHeaders'],
        }, {
          purpose: CURSOR_CLOUD_HISTORY_PURPOSE_ID, service: CURSOR_CLOUD_ACCOUNT_SERVICE.localId, required: false, sessionSource: 'cloud',
          title: { key: 'plugins.cursor.text.cloudHistory', fallback: 'Cursor Cloud history' },
          credentialKinds: ['token'], materializationKinds: ['httpHeaders'],
        }],
        catalog: {
          acpRegistryIds: [...AGENT_DEFINITION.acpRegistryIds],
          vendorResume: { support: AGENT_DEFINITION.core.resume.vendorResume },
          agentCliSystemTool: { toolId: 'cursor-agent' },
        },
        capabilities: {
          ...projectAgentCapabilitiesV2FromDefinition(AGENT_DEFINITION.core, {
            surfaces: ['externalSessions'],
            skills: {
              delivery: 'session_dir', nativeDisable: 'unsupported', liveReload: 'unsupported',
              nativeRoots: {
                user: [['.agents', 'skills'], ['.cursor', 'skills'], ['.claude', 'skills'], ['.codex', 'skills']],
                project: [['.agents', 'skills'], ['.cursor', 'skills'], ['.claude', 'skills'], ['.codex', 'skills']],
              },
            },
            sessions: {
              open: ['create', 'resume'],
              delivery: ['newTurn', 'followUp'],
              cancel: true,
              configuration: true,
              executionRunContext: { versions: [1] },
              workStateSources: [{ id: 'todos', itemKinds: ['todo'] }],
            },
          }),
          cloudModes: CURSOR_CLOUD_MODES,
        },
        surfaces: { externalSession: {
          sources: [{ sourceKind: 'cursorHome', contentSearch: true,
            nativeImportExcludedLinkData: CURSOR_CLI_NATIVE_IMPORT_EXCLUSION,
            schema: { fields: [
              { kind: 'literal', name: 'kind', value: 'cursorHome' },
              { kind: 'string', name: 'homeDir', min: 1, max: 10_000, nullish: true },
            ] },
            key: { segments: [{ kind: 'literal', value: 'cursorHome' }, { kind: 'field', field: 'homeDir' }] },
            instances: [{ kind: 'default', constants: {} }],
          }, {
            // The Cursor app (editor) store: undocumented, version-sensitive, read-only.
            sourceKind: 'cursorApp',
            schema: { fields: [
              { kind: 'literal', name: 'kind', value: 'cursorApp' },
              { kind: 'string', name: 'dataDir', min: 1, max: 10_000, nullish: true },
            ] },
            key: { segments: [{ kind: 'literal', value: 'cursorApp' }, { kind: 'field', field: 'dataDir' }] },
            instances: [{ kind: 'default', constants: {} }],
          }, {
            sourceKind: CURSOR_CLOUD_SOURCE_KIND,
            schema: { fields: [
              { kind: 'literal', name: 'kind', value: CURSOR_CLOUD_SOURCE_KIND },
              { kind: 'string', name: 'accountId', min: 1 },
            ] },
            key: { segments: [{ kind: 'literal', value: CURSOR_CLOUD_SOURCE_KIND }, { kind: 'field', field: 'accountId' }] },
            instances: [{
              kind: 'qualifiedConnectedAccounts', service: CURSOR_CLOUD_ACCOUNT_SERVICE,
              field: 'accountId', authenticationModeId: 'api-key', purpose: CURSOR_CLOUD_HISTORY_PURPOSE_ID,
              materialization: { kind: 'httpHeaders', origin: CURSOR_CLOUD_ORIGIN, headerNames: ['authorization'] },
              constants: {},
            }],
          }],
        } },
      },
      factory: createCursorAgentRuntime,
      connectedAccountLaunch: CURSOR_CONNECTED_ACCOUNT_LAUNCH,
      externalSessions: cursorExternalSessionsContribution,
      externalSessionObservation: cursorExternalSessionObservation,
      preflightSessionControls: CURSOR_PREFLIGHT_SESSION_CONTROLS,
      cliAuth: {
        detectAuthStatus: async ({ runDeclaredSystemToolCommand }) =>
          interpretCursorCliAuthCommand(await runDeclaredSystemToolCommand({
            toolId: 'cursor-agent',
            args: ['about', '--format', 'json'],
            timeoutMs: 6_000,
          })),
      },
      sessionRunnerFactory: {
        module: './agent/runtime/engine',
        export: 'createCursorAgentRuntime',
        runtimeApiVersion: 1,
        externalSessionsExport: 'cursorExternalSessionsContribution',
      },
    },
  },
  systemTools: {
    'cursor-agent': {
      title: 'Cursor Agent CLI',
      executableNames: ['cursor-agent', 'agent'],
    },
    'cursor-agent-no-fallback': {
      title: { key: 'plugins.cursor.text.cursorAgentCliWithoutLegacyAgentFallback', fallback: 'Cursor Agent CLI without legacy agent fallback' },
      executableNames: ['cursor-agent'],
    },
  },
  settings: {
    [CURSOR_AGENT_SETTINGS_CONTRIBUTION_ID]: CURSOR_AGENT_SETTINGS_DECLARATION,
  },
  actions: cursorCloudEnvironmentActions,
  inputTypes: cursorCloudEnvironmentInputTypes,
  resources: {
    'i18n-en': { kind: 'asset', path: 'assets/i18n/en.json', contentType: 'application/json' },
    'i18n-de': { kind: 'asset', path: 'assets/i18n/de.json', contentType: 'application/json' },
    'i18n-es': { kind: 'asset', path: 'assets/i18n/es.json', contentType: 'application/json' },
    'i18n-fr': { kind: 'asset', path: 'assets/i18n/fr.json', contentType: 'application/json' },
    'i18n-it': { kind: 'asset', path: 'assets/i18n/it.json', contentType: 'application/json' },
    'i18n-pt': { kind: 'asset', path: 'assets/i18n/pt.json', contentType: 'application/json' },
    'i18n-ca': { kind: 'asset', path: 'assets/i18n/ca.json', contentType: 'application/json' },
    'i18n-ru': { kind: 'asset', path: 'assets/i18n/ru.json', contentType: 'application/json' },
    'i18n-pl': { kind: 'asset', path: 'assets/i18n/pl.json', contentType: 'application/json' },
    'i18n-ja': { kind: 'asset', path: 'assets/i18n/ja.json', contentType: 'application/json' },
    'i18n-zh-hans': { kind: 'asset', path: 'assets/i18n/zh-Hans.json', contentType: 'application/json' },
    'i18n-zh-hant': { kind: 'asset', path: 'assets/i18n/zh-Hant.json', contentType: 'application/json' },

    ...cursorCloudEnvironmentResources,
    'agent-mark': { kind: 'asset', path: 'assets/agent-mark.svg', contentType: 'image/svg+xml' },
  },
});

export const PLUGIN_MANIFEST = CURSOR_PLUGIN.manifest;
