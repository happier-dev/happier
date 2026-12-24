import { createAntigravityAgentRuntime } from './agent/runtime/factory.js';
import { ANTIGRAVITY_PREFLIGHT_SESSION_CONTROLS } from './agent/runtime/preflight.js';
import { ANTIGRAVITY_PERMISSION_MODE_MAPPING } from './agent/runtime/permissionModes.js';
import { ANTIGRAVITY_OAUTH_PROFILE, CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1, HAPPIER_PROFILE_IMPORT_FIELD } from '@happier-dev/plugin-sdk/connected-accounts';
import { antigravityConnectedAccountRuntime } from './connectedAccounts/antigravityNativeRuntime.js';
import { ANTIGRAVITY_USAGE_MODEL_FAMILY_METADATA } from './connectedAccounts/usageModelFamilies.js';
import { antigravityAccountAuthentication } from './connectedAccounts/account.js';
import { projectAgentCapabilitiesV2FromDefinition } from '@happier-dev/plugin-sdk/agents';
import { definePlugin } from '@happier-dev/plugin-sdk';

import { antigravityExternalSessionsContribution } from './agent/cliPrint/externalSessions.js';
import { antigravityExternalSessionObservationContribution } from './agent/cliPrint/observation.js';
import { AGENT_DEFINITION } from './agent/definition.js';
import { antigravityConnectedAccountLaunch } from './agent/connectedServices/continuity.js';
import { ANTIGRAVITY_ADC_AUTH_ENV, ANTIGRAVITY_BACKEND_ID, ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV } from './agent/install/cliRuntime.js';
import { ANTIGRAVITY_CLI_SYSTEM_TOOL_ID } from './agent/systemTool.js';
import {
  GEMINI_API_KEY_ENV,
  GEMINI_CONNECTED_ACCOUNT_SERVICE,
  GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1,
} from '@happier-dev/plugin-sdk/connected-accounts';

const geminiAdc = GEMINI_SERVICE_ACCOUNT_MATERIALIZATION_V1;
const ANTIGRAVITY_ACCESS_ONLY_EXPORT = { contractVersion: CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1,
  accessTokenKey: 'accessToken', expiresAtMsKey: 'expiresAtMs', metadataKeys: ['projectId'] } as const;

export const ANTIGRAVITY_PLUGIN = definePlugin({
  id: 'happier.agent.antigravity',
  version: '0.0.0',
  displayName: 'Antigravity',
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: {
    required: [{
      id: 'antigravity-oauth', capability: 'network', reason: 'Authorize and refresh the selected Google Antigravity account.',
      scope: { targets: [
        { kind: 'fixedOrigin', origin: 'https://oauth2.googleapis.com' },
        { kind: 'fixedOrigin', origin: 'https://www.googleapis.com' },
      ], methods: ['GET', 'POST'] },
    }, {
      id: 'antigravity-external-session-transcripts',
      capability: 'filesystem',
      reason: 'Read source-qualified Antigravity CLI transcripts for External Session observation.',
      scope: {
        locations: [{ root: 'workspace' }],
        access: ['read'],
      },
    }, {
      id: 'antigravity-cli-process',
      capability: 'process',
      reason: 'Launch the user-installed Antigravity CLI through host-mediated execution.',
      scope: { executables: [{ kind: 'systemTool', id: ANTIGRAVITY_CLI_SYSTEM_TOOL_ID }],
        // HOME/USERPROFILE: quota runs top-level agy, which reads its profile only from the home directory.
        envKeys: ['GEMINI_HOME', GEMINI_API_KEY_ENV, ANTIGRAVITY_FILE_TOKEN_STORAGE_ENV, 'HOME', 'USERPROFILE',
          ANTIGRAVITY_ADC_AUTH_ENV, geminiAdc.fileEnvironmentKey, geminiAdc.vertexEnvironmentKey,
          geminiAdc.projectEnvironmentKey, geminiAdc.locationEnvironmentKey] },
    }],
    optional: [],
  },
  connectedAccountDescriptors: {
    'antigravity-account': {
      declaration: {
        title: 'Google Antigravity',
        capabilities: ['usage'],
        ui: { iconResourceId: 'agent-mark' },
        // Usage reads reach Google's account service (through the installed CLI); they run only after
        // the person turns on account status for the agent or adds the account to a pool.
        accountStatusConsent: {
          notice: { key: 'connectedServices.accountStatusConsent.googleAccountServiceNotice',
            fallback: "Reads usage from Google's account service. Google doesn't officially support third-party access to these services; enabling this is at your discretion." },
          learnMoreUrl: 'https://antigravity.google/docs/faq',
        },
        // Google's verification (accounts.google.com/signin/continue?…) and appeal (support.google.com) pages
        // carry their state in the query (observed in agy failure links).
        actionUrlOrigins: ['https://accounts.google.com', 'https://support.google.com'],
        metadata: ANTIGRAVITY_USAGE_MODEL_FAMILY_METADATA,
        authentication: {
          account: { artifactId: 'connected-account-authentication', exportName: 'activate' },
          defaultModeId: 'oauth-personal',
          modes: [{
            id: 'oauth-personal', browserReachability: 'unreachable', kind: 'oauthAuthorizationCode', title: { key: 'bundledPlugins.shared.signInWithGoogle', fallback: 'Sign in with Google' },
            callbackUrl: ANTIGRAVITY_OAUTH_PROFILE.callbackUrl,
            scopes: [...ANTIGRAVITY_OAUTH_PROFILE.scopes], pkce: 'required', outcomeReconciliation: 'none',
            allowRawAuthorizationCode: ANTIGRAVITY_OAUTH_PROFILE.allowRawAuthorizationCode,
            accessOnlyExport: ANTIGRAVITY_ACCESS_ONLY_EXPORT,
          }, {
            id: 'native-import', kind: 'manual', title: { key: 'bundledPlugins.shared.importNativeLogin', fallback: 'Import native login' }, outcomeReconciliation: 'none',
            setup: {
              url: 'https://antigravity.google/docs/cli/install/',
              checklist: [{ key: 'plugins.antigravity.text.signInToAntigravityOnTheComputer', fallback: 'Sign in to Antigravity on the computer you will import from.' }, { key: 'plugins.antigravity.text.chooseTheMatchingNativeLoginSourceAnd', fallback: 'Choose the matching native login source and that computer in Happier.' }],
              createKeyTitle: { key: 'plugins.antigravity.text.readAntigravitySignInInstructions', fallback: 'Read Antigravity sign-in instructions' },
            },
            credentialOrigin: 'native_import',
            accessOnlyExport: ANTIGRAVITY_ACCESS_ONLY_EXPORT,
            configuration: { scope: 'account', changeBehavior: 'reconnect', fields: [HAPPIER_PROFILE_IMPORT_FIELD] },
            fields: [{ id: 'source', title: { key: 'bundledPlugins.shared.nativeLoginSource', fallback: 'Native login source' }, secret: false,
              description: { key: 'plugins.antigravity.text.importingSharesThisLoginWithHappierThe', fallback: 'Importing shares this login with Happier. The native app may ask you to sign in again when Happier renews it. For an earlier Happier sign-in, choose a profile from the selected computer.' },
              schema: { type: 'string', enum: ['acp', 'cli', 'cli-file'] }, default: 'cli',
              presentation: { control: 'select', options: [
                { value: 'cli', title: { key: 'plugins.antigravity.text.antigravityCliMacosAndLinux', fallback: 'Antigravity CLI (macOS and Linux)' } },
                { value: 'cli-file', title: { key: 'plugins.antigravity.text.antigravityCliCredentialFile', fallback: 'Antigravity CLI credential file' } },
                { value: 'acp', title: { key: 'plugins.antigravity.text.earlierHappierAntigravitySignIn', fallback: 'Earlier Happier Antigravity sign-in' } },
              ] },
            }],
          }],
        },
      },
      runtime: antigravityConnectedAccountRuntime,
      accountRuntime: antigravityAccountAuthentication,
    },
  },
  agents: {
    [ANTIGRAVITY_BACKEND_ID]: {
      declaration: {
        title: 'Antigravity',
        runtime: { kind: 'custom', permissionModeMapping: ANTIGRAVITY_PERMISSION_MODE_MAPPING },
        cli: {
          displayName: 'Antigravity CLI',
          executable: {
            binaryName: 'agy',
            knownUserBinDirSuffixes: null,
            sourcePreference: 'system-first',
          },
          install: {
            managed: null,
            manual: {
              kind: 'vendor_recipe',
              recipes: {
                darwin: [{ cmd: 'bash', args: ['-lc', 'curl -fsSL https://antigravity.google/cli/install.sh | bash'] }],
                linux: [{ cmd: 'bash', args: ['-lc', 'curl -fsSL https://antigravity.google/cli/install.sh | bash'] }],
                win32: [{
                  cmd: 'powershell.exe',
                  args: [
                    '-NoProfile',
                    '-ExecutionPolicy',
                    'Bypass',
                    '-Command',
                    'irm https://antigravity.google/cli/install.ps1 | iex',
                  ],
                }],
              },
            },
            guideUrl: 'https://antigravity.google/docs/cli-install',
            docsUrl: 'https://antigravity.google/docs/cli-install',
            // Google publishes every agy release (tag = version, e.g. `1.5.18`) on this repository.
            githubReleaseRepo: 'google-antigravity/antigravity-cli',
            // `agy update` ("Update CLI" in `agy help`, 1.5.18). The official installers place the binary
            // at ~/.local/bin/agy (install.sh) and %LOCALAPPDATA%\agy\bin\agy.exe (install.ps1); agy's own
            // background updater runs only from interactive agy, so Happier-only users need this path.
            nativeUpdate: { args: ['update'], installPaths: ['.local/bin/agy', 'AppData/Local/agy/bin'] },
          },
          auth: {
            support: 'login_terminal',
            machineLoginKey: 'antigravity-cli',
            loginLaunches: [{ kind: 'primary', target: 'provider_cli', args: ['acp', '--login'] }],
          },
        },
        sessionModeDescriptor: AGENT_DEFINITION.sessionModeDescriptor,
        primary: 'sessions',
        catalog: {
          agentCliSystemTool: { toolId: ANTIGRAVITY_CLI_SYSTEM_TOOL_ID },
          acpRegistryIds: [...AGENT_DEFINITION.acpRegistryIds],
          vendorResume: { support: AGENT_DEFINITION.core.resume.vendorResume },
        },
        connectedAccounts: [{
          purpose: 'model_upstream',
          service: 'antigravity-account',
          required: false,
          materializationKinds: ['files', 'environment'],
          credentialKinds: ['oauth'],
        }, {
          purpose: 'gemini-api-key',
          service: GEMINI_CONNECTED_ACCOUNT_SERVICE,
          required: false,
          materializationKinds: ['environment', 'files'],
          credentialKinds: ['token'],
        }],
        capabilities: projectAgentCapabilitiesV2FromDefinition(AGENT_DEFINITION.core, {
          skills: { delivery: 'none', nativeDisable: 'unsupported', liveReload: 'unsupported',
            // agy reads ~/.gemini skills first, then the portable ~/.agents/skills.
            nativeRoots: {
              user: [['.gemini', 'config', 'skills'], ['.gemini', 'antigravity-cli', 'skills'], ['.agents', 'skills']],
              project: [['.gemini', 'skills'], ['.agents', 'skills'], ['.agent', 'skills']],
            } },
          surfaces: ['externalSessions'],
          sessions: {
            open: ['create', 'resume'],
            delivery: ['newTurn', 'steer'],
            cancel: true,
            configuration: true,
            executionRunContext: { versions: [1] },
          },
        }),
        surfaces: {
          externalSession: {
            externalLinkedTakeover: { writerSafety: 'unsupported' },
            sources: [{
              sourceKind: 'antigravityCliPrint',
              contentSearch: true,
              schema: {
                fields: [
                  { kind: 'literal', name: 'kind', value: 'antigravityCliPrint' },
                  { kind: 'string', name: 'brainDir', min: 1, max: 10_000, nullish: true },
                  { kind: 'string', name: 'conversationId', min: 1, max: 2_000, nullish: true },
                  { kind: 'string', name: 'sourceRevision', min: 1, max: 10_000, nullish: true },
                ],
              },
              key: {
                segments: [
                  { kind: 'literal', value: 'antigravityCliPrint' },
                  { kind: 'field', field: 'brainDir' },
                ],
              },
              instances: [{ kind: 'default', constants: {} }],
            }],
          },
        },
      },
      factory: createAntigravityAgentRuntime,
      sessionRunnerFactory: {
        module: './agent/runtime/factory', export: 'createAntigravityAgentRuntime',
        runtimeApiVersion: 1, externalSessionsExport: 'antigravityExternalSessionsContribution',
      },
      connectedAccountLaunch: antigravityConnectedAccountLaunch,
      preflightSessionControls: ANTIGRAVITY_PREFLIGHT_SESSION_CONTROLS,
      externalSessions: antigravityExternalSessionsContribution,
      externalSessionObservation: antigravityExternalSessionObservationContribution,
    },
  },
  systemTools: {
    [ANTIGRAVITY_CLI_SYSTEM_TOOL_ID]: {
      title: 'Antigravity CLI',
      executableNames: ['agy'],
    },
  },
  // Plugin-owned copy for the declared account-status consent notice.
  ui: {
    translations: [
      { locale: 'en', resourceId: 'i18n-en' },
      { locale: 'ca', resourceId: 'i18n-ca' },
      { locale: 'de', resourceId: 'i18n-de' },
      { locale: 'es', resourceId: 'i18n-es' },
      { locale: 'fr', resourceId: 'i18n-fr' },
      { locale: 'it', resourceId: 'i18n-it' },
      { locale: 'ja', resourceId: 'i18n-ja' },
      { locale: 'pl', resourceId: 'i18n-pl' },
      { locale: 'pt', resourceId: 'i18n-pt' },
      { locale: 'ru', resourceId: 'i18n-ru' },
      { locale: 'zh-Hans', resourceId: 'i18n-zh-hans' },
      { locale: 'zh-Hant', resourceId: 'i18n-zh-hant' },
    ],
  },
  resources: {
    'agent-mark': { kind: 'asset', path: 'assets/agent-mark.svg', contentType: 'image/svg+xml' },
    'i18n-en': { kind: 'asset', path: 'assets/i18n/en.json', contentType: 'application/json' },
    'i18n-ca': { kind: 'asset', path: 'assets/i18n/ca.json', contentType: 'application/json' },
    'i18n-de': { kind: 'asset', path: 'assets/i18n/de.json', contentType: 'application/json' },
    'i18n-es': { kind: 'asset', path: 'assets/i18n/es.json', contentType: 'application/json' },
    'i18n-fr': { kind: 'asset', path: 'assets/i18n/fr.json', contentType: 'application/json' },
    'i18n-it': { kind: 'asset', path: 'assets/i18n/it.json', contentType: 'application/json' },
    'i18n-ja': { kind: 'asset', path: 'assets/i18n/ja.json', contentType: 'application/json' },
    'i18n-pl': { kind: 'asset', path: 'assets/i18n/pl.json', contentType: 'application/json' },
    'i18n-pt': { kind: 'asset', path: 'assets/i18n/pt.json', contentType: 'application/json' },
    'i18n-ru': { kind: 'asset', path: 'assets/i18n/ru.json', contentType: 'application/json' },
    'i18n-zh-hans': { kind: 'asset', path: 'assets/i18n/zh-Hans.json', contentType: 'application/json' },
    'i18n-zh-hant': { kind: 'asset', path: 'assets/i18n/zh-Hant.json', contentType: 'application/json' },
  },
});

export const PLUGIN_MANIFEST = ANTIGRAVITY_PLUGIN.manifest;
