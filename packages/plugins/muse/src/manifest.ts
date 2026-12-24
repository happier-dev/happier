import { definePlugin } from '@happier-dev/plugin-sdk';
import { projectAgentCapabilitiesV2FromDefinition } from '@happier-dev/plugin-sdk/agents';
import { MUSE_ACCOUNT_SERVICE_ID, MUSE_NATIVE_PURPOSE, museAccountDescriptor, museNativeConnectedAccountPurpose } from './connectedAccounts/declarations.js';
import { museAccountNativeRuntimeDefinition } from './connectedAccounts/museAccountNativeRuntime.js';
import { museStateSharingDescriptor } from './agent/auth/services/stateSharing.js';
import { MUSE_PREFLIGHT_SESSION_CONTROLS } from './agent/catalog.js';
import { museCliSupport, MUSE_DIRECT_AUTH_ENV_KEYS, MUSE_LAUNCH_ENV_KEYS } from './agent/cli.js';
import { MUSE_AGENT } from './agent/definition.js';
import { createMuseAgentRuntime } from './agent/runtime.js';
import { museExternalSessionsContribution } from './agent/externalSessions.js';
import { verifyMuseResumeReachable } from './agent/resumeReachability.js';

/** Native execution and account operations run on the selected Machine. */
export const MUSE_PLUGIN = definePlugin({
  id: 'happier.agent.muse',
  version: '0.0.0',
  displayName: 'Muse',
  description: { key: 'plugin.muse.description', fallback: 'Muse coding agent.' },
  brand: { iconResourceId: 'brand-icon', monochrome: true },
  resources: {
    'brand-icon': { kind: 'asset', path: 'assets/icon.png', contentType: 'image/png' },
    'i18n-en': { kind: 'asset', path: 'assets/i18n/en.json', contentType: 'application/json' },
    'i18n-ru': { kind: 'asset', path: 'assets/i18n/ru.json', contentType: 'application/json' },
    'i18n-pl': { kind: 'asset', path: 'assets/i18n/pl.json', contentType: 'application/json' },
    'i18n-es': { kind: 'asset', path: 'assets/i18n/es.json', contentType: 'application/json' },
    'i18n-fr': { kind: 'asset', path: 'assets/i18n/fr.json', contentType: 'application/json' },
    'i18n-it': { kind: 'asset', path: 'assets/i18n/it.json', contentType: 'application/json' },
    'i18n-pt': { kind: 'asset', path: 'assets/i18n/pt.json', contentType: 'application/json' },
    'i18n-ca': { kind: 'asset', path: 'assets/i18n/ca.json', contentType: 'application/json' },
    'i18n-de': { kind: 'asset', path: 'assets/i18n/de.json', contentType: 'application/json' },
    'i18n-zh-hans': { kind: 'asset', path: 'assets/i18n/zh-Hans.json', contentType: 'application/json' },
    'i18n-zh-hant': { kind: 'asset', path: 'assets/i18n/zh-Hant.json', contentType: 'application/json' },
    'i18n-ja': { kind: 'asset', path: 'assets/i18n/ja.json', contentType: 'application/json' },
  },
  entrypoints: { daemon: './.happier-plugin-build/daemon.js' },
  hostAccess: {
    required: [{
      id: 'muse-workspace', capability: 'filesystem',
      reason: 'Use the admitted Agent workspace as the Muse process working directory.',
      scope: { locations: [{ root: 'workspace' }], access: ['read'] },
    }, {
      id: 'muse-process', capability: 'process',
      reason: 'Launch the Muse CLI through the host execution service.',
      scope: { executables: [{ kind: 'systemTool', id: 'muse-cli' }], envKeys: [...MUSE_LAUNCH_ENV_KEYS] },
    }, {
      id: 'muse-account-network', capability: 'network',
      reason: 'Connect the selected Meta account for Muse.',
      scope: { targets: [
        { kind: 'fixedOrigin', origin: 'https://auth.meta.com' },
        { kind: 'fixedOrigin', origin: 'https://api.meta.ai' },
      ], methods: ['POST'] },
    }],
    optional: [],
  },
  connectedAccountDescriptors: {
    [MUSE_ACCOUNT_SERVICE_ID]: {
      declaration: museAccountDescriptor,
      runtime: museAccountNativeRuntimeDefinition,
    },
  },
  agents: {
    muse: {
      declaration: {
        title: 'Muse',
        runtime: { kind: 'custom' },
        cli: museCliSupport,
        sessionModeDescriptor: MUSE_AGENT.sessionModeDescriptor,
        primary: 'sessions',
        catalog: {
          vendorResume: { support: MUSE_AGENT.core.resume.vendorResume },
          agentCliSystemTool: { toolId: 'muse-cli' },
        },
        connectedAccounts: [museNativeConnectedAccountPurpose],
        capabilities: projectAgentCapabilitiesV2FromDefinition(MUSE_AGENT.core, {
          surfaces: ['externalSessions'],
          sessions: { open: ['create', 'resume'], delivery: ['newTurn', 'steer'], cancel: true, configuration: true,
            workspaceWrites: 'deny',
            forkWorkspace: 'source',
            catalog: { active: ['skills'], inactive: ['skills'] },
            executionRunContext: { versions: [1] } },
        }),
        surfaces: {
          externalSession: {
            externalLinkedTakeover: { writerSafety: 'unsupported' },
            sources: [{
              sourceKind: 'museNative',
              schema: { fields: [
                { kind: 'literal', name: 'kind', value: 'museNative' },
                { kind: 'string', name: 'museHome', min: 1, nullish: true },
              ] },
              key: { segments: [{ kind: 'literal', value: 'museNative' }, { kind: 'field', field: 'museHome' }] },
              instances: [{ kind: 'default', constants: {} }],
            }],
          },
        },
      },
      factory: createMuseAgentRuntime,
      connectedAccountLaunch: {
        switchContinuity: {
          continuityMode: 'restart_same_home',
          supportedTransitions: ['connected_to_connected', 'same_connected_group'],
        },
        continuity: { verifyResumeReachable: verifyMuseResumeReachable },
        stateSharingDescriptor: museStateSharingDescriptor,
        // Catalog and Sessions share the selected key and retained native OAuth file.
        environmentUses: MUSE_DIRECT_AUTH_ENV_KEYS.map(environmentKey => ({ purpose: MUSE_NATIVE_PURPOSE, environmentKey })),
        environmentUnsetUses: MUSE_DIRECT_AUTH_ENV_KEYS.map(environmentKey => ({ purpose: MUSE_NATIVE_PURPOSE, environmentKey })),
      },
      preflightSessionControls: MUSE_PREFLIGHT_SESSION_CONTROLS,
      cliSessionCommand: {
        sessionRuntimeId: MUSE_AGENT.id,
        accountSettingsAgentId: MUSE_AGENT.id,
        buildSessionOptions: () => ({ ok: true as const, options: {} }),
      },
      sessionRunnerFactory: { module: './agent/runtime', export: 'createMuseAgentRuntime', runtimeApiVersion: 1,
        externalSessionsExport: 'museExternalSessionsContribution' },
      externalSessions: museExternalSessionsContribution,
    },
  },
  systemTools: { 'muse-cli': { title: 'Muse CLI', executableNames: ['muse'] } },
  hooks: {},
  settings: {},
  ui: { translations: [
    { locale: 'en', resourceId: 'i18n-en' },
    { locale: 'ru', resourceId: 'i18n-ru' },
    { locale: 'pl', resourceId: 'i18n-pl' },
    { locale: 'es', resourceId: 'i18n-es' },
    { locale: 'fr', resourceId: 'i18n-fr' },
    { locale: 'it', resourceId: 'i18n-it' },
    { locale: 'pt', resourceId: 'i18n-pt' },
    { locale: 'ca', resourceId: 'i18n-ca' },
    { locale: 'de', resourceId: 'i18n-de' },
    { locale: 'zh-Hans', resourceId: 'i18n-zh-hans' },
    { locale: 'zh-Hant', resourceId: 'i18n-zh-hant' },
    { locale: 'ja', resourceId: 'i18n-ja' },
  ] },
});

export const PLUGIN_MANIFEST = MUSE_PLUGIN.manifest;
