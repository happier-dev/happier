import { projectAgentCapabilitiesV2FromDefinition } from '@happier-dev/plugin-sdk/agents';
import { HAPPIER_PROFILE_IMPORT_FIELD, CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1, CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1 } from '@happier-dev/plugin-sdk/connected-accounts';
import { CODEX_CLOUD_ORIGIN, OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE } from './connectedAccounts/service.js';
import { buildQualifiedPluginContributionKey, definePlugin } from '@happier-dev/plugin-sdk';
import { OPENAI_CODEX_OAUTH_PROFILE } from './connectedAccounts/openAiCodexProfile.js';
import { CODEX_ACCOUNT_USAGE_PROVIDER_ID } from './agent/auth/services/usage/identity.js';
import { CODEX_ACCOUNT_USAGE_PLAN_METADATA } from './connectedAccounts/planLabels.js';
import type { HookHandler } from '@happier-dev/plugin-sdk/hooks';

import { AGENT_DEFINITION, AGENT_STATE_SHARING_DESCRIPTOR } from './agent/definition.js';
import { sanitizeCodexRetainedMaterializedHome } from './agent/auth/services/state/sharing/sanitizeRetainedMaterializedHome.js';
import { CODEX_ACP_MANAGED_DEPENDENCY } from './agent/installables/definition.js';
import {
  codexCliSessionCommandConfig,
  resolveCodexCliSessionExtraOptions,
} from './agent/cli/command.js';
import { detectCodexCliAuthStatus } from './agent/cli/auth/spec.js';
import { resolveCodexSessionRuntimePreferences } from './agent/lifecycle/runtimePreferences.js';
import {
  augmentCodexDaemonSpawnEnv,
  resolveCodexDaemonSpawnPrerequisites,
} from './agent/lifecycle/spawnHooks.js';
import { CODEX_PREFLIGHT_SESSION_CONTROLS } from './agent/lifecycle/preflight/sessionControls.js';
import { shouldUseCodexDeferredBootstrap } from './agent/lifecycle/deferredStartup.js';
import { readCodexMcpConfigServers } from './agent/mcp/configServers.js';
import { CODEX_PROVIDER_BINDING_ADAPTER_V1 } from './agent/providerBinding/adapter.js';
import { createCodexAgentRuntime } from './agent/runtime/factory.js';
import {
  CODEX_CLOUD_ENVIRONMENT_PURPOSE, codexCloudEnvironmentActions, codexCloudEnvironmentInputTypes,
  codexCloudEnvironmentResources,
} from './agent/runtime/cloudEnvironments.js';
import { prepareCodexConnectedAccountLaunchEnvironment, CODEX_MODEL_SOURCE_ACCOUNTS, CODEX_KEY_ENVIRONMENT_USES } from './agent/runtime/connectedAccountKeys.js';
import { CODEX_PROVIDER_OWNED_ENV_KEYS } from './agent/providerBinding/adapter.js';
import { CODEX_NATIVE_UPSTREAM_CONFIG_ENV } from './agent/providerBinding/runtimeConfig.js';
import {
  createCodexConnectedAccountNativeAuthCodec,
  createCodexConnectedServiceRuntimeAuthAdapter,
  readCodexAccountSwitchTiming,
} from './agent/auth/services/runtime/control/runtimeAuthAdapter.js';
import { verifyResumeReachableCodex } from './agent/auth/services/runtime/control/verifyResumeReachable.js';
import { resolveCodexNativeSessionLogPath } from './agent/rollout/discovery/nativeSessionLog.js';
import { reconcileCodexSharedJsonlState } from './agent/auth/services/home/sync/fixedJsonlState.js';
import { codexExternalSessionsContribution } from './agent/surfaces/sessions/external/contribution.js';
import { codexNativeImportFormats } from './agent/surfaces/sessions/external/nativeImportAdapters.js';
import { codexExternalSessionHooksContribution } from './agent/surfaces/sessions/external/externalSessionHooks.js';
import { codexExternalSessionObservationContribution } from './agent/surfaces/sessions/external/observation.js';
import { codexExternalSessionTakeoverContribution } from './agent/surfaces/sessions/external/takeover.js';
import { supportsCodexVendorResume } from './agent/surfaces/sessions/resume/support.js';
import {
  createCodexAttachArgs,
  resolveCodexAttachReachability,
  resolveCodexAttachTarget,
} from './agent/surfaces/sessions/attachDescriptor.js';
import { CODEX_AGENT_SETTINGS_CONTRIBUTION } from './agentSettings/definition.js';
import { CODEX_VOICE_PROVIDER_CONTRIBUTION_ID } from './constants.js';
import { openAiCodexConnectedAccountRuntime } from './connectedAccounts/openAiCodexNativeRuntime.js';
import {
  CODEX_WORKSPACE_ACCESS_TOKEN_ORIGIN, CODEX_WORKSPACE_ACCESS_TOKEN_PURPOSE,
  CODEX_WORKSPACE_ACCESS_TOKEN_SERVICE, codexWorkspaceAccessTokenAccount,
} from './connectedAccounts/workspaceAccessToken.js';

/**
 * What a ChatGPT sign-in lends: the access token, its expiry, the account id and the id token. The id token is a
 * signed identity assertion that can't refresh; it carries the provider email, which the lent access token can
 * already fetch. Never the refresh token.
 */
const OPENAI_CODEX_ACCESS_ONLY_EXPORT = { contractVersion: CONNECTED_ACCOUNT_ACCESS_ONLY_EXPORT_CONTRACT_V1,
  accessTokenKey: 'accessToken', expiresAtMsKey: 'expiresAtMs', metadataKeys: ['idToken', 'providerAccountId', 'lastRefreshAtMs'] } as const;


const CODEX_REALTIME_VOICE_PRIVACY_DISCLOSURE = Object.freeze({
  key: 'settingsVoice.realtimeProviders.codex.privacyDisclosure',
  fallback: 'Audio and the Codex Live conversation are sent from this device to OpenAI using WebRTC. The selected Codex session and Connected Services account run through the selected machine. OpenAI may receive bounded startup and session context and delegated Codex results so the conversation can continue and responses can be spoken. Happier’s server and relay do not carry Codex Live audio; the Happier daemon/app-server still carries signaling, session lifecycle, delegation, tools, and permission control. Provider-operated network relays may participate. Codex or OpenAI may retain developer instructions, realtime conversation material, and related diagnostics in provider-native runtime storage according to the selected account and provider policies; Happier does not delete or rewrite that provider-native data.',
});

const CODEX_AGENT_CONTRIBUTION_IDENTITY = 'codex';

const resolveCodexDaemonSpawnPrerequisitesHook: HookHandler = (event, context) =>
  resolveCodexDaemonSpawnPrerequisites(event, context);

const augmentCodexDaemonSpawnEnvHook: HookHandler = (event) =>
  augmentCodexDaemonSpawnEnv(event);

const {
  id: CODEX_AGENT_SETTINGS_CONTRIBUTION_ID,
  ...CODEX_AGENT_SETTINGS_DECLARATION
} = CODEX_AGENT_SETTINGS_CONTRIBUTION;

export const CODEX_PLUGIN = definePlugin({
  id: OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE.pluginId,
  version: '0.0.0',
  displayName: 'Codex',
  description: { key: 'plugin.codex.description', fallback: 'OpenAI Codex coding agent.' },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: {
    required: [{
      id: 'codex-workspace',
      capability: 'filesystem',
      reason: 'Use the admitted Agent workspace as the Codex process working directory.',
      scope: {
        locations: [{ root: 'workspace' }],
        access: ['read'],
      },
    }, {
      id: 'codex-process', capability: 'process', reason: 'Run Codex and read the Git origin for Cloud sessions.',
      scope: {
        executables: [
          { kind: 'systemTool', id: 'codex-cli' },
          { kind: 'systemTool', id: 'git' },
          { kind: 'managedDependency', id: 'codex-acp' },
        ],
        envKeys: ['CODEX_HOME', 'CODEX_SQLITE_HOME', ...CODEX_PROVIDER_OWNED_ENV_KEYS, CODEX_NATIVE_UPSTREAM_CONFIG_ENV,
          ...CODEX_KEY_ENVIRONMENT_USES.map(use => use.environmentKey)],
      },
    }, {
      id: 'openai-codex-oauth',
      capability: 'network',
      reason: 'Exchange and refresh OpenAI Codex OAuth credentials for the exact Connected Account.',
      scope: {
        targets: [
          { kind: 'fixedOrigin', origin: OPENAI_CODEX_OAUTH_PROFILE.authBaseUrl },
          { kind: 'connectedAccountOrigin', service: 'openai-codex' },
        ],
        methods: ['POST'],
      },
    }, {
      id: 'openai-codex-access-token',
      capability: 'network',
      reason: 'Verify the exact Codex workspace access token with OpenAI.',
      scope: {
        targets: [{ kind: 'fixedOrigin', origin: CODEX_WORKSPACE_ACCESS_TOKEN_ORIGIN }],
        methods: ['GET'],
      },
    }, {
      id: 'openai-codex-quota',
      capability: 'network',
      reason: 'Read quota and consume recovery credits for the exact OpenAI Codex Connected Account.',
      scope: {
        targets: [
          { kind: 'fixedOrigin', origin: 'https://chatgpt.com' },
          { kind: 'connectedAccountOrigin', service: 'openai-codex' },
        ],
        methods: ['GET', 'POST'],
      },
    }, {
      id: 'codex-cloud-environment-network', capability: 'network',
      reason: 'Read the saved environments for the selected Codex Cloud account.',
      scope: { targets: [{ kind: 'fixedOrigin', origin: CODEX_CLOUD_ORIGIN }], methods: ['GET'] },
    }, {
      id: CODEX_CLOUD_ENVIRONMENT_PURPOSE, capability: 'connectedAccounts',
      reason: 'List Codex Cloud environments with the requester’s selected ChatGPT account.',
      scope: { serviceRefs: [OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE.localId],
        operations: ['select', 'use'], materializationKinds: ['httpHeaders'] },
    }],
    optional: [],
  },
  connectedAccountDescriptors: {
    [OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE.localId]: {
      declaration: {
        // The account people have is ChatGPT; "Codex" stays the agent's name.
        title: 'ChatGPT',
        ui: { iconResourceId: 'agent-mark', setup: { order: 1, firstRun: true, catalogDescription: { key: 'connectedServicesSettings.catalogChatGpt', fallback: 'Plus, Pro or Team plan. Sign in with a code or a browser.' } } },
        usageIdentity: { providerId: CODEX_ACCOUNT_USAGE_PROVIDER_ID },
        capabilities: ['usage'],
        accountQuota: true,
        requiresMachineInBrowser: true,
        metadata: CODEX_ACCOUNT_USAGE_PLAN_METADATA,
        recoveryCredits: { supported: true },
        authentication: {
          account: { artifactId: 'connected-account-authentication', exportName: 'activate' },
          defaultModeId: 'oauth',
          modes: [{
            id: 'oauth',
            accessOnlyExport: OPENAI_CODEX_ACCESS_ONLY_EXPORT,
            browserReachability: 'unreachable',
            kind: 'oauthAuthorizationCode',
            title: { key: 'plugins.codex.text.signInWithChatgpt', fallback: 'Sign in with ChatGPT' },
            callbackUrl: 'http://localhost:1455/auth/callback',
            scopes: [...OPENAI_CODEX_OAUTH_PROFILE.scopes],
            pkce: 'required',
            outcomeReconciliation: 'none',
          }, {
            id: 'device',
            accessOnlyExport: OPENAI_CODEX_ACCESS_ONLY_EXPORT,
            kind: 'oauthDeviceCode',
            scopes: [...OPENAI_CODEX_OAUTH_PROFILE.scopes],
            outcomeReconciliation: 'none',
          }, {
            id: 'native-import',
            kind: 'manual',
            accessOnlyExport: OPENAI_CODEX_ACCESS_ONLY_EXPORT,
            setup: {
              url: 'https://developers.openai.com/codex/auth',
              checklist: [{ key: 'plugins.codex.text.onTheComputerYouWillImportFrom', fallback: 'On the computer you will import from, run codex login and complete the ChatGPT sign-in.' }, { key: 'plugins.codex.text.chooseThatComputerInHappierToImport', fallback: 'Choose that computer in Happier to import its saved Codex login.' }],
              command: { label: { key: 'bundledPlugins.shared.runThisOnceOnThatComputer', fallback: 'Run this once on that computer' }, value: 'codex login' },
              createKeyTitle: { key: 'plugins.codex.text.readCodexLoginInstructions', fallback: 'Read Codex login instructions' },
            },
            credentialOrigin: 'native_import',
            title: { key: 'bundledPlugins.shared.importNativeLogin', fallback: 'Import native login' },
            outcomeReconciliation: 'none',
            configuration: { scope: 'account', changeBehavior: 'reconnect', fields: [HAPPIER_PROFILE_IMPORT_FIELD] },
            fields: [{
              id: 'source',
              title: { key: 'bundledPlugins.shared.source', fallback: 'Source' },
              description: { key: 'bundledPlugins.shared.importingSharesThisNativeLoginWithHappier', fallback: 'Importing shares this native login with Happier. The native app may ask you to sign in again when Happier renews it.' },
              schema: { type: 'string', enum: ['native', 'happier-profile'] },
              secret: false,
              default: 'native',
              presentation: { control: 'select', options: [
                { value: 'native', title: { key: 'plugins.codex.text.codexLogin', fallback: 'Codex login' } },
                { value: 'happier-profile', title: { key: 'plugins.codex.text.happierCodexProfile', fallback: 'Happier Codex profile' } },
              ] },
            }],
          }],
        },
      },
      runtime: openAiCodexConnectedAccountRuntime,
    },
    [CODEX_WORKSPACE_ACCESS_TOKEN_SERVICE.localId]: {
      declaration: {
        title: { key: 'plugins.codex.text.codexWorkspaceAccessToken', fallback: 'Codex workspace access token' },
        authentication: {
          account: { artifactId: 'connected-account-authentication', exportName: 'activate' },
          defaultModeId: 'token',
          modes: [{
            id: 'token', kind: 'manual', title: { key: 'plugins.codex.text.codexWorkspaceAccessToken', fallback: 'Codex workspace access token' },
            directExport: { contractVersion: CONNECTED_ACCOUNT_DIRECT_EXPORT_CONTRACT_V1 },
            outcomeReconciliation: 'none',
            setup: {
              url: 'https://learn.chatgpt.com/docs/enterprise/access-tokens',
              checklist: [{ key: 'plugins.codex.text.createACodexAccessTokenInYour', fallback: 'Create a Codex access token in your ChatGPT Enterprise workspace.' }],
            },
            fields: [{ id: 'token', title: { key: 'plugins.codex.text.workspaceAccessToken', fallback: 'Workspace access token' }, secret: true, schema: { type: 'string', minLength: 1 } }],
          }],
        },
      },
      runtime: codexWorkspaceAccessTokenAccount.runtime,
    },
  },
  agents: {
    codex: {
      declaration: {
        title: 'Codex',
        sessionModeDescriptor: AGENT_DEFINITION.sessionModeDescriptor,
        runtime: { kind: 'custom', cloud: true },
        cli: {
          displayName: 'OpenAI Codex CLI',
          executable: {
            binaryName: 'codex',
            knownUserBinDirSuffixes: null,
            sourcePreference: 'system-first',
          },
          install: {
            managed: {
              kind: 'github_release_binary',
              githubRepo: 'openai/codex',
              binaryName: 'codex',
              assetNameByPlatform: {
                darwin: {
                  arm64: 'codex-package-aarch64-apple-darwin.tar.gz',
                  x64: 'codex-package-x86_64-apple-darwin.tar.gz',
                },
                linux: {
                  arm64: 'codex-package-aarch64-unknown-linux-musl.tar.gz',
                  x64: 'codex-package-x86_64-unknown-linux-musl.tar.gz',
                },
                win32: {
                  arm64: 'codex-package-aarch64-pc-windows-msvc.tar.gz',
                  x64: 'codex-package-x86_64-pc-windows-msvc.tar.gz',
                },
              },
              // The pinned OpenAI Codex release's canonical package layout. Keep this
              // an explicit runtime allowlist: package metadata, rg, and other
              // bundled files are not part of Happier's managed installation.
              archiveEntriesByPlatform: {
                darwin: [
                  { archivePath: 'bin/codex', destinationPath: 'bin/codex' },
                  { archivePath: 'bin/codex-code-mode-host', destinationPath: 'bin/codex-code-mode-host' },
                ],
                linux: [
                  { archivePath: 'bin/codex', destinationPath: 'bin/codex' },
                  { archivePath: 'bin/codex-code-mode-host', destinationPath: 'bin/codex-code-mode-host' },
                  { archivePath: 'codex-resources/bwrap', destinationPath: 'codex-resources/bwrap' },
                ],
                win32: [
                  { archivePath: 'bin/codex.exe', destinationPath: 'bin/codex.exe' },
                  { archivePath: 'bin/codex-code-mode-host.exe', destinationPath: 'bin/codex-code-mode-host.exe' },
                  {
                    archivePath: 'codex-resources/codex-command-runner.exe',
                    destinationPath: 'codex-resources/codex-command-runner.exe',
                  },
                  {
                    archivePath: 'codex-resources/codex-windows-sandbox-setup.exe',
                    destinationPath: 'codex-resources/codex-windows-sandbox-setup.exe',
                  },
                ],
              },
              // The verified Windows x64 package includes a 378,520,880-byte
              // executable. Use the shared expansion budget for the full archive.
              archiveExtractionLimits: {
                maxFileBytes: 384 * 1024 * 1024,
              },
            },
            manual: { kind: 'command' },
            recommendationOrder: 20,
            guideUrl: null,
            docsUrl: 'https://github.com/openai/codex',
            npmPackageName: '@openai/codex',
            // openai/codex `codex-rs/cli/src/main.rs` declares the `update` subcommand; the
            // standalone installer (`scripts/install/install.sh`) keeps its payload in
            // $CODEX_HOME/packages/standalone (default ~/.codex). A custom CODEX_HOME is not
            // attributed and stays a manual update.
            nativeUpdate: {
              args: ['update'],
              installPaths: ['.codex/packages/standalone'],
            },
          },
          auth: {
            support: 'login_terminal',
            environmentVariables: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
            nonInteractiveStatusProbe: true,
            loginLaunches: [
              { kind: 'primary', args: ['login'] },
              { kind: 'device_code', args: ['login', '--device-auth'] },
            ],
          },
          commandPolicy: AGENT_DEFINITION.commandPolicy,
        },
        primary: 'sessions',
        catalog: {
          acpRegistryIds: [...AGENT_DEFINITION.acpRegistryIds],
          vendorResume: { support: AGENT_DEFINITION.core.resume.vendorResume },
          agentCliSystemTool: { toolId: 'codex-cli' },
          resumeChecklist: { includeLoginStatus: true },
        },
        connectedAccounts: CODEX_MODEL_SOURCE_ACCOUNTS.map(({ service, ...row }) => {
          const accountSwitchTiming = readCodexAccountSwitchTiming(buildQualifiedPluginContributionKey(service));
          return {
            ...row,
            service: service.pluginId === OPENAI_CODEX_CONNECTED_ACCOUNT_SERVICE.pluginId ? service.localId : service,
            ...(accountSwitchTiming === undefined ? {} : { accountSwitchTiming }),
            materializationKinds: [...row.materializationKinds],
            credentialKinds: [...row.credentialKinds],
          };
        }),
        capabilities: projectAgentCapabilitiesV2FromDefinition(AGENT_DEFINITION.core, {
          skills: {
            delivery: 'session_dir', nativeDisable: 'supported', liveReload: 'supported', usageEvidence: 'reported',
            nativeRoots: {
              user: [['.agents', 'skills'], ['.codex', 'skills']],
              project: [['.agents', 'skills']],
              plugin: [['.codex', 'plugins', 'cache', '*', '{plugin}', '*', 'skills']],
            },
          },
          surfaces: ['externalSessions'],
          sessions: {
            stopScope: { backgroundCommands: 'ends' },
            open: ['create', 'resume'],
            functionTools: true,
            delivery: ['newTurn', 'steer'],
            cancel: true,
            configuration: true,
            workspaceWrites: 'deny',
            goals: {
              active: {
                get: true,
                clear: true,
                set: {
                  fields: ['objective', 'status', 'tokenBudget'],
                  writableStatuses: ['active', 'paused', 'complete'],
                },
              },
              inactive: {
                get: true,
                clear: true,
                set: {
                  fields: ['objective', 'status', 'tokenBudget'],
                  writableStatuses: ['active', 'paused', 'complete'],
                },
              },
              source: 'goals',
            },
            catalog: {
              active: ['vendorPlugins', 'skills'],
              inactive: ['vendorPlugins', 'skills'],
            },
            continuationVerification: { intents: ['resume', 'fork'], requirement: 'required' },
            workStateSources: [{ id: 'goals', itemKinds: ['goal'] }, { id: 'plan', itemKinds: ['todo'] }],
            startupInstructions: { versions: [1], revisionChanges: 'resume' },
            executionRunContext: { versions: [1] },
          },
        }),
        providerRequirements: {
          acceptsProtocols: ['openai-responses'],
          required: { streaming: true, toolRoundTrips: true },
          credentialSupport: {
            supportsNoAuth: true,
            apiKeyTransports: [{
              protocol: 'openai-responses',
              destination: { kind: 'httpHeader', names: 'anyValidated', formats: ['raw', 'bearer'] },
            }],
          },
          authIsolation: {
            suppressConnectedServiceIds: CODEX_MODEL_SOURCE_ACCOUNTS.map(({ service }) => buildQualifiedPluginContributionKey(service)),
            ownedEnvKeys: [...CODEX_PROVIDER_OWNED_ENV_KEYS],
          },
          materialization: 'engineConfig',
          applyPolicy: 'restart_session',
          supportsFreeformModelIds: true,
          supportsReasoningEffort: true,
          sendsUnlistedReasoningEffort: 'any_model',
        },
        surfaces: { externalSession: {
          sources: [{
            sourceKind: 'codexHome',
            nativeImportFrom: codexNativeImportFormats.map(({ agent, sourceKind }) => ({ agent, sourceKind })),
            contentSearch: true,
            schema: {
              fields: [
                { name: 'kind', kind: 'literal', value: 'codexHome' },
                { name: 'home', kind: 'enum', values: ['user', 'connectedService'] },
                { name: 'homePath', kind: 'string', min: 1, optional: true },
                { name: 'rolloutPath', kind: 'string', min: 1, optional: true },
                { name: 'connectedServiceId', kind: 'string', min: 1, optional: true },
                { name: 'connectedServiceProfileId', kind: 'string', min: 1, optional: true },
                { name: 'connectedServiceGroupId', kind: 'string', min: 1, optional: true },
              ],
              refinements: [
                { kind: 'requiresWhenEquals', field: 'connectedServiceId', when: { field: 'home', equals: 'connectedService' } },
                { kind: 'forbidsWhenEquals', fields: ['connectedServiceId', 'connectedServiceProfileId', 'connectedServiceGroupId'], when: { field: 'home', equals: 'user' } },
              ],
            },
            key: { segments: [
              { kind: 'literal', value: 'codexHome' },
              { kind: 'homeMode', field: 'home' },
              { kind: 'conditionalField', field: 'connectedServiceId', when: { field: 'home', equals: 'connectedService' } },
              { kind: 'connectedServiceScope', groupField: 'connectedServiceGroupId', profileField: 'connectedServiceProfileId', when: { field: 'home', equals: 'connectedService' } },
              { kind: 'field', field: 'homePath' },
            ] },
            instances: [
              { kind: 'default', constants: { home: 'user' } },
              {
                kind: 'connectedServiceProfiles',
                serviceId: 'openai-codex',
                constants: { home: 'connectedService' },
                fields: {
                  serviceId: 'connectedServiceId',
                  profileId: 'connectedServiceProfileId',
                },
              },
            ],
          }],
        } },
      },
      factory: createCodexAgentRuntime,
      connectedAccountLaunch: {
        prepareEnvironment: prepareCodexConnectedAccountLaunchEnvironment,
        environmentUses: CODEX_KEY_ENVIRONMENT_USES,
        environmentUnsetUses: CODEX_MODEL_SOURCE_ACCOUNTS.flatMap(({ purpose }) =>
          CODEX_PROVIDER_OWNED_ENV_KEYS.map(environmentKey => ({ purpose, environmentKey }))),
        switchContinuity: {
          continuityMode: 'hot_apply',
          supportedTransitions: [
            'native_to_connected',
            'connected_to_connected',
            'same_connected_group',
          ],
          providerStateSharingRequired: {
            supportedTransitions: ['connected_to_native'],
          },
        },
        stateSharingDescriptor: AGENT_STATE_SHARING_DESCRIPTOR,
        continuity: {
          generationApplicationScope: 'per_session_runtime',
          nativeAuthCodec: createCodexConnectedAccountNativeAuthCodec(),
          mergeSharedStateFile: reconcileCodexSharedJsonlState,
          runtimeAuthAdapter: createCodexConnectedServiceRuntimeAuthAdapter(),
          sanitizeRetainedMaterializedHome: sanitizeCodexRetainedMaterializedHome,
          verifyResumeReachable: verifyResumeReachableCodex,
          verifyLocalResumeWorkspace: async ({ vendorResumeId, cwd }) =>
            Boolean(await resolveCodexNativeSessionLogPath({ vendorResumeId, expectedWorkingDirectory: cwd })),
        },
      },
      preflightSessionControls: CODEX_PREFLIGHT_SESSION_CONTROLS,
      cliAuth: { detectAuthStatus: detectCodexCliAuthStatus },
      cliSessionCommand: {
        ...codexCliSessionCommandConfig,
        buildSessionOptions: (input) => {
          const command = resolveCodexCliSessionExtraOptions(input.parsed);
          if (!command.ok) return command;
          return {
            ok: true,
            options: {
              ...command.options,
              ...resolveCodexSessionRuntimePreferences({
                settings: input.pluginSettings.account ?? {},
                environment: input.environment,
                startOrigin: input.startOrigin,
              }),
            },
          };
        },
      },
      sessionStartup: {
        shouldUseDeferredBootstrap: shouldUseCodexDeferredBootstrap,
      },
      vendorResumeSupport: {
        supportsVendorResume: supportsCodexVendorResume,
      },
      providerBinding: CODEX_PROVIDER_BINDING_ADAPTER_V1,
      providerCliAttach: {
        resolveTarget: resolveCodexAttachTarget,
        createArgs: createCodexAttachArgs,
        resolveReachability: resolveCodexAttachReachability,
      },
      sessionRunnerFactory: {
        module: './agent/runtime/factory',
        export: 'createCodexAgentRuntime',
        runtimeApiVersion: 1,
        externalSessionsExport: 'codexExternalSessionsContribution',
      },
      externalSessions: codexExternalSessionsContribution,
      externalSessionTakeover: codexExternalSessionTakeoverContribution,
      externalSessionHooks: codexExternalSessionHooksContribution,
      externalSessionObservation: codexExternalSessionObservationContribution,
    },
  },
  voiceProviders: {
    [CODEX_VOICE_PROVIDER_CONTRIBUTION_ID]: {
      declaration: {
        title: { key: 'plugins.codex.text.codexRealtimeVoice', fallback: 'Codex Realtime Voice' },
        description: { key: 'settingsVoice.mode.codexRealtimeSubtitle', fallback: 'Speak directly with the active Codex agent session.' },
        mark: { kind: 'agent', agentId: 'codex' },
        kind: 'conversation',
        roles: [
          'conversation_stt',
          'conversation_tts',
          'realtime_conversation',
          'turn_control',
        ],
        platforms: ['web', 'ios', 'android'],
        capabilities: {
          turn: { cancelResponse: false, bargeIn: false },

        },
        execution: {
          kind: 'experimental_agent_session_realtime',
          agent: CODEX_AGENT_CONTRIBUTION_IDENTITY,
        },
        settings: {
          schemaVersion: 2,
          fields: [],
          privacyDisclosure: CODEX_REALTIME_VOICE_PRIVACY_DISCLOSURE,
          privacyFacts: {
            audioDestination: 'OpenAI',
            processor: 'Codex Live · OpenAI',
            retention: { key: 'settingsVoice.pages.privacy.servicePolicy', fallback: 'Follows your service account settings and terms.' },
          },
          connectedServicesBinding: {
            id: 'globalConnectedServices',
            title: { key: 'plugins.codex.text.codexAccount', fallback: 'Codex account' },
            description: { key: 'plugins.codex.text.connectedServiceAccountUsedByGlobalCodex', fallback: 'Connected Service account used by global Codex Voice sessions.' },
            agent: CODEX_AGENT_CONTRIBUTION_IDENTITY,
            serviceIds: ['openai-codex'],
          },
        },
        client: {
          artifactId: 'voice-runtime-web',
          exportName: 'activate',
        },
      },
    },
  },
  systemTools: {
    'codex-cli': { title: 'OpenAI Codex CLI', executableNames: ['codex'] },
    git: { title: 'Git', executableNames: ['git'], allowedArguments: ['remote', 'get-url', 'origin'] },
  },
  managedDependencies: {
    'codex-acp': {
      title: CODEX_ACP_MANAGED_DEPENDENCY.title,
      description: CODEX_ACP_MANAGED_DEPENDENCY.description,
      sources: CODEX_ACP_MANAGED_DEPENDENCY.sources,
      executable: CODEX_ACP_MANAGED_DEPENDENCY.executable,
    },
  },
  hooks: {
    'resolve-prerequisites': {
      declaration: {
        on: 'agent.resolvePrerequisites',
        filters: { agentId: 'codex' },
      },
      handler: resolveCodexDaemonSpawnPrerequisitesHook,
    },
    'augment-spawn-env': {
      declaration: {
        on: 'agent.spawnEnv.augment',
        filters: { agentId: 'codex' },
      },
      handler: augmentCodexDaemonSpawnEnvHook,
    },
  },
  mcp: {
    servers: {},
    discoverySources: {
      config: {
        declaration: { title: 'Codex MCP configuration', loadedInHappierSessions: false, metadata: { agentId: 'codex' } },
        discover: async (input, context) => {
          const detected = await readCodexMcpConfigServers({ directory: input?.directory, exec: context.services.exec });
          return {
            items: [],
            detectedServers: detected.servers,
            warnings: detected.warnings,
          };
        },
      },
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
  actions: codexCloudEnvironmentActions,
  inputTypes: codexCloudEnvironmentInputTypes,
  resources: {
    ...codexCloudEnvironmentResources,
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
  settings: {
    [CODEX_AGENT_SETTINGS_CONTRIBUTION_ID]: CODEX_AGENT_SETTINGS_DECLARATION,
  },
});

export const PLUGIN_MANIFEST = CODEX_PLUGIN.manifest;
