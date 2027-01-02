import { PI_PROVIDER_BINDING_ADAPTER, PI_PROVIDER_OWNED_ENV_KEYS } from './agent/providerBinding.js';
import { buildQualifiedPluginContributionKey } from '@happier-dev/plugin-sdk';
import { projectAgentCapabilitiesV2FromDefinition } from '@happier-dev/plugin-sdk/agents';
import { definePlugin } from '@happier-dev/plugin-sdk';
import { ANTHROPIC_NATIVE_CREDENTIAL_TRANSPORTS_V1, OPENAI_RESPONSES_BEARER_TRANSPORT_V1 } from '@happier-dev/plugin-sdk/providers';

import {
  PI_ANTHROPIC_REQUEST_AUTH_PURPOSE_ID,
  PI_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID,
} from './agent/auth/services/requestAuth/purposes.js';
import {
  PI_ANTHROPIC_API_KEY_PURPOSE_ID,
  PI_OPENAI_API_KEY_PURPOSE_ID,
  PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES,
} from './agent/auth/services/qualifiedPurposes.js';
import { AGENT_DEFINITION, AGENT_STATE_SHARING_DESCRIPTOR } from './agent/definition.js';
import { PI_PREFLIGHT_SESSION_CONTROLS } from './agent/preflight/models.js';
import { createPiConnectedServiceRuntimeAuthAdapter } from './agent/connectedServices/runtimeAuthAdapter.js';
import { verifyResumeReachablePi } from './agent/connectedServices/reachability.js';
import { PI_REQUEST_AUTH_USES } from './agent/auth/services/requestAuth/purposes.js';
import { findNewestPiSessionInFolder, piExternalSessionsContribution } from './agent/externalSessions/contribution.js';
import { piExternalSessionObservationContribution } from './agent/externalSessions/observation.js';
import { piExternalSessionTakeoverContribution } from './agent/externalSessions/takeover.js';
import {
  PI_CREDENTIAL_ENV_KEYS,
  PI_DIRECT_AUTH_ENV_KEYS,
  PI_LAUNCH_ENV_KEYS,
  PI_NATIVE_TERMINAL_ENV,
  PI_NATIVE_TERMINAL_LANGUAGE_ENV,
  resolvePiSessionRuntimePreferences,
} from './agent/launchEnvironment.js';
import { piTerminalAttach } from './agent/runtime/terminal/attachDescriptor.js';
import { readPiTerminalNoticeLanguage, readPiTerminalNotices } from './agent/runtime/terminal/notices.js';
import { createPiAgentRuntime } from './agent/runtime/engine.js';
import { PI_AGENT_SETTINGS_CONTRIBUTION, PI_NATIVE_TERMINAL_SETTING } from './agentSettings/definition.js';


export {
  PI_ANTHROPIC_API_KEY_PURPOSE_ID,
  PI_ANTHROPIC_REQUEST_AUTH_PURPOSE_ID,
  PI_OPENAI_API_KEY_PURPOSE_ID,
  PI_OPENAI_CODEX_REQUEST_AUTH_PURPOSE_ID,
};

const {
  id: PI_AGENT_SETTINGS_CONTRIBUTION_ID,
  ...PI_AGENT_SETTINGS_DECLARATION
} = PI_AGENT_SETTINGS_CONTRIBUTION;

export const PI_PLUGIN = definePlugin({
  id: 'happier.agent.pi',
  version: '0.0.0',
  displayName: 'Pi',
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: {
    required: [{
      id: 'pi-workspace',
      capability: 'filesystem',
      reason: 'Use the admitted Agent workspace as the Pi process working directory.',
      scope: {
        locations: [{ root: 'workspace' }],
        access: ['read'],
      },
    }, {
      id: 'pi-process',
      capability: 'process',
      reason: 'Launch the Pi coding-agent CLI through the host execution service.',
      scope: {
        executables: [{ kind: 'systemTool', id: 'pi-cli' }],
        envKeys: [...PI_LAUNCH_ENV_KEYS],
      },
    }],
    optional: [],
  },
  agents: {
    pi: {
      declaration: {
        title: 'Pi',
        runtime: { kind: 'custom' },
        cli: {
          displayName: 'Pi Coding Agent CLI',
          commandPolicy: { sessionFlags: ['-c', '--continue'] },
          executable: {
            binaryName: 'pi',
            knownUserBinDirSuffixes: ['.pi/agent/bin'],
            knownEnvironmentBinDirs: [{ envVar: 'PI_CODING_AGENT_DIR', relativeDir: 'bin' }],
            sourcePreference: 'system-first',
          },
          install: {
            managed: {
              kind: 'managed_package',
              packageName: '@earendil-works/pi-coding-agent',
              binaryName: 'pi',
            },
            manual: { kind: 'command' },
            guideUrl: 'https://github.com/badlogic/pi-mono',
            docsUrl: null,
          },
          auth: {
            support: 'status_only',
            environmentVariables: [...PI_CREDENTIAL_ENV_KEYS],
            missingCredentialState: 'unknown',
            loginLaunches: [],
          },
        },
        sessionModeDescriptor: AGENT_DEFINITION.sessionModeDescriptor,
        primary: 'sessions',
        catalog: {
          acpRegistryIds: [...AGENT_DEFINITION.acpRegistryIds],
          vendorResume: { support: AGENT_DEFINITION.core.resume.vendorResume },
          agentCliSystemTool: { toolId: 'pi-cli' },
        },
        connectedAccounts: PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES.map((declaration) => ({
          purpose: declaration.purpose,
          service: { ...declaration.service },
          nativeModelIdPrefix: `${declaration.native.providerId}/`,
          ...('requestAuth' in declaration ? { accountSwitchTiming: 'turn_end' as const } : {}),
          materializationKinds: [...declaration.materializationKinds],
          credentialKinds: [...declaration.credentialKinds],
        })),
        providerRequirements: {
          supportsReasoningEffort: true,
          sendsUnlistedReasoningEffort: 'reasoning_models',
          acceptsProtocols: ['openai-responses', 'anthropic', 'openai-chat'],
          required: { streaming: true, toolRoundTrips: true },
          credentialSupport: {
            supportsNoAuth: true,
            noAuthProtocols: ['openai-chat'],
            apiKeyTransports: [
              OPENAI_RESPONSES_BEARER_TRANSPORT_V1,
              ...Object.values(ANTHROPIC_NATIVE_CREDENTIAL_TRANSPORTS_V1),
              { protocol: 'openai-chat', destination: { kind: 'httpHeader', names: ['authorization'], formats: ['bearer'] } },
            ],
          },
          authIsolation: {
            suppressConnectedServiceIds: PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES.map(row => buildQualifiedPluginContributionKey(row.service)),
            ownedEnvKeys: [...PI_PROVIDER_OWNED_ENV_KEYS],
            // A native launch profile can supply these keys. A custom Provider binding clears them.
            optionalOwnedEnvKeys: [...PI_DIRECT_AUTH_ENV_KEYS],
          },
          materialization: 'configFile',
          applyPolicy: 'restart_session',
          supportsFreeformModelIds: true,
        },
        capabilities: projectAgentCapabilitiesV2FromDefinition(AGENT_DEFINITION.core, {
          skills: {
            delivery: 'session_dir', nativeDisable: 'unsupported', liveReload: 'unsupported',
            nativeRoots: {
              user: [['.pi', 'agent', 'skills'], ['.agents', 'skills']],
              project: [['.pi', 'skills'], ['.agents', 'skills']],
            },
          },
          surfaces: ['externalSessions'],
          sessions: {
            open: ['create', 'resume'],
            delivery: ['newTurn', 'steer', 'followUp'],
            startupInstructions: { versions: [1], revisionChanges: 'resume' },
            cancel: true,
            configuration: true,
            workspaceWrites: 'deny',
            executionRunContext: { versions: [1] },
          },
        }),
        surfaces: {
          externalSession: {
            sources: [{
              sourceKind: 'piAgentDir',
              contentSearch: true,
              schema: {
                fields: [
                  { kind: 'literal', name: 'kind', value: 'piAgentDir' },
                  { kind: 'string', name: 'agentDir', min: 1, max: 10_000, nullish: true },
                  { kind: 'string', name: 'sessionsRoot', min: 1, max: 10_000, nullish: true },
                  // Resolved carrier, not a logical source identity: `resolveLinkIdentity`
                  // pins the exact session file it verified inside the session root and
                  // every later read path (`pageTranscript`, `readAfterTranscript`,
                  // observation, takeover) reads it back off the source the host persisted
                  // and revalidates. It is deliberately absent from `key.segments`, so two
                  // sources differing only by session file keep one source identity.
                  { kind: 'string', name: 'sessionFile', min: 1, max: 10_000, nullish: true },
                ],
              },
              key: {
                segments: [
                  { kind: 'literal', value: 'piAgentDir' },
                  { kind: 'field', field: 'agentDir' },
                  { kind: 'field', field: 'sessionsRoot' },
                ],
              },
              instances: [{ kind: 'default', constants: {} }, {
                kind: 'agentSettingOverride',
                settingId: 'piAgentDir',
                field: 'agentDir',
                normalization: 'configuredPath',
                constants: {},
              }],
            }],
          },
        },
      },
      factory: createPiAgentRuntime,
      providerBinding: PI_PROVIDER_BINDING_ADAPTER,
      connectedAccountLaunch: {
        fileEnvironmentUses: PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES.flatMap(row =>
          'serviceAccount' in row.native ? [{
            purpose: row.purpose, fileId: row.native.serviceAccount.fileId, environmentKey: row.native.serviceAccount.environmentKey,
          }] : []),
        environmentUnsetUses: PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES.flatMap(row =>
          'serviceAccount' in row.native ? [{ purpose: row.purpose, environmentKey: row.native.serviceAccount.environmentKey }] : []),
        environmentUses: PI_QUALIFIED_CONNECTED_ACCOUNT_PURPOSES.flatMap(row =>
          'environmentKeys' in row.native ? row.native.environmentKeys.map(environmentKey => ({
            purpose: row.purpose, environmentKey,
          })) : []),
        switchContinuity: {
          continuityMode: 'restart_same_home',
          supportedTransitions: ['connected_to_connected'],
          providerStateSharingRequired: {
            supportedTransitions: ['native_to_connected', 'connected_to_native', 'connected_to_connected'],
          },
        },
        requestAuthUses: PI_REQUEST_AUTH_USES,
        stateSharingDescriptor: AGENT_STATE_SHARING_DESCRIPTOR,
        continuity: {
          runtimeAuthAdapter: createPiConnectedServiceRuntimeAuthAdapter(),
          verifyResumeReachable: verifyResumeReachablePi,
        },
      },
      preflightSessionControls: PI_PREFLIGHT_SESSION_CONTROLS,
      providerCliAttach: piTerminalAttach,
      cliSessionCommand: {
        sessionRuntimeId: 'pi',
        accountSettingsAgentId: 'pi',
        buildSessionOptions: async ({ parsed, settings, pluginSettings, environment, startOrigin }) => {
          const preferences = resolvePiSessionRuntimePreferences({
            settings: pluginSettings.account ?? {},
            environment,
            cwd: parsed.directory,
          });
          const nativeTerminal = pluginSettings.account?.[PI_NATIVE_TERMINAL_SETTING] === true;
          const options = nativeTerminal && startOrigin === 'terminal' ? {
            ...preferences,
            startingMode: parsed.startingMode ?? 'terminal',
            environmentVariables: {
              ...preferences.environmentVariables,
              [PI_NATIVE_TERMINAL_ENV]: '1',
              [PI_NATIVE_TERMINAL_LANGUAGE_ENV]: readPiTerminalNoticeLanguage(settings.preferredLanguage),
            },
          } : nativeTerminal ? {
            ...preferences,
            startNotice: readPiTerminalNotices(settings.preferredLanguage).noTerminal,
          } : preferences;
          const typedAt = parsed.agentArgs.indexOf('--');
          const flags = typedAt < 0 ? parsed.agentArgs : parsed.agentArgs.slice(0, typedAt);
          const continues = flags.some((arg) => arg === '--continue' || arg === '-c');
          if (!continues || parsed.resume || !parsed.directory) return { ok: true, options };
          const { directory, sessionId } = await findNewestPiSessionInFolder({
            cwd: parsed.directory,
            env: { ...environment, ...options.environmentVariables },
          });
          if (sessionId) return { ok: true, options: { ...options, resume: sessionId } };
          if (nativeTerminal && startOrigin !== 'terminal') return { ok: true, options };
          return { ok: true, options: { ...options, startNotice: `No previous Pi session in ${directory}; starting a new one.` } };
        },
      },
      sessionRunnerFactory: {
        module: './agent/runtime/engine',
        export: 'createPiAgentRuntime',
        runtimeApiVersion: 1,
        externalSessionsExport: 'piExternalSessionsContribution',
      },
      externalSessions: piExternalSessionsContribution,
      externalSessionTakeover: piExternalSessionTakeoverContribution,
      externalSessionObservation: piExternalSessionObservationContribution,
    },
  },
  systemTools: {
    'pi-cli': { title: { key: 'plugins.pi.text.piCodingAgentCli', fallback: 'Pi coding-agent CLI' }, executableNames: ['pi'] },
  },
  hooks: {},
  settings: {
    [PI_AGENT_SETTINGS_CONTRIBUTION_ID]: PI_AGENT_SETTINGS_DECLARATION,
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

export const PLUGIN_MANIFEST = PI_PLUGIN.manifest;
