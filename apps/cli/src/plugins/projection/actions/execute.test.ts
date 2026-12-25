import { resolveExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createResolvedContributionRegistry } from '@/plugins/projection/registry/createResolvedContributionRegistry';
import { unexpectedProjectNativeAdapterResolution } from "@/plugins/testkit/unexpectedProjectNativeAdapterResolution";
import { unexpectedCaptureSourceResolution } from "@/plugins/testkit/unexpectedCaptureSourceResolution";
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it, vi } from 'vitest';

import { accountSettingsParse, createActionExecutor, formatQualifiedPluginActionId, normalizeActionsSettingsV1, type PluginActionContributionV2 } from '@happier-dev/protocol';
import { createAuthoredAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { createPluginManifestV2Fixture } from '@/plugins/testkit/manifestV2Fixture';
import { createCommittedContributedActionInvoker } from '@/plugins/runtime/invocation/actions/createCommittedContributedActionDeps';
import { createUnavailableActionTransportDeps } from '@/testkit/actionTransportDeps';
import type {
  ResolvedActionContribution,
  ResolvedActionDefinition,
  ResolvedContributionRegistry,
} from '@/plugins/projection/registry/types';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/resolveExecutablePluginRuntimeRegistry';
import { createTargetActionHostBindingResolver } from '@/plugins/runtime/hostAccess/resolve';
import { createUnavailablePluginServicesFactory } from '@/plugins/runtime/invocation/services/factory';
import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createPluginActionCallerMaterializationFixture } from '@/plugins/runtime/invocation/services/actionCaller.testkit';
import { createManagedPluginSourceCustody } from '@/plugins/runtime/lifecycle/contributions/runtimeIdentity.testkit';
import { createPluginRuntimeOccurrenceId } from '@/plugins/runtime/runtimeSlots';
import { createProductionPluginInvocationServiceOwners } from '@/plugins/runtime/invocation/services/production';
import { createTargetActionInvocationRegistry as createTargetActionInvocationRegistryBase } from '@/plugins/runtime/invocation/targetActionRegistry';
import type { TargetActionInvocationRegistration } from '@/plugins/runtime/invocation/targetActionRegistry';
import type { TargetActionCurrentIntentRequest } from '@/plugins/runtime/invocation/actionExecutor';
import {
  resetActiveAccountSettingsSnapshotForTests,
  setActiveAccountSettingsSnapshot,
} from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { executeContributedAction } from '@/plugins/runtime/invocation/actions/executeContributedAction';
import { createDaemonPluginActionExecutor } from '@/session/actions/createDaemonPluginActionExecutor';
import { createClientActionMachineRpcExecutor } from '@/plugins/runtime/invocation/actions/clientActionMachineRpc';
import { ApiMachineClient } from '@/api/apiMachine';
import { createApiSessionSocketStub } from '@/testkit/backends/apiSessionSocketHarness';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { RPC_ERROR_CODES } from '@happier-dev/protocol/rpcErrors';
import { UiContributedActionExecuteRequestV1Schema } from '@happier-dev/protocol/plugins/actions/clientInvocationV1';
import { pluginActionRequiresPresentUserIntent } from '@happier-dev/protocol/plugins/actions/invocation';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { CHANNELS_PLUGIN, CHANNELS_PROVIDER_POINT_REF, PLUGIN_MANIFEST as CHANNELS_MANIFEST } from '@happier-dev/plugins-channels/manifest';
import { activate as activateTelegram, PLUGIN_MANIFEST as TELEGRAM_MANIFEST } from '@happier-dev/plugins-channel-telegram';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { loadCurrentBundledPluginLocatorResult } from '@/plugins/projection/registry/builtIn/locators';
import { projectLoadedPluginContributes } from '@/plugins/projection/registry/fullProjection';
import { normalizePluginManifestV2 } from '@/plugins/manifest/normalize';
import { createHostContributedActionInvoker } from '@/plugins/runtime/invocation/actions/hostContributedActionInvoker';
import type { InvokeContributedAction } from '@/plugins/runtime/invocation/services/actions';
import { arePluginMachineMaterializationRefsEqual } from '@happier-dev/protocol/machines/administration/pluginMachineExecutionOriginV1';
import { channelsTargetedContributionServices } from '../../../../../../packages/plugins/channels/src/testkit/operationOnlyTargetedContributionsFixture';

type SafeResolvedActionContribution = Omit<ResolvedActionContribution, 'definition'> & Readonly<{
  definition: Extract<ResolvedActionDefinition, Readonly<{ dangerLevel: 'safe' }>>;
}>;

function physicalActionPlugin(params: Readonly<{
  pluginId?: string;
  action: PluginActionContributionV2;
  handlerBody: string;
}>) {
  return {
    manifest: createPluginManifestV2Fixture({
      id: params.pluginId ?? 'acme.action.plugin',
      contributes: { actions: [params.action] },
    }),
    files: {
      'daemon.mjs': [
        'let invocationCount = 0;',
        'export function readInvocationCount() { return invocationCount; }',
        'export function activate(api) {',
        `  api.actions.register(${JSON.stringify(params.action.id)}, async (input, context) => {`,
        '    invocationCount += 1;',
        params.handlerBody,
        '  });',
        '}',
      ].join('\n'),
    },
  };
}

function readPhysicalInvocationCount(
  fixture: Awaited<ReturnType<typeof createAuthoredAdmittedPluginRuntimeFixture>>,
  pluginId = 'acme.action.plugin',
) {
  const readCount = fixture.modulesByPluginId.get(pluginId)?.readInvocationCount;
  if (typeof readCount !== 'function') throw new Error('Physical Action fixture has no invocation counter');
  return readCount();
}

const fixtureOccurrenceIds = new Map<string, ReturnType<typeof createPluginRuntimeOccurrenceId>>();

function readFixtureOccurrenceId(pluginId: string) {
  const existing = fixtureOccurrenceIds.get(pluginId);
  if (existing) return existing;
  const created = createPluginRuntimeOccurrenceId(pluginId);
  fixtureOccurrenceIds.set(pluginId, created);
  return created;
}

function createManagedPluginRuntimeIdentity(
  pluginId: string,
  immutableGenerationId: string,
) {
  return {
    occurrenceId: readFixtureOccurrenceId(pluginId),
    sourceCustody: createManagedPluginSourceCustody(immutableGenerationId),
  };
}

function createTargetActionInvocationRegistry(
  params: Omit<Parameters<typeof createTargetActionInvocationRegistryBase>[0], 'createServices' | 'resolveHostBinding' | 'resolveAuthorizationFacts' | 'readMachineLocalDatabaseAgentLevel'>
    & Partial<Pick<Parameters<typeof createTargetActionInvocationRegistryBase>[0], 'resolveAuthorizationFacts' | 'readMachineLocalDatabaseAgentLevel'>>,
) {
  return createTargetActionInvocationRegistryBase({ readMachineLocalDatabaseAgentLevel: async () => undefined,
    resolveAuthorizationFacts: (action) => ({
      generation: {
        targetGeneration: action.occurrenceId,
        desiredGeneration: action.occurrenceId,
        appliedGeneration: action.occurrenceId,
      },
      resourceSelections: [],
      scopedGrants: [],
      operatingSystemAuthorization: [],
    }),
    resolveHostBinding: createTargetActionHostBindingResolver(),
    createServices: createUnavailablePluginServicesFactory(),
    readCurrentPluginOccurrenceId: readFixtureOccurrenceId,
    ...params,
  });
}

function createTargetActionRegistration(params: Readonly<{
  action: ResolvedActionContribution;
  handler: TargetActionInvocationRegistration['handler'];
  immutableGenerationId?: string;
}>): TargetActionInvocationRegistration {
  return {
    pluginId: params.action.pluginId ?? '',
    pluginVersion: '1.0.0',
    ...createManagedPluginRuntimeIdentity(
      params.action.pluginId ?? '',
      params.immutableGenerationId ?? `${params.action.pluginId ?? 'plugin'}-immutable-generation`,
    ),
    localId: params.action.definition.id,
    definition: {
      id: params.action.definition.id,
      dangerLevel: 'safe',
      scopes: ['global'],
      surfaces: Object.entries(params.action.definition.surfaces)
        .filter(([, enabled]) => enabled === true)
        .map(([surface]) => surface),
      ...(params.action.definition.inputSchema ? { inputSchema: params.action.definition.inputSchema } : {}),
      ...(params.action.definition.outputSchema ? { resultSchema: params.action.definition.outputSchema } : {}),
    },
    handler: params.handler,
  };
}

async function writeActionDaemon(rootDir: string): Promise<string> {
  await mkdir(rootDir, { recursive: true });
  const daemonEntryPath = join(rootDir, 'daemon.mjs');
  await writeFile(
    daemonEntryPath,
    [
      'export async function startReview(request) {',
      '  return {',
      '    ok: true,',
      '    data: {',
      '      actionId: request.actionId,',
      '      input: request.input,',
      '      surface: request.context.surface,',
      '      pluginId: request.pluginId,',
      '    },',
      '  };',
      '}',
      '',
    ].join('\n'),
    'utf8',
  );
  return daemonEntryPath;
}

function createRegistry(
  action: ResolvedActionContribution,
): ResolvedContributionRegistry {
  return createResolvedContributionRegistry({ actions: [action] });
}

function createAction(
  daemonEntryPath: string,
  actionId = 'review/start',
): SafeResolvedActionContribution {
  return {
    provenance: 'external',
    source: { kind: 'path' },
    pluginId: 'acme.action.plugin',
    manifestPath: '/plugins/acme/action/plugin.json',
    daemonEntryPath,
    sourceSpec: {
      kind: 'path',
      locator: '/plugins/acme/action',
      trustPolicy: 'local_trusted',
      installPolicy: 'link',
    },
    definition: {
      kindVersion: 1,
      id: actionId,
      title: 'Start Acme Review',
      description: 'Starts an Acme review workflow',
      safety: 'safe',
      placements: [],
      slash: null,
      bindings: {
        mcpToolName: 'acme_review_start',
      },
      examples: null,
      surfaces: {
        ui: false,
        voice: false,
        agent: true,
        mcp: false,
        cli: true,
        rpc: false,
        api: false,
        plugin: false,
      },
      inputHints: null,
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: true,
      },
      scopes: ['global'],
      contributionSurfaces: ['cli', 'agent'],
      placementBindings: ['commandPalette'],
      dangerLevel: 'safe',
      execution: {
        target: 'daemon',
      },
    },
  };
}

async function createExecutableRegistry(params: Readonly<{
  action: ResolvedActionContribution;
  targetActionInvocations?: ReturnType<typeof createTargetActionInvocationRegistry>;
  readPluginOccurrenceId?: ResolvedExecutablePluginRuntimeRegistry['readPluginOccurrenceId'];
  resolveCurrentPluginExecutionOrigin?: ResolvedExecutablePluginRuntimeRegistry['resolveCurrentPluginExecutionOrigin'];
  resolveCurrentPluginMaterializationRef?: ResolvedExecutablePluginRuntimeRegistry['resolveCurrentPluginMaterializationRef'];
  resolveCurrentPluginApprovalReplayPlacement?: ResolvedExecutablePluginRuntimeRegistry['resolveCurrentPluginApprovalReplayPlacement'];
  activateContributionsOnDemand: ResolvedExecutablePluginRuntimeRegistry['activateContributionsOnDemand'];
}>): Promise<ResolvedExecutablePluginRuntimeRegistry> {
  const contributes = createRegistry(params.action);
  const base = await resolveExecutablePluginRuntimeRegistry({ contributes: contributes, pluginIds: [] });

  return {
    ...base,
    contributes: contributes,
    generation: 7,
    ...(params.targetActionInvocations ? {
      targetActionInvocations: { ...base.targetActionInvocations, ...params.targetActionInvocations },
    } : {}),
    readPluginOccurrenceId: params.readPluginOccurrenceId ?? readFixtureOccurrenceId,
    hookHandlersByHookId: new Map(),
    agentRuntimesByAgentId: new Map(),
    scmHostingProvidersById: new Map(),
    pluginDiagnosticsByPluginId: {},
    activatedPluginIds: new Set(),
    activateContributionsOnDemand: params.activateContributionsOnDemand,
    ...(params.resolveCurrentPluginExecutionOrigin
      ? { resolveCurrentPluginExecutionOrigin: params.resolveCurrentPluginExecutionOrigin }
      : {}),
    ...(params.resolveCurrentPluginMaterializationRef
      ? { resolveCurrentPluginMaterializationRef: params.resolveCurrentPluginMaterializationRef }
      : {}),
    ...(params.resolveCurrentPluginApprovalReplayPlacement
      ? { resolveCurrentPluginApprovalReplayPlacement: params.resolveCurrentPluginApprovalReplayPlacement }
      : {}),
    createAgentInvocationServices: async () => createUnavailablePluginServices(),
    resolveCaptureSource: unexpectedCaptureSourceResolution,
    resolveProjectNativeAdapter: unexpectedProjectNativeAdapterResolution,
    resolvePromptAssetBlocks: async () => [],
    retireConsumers: () => {},
    dispose: async () => {},
  };
}

describe('executeContributedAction', () => {
  it('fails closed before activation for disabled external and bundled contributed Actions', async () => {
    const previousSettings = process.env.HAPPIER_ACTIONS_SETTINGS_V1;
    process.env.HAPPIER_ACTIONS_SETTINGS_V1 = JSON.stringify({
      v: 1,
      actions: {
        'acme.action.plugin/actions/disabled-action': { enabled: false },
      },
    });

    try {
      for (const provenance of ['external', 'first_party'] as const) {
        const source = createAction('/unused/disabled-action.mjs', 'disabled-action');
        const action: ResolvedActionContribution = { ...source, provenance };
        const targetActionInvocations = createTargetActionInvocationRegistry({
          actions: [],
          expectedActions: [{ pluginId: 'acme.action.plugin', localId: 'disabled-action' }],
        });
        const activateContributionsOnDemand = vi.fn(async () => []);

        await expect(executeContributedAction({
          runtimeRegistry: (await createExecutableRegistry({
            action,
            targetActionInvocations,
            activateContributionsOnDemand,
          })),
          actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
          input: {},
          context: { surface: 'cli' },
        })).resolves.toEqual({
          matched: true,
          result: {
            ok: false,
            errorCode: 'plugin_action_unavailable',
            error: 'Plugin action is disabled by Action settings',
            actionHandlerInvocation: 'notStarted',
          },
        });

        expect(activateContributionsOnDemand).not.toHaveBeenCalled();
      }
    } finally {
      if (previousSettings === undefined) delete process.env.HAPPIER_ACTIONS_SETTINGS_V1;
      else process.env.HAPPIER_ACTIONS_SETTINGS_V1 = previousSettings;
    }
  });

  it('enforces live API settings for a qualified contributed Action', async () => {
    const previousSettings = process.env.HAPPIER_ACTIONS_SETTINGS_V1;
    delete process.env.HAPPIER_ACTIONS_SETTINGS_V1;
    setActiveAccountSettingsSnapshot({
      source: 'network',
      settings: accountSettingsParse({
        actionsSettingsV1: {
          v: 1,
          actions: {
            'acme.action.plugin/actions/live-api-disabled': { disabledSurfaces: ['api'] },
          },
        },
      }),
      settingsVersion: 1,
      loadedAtMs: 1,
      settingsSecretsReadKeys: [],
      scopeKey: 'account:contributed-action-live-policy',
    });

    try {
      const source = createAction('/unused/live-api-disabled.mjs', 'live-api-disabled');
      const action: ResolvedActionContribution = {
        ...source,
        definition: {
          ...source.definition,
          surfaces: {
            ...source.definition.surfaces,
            cli: false,
            api: true,
            plugin: true,
          },
          contributionSurfaces: ['plugin'],
        },
      };
      const handler = vi.fn(async () => ({ executed: true }));
      const targetActionInvocations = createTargetActionInvocationRegistry({
        actions: [createTargetActionRegistration({ action, handler })],
        expectedActions: [{ pluginId: 'acme.action.plugin', localId: 'live-api-disabled' }],
      });
      const activateContributionsOnDemand = vi.fn(async () => []);

      await expect(executeContributedAction({
        runtimeRegistry: (await createExecutableRegistry({
          action,
          targetActionInvocations,
          activateContributionsOnDemand,
        })),
        actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
        input: {},
        context: { surface: 'api', invocationSurface: 'api' },
      })).resolves.toEqual({
        matched: true,
        result: {
          ok: false,
          errorCode: 'plugin_action_unavailable',
          error: 'Plugin action is disabled by Action settings',
          actionHandlerInvocation: 'notStarted',
        },
      });

      expect(activateContributionsOnDemand).not.toHaveBeenCalled();

      // A plugin-authority ingress stamps the invocation surface itself, so the
      // live Account settings gate reads the `plugin` surface entry (not
      // disabled here) even though the `api` entry above is disabled.
      await expect(executeContributedAction({
        runtimeRegistry: (await createExecutableRegistry({
          action,
          targetActionInvocations,
          activateContributionsOnDemand,
        })),
        actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
        input: {},
        context: {
          surface: 'plugin',
          invocationSurface: 'plugin',
        },
      })).resolves.toEqual({
        matched: true,
        result: { ok: true, result: { executed: true } },
      });
      expect(handler).toHaveBeenCalledOnce();

      // The caller kind never relocates the settings surface: a plugin-kind
      // caller stamped with the `api` invocation origin is refused by the same
      // live Account settings before the handler is entered.
      handler.mockClear();
      await expect(executeContributedAction({
        runtimeRegistry: (await createExecutableRegistry({
          action,
          targetActionInvocations,
          activateContributionsOnDemand,
        })),
        actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
        input: {},
        context: {
          surface: 'api',
          invocationSurface: 'api',
          caller: {
            kind: 'plugin',
            pluginId: 'acme.mounted',
            contribution: {
              id: 'dashboard',
              qualifiedId: 'acme.mounted/dashboard',
            },
            ...createManagedPluginRuntimeIdentity('acme.mounted', 'acme-mounted-generation-1'),
            materialization: {
              machineId: 'machine-1',
              materializationId: 'materialization-mounted-current',
              pluginId: 'acme.mounted',
            },
            originSurface: 'api',
          },
        },
      })).resolves.toEqual({
        matched: true,
        result: {
          ok: false,
          errorCode: 'plugin_action_unavailable',
          error: 'Plugin action is disabled by Action settings',
          actionHandlerInvocation: 'notStarted',
        },
      });
      expect(handler).not.toHaveBeenCalled();
    } finally {
      resetActiveAccountSettingsSnapshotForTests();
      if (previousSettings === undefined) delete process.env.HAPPIER_ACTIONS_SETTINGS_V1;
      else process.env.HAPPIER_ACTIONS_SETTINGS_V1 = previousSettings;
    }
  });

  it('applies Off, Ask first, and Allowed settings to one running contributed Action', async () => {
    const previousSettings = process.env.HAPPIER_ACTIONS_SETTINGS_V1;
    // With no explicit environment override, each later Account revision is
    // consumed through the one active Account settings owner.
    delete process.env.HAPPIER_ACTIONS_SETTINGS_V1;
    const publishActionsSettings = (actionsSettingsV1: unknown, settingsVersion: number): void => {
      setActiveAccountSettingsSnapshot({
        source: 'network',
        settings: accountSettingsParse({ actionsSettingsV1 }),
        settingsVersion,
        loadedAtMs: settingsVersion,
        settingsSecretsReadKeys: [],
        scopeKey: 'account:contributed-action-currentness',
      });
    };

    try {
      const source = createAction('/unused/live-plugin-currentness.mjs', 'live-plugin-currentness');
      const action: ResolvedActionContribution = {
        ...source,
        definition: {
          ...source.definition,
          surfaces: {
            ...source.definition.surfaces,
            agent: false,
            // An Action that only plugins call is a step of another one and has no settings of its own (d09b0daa520).
            cli: true,
            plugin: true,
          },
          contributionSurfaces: ['cli', 'plugin'],
        },
      };
      const handler = vi.fn(async () => ({ executed: true }));
      const targetActionInvocations = createTargetActionInvocationRegistry({
        actions: [createTargetActionRegistration({ action, handler })],
      });
      const runtimeRegistry = (await createExecutableRegistry({
        action,
        targetActionInvocations,
        activateContributionsOnDemand: async () => [],
      }));
      const invoke = async (requestCurrentIntent?: (request: TargetActionCurrentIntentRequest) => Promise<
        Readonly<{ status: 'approved'; fingerprint: string } | { status: 'rejected' | 'unavailable'; code: string }>
      >) => await executeContributedAction({
        runtimeRegistry,
        actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
        input: {},
        ...(requestCurrentIntent ? { requestCurrentIntent } : {}),
        context: {
          surface: 'plugin',
          invocationSurface: 'plugin',
          caller: {
            kind: 'plugin',
            pluginId: 'acme.caller',
            contribution: { id: 'dispatcher', qualifiedId: 'acme.caller/actions/dispatcher' },
            ...createManagedPluginRuntimeIdentity('acme.caller', 'acme-caller-generation-1'),
            materialization: {
              pluginId: 'acme.caller',
              machineId: 'machine-1',
              materializationId: 'materialization-caller-current',
            },
          },
        },
      });

      publishActionsSettings({
        v: 1,
        actions: {
          'acme.action.plugin/actions/live-plugin-currentness': { disabledSurfaces: ['plugin'] },
        },
      }, 1);
      await expect(invoke()).resolves.toEqual({
        matched: true,
        result: {
          ok: false,
          errorCode: 'plugin_action_unavailable',
          error: 'Plugin action is disabled by Action settings',
          actionHandlerInvocation: 'notStarted',
        },
      });
      expect(handler).not.toHaveBeenCalled();

      publishActionsSettings({
        v: 1,
        actions: {
          'acme.action.plugin/actions/live-plugin-currentness': { approvalRequiredSurfaces: ['plugin'] },
        },
      }, 2);
      const requestCurrentIntent = vi.fn(async () => ({
        status: 'rejected' as const,
        code: 'plugin_action_current_intent_rejected',
      }));
      await expect(invoke(requestCurrentIntent)).resolves.toMatchObject({
        matched: true,
        result: {
          ok: false,
          errorCode: 'plugin_action_current_intent_rejected',
          actionHandlerInvocation: 'notStarted',
        },
      });
      expect(requestCurrentIntent).toHaveBeenCalledOnce();
      expect(handler).not.toHaveBeenCalled();

      publishActionsSettings({ v: 1, actions: {} }, 3);
      await expect(invoke()).resolves.toEqual({
        matched: true,
        result: { ok: true, result: { executed: true } },
      });
      expect(handler).toHaveBeenCalledOnce();
    } finally {
      resetActiveAccountSettingsSnapshotForTests();
      if (previousSettings === undefined) delete process.env.HAPPIER_ACTIONS_SETTINGS_V1;
      else process.env.HAPPIER_ACTIONS_SETTINGS_V1 = previousSettings;
    }
  });

  it.each(['agent', 'mcp', 'ui'] as const)('applies Off, Ask and Allowed to the real Channels setup remediation from %s', async (surface) => {
    const previousSettings = process.env.HAPPIER_ACTIONS_SETTINGS_V1;
    delete process.env.HAPPIER_ACTIONS_SETTINGS_V1;
    const qualifiedId = 'happier.channels/actions/connection/setup-remediate-v1';
    const publish = (settings: unknown, settingsVersion: number) => setActiveAccountSettingsSnapshot({
      source: 'network', settings: accountSettingsParse({ actionsSettingsV1: settings }), settingsVersion,
      loadedAtMs: settingsVersion, settingsSecretsReadKeys: [], scopeKey: 'account:channels-remediation-policy',
    });
    let repairs = 0;
    const unavailable = createUnavailablePluginServices();
    // Only Connected Account materialization and provider HTTP are substituted.
    // The SDK host runs the real Channels registration and Telegram handler.
    const telegram = await createPluginTestkit({ manifest: TELEGRAM_MANIFEST, module: { activate: activateTelegram }, services: {
      connectedAccounts: { ...unavailable.connectedAccounts, materialize: async () => ({ kind: 'environment', env: { TELEGRAM_BOT_TOKEN: '123:fixture' } }) },
      http: { ...unavailable.http, request: async ({ url }) => {
        if (url.endsWith('/deleteWebhook')) repairs += 1;
        return { status: 200, finalUrl: url, headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify({ ok: true,
          result: url.endsWith('/deleteWebhook') ? true : url.endsWith('/getWebhookInfo') ? { url: repairs === 0 ? 'https://previous.example.test/hook' : '', pending_update_count: 0 }
            : { id: 123, is_bot: true, first_name: 'Fixture bot', username: 'FixtureBot' },
        })) };
      } },
    } });
    const core = await createPluginTestkit({ manifest: CHANNELS_MANIFEST, module: CHANNELS_PLUGIN, targetedContributionContributors: [telegram] });
    try {
      const snapshot = core.readTargetedContributionFixture(CHANNELS_PROVIDER_POINT_REF);
      const contributor = snapshot.contributions[0]?.contributor;
      if (!contributor) throw new Error('Expected the current Telegram provider contribution.');
      const selection = { target: { pluginId: 'happier.channels', sourceCustody: snapshot.sourceCustody },
        point: { pointId: CHANNELS_PROVIDER_POINT_REF.id, protocol: CHANNELS_PROVIDER_POINT_REF.protocol },
        contributor: { pluginId: contributor.pluginId, contributionId: contributor.contributionId, sourceCustody: contributor.sourceCustody } };
      const credentialRef = { service: { pluginId: TELEGRAM_MANIFEST.id, localId: 'telegram-bot' }, accountId: 'fixture-account' };
      const services = channelsTargetedContributionServices(core);
      const setup = { providerSelection: selection, providerSetupInput: { credentialRef }, credentialRef };
      expect(await core.invokeAction('connection/prepare-v1', setup, { services, surface })).toEqual({ kind: 'requiresRemediation' });
      const loaded = loadCurrentBundledPluginLocatorResult();
      const projected = projectLoadedPluginContributes({ loadResult: {
        loadedPlugins: loaded.loadedPlugins.filter(plugin => plugin.pluginId === CHANNELS_MANIFEST.id)
          .map(plugin => ({ ...plugin, manifest: normalizePluginManifestV2(CHANNELS_MANIFEST) })), diagnosticsByPluginId: {},
      }, provenance: 'first_party' });
      const action = projected.actions?.find(entry => entry.definition.id === 'connection/setup-remediate-v1');
      const prepareAction = projected.actions?.find(entry => entry.definition.id === 'connection/prepare-v1');
      if (!action || !prepareAction) throw new Error('Expected the current Channels setup repair and prepare Action declarations.');
      const providerRepair = normalizePluginManifestV2(TELEGRAM_MANIFEST).contributes.actions.find(entry => entry.id === 'telegram/remove-webhook');
      if (!providerRepair) throw new Error('Expected the current provider repair Action declaration.');
      // The nested provider role is a trusted-plugin invocation: its default
      // does not add a second Ask, but explicit per-Action policy still wins.
      expect(pluginActionRequiresPresentUserIntent(providerRepair, 'plugin')).toBe(false);
      expect(pluginActionRequiresPresentUserIntent({ ...providerRepair, approvalRequiredByActionSettings: true }, 'plugin')).toBe(true);
      expect(pluginActionRequiresPresentUserIntent({ ...providerRepair, approvalRequiredByActionSettings: false }, 'plugin')).toBe(false);
      const targetActionInvocations = createTargetActionInvocationRegistry({ actions: [action, prepareAction].map(entry => {
        const registration = createTargetActionRegistration({ action: entry, handler: async input => await core.invokeAction(entry.definition.id, input, { services, surface }) });
        return { ...registration, definition: { ...registration.definition, dangerLevel: entry.definition.dangerLevel,
          ...('confirmation' in entry.definition ? { confirmation: entry.definition.confirmation } : {}) } };
      }) });
      const runtimeRegistry = { ...await createExecutableRegistry({ action, targetActionInvocations,
        activateContributionsOnDemand: async () => [],
        resolveCurrentPluginApprovalReplayPlacement: async () => ({ serverId: 'channels-policy-home', machineId: 'channels-policy-machine' }),
      }), contributes: createResolvedContributionRegistry({ actions: [action, prepareAction] }) };
      const requestCurrentIntent = vi.fn(async (request: TargetActionCurrentIntentRequest) => {
        expect(repairs).toBe(0);
        return { status: 'approved' as const, fingerprint: request.fingerprint };
      });
      const invoke = () => executeContributedAction({ runtimeRegistry,
        actionId: buildQualifiedPluginContributionKey({ pluginId: CHANNELS_MANIFEST.id, localId: action.definition.id }),
        input: { providerSelection: selection, providerRemediationInput: { credentialRef }, credentialRef }, requestCurrentIntent,
        context: { surface },
      });
      const prepare = () => executeContributedAction({ runtimeRegistry,
        actionId: buildQualifiedPluginContributionKey({ pluginId: CHANNELS_MANIFEST.id, localId: prepareAction.definition.id }),
        input: setup, requestCurrentIntent, context: { surface },
      });
      publish({ v: 1, actions: { [qualifiedId]: { disabledSurfaces: [surface] } } }, 1);
      expect(await invoke()).toMatchObject({ result: { ok: false, errorCode: 'plugin_action_unavailable', actionHandlerInvocation: 'notStarted' } });
      expect(repairs).toBe(0);
      expect(requestCurrentIntent).not.toHaveBeenCalled();
      expect(await prepare()).toMatchObject({ result: { ok: true, result: { kind: 'requiresRemediation' } } });
      publish({ v: 1, actions: { [qualifiedId]: { approvalRequiredSurfaces: [surface] } } }, 2);
      expect(await invoke()).toMatchObject({ result: { ok: true, result: { kind: 'remediated' } } });
      expect(repairs).toBe(1);
      expect(requestCurrentIntent).toHaveBeenCalledOnce();
      publish({ v: 1, actions: {}, approvalWaivedSurfaces: { [qualifiedId]: [surface] } }, 3);
      expect(await invoke()).toMatchObject({ result: { ok: true, result: { kind: 'remediated' } } });
      expect(repairs).toBe(2);
      expect(requestCurrentIntent).toHaveBeenCalledOnce();
      expect(await prepare()).toMatchObject({ result: { ok: true, result: { kind: 'ready' } } });
    } finally {
      await core.dispose(); await telegram.dispose(); resetActiveAccountSettingsSnapshotForTests();
      if (previousSettings === undefined) delete process.env.HAPPIER_ACTIONS_SETTINGS_V1;
      else process.env.HAPPIER_ACTIONS_SETTINGS_V1 = previousSettings;
    }
  });

  it('requires current intent for a safe contributed Action when Action settings require approval', async () => {
    const previousSettings = process.env.HAPPIER_ACTIONS_SETTINGS_V1;
    process.env.HAPPIER_ACTIONS_SETTINGS_V1 = JSON.stringify({
      v: 1,
      actions: {
        'acme.action.plugin/actions/settings-approval': { approvalRequiredSurfaces: ['cli'] },
      },
    });

    try {
      const action = createAction('/unused/settings-approval.mjs', 'settings-approval');
      const handler = vi.fn(async () => ({ executed: true }));
      const targetActionInvocations = createTargetActionInvocationRegistry({
        actions: [createTargetActionRegistration({ action, handler })],
      });
      let approve: ((value: Readonly<{ status: 'approved'; fingerprint: string }>) => void) | undefined;
      const requestCurrentIntent = vi.fn(async (request: TargetActionCurrentIntentRequest) => await new Promise<Readonly<{
        status: 'approved'; fingerprint: string;
      }>>((resolve) => {
        approve = (value) => resolve(value);
      }));

      const invocation = executeContributedAction({
        runtimeRegistry: (await createExecutableRegistry({
          action,
          targetActionInvocations,
          activateContributionsOnDemand: async () => [],
          resolveCurrentPluginApprovalReplayPlacement: async () => ({ serverId: 'home-approval', machineId: 'machine-approval' }),
        })),
        actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
        input: {},
        requestCurrentIntent,
        context: { surface: 'cli' },
      });

      await vi.waitFor(() => expect(requestCurrentIntent).toHaveBeenCalledOnce());
      expect(handler).not.toHaveBeenCalled();
      const request = requestCurrentIntent.mock.calls[0]?.[0];
      if (!request || !approve) throw new Error('Expected Action settings approval request');
      approve({ status: 'approved', fingerprint: request.fingerprint });

      await expect(invocation).resolves.toEqual({
        matched: true,
        result: { ok: true, result: { executed: true } },
      });
      expect(handler).toHaveBeenCalledOnce();
    } finally {
      if (previousSettings === undefined) delete process.env.HAPPIER_ACTIONS_SETTINGS_V1;
      else process.env.HAPPIER_ACTIONS_SETTINGS_V1 = previousSettings;
    }
  });

  it('does not daemon-dispatch a client-target contributed Action', async () => {
    const base = createAction('/unused/client-action.mjs', 'open-client');
    const action: SafeResolvedActionContribution = {
      ...base,
      definition: {
        ...base.definition,
        surfaces: {
          ...base.definition.surfaces,
          ui: true,
          cli: false,
          agent: false,
        },
        contributionSurfaces: ['ui'],
        execution: {
          target: 'client',
          client: {
            artifactId: 'client-actions',
            exportName: 'activate',
          },
          platforms: ['web'],
        },
      },
    };
    const daemonHandler = vi.fn(async () => ({ handledBy: 'daemon' }));
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [createTargetActionRegistration({ action, handler: daemonHandler })],
    });

    await expect(executeContributedAction({
      runtimeRegistry: (await createExecutableRegistry({
        action,
        targetActionInvocations,
        activateContributionsOnDemand: async () => [],
      })),
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: { destination: 'preview' },
      context: { surface: 'ui' },
    })).resolves.toEqual({
      matched: true,
      result: {
        ok: false,
        errorCode: 'plugin_action_client_target_unavailable',
        error: 'Client-target actions must execute on the invoking UI client',
        actionHandlerInvocation: 'notStarted',
      },
    });

    expect(daemonHandler).not.toHaveBeenCalled();
  });

  it.each(['agent', 'mcp', 'cli'] as const)('executes a client-target Action on the answering UI with the real %s surface', async (surface) => {
    const requests: unknown[] = [];
    let advertisedMethod: string = RPC_METHODS.UI_CONTRIBUTED_ACTION_EXECUTE;
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({
      plugins: [{
        manifest: createPluginManifestV2Fixture({
          id: 'acme.action.plugin',
          contributes: { actions: [{
            id: 'open-client', title: 'Open client preview', dangerLevel: 'safe', scopes: ['global'],
            surfaces: ['agent', 'mcp', 'cli'],
            execution: { target: 'client', client: { artifactId: 'client-actions', exportName: 'activate' }, platforms: ['web'] },
          }] },
        }),
        files: { 'daemon.mjs': 'export function activate() {}' },
      }],
      runtimeOptions: {
      executeClientAction: createClientActionMachineRpcExecutor(() => ({
        // The live RPC registry answers only the method the connected UI registered.
        callConnectedClientRpc: async (method, request, options) => {
          if (method !== advertisedMethod) return { ok: false, errorCode: RPC_ERROR_CODES.METHOD_NOT_FOUND };
          requests.push(UiContributedActionExecuteRequestV1Schema.parse(request));
          options.onIssued();
          return { ok: true, result: { ok: true, result: { handledBy: 'client' } } };
        },
      })),
      },
    });
    try {
    // Only the connected-client RPC transport is substituted; the public meta
    // Action, committed lease, contributed dispatch, and surface policy are real.
    const executor = createActionExecutor({
      ...createUnavailableActionTransportDeps(),
      invokeContributedAction: createCommittedContributedActionInvoker({
        acquireRuntimeRegistryLease: () => fixture.controller.acquireRuntimeRegistry(),
      }),
    });
    await expect(executor.execute('action.invoke', { action: { pluginId: 'acme.action.plugin', localId: 'open-client' }, input: { destination: 'preview' } }, {
      surface, authority: 'account_automation', actionCaller: { kind: 'host' },
      serverId: 'home-current', executionRunTargetMachineId: 'machine-current',
      actionRequestId: 'client-action-request', defaultSessionId: 'session-current',
      requiredContributedActionDangerLevel: 'safe',
    })).resolves.toEqual({ ok: true, result: { handledBy: 'client' } });
    if (!fixture.registry.readPluginOccurrenceId) throw new Error('Expected admitted plugin occurrence reader');
    expect(requests).toEqual([{
      v: 1, action: { pluginId: 'acme.action.plugin', localId: 'open-client' },
      input: { destination: 'preview' }, surface,
      expectedContributorOccurrenceId: fixture.registry.readPluginOccurrenceId('acme.action.plugin'),
      defaultSessionId: 'session-current', requiredDangerLevel: 'safe', actionRequestId: 'client-action-request',
    }]);
    // A UI registered only for the built-in client method must not stand in for the
    // contributed-Action receiver. No handler is entered on a mis-bound route.
    advertisedMethod = RPC_METHODS.UI_ACTION_EXECUTE;
    await expect(executor.execute('action.invoke', {
      action: { pluginId: 'acme.action.plugin', localId: 'open-client' }, input: {},
    }, { surface, serverId: 'home-current', actionCaller: { kind: 'host' } })).resolves.toMatchObject({
      ok: false, errorCode: 'plugin_action_client_target_unavailable',
    });
    expect(requests).toHaveLength(1);
    } finally {
      await fixture.dispose();
    }
  });

  it('keeps a hosted member client-target Action out of the Machine owner Apps whichever host route invokes it', async () => {
    // MACH-PRINCIPAL-AUDIT-1116 A-R4 / SEC 1117D F1: the structured-message execute RPC stamps
    // only approvalContext.runtimeAccountId (the member); the daemon socket reaches the owner's Apps.
    const base = createAction('/unused/client-action.mjs', 'open-client');
    const action: SafeResolvedActionContribution = {
      ...base,
      definition: { ...base.definition,
        execution: { target: 'client', client: { artifactId: 'client-actions', exportName: 'activate' }, platforms: ['web'] },
      },
    };
    const emitted: string[] = [];
    const socket = createApiSessionSocketStub({ connected: true, emitWithAck: async (_event, payload) => {
      emitted.push(String((payload as { method?: unknown }).method));
      return { ok: true, result: { ok: true, result: { handledBy: 'client' } } };
    } });
    // Boundary fixture: the daemon's JWT-shaped token names the Machine owner.
    const machine = new ApiMachineClient(`h.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.s`,
      { id: 'machine-plain-1', encryptionMode: 'plain', metadata: null, metadataVersion: 0, daemonState: null, daemonStateVersion: 0 });
    Reflect.set(machine, 'socket', socket);
    const runtimeRegistry = {
      ...(await createExecutableRegistry({ action, activateContributionsOnDemand: async () => [] })),
      executeClientAction: createClientActionMachineRpcExecutor(() => machine),
    };
    const invoke = (accountId: string) => executeContributedAction({
      runtimeRegistry, actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }), input: {},
      approvalContext: { surface: 'agent', authority: 'account_automation', runtimeAccountId: accountId },
      context: { surface: 'agent' },
    });
    expect(await invoke('member')).toMatchObject({ matched: true, result: { ok: false, actionHandlerInvocation: 'notStarted' } });
    expect(emitted).toEqual([]);
    await invoke('owner');
    expect(emitted).toHaveLength(1);
  });

  it('keeps caller provenance and retired occurrences out of the host client Action transport', async () => {
    const base = createAction('/unused/client-action.mjs', 'open-client');
    const action: SafeResolvedActionContribution = {
      ...base,
      definition: { ...base.definition,
        execution: { target: 'client', client: { artifactId: 'client-actions', exportName: 'activate' }, platforms: ['web'] },
      },
    };
    const runtimeRegistry = {
      ...(await createExecutableRegistry({ action, activateContributionsOnDemand: async () => [] })),
      executeClientAction: async () => { throw new Error('A refused caller must not issue a client Action'); },
    };
    expect(await executeContributedAction({
      runtimeRegistry, actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }), input: {},
      context: { surface: 'agent', caller: {
        kind: 'plugin', pluginId: 'acme.caller',
        occurrenceId: 'caller:1', sourceCustody: { kind: 'development', registeredRootId: 'caller-root' },
        contribution: { id: 'call', qualifiedId: 'acme.caller/call' },
      } },
    })).toMatchObject({ matched: true, result: {
      ok: false, errorCode: 'plugin_action_client_target_unavailable', actionHandlerInvocation: 'notStarted',
    } });
    expect(await executeContributedAction({
      runtimeRegistry, actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }), input: {},
      expectedContributorOccurrenceId: 'retired-occurrence', context: { surface: 'agent' },
    })).toMatchObject({ matched: true, result: {
      ok: false, errorCode: 'plugin_action_generation_retired', actionHandlerInvocation: 'notStarted',
    } });
    expect(await executeContributedAction({
      runtimeRegistry, actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }), input: {},
      actionsSettings: normalizeActionsSettingsV1({ v: 1, actions: { 'acme.action.plugin/actions/open-client': { enabled: false } } }),
      context: { surface: 'agent' },
    })).toMatchObject({ matched: true, result: {
      ok: false, errorCode: 'plugin_action_unavailable', actionHandlerInvocation: 'notStarted',
    } });
  });

  it('composes public Actions through demand activation with immediate caller attribution', async () => {
    const alphaSource = createAction('/unused/alpha.mjs', 'start');
    const betaSource = createAction('/unused/beta.mjs', 'continue');
    const gammaSource = createAction('/unused/gamma.mjs', 'finish');
    const alpha: ResolvedActionContribution = {
      ...alphaSource,
      pluginId: 'acme.alpha',
      definition: {
        ...alphaSource.definition,
        surfaces: {
          ...alphaSource.definition.surfaces,
          plugin: false,
        },
        contributionSurfaces: ['cli'],
      },
    };
    const beta: ResolvedActionContribution = {
      ...betaSource,
      pluginId: 'acme.beta',
      definition: {
        ...betaSource.definition,
        surfaces: {
          ...betaSource.definition.surfaces,
          agent: false,
          cli: false,
          plugin: true,
        },
        contributionSurfaces: ['plugin'],
      },
    };
    const gamma: ResolvedActionContribution = {
      ...gammaSource,
      pluginId: 'acme.gamma',
      definition: {
        ...gammaSource.definition,
        surfaces: {
          ...gammaSource.definition.surfaces,
          agent: false,
          cli: false,
          plugin: true,
        },
        contributionSurfaces: ['plugin'],
      },
    };
    const alphaMaterialization = createPluginActionCallerMaterializationFixture('acme.alpha').materialization;
    const betaMaterialization = createPluginActionCallerMaterializationFixture('acme.beta').materialization;
    const gammaMaterialization = createPluginActionCallerMaterializationFixture('acme.gamma').materialization;
    const materializations = new Map([
      ['acme.alpha', alphaMaterialization],
      ['acme.beta', betaMaterialization],
      ['acme.gamma', gammaMaterialization],
    ]);
    let runtimeRegistry: ResolvedExecutablePluginRuntimeRegistry | null = null;
    const invokeContributedAction: InvokeContributedAction = async (request) => {
        if (!runtimeRegistry) {
          return {
            status: 'unavailable' as const,
            code: 'plugin_action_registry_unavailable',
            message: 'Plugin action registry is not yet committed',
          };
        }
        const attempt = await executeContributedAction({
          runtimeRegistry,
          actionId: `${request.action.pluginId}/${request.action.localId}`,
          input: request.input,
          context: {
            surface: request.surface,
            ...(request.originSurface ? { originSurface: request.originSurface } : {}),
            caller: request.caller,
            ...(request.sessionId ? { defaultSessionId: request.sessionId } : {}),
            ...(request.beforeHandlerInvocation ? { beforeHandlerInvocation: request.beforeHandlerInvocation } : {}),
            signal: request.signal,
          },
        });
        if (!attempt.matched) {
          return {
            status: 'unavailable' as const,
            code: 'plugin_action_handler_missing',
            message: 'No declared contributed action matches the exact plugin reference',
          };
        }
        if (attempt.result.ok) {
          return { status: 'executed' as const, value: attempt.result.result };
        }
        return {
          status: 'failed' as const,
          code: attempt.result.errorCode,
          message: attempt.result.error,
        };
      };
    const serviceOwners = createProductionPluginInvocationServiceOwners({
      loggerSink: { write: () => {} },
      actionExecutor: createActionExecutor({ ...createUnavailableActionTransportDeps(),
        invokeContributedAction: createHostContributedActionInvoker({ invokeContributedAction,
          revalidatePluginActionCallerMaterialization: async ref => {
            const current = materializations.get(ref.pluginId);
            return current !== undefined && arePluginMachineMaterializationRefsEqual(current, ref);
          },
          revalidatePluginActionCallerOccurrence: async ref => readFixtureOccurrenceId(ref.pluginId) === ref.occurrenceId,
        }),
      }),
      resolveCurrentPluginMaterializationRef: (pluginId) => materializations.get(pluginId) ?? null,
      invokeContributedAction,
    });
    let betaInvocation: Readonly<{ surface: string; caller: unknown }> | null = null;
    let gammaInvocation: Readonly<{ surface: string; caller: unknown }> | null = null;
    const alphaHandler = vi.fn(async (_input, context) => {
      await context.services.actions.execute(
        { pluginId: 'acme.beta', localId: 'continue' },
        { source: 'alpha' },
      );
      return { started: true };
    });
    const betaHandler = vi.fn(async (_input, context) => {
      betaInvocation = Object.freeze({ surface: context.surface, caller: context.caller });
      await context.services.actions.execute(
        { pluginId: 'acme.gamma', localId: 'finish' },
        { source: 'beta' },
      );
      return { continued: true };
    });
    const gammaHandler = vi.fn(async (_input, context) => {
      gammaInvocation = Object.freeze({ surface: context.surface, caller: context.caller });
      return { finished: true };
    });
    const registrations: TargetActionInvocationRegistration[] = [
      createTargetActionRegistration({
        action: alpha,
        handler: alphaHandler,
        immutableGenerationId: 'acme.alpha-immutable-generation',
      }),
    ];
    const targetActionInvocations = createTargetActionInvocationRegistryBase({ readMachineLocalDatabaseAgentLevel: async () => undefined,
      actions: registrations,
      expectedActions: [
        { pluginId: 'acme.alpha', localId: 'start' },
        { pluginId: 'acme.beta', localId: 'continue' },
        { pluginId: 'acme.gamma', localId: 'finish' },
      ],
      readActions: () => registrations,
      resolveAuthorizationFacts: (action) => ({
        generation: {
          targetGeneration: action.occurrenceId,
          desiredGeneration: action.occurrenceId,
          appliedGeneration: action.occurrenceId,
        },
        resourceSelections: [],
        scopedGrants: [],
        operatingSystemAuthorization: [],
      }),
      resolveHostBinding: serviceOwners.resolveHostBinding,
      createServices: serviceOwners.createServices,
      readCurrentPluginOccurrenceId: readFixtureOccurrenceId,
      resolveCurrentPluginMaterializationRef: (pluginId) => materializations.get(pluginId) ?? null,
    });
    const activateContributionsOnDemand = vi.fn(async (requests) => {
      for (const request of requests) {
        if (request.pluginId === 'acme.beta' && request.localId === 'continue'
          && !registrations.some((registration) => registration.pluginId === request.pluginId && registration.localId === request.localId)) {
          registrations.push(createTargetActionRegistration({
            action: beta,
            handler: betaHandler,
            immutableGenerationId: 'acme.beta-immutable-generation',
          }));
        }
        if (request.pluginId === 'acme.gamma' && request.localId === 'finish'
          && !registrations.some((registration) => registration.pluginId === request.pluginId && registration.localId === request.localId)) {
          registrations.push(createTargetActionRegistration({
            action: gamma,
            handler: gammaHandler,
            immutableGenerationId: 'acme.gamma-immutable-generation',
          }));
        }
      }
      targetActionInvocations.refresh();
      return [];
    });
    const baseRegistry = (await createExecutableRegistry({
      action: alpha,
      targetActionInvocations,
      activateContributionsOnDemand,
    }));
    const activeRuntimeRegistry: ResolvedExecutablePluginRuntimeRegistry = {
      ...baseRegistry,
      contributes: createResolvedContributionRegistry({ actions: [alpha, beta, gamma] }),
    };
    runtimeRegistry = activeRuntimeRegistry;

    await expect(executeContributedAction({
      runtimeRegistry: activeRuntimeRegistry,
      actionId: 'acme.alpha/start',
      input: {},
      context: { surface: 'cli' },
    })).resolves.toEqual({
      matched: true,
      result: { ok: true, result: { started: true } },
    });

    expect(betaInvocation).toEqual({
      surface: 'plugin',
      caller: {
        kind: 'plugin',
        pluginId: 'acme.alpha',
        contribution: { id: 'start', qualifiedId: 'acme.alpha/actions/start' },
        occurrenceId: expect.any(String),
        sourceCustody: createManagedPluginSourceCustody('acme.alpha-immutable-generation'),
        materialization: alphaMaterialization,
        originSurface: 'cli',
      },
    });
    expect(gammaInvocation).toEqual({
      surface: 'plugin',
      caller: {
        kind: 'plugin',
        pluginId: 'acme.beta',
        contribution: { id: 'continue', qualifiedId: 'acme.beta/actions/continue' },
        occurrenceId: expect.any(String),
        sourceCustody: createManagedPluginSourceCustody('acme.beta-immutable-generation'),
        materialization: betaMaterialization,
        originSurface: 'cli',
      },
    });
    expect(gammaMaterialization.pluginId).toBe('acme.gamma');
    expect(alphaHandler).toHaveBeenCalledOnce();
    expect(betaHandler).toHaveBeenCalledOnce();
    expect(gammaHandler).toHaveBeenCalledOnce();
    expect(activateContributionsOnDemand).toHaveBeenNthCalledWith(1, [{
      pluginId: 'acme.beta', family: 'actions', localId: 'continue',
    }]);
    expect(activateContributionsOnDemand).toHaveBeenNthCalledWith(2, [{
      pluginId: 'acme.gamma', family: 'actions', localId: 'finish',
    }]);
    await serviceOwners.dispose();
  });

  it('refuses a mounted UI dispatch of a target that only the plugin declaration would admit', async () => {
    const externalAction = createAction('/unused/daemon.mjs', 'publish');
    const action: ResolvedActionContribution = {
      ...externalAction,
      definition: {
        ...externalAction.definition,
        surfaces: {
          ...externalAction.definition.surfaces,
          ui: false,
          plugin: true,
        },
        contributionSurfaces: ['plugin'],
      },
    };
    const target = vi.fn(async (_input, context) => ({
      surface: context.surface,
      caller: context.caller,
    }));
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [createTargetActionRegistration({ action, handler: target })],
    });

    // The mounted UI caller derives a plugin-kind caller (the plugin that owns
    // the validated mount), but the declared-surface check follows the
    // authenticated invoking surface: `ui`. A write reachable only through the
    // `plugin` declaration is a plugin-authority capability, so the mounted UI
    // press is refused before the handler is entered instead of riding the
    // plugin declaration.
    await expect(executeContributedAction({
      runtimeRegistry: (await createExecutableRegistry({
        action,
        targetActionInvocations,
        activateContributionsOnDemand: async () => [],
      })),
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: {},
      context: {
        surface: 'ui',
        invocationSurface: 'ui',
        caller: {
          kind: 'plugin',
          pluginId: 'acme.mounted',
          contribution: {
            id: 'dashboard',
            qualifiedId: 'acme.mounted/dashboard',
          },
          ...createManagedPluginRuntimeIdentity('acme.mounted', 'acme-mounted-generation-1'),
          materialization: {
            machineId: 'machine-1',
            materializationId: 'materialization-mounted-current',
            pluginId: 'acme.mounted',
          },
          originSurface: 'ui',
        },
      },
    })).resolves.toEqual({
      matched: true,
      result: {
        ok: false,
        errorCode: 'plugin_action_unavailable',
        error: 'Plugin action is not available on the requested surface',
        actionHandlerInvocation: 'notStarted',
      },
    });
    expect(target).not.toHaveBeenCalled();
  });

  it.each(['materialization', 'source', 'bundled', 'bundledWrongMachine'] as const)('returns the admitted %s origin with its exact publisher if available', async (kind) => {
    const externalAction = createAction('/unused/daemon.mjs', 'publish');
    const action: ResolvedActionContribution = {
      ...externalAction,
      pluginId: 'acme.target',
      definition: {
        ...externalAction.definition,
        surfaces: {
          ...externalAction.definition.surfaces,
          plugin: true,
        },
        contributionSurfaces: ['plugin'],
      },
    };
    const executionOrigin = Object.freeze({
      serverIdentityId: 'srv_action_origin_fixture',
      ...(kind === 'materialization' ? { materializationRef: Object.freeze({
        pluginId: 'acme.target',
        machineId: 'machine-target',
        materializationId: 'materialization-target-current',
      }) } : { sourceRef: Object.freeze({
        pluginId: 'acme.target', machineId: 'machine-target',
        sourceCustody: kind === 'bundled' || kind === 'bundledWrongMachine'
          ? { kind: 'bundled_first_party' as const, packagedRuntime: { kind: 'cli_version_root' as const, versionRootId: 'cli-current' } }
          : { kind: 'development' as const, registeredRootId: 'target-source-root' },
      }) }),
    });
    const resolveCurrentPluginExecutionOrigin = vi.fn(async (pluginId: string) => (
      pluginId === 'acme.target' ? executionOrigin : null
    ));
    const executionMaterialization = { pluginId: 'acme.target', machineId: 'machine-target', materializationId: 'daemon-selected:acme.target' };
    const target = vi.fn(async () => ({ accepted: true }));
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [createTargetActionRegistration({ action, handler: target })],
    });
    const signal = new AbortController().signal;

    await expect(executeContributedAction({
      runtimeRegistry: (await createExecutableRegistry({
        action,
        targetActionInvocations,
        resolveCurrentPluginExecutionOrigin,
        resolveCurrentPluginMaterializationRef: pluginId => pluginId !== action.pluginId ? null
          : kind === 'bundled' ? executionMaterialization
          : kind === 'bundledWrongMachine' ? { ...executionMaterialization, machineId: 'machine-elsewhere' } : null,
        activateContributionsOnDemand: async () => [],
      })),
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: { title: 'Ready' },
      captureExecutionOrigin: true,
      expectedExecutionRouting: { serverIdentityId: 'srv_action_origin_fixture', machineId: 'machine-target', pluginId: 'acme.target' },
      context: {
        surface: 'plugin',
        signal,
        caller: {
          kind: 'plugin',
          pluginId: 'acme.caller',
          contribution: { id: 'sender', qualifiedId: 'acme.caller/actions/sender' },
          ...createManagedPluginRuntimeIdentity('acme.caller', 'acme-caller-generation-1'),
          materialization: {
            pluginId: 'acme.caller',
            machineId: 'machine-caller',
            materializationId: 'materialization-caller-current',
          },
        },
      },
    })).resolves.toEqual({
      matched: true,
      result: {
        ok: true,
        result: { accepted: true },
        executionOrigin,
        ...(kind === 'bundled' ? { executionMaterialization } : {}),
      },
    });
    expect(target).toHaveBeenCalledTimes(1);
    expect(resolveCurrentPluginExecutionOrigin).toHaveBeenCalledOnce();
    expect(resolveCurrentPluginExecutionOrigin).toHaveBeenCalledWith('acme.target', signal);
  });

  it.each([
    { expectedExecutionOrigin: { serverIdentityId: 'srv_action_origin_fixture', materializationRef: {
      pluginId: 'acme.target', machineId: 'machine-target', materializationId: 'materialization-target-before',
    } } },
    { expectedExecutionRouting: { serverIdentityId: 'srv_other_home', machineId: 'machine-target', pluginId: 'acme.target' } },
    { expectedExecutionRouting: { serverIdentityId: 'srv_action_origin_fixture', machineId: 'machine-other', pluginId: 'acme.target' } },
    { expectedExecutionRouting: { serverIdentityId: 'srv_action_origin_fixture', machineId: 'machine-target', pluginId: 'acme.other' } },
  ] as const)('rejects a mismatched expected target before the handler without replacement disclosure (%j)', async (expectation) => {
    const externalAction = createAction('/unused/daemon.mjs', 'publish');
    const action: ResolvedActionContribution = {
      ...externalAction,
      pluginId: 'acme.target',
      definition: {
        ...externalAction.definition,
        surfaces: {
          ...externalAction.definition.surfaces,
          plugin: true,
        },
        contributionSurfaces: ['plugin'],
      },
    };
    const resolveCurrentPluginExecutionOrigin = vi.fn(async (pluginId: string) => (
      pluginId === 'acme.target'
        ? Object.freeze({
          serverIdentityId: 'srv_action_origin_fixture',
          materializationRef: Object.freeze({
            pluginId: 'acme.target',
            machineId: 'machine-target',
            materializationId: 'materialization-target-current',
          }),
        })
        : null
    ));
    const target = vi.fn(async () => ({ accepted: true }));
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [createTargetActionRegistration({ action, handler: target })],
    });

    const attempt = await executeContributedAction({
      runtimeRegistry: (await createExecutableRegistry({
        action,
        targetActionInvocations,
        resolveCurrentPluginExecutionOrigin,
        activateContributionsOnDemand: async () => [],
      })),
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: { title: 'Ready' },
      ...expectation,
      context: {
        surface: 'plugin',
        caller: {
          kind: 'plugin',
          pluginId: 'acme.caller',
          contribution: { id: 'sender', qualifiedId: 'acme.caller/actions/sender' },
          ...createManagedPluginRuntimeIdentity('acme.caller', 'acme-caller-generation-1'),
          materialization: {
            pluginId: 'acme.caller',
            machineId: 'machine-caller',
            materializationId: 'materialization-caller-current',
          },
        },
      },
    });

    expect(attempt).toEqual({
      matched: true,
      result: {
        ok: false,
        errorCode: 'plugin_action_execution_origin_mismatch',
        error: 'Expected target execution origin does not match the current target',
        actionHandlerInvocation: 'notStarted',
      },
    });
    expect(target).not.toHaveBeenCalled();
    expect(resolveCurrentPluginExecutionOrigin).toHaveBeenCalledTimes(1);
    if (!attempt.matched) throw new Error('Expected the declared contributed Action to match');
    expect(attempt.result).not.toHaveProperty('executionOrigin');
  });

  it('fails closed before invoking the target when origin capture has no fresh runtime owner', async () => {
    const externalAction = createAction('/unused/daemon.mjs', 'publish');
    const action: ResolvedActionContribution = {
      ...externalAction,
      pluginId: 'acme.target',
      definition: {
        ...externalAction.definition,
        surfaces: {
          ...externalAction.definition.surfaces,
          plugin: true,
        },
        contributionSurfaces: ['plugin'],
      },
    };
    const target = vi.fn(async () => ({ accepted: true }));
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [createTargetActionRegistration({ action, handler: target })],
    });

    await expect(executeContributedAction({
      runtimeRegistry: (await createExecutableRegistry({
        action,
        targetActionInvocations,
        activateContributionsOnDemand: async () => [],
      })),
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: { title: 'Ready' },
      captureExecutionOrigin: true,
      context: {
        surface: 'plugin',
        caller: {
          kind: 'plugin',
          pluginId: 'acme.caller',
          contribution: { id: 'sender', qualifiedId: 'acme.caller/actions/sender' },
          ...createManagedPluginRuntimeIdentity('acme.caller', 'acme-caller-generation-1'),
          materialization: {
            pluginId: 'acme.caller',
            machineId: 'machine-caller',
            materializationId: 'materialization-caller-current',
          },
        },
      },
    })).resolves.toEqual({
      matched: true,
      result: {
        ok: false,
        errorCode: 'plugin_action_execution_origin_unavailable',
        error: 'Current target execution origin is unavailable',
        actionHandlerInvocation: 'notStarted',
      },
    });
    expect(target).not.toHaveBeenCalled();
  });

  it('returns the executed result with its admission-time origin when the target origin changes during the handler', async () => {
    const externalAction = createAction('/unused/daemon.mjs', 'publish');
    const action: ResolvedActionContribution = {
      ...externalAction,
      pluginId: 'acme.target',
      definition: {
        ...externalAction.definition,
        surfaces: {
          ...externalAction.definition.surfaces,
          plugin: true,
        },
        contributionSurfaces: ['plugin'],
      },
    };
    let materializationId = 'materialization-target-before';
    const resolveCurrentPluginExecutionOrigin = vi.fn(async (pluginId: string) => (
      pluginId === 'acme.target'
        ? Object.freeze({
          serverIdentityId: 'srv_action_origin_fixture',
          materializationRef: Object.freeze({
            pluginId: 'acme.target',
            machineId: 'machine-target',
            materializationId,
          }),
        })
        : null
    ));
    const target = vi.fn(async () => {
      materializationId = 'materialization-target-after';
      return { accepted: true };
    });
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [createTargetActionRegistration({ action, handler: target })],
    });
    const runtimeRegistry = await createExecutableRegistry({
      action,
      targetActionInvocations,
      resolveCurrentPluginExecutionOrigin,
      activateContributionsOnDemand: async () => [],
    });
    const admittedOrigin = {
      serverIdentityId: 'srv_action_origin_fixture',
      materializationRef: {
        pluginId: 'acme.target',
        machineId: 'machine-target',
        materializationId: 'materialization-target-before',
      },
    };
    const invoke = () => executeContributedAction({
      runtimeRegistry,
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: { title: 'Ready' },
      captureExecutionOrigin: true,
      expectedExecutionOrigin: admittedOrigin,
      context: {
        surface: 'plugin',
        caller: {
          kind: 'plugin',
          pluginId: 'acme.caller',
          contribution: { id: 'sender', qualifiedId: 'acme.caller/actions/sender' },
          ...createManagedPluginRuntimeIdentity('acme.caller', 'acme-caller-generation-1'),
          materialization: {
            pluginId: 'acme.caller',
            machineId: 'machine-caller',
            materializationId: 'materialization-caller-current',
          },
        },
      },
    });

    // The effect ran under the admitted origin; its honest result and that
    // admitted origin are returned, never a post-effect failure.
    await expect(invoke()).resolves.toEqual({
      matched: true,
      result: { ok: true, result: { accepted: true }, executionOrigin: admittedOrigin },
    });
    // The retired origin grants no later routing: the next admission refuses
    // it before any effect.
    await expect(invoke()).resolves.toEqual({
      matched: true,
      result: {
        ok: false,
        errorCode: 'plugin_action_execution_origin_mismatch',
        error: 'Expected target execution origin does not match the current target',
        actionHandlerInvocation: 'notStarted',
      },
    });
    expect(target).toHaveBeenCalledTimes(1);
    expect(resolveCurrentPluginExecutionOrigin).toHaveBeenCalledTimes(2);
  });

  it('returns the executed result when the target origin disappears during the handler', async () => {
    const externalAction = createAction('/unused/daemon.mjs', 'publish');
    const action: ResolvedActionContribution = {
      ...externalAction,
      pluginId: 'acme.target',
      definition: {
        ...externalAction.definition,
        surfaces: {
          ...externalAction.definition.surfaces,
          plugin: true,
        },
        contributionSurfaces: ['plugin'],
      },
    };
    let originAvailable = true;
    const resolveCurrentPluginExecutionOrigin = vi.fn(async (pluginId: string) => (
      pluginId === 'acme.target' && originAvailable
        ? Object.freeze({
          serverIdentityId: 'srv_action_origin_fixture',
          materializationRef: Object.freeze({
            pluginId: 'acme.target',
            machineId: 'machine-target',
            materializationId: 'materialization-target-before',
          }),
        })
        : null
    ));
    const target = vi.fn(async () => {
      originAvailable = false;
      return { accepted: true };
    });
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [createTargetActionRegistration({ action, handler: target })],
    });
    const runtimeRegistry = await createExecutableRegistry({
      action,
      targetActionInvocations,
      resolveCurrentPluginExecutionOrigin,
      activateContributionsOnDemand: async () => [],
    });
    const invoke = () => executeContributedAction({
      runtimeRegistry,
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: { title: 'Ready' },
      captureExecutionOrigin: true,
      context: {
        surface: 'plugin',
        caller: {
          kind: 'plugin',
          pluginId: 'acme.caller',
          contribution: { id: 'sender', qualifiedId: 'acme.caller/actions/sender' },
          ...createManagedPluginRuntimeIdentity('acme.caller', 'acme-caller-generation-1'),
          materialization: {
            pluginId: 'acme.caller',
            machineId: 'machine-caller',
            materializationId: 'materialization-caller-current',
          },
        },
      },
    });

    await expect(invoke()).resolves.toEqual({
      matched: true,
      result: {
        ok: true,
        result: { accepted: true },
        executionOrigin: {
          serverIdentityId: 'srv_action_origin_fixture',
          materializationRef: {
            pluginId: 'acme.target',
            machineId: 'machine-target',
            materializationId: 'materialization-target-before',
          },
        },
      },
    });
    await expect(invoke()).resolves.toEqual({
      matched: true,
      result: {
        ok: false,
        errorCode: 'plugin_action_execution_origin_unavailable',
        error: 'Current target execution origin is unavailable',
        actionHandlerInvocation: 'notStarted',
      },
    });
    expect(target).toHaveBeenCalledTimes(1);
    expect(resolveCurrentPluginExecutionOrigin).toHaveBeenCalledTimes(2);
  });

  it('keeps an ordinary contributed action result when the target origin retires during the handler', async () => {
    const externalAction = createAction('/unused/daemon.mjs', 'publish');
    const action: ResolvedActionContribution = {
      ...externalAction,
      pluginId: 'acme.target',
      definition: {
        ...externalAction.definition,
        surfaces: {
          ...externalAction.definition.surfaces,
          plugin: true,
        },
        contributionSurfaces: ['plugin'],
      },
    };
    let originAvailable = true;
    const resolveCurrentPluginExecutionOrigin = vi.fn(async (pluginId: string) => (
      pluginId === 'acme.target' && originAvailable
        ? Object.freeze({
          serverIdentityId: 'srv_action_origin_fixture',
          materializationRef: Object.freeze({
            pluginId: 'acme.target',
            machineId: 'machine-target',
            materializationId: 'materialization-target-before',
          }),
        })
        : null
    ));
    const target = vi.fn(async () => {
      originAvailable = false;
      return { accepted: true };
    });
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [createTargetActionRegistration({ action, handler: target })],
    });

    const attempt = await executeContributedAction({
      runtimeRegistry: (await createExecutableRegistry({
        action,
        targetActionInvocations,
        resolveCurrentPluginExecutionOrigin,
        activateContributionsOnDemand: async () => [],
      })),
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: { title: 'Ready' },
      context: {
        surface: 'plugin',
        caller: {
          kind: 'plugin',
          pluginId: 'acme.caller',
          contribution: { id: 'sender', qualifiedId: 'acme.caller/actions/sender' },
          ...createManagedPluginRuntimeIdentity('acme.caller', 'acme-caller-generation-1'),
          materialization: {
            pluginId: 'acme.caller',
            machineId: 'machine-caller',
            materializationId: 'materialization-caller-current',
          },
        },
      },
    });

    expect(attempt).toEqual({
      matched: true,
      result: { ok: true, result: { accepted: true } },
    });
    expect(target).toHaveBeenCalledTimes(1);
    expect(resolveCurrentPluginExecutionOrigin).not.toHaveBeenCalled();
  });

  it('rejects only the replaced contributor occurrence while an unrelated plugin remains valid', async () => {
    const externalAction = createAction('/unused/daemon.mjs', 'publish');
    const replacementAction: ResolvedActionContribution = {
      ...externalAction,
      pluginId: 'acme.contributor',
      definition: {
        ...externalAction.definition,
        surfaces: {
          ...externalAction.definition.surfaces,
          plugin: true,
        },
        contributionSurfaces: ['plugin'],
      },
    };
    const replacementHandler = vi.fn(async () => ({ handledBy: 'replacement' }));
    const unrelatedAction: ResolvedActionContribution = {
      ...replacementAction,
      pluginId: 'acme.unrelated',
      definition: {
        ...replacementAction.definition,
        id: 'unrelated-publish',
      },
    };
    const unrelatedHandler = vi.fn(async () => ({ handledBy: 'unrelated' }));
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [
        createTargetActionRegistration({ action: replacementAction, handler: replacementHandler }),
        createTargetActionRegistration({ action: unrelatedAction, handler: unrelatedHandler }),
      ],
    });
    const baseRuntimeRegistry = (await createExecutableRegistry({
      action: replacementAction,
      targetActionInvocations,
      readPluginOccurrenceId: (pluginId) => ({
        'acme.contributor': 'occurrence-a-replacement',
        'acme.unrelated': 'occurrence-b-stable',
      }[pluginId] as never ?? null),
      activateContributionsOnDemand: async () => [],
    }));
    const runtimeRegistry: ResolvedExecutablePluginRuntimeRegistry = {
      ...baseRuntimeRegistry,
      contributes: createResolvedContributionRegistry({ actions: [replacementAction, unrelatedAction] }),
    };

    const staleRequest = {
      runtimeRegistry,
      actionId: buildQualifiedPluginContributionKey({ pluginId: replacementAction.pluginId ?? '', localId: replacementAction.definition.id }),
      input: { title: 'Ready' },
      expectedContributorOccurrenceId: 'occurrence-a-retired',
      context: {
        surface: 'plugin' as const,
        caller: {
          kind: 'plugin' as const,
          pluginId: 'acme.target',
          contribution: { id: 'providers', qualifiedId: 'acme.target/points/providers' },
          ...createManagedPluginRuntimeIdentity('acme.target', 'acme-target-generation-1'),
          materialization: {
            pluginId: 'acme.target',
            machineId: 'machine-target',
            materializationId: 'materialization-target-current',
          },
        },
      },
    };
    const staleAttempt = await executeContributedAction(staleRequest);

    expect(staleAttempt).toEqual({
      matched: true,
      result: {
        ok: false,
        errorCode: 'plugin_action_generation_retired',
        error: 'Admitted contributor occurrence is no longer current',
        actionHandlerInvocation: 'notStarted',
      },
    });
    expect(replacementHandler).not.toHaveBeenCalled();

    const unrelatedRequest = {
      runtimeRegistry,
      actionId: buildQualifiedPluginContributionKey({ pluginId: unrelatedAction.pluginId ?? '', localId: unrelatedAction.definition.id }),
      input: { title: 'Ready' },
      expectedContributorOccurrenceId: 'occurrence-b-stable',
      context: {
        surface: 'plugin' as const,
        caller: {
          kind: 'plugin' as const,
          pluginId: 'acme.target',
          contribution: { id: 'providers', qualifiedId: 'acme.target/points/providers' },
          ...createManagedPluginRuntimeIdentity('acme.target', 'acme-target-generation-1'),
          materialization: {
            pluginId: 'acme.target',
            machineId: 'machine-target',
            materializationId: 'materialization-target-current',
          },
        },
      },
    };
    await expect(executeContributedAction(unrelatedRequest)).resolves.toEqual({
      matched: true,
      result: { ok: true, result: { handledBy: 'unrelated' } },
    });
    expect(unrelatedHandler).toHaveBeenCalledOnce();
    expect(replacementHandler).not.toHaveBeenCalled();
  });

  it('preserves a known admitted contributor result when its occurrence retires during the handler', async () => {
    const externalAction = createAction('/unused/daemon.mjs', 'publish');
    const action: ResolvedActionContribution = {
      ...externalAction,
      pluginId: 'acme.contributor',
      definition: {
        ...externalAction.definition,
        surfaces: {
          ...externalAction.definition.surfaces,
          plugin: true,
        },
        contributionSurfaces: ['plugin'],
      },
    };
    let occurrenceId = 'occurrence-a';
    const handler = vi.fn(async () => {
      occurrenceId = 'occurrence-b';
      return { handledBy: 'retired-a' };
    });
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [createTargetActionRegistration({ action, handler })],
    });
    const runtimeRegistry = (await createExecutableRegistry({
      action,
      targetActionInvocations,
      readPluginOccurrenceId: (pluginId) => (
        pluginId === 'acme.contributor' ? occurrenceId as never : null
      ),
      activateContributionsOnDemand: async () => [],
    }));

    const request = {
      runtimeRegistry,
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: { title: 'Ready' },
      expectedContributorOccurrenceId: 'occurrence-a',
      context: {
        surface: 'plugin' as const,
        caller: {
          kind: 'plugin' as const,
          pluginId: 'acme.target',
          contribution: { id: 'providers', qualifiedId: 'acme.target/points/providers' },
          ...createManagedPluginRuntimeIdentity('acme.target', 'acme-target-generation-1'),
          materialization: {
            pluginId: 'acme.target',
            machineId: 'machine-target',
            materializationId: 'materialization-target-current',
          },
        },
      },
    };
    await expect(executeContributedAction(request)).resolves.toEqual({
      matched: true,
      result: {
        ok: true,
        result: { handledBy: 'retired-a' },
      },
    });
    expect(handler).toHaveBeenCalledOnce();
  });

  it('preserves a known admitted contributor result when its real runtime materialization retires', async () => {
    const externalAction = createAction('/unused/daemon.mjs', 'publish');
    const action: ResolvedActionContribution = {
      ...externalAction,
      pluginId: 'acme.contributor',
      definition: {
        ...externalAction.definition,
        surfaces: {
          ...externalAction.definition.surfaces,
          plugin: true,
        },
        contributionSurfaces: ['plugin'],
      },
    };
    let materializationId = 'materialization-a';
    const handler = vi.fn(async () => {
      materializationId = 'materialization-b';
      return { handledBy: 'retired-materialization-a' };
    });
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [createTargetActionRegistration({ action, handler })],
    });
    const runtimeRegistry = {
      ...(await createExecutableRegistry({
        action,
        targetActionInvocations,
        readPluginOccurrenceId: (pluginId) => (
          pluginId === 'acme.contributor' ? 'occurrence-a' as never : null
        ),
        activateContributionsOnDemand: async () => [],
      })),
      resolveCurrentPluginMaterializationRef: (pluginId: string) => (
        pluginId === 'acme.contributor'
          ? Object.freeze({
            pluginId,
            machineId: 'machine-contributor',
            materializationId,
          })
          : null
      ),
    };

    const request = {
      runtimeRegistry,
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: { title: 'Ready' },
      expectedContributorOccurrenceId: 'occurrence-a',
      expectedContributorMaterializationId: 'materialization-a',
      context: {
        surface: 'plugin' as const,
        caller: {
          kind: 'plugin' as const,
          pluginId: 'acme.target',
          contribution: { id: 'providers', qualifiedId: 'acme.target/points/providers' },
          ...createManagedPluginRuntimeIdentity('acme.target', 'acme-target-generation-1'),
          materialization: {
            pluginId: 'acme.target',
            machineId: 'machine-target',
            materializationId: 'materialization-target-current',
          },
        },
      },
    };

    await expect(executeContributedAction(request)).resolves.toEqual({
      matched: true,
      result: {
        ok: true,
        result: { handledBy: 'retired-materialization-a' },
      },
    });
    expect(handler).toHaveBeenCalledOnce();
  });

  it('refuses an unadmitted Action even when its projection claims first-party provenance', async () => {
    const externalAction = createAction('/unused/daemon.mjs', 'mint-client-auth');
    const action: ResolvedActionContribution = {
      ...externalAction,
      provenance: 'first_party',
      source: { kind: 'bundled' },
      definition: {
        ...externalAction.definition,
        dangerLevel: 'safe',
        scopes: ['settings'],
        surfaces: {
          ...externalAction.definition.surfaces,
          cli: false,
          ui: true,
        },
        contributionSurfaces: ['ui'],
      },
    };
    const target = vi.fn(async () => ({ status: 'minted' }));
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [{
        pluginId: 'acme.action.plugin',
        pluginVersion: '1.0.0',
        occurrenceId: createPluginRuntimeOccurrenceId('acme.action.plugin'),
        localId: 'mint-client-auth',
        definition: {
          id: 'mint-client-auth',
          dangerLevel: 'safe',
          scopes: ['settings'],
          surfaces: ['ui'],
        },
        handler: target,
      }],
    });
    const baseRegistry = (await createExecutableRegistry({
      action,
      targetActionInvocations,
      activateContributionsOnDemand: async () => [],
    }));
    const registry: ResolvedExecutablePluginRuntimeRegistry = {
      ...baseRegistry,
      contributes: {
        ...baseRegistry.contributes,
        actionsById: new Map([['acme.action.plugin/mint-client-auth', action]]),
      },
    };

    await expect(executeContributedAction({
      runtimeRegistry: registry,
      actionId: 'acme.action.plugin/mint-client-auth',
      input: {},
      context: { surface: 'ui' },
    })).resolves.toMatchObject({
      matched: true,
      result: {
        ok: false,
        errorCode: 'plugin_action_generation_retired',
        actionHandlerInvocation: 'notStarted',
      },
    });
    expect(target).not.toHaveBeenCalled();
  });

  it('executes one committed target action invocation', async () => {
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [physicalActionPlugin({
        action: {
          id: 'run', dangerLevel: 'safe', scopes: ['global'], surfaces: ['cli'],
          title: 'Run target', execution: { target: 'daemon' },
          resultSchema: { type: 'object', required: ['executedBy'], properties: { executedBy: { const: 'target' } } },
        },
        handlerBody: 'return { executedBy: "target" };',
    })] });
    try {
    await expect(executeContributedAction({
      runtimeRegistry: fixture.registry, actionId: 'acme.action.plugin/run', input: {}, context: { surface: 'cli' },
    })).resolves.toEqual({ matched: true, result: { ok: true, result: { executedBy: 'target' } } });
    expect(readPhysicalInvocationCount(fixture)).toBe(1);
    } finally {
      await fixture.dispose();
    }
  });

  it('preserves a null result from the committed target action registry', async () => {
    const action = createAction('/unused/daemon.mjs', 'clear');
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [createTargetActionRegistration({ action, handler: async () => null })],
    });
    const registry = (await createExecutableRegistry({
      action,
      targetActionInvocations,
      activateContributionsOnDemand: async () => [],
    }));

    await expect(executeContributedAction({
      runtimeRegistry: registry,
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: {},
      context: { surface: 'cli' },
    })).resolves.toEqual({
      matched: true,
      result: { ok: true, result: null },
    });
  });

  it('normalizes a void target result to schema-validated null through the contributed-action owner', async () => {
    const baseAction = createAction('/unused/daemon.mjs', 'clear-void');
    const action: ResolvedActionContribution = {
      ...baseAction,
      definition: {
        ...baseAction.definition,
        outputSchema: { type: 'null' },
      },
    };
    const target = vi.fn(async () => undefined);
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [createTargetActionRegistration({ action, handler: target })],
    });
    const registry = (await createExecutableRegistry({
      action,
      targetActionInvocations,
      activateContributionsOnDemand: async () => [],
    }));

    await expect(executeContributedAction({
      runtimeRegistry: registry,
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: {},
      context: { surface: 'cli' },
    })).resolves.toEqual({
      matched: true,
      result: { ok: true, result: null },
    });
    expect(target).toHaveBeenCalledOnce();
  });

  it('returns the committed target failure', async () => {
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [physicalActionPlugin({
      action: { id: 'run', title: 'Run target', dangerLevel: 'safe', scopes: ['global'], surfaces: ['cli'], execution: { target: 'daemon' } },
      handlerBody: 'throw new Error("target failed");',
    })] });
    try {
    await expect(executeContributedAction({
      runtimeRegistry: fixture.registry, actionId: 'acme.action.plugin/run', input: {}, context: { surface: 'cli' },
    })).resolves.toMatchObject({ matched: true, result: { ok: false, errorCode: 'plugin_action_execution_failed' } });
    expect(readPhysicalInvocationCount(fixture)).toBe(1);
    } finally {
      await fixture.dispose();
    }
  });

  it('returns target result validation failures', async () => {
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [physicalActionPlugin({
        action: {
          id: 'run', dangerLevel: 'safe', scopes: ['global'], surfaces: ['cli'],
          title: 'Run target', execution: { target: 'daemon' },
          resultSchema: { type: 'object', required: ['owner'], properties: { owner: { const: 'target' } } },
        },
        handlerBody: 'return { wrong: true };',
    })] });
    try {
    await expect(executeContributedAction({
      runtimeRegistry: fixture.registry, actionId: 'acme.action.plugin/run', input: {}, context: { surface: 'cli' },
    })).resolves.toMatchObject({
      matched: true,
      result: { ok: false, errorCode: 'plugin_action_result_schema_invalid' },
    });
    expect(readPhysicalInvocationCount(fixture)).toBe(1);
    } finally {
      await fixture.dispose();
    }
  });

  it('rejects non-JSON plugin action results even when no output schema is declared', async () => {
    const action = createAction('/unused/daemon.mjs', 'non-json-result');
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    // Deliberately cross the SDK result type to exercise the runtime boundary.
    const handler = vi.fn(async () => cyclic as never);
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [createTargetActionRegistration({ action, handler })],
    });
    const registry = (await createExecutableRegistry({
      action,
      targetActionInvocations,
      activateContributionsOnDemand: async () => [],
    }));

    await expect(executeContributedAction({
      runtimeRegistry: registry,
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: {},
      context: { surface: 'cli' },
    })).resolves.toEqual({
      matched: true,
      result: {
        ok: false,
        errorCode: 'plugin_action_result_schema_invalid',
        error: 'Plugin action result must be JSON-safe',
      },
    });
  });

  it('fails closed when a declared target action is still unbound', async () => {
    const action: ResolvedActionContribution = {
      ...createAction('/unused/daemon.mjs', 'run'),
      definition: {
        ...createAction('/unused/daemon.mjs', 'run').definition,
        dangerLevel: 'safe', scopes: ['global'], contributionSurfaces: ['cli'],
      },
    };
    const activateContributionsOnDemand = vi.fn(async () => []);
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [], expectedActions: [{ pluginId: 'acme.action.plugin', localId: 'run' }],
    });
    const registry = (await createExecutableRegistry({
      action, targetActionInvocations, activateContributionsOnDemand,
    }));

    await expect(executeContributedAction({
      runtimeRegistry: registry, actionId: 'acme.action.plugin/run', input: {}, context: { surface: 'cli' },
    })).resolves.toMatchObject({
      matched: true,
      result: { ok: false, errorCode: 'plugin_action_handler_missing' },
    });
    expect(activateContributionsOnDemand).toHaveBeenCalledWith([{
      pluginId: 'acme.action.plugin',
      family: 'actions',
      localId: 'run',
    }]);
  });

  it('requires qualified identity when two target plugins publish the same local action id', async () => {
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: ['alpha', 'beta'].map((owner) => physicalActionPlugin({
      pluginId: `acme.${owner}`,
      action: { id: 'run', title: 'Run target', dangerLevel: 'safe', scopes: ['global'], surfaces: ['cli'], execution: { target: 'daemon' } },
      handlerBody: `return { owner: ${JSON.stringify(owner)} };`,
    })) });
    try {
    await expect(executeContributedAction({ runtimeRegistry: fixture.registry, actionId: 'acme.beta/run', input: {}, context: { surface: 'cli' } }))
      .resolves.toEqual({ matched: true, result: { ok: true, result: { owner: 'beta' } } });
    await expect(executeContributedAction({ runtimeRegistry: fixture.registry, actionId: 'run', input: {}, context: { surface: 'cli' } }))
      .resolves.toEqual({ matched: false });
    expect(readPhysicalInvocationCount(fixture, 'acme.alpha')).toBe(0);
    expect(readPhysicalInvocationCount(fixture, 'acme.beta')).toBe(1);
    } finally {
      await fixture.dispose();
    }
  });

  it('does not turn a globally supplied local action id into authority even when only one plugin matches', async () => {
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [physicalActionPlugin({
      pluginId: 'acme.alpha',
      action: { id: 'run', title: 'Run target', dangerLevel: 'safe', scopes: ['global'], surfaces: ['cli'], execution: { target: 'daemon' } },
      handlerBody: 'return { owner: "alpha" };',
    })] });
    try {
    await expect(executeContributedAction({ runtimeRegistry: fixture.registry, actionId: 'run', input: {}, context: { surface: 'cli' } }))
      .resolves.toEqual({ matched: false });
    expect(readPhysicalInvocationCount(fixture, 'acme.alpha')).toBe(0);
    await expect(executeContributedAction({ runtimeRegistry: fixture.registry, actionId: 'acme.alpha/run', input: {}, context: { surface: 'cli' } }))
      .resolves.toEqual({ matched: true, result: { ok: true, result: { owner: 'alpha' } } });
    expect(readPhysicalInvocationCount(fixture, 'acme.alpha')).toBe(1);
    } finally {
      await fixture.dispose();
    }
  });

  it('does not import a daemon module to resolve an unbound static action export', async () => {
    const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-action-exec-'));
    const daemonEntryPath = join(pluginRoot, 'daemon.mjs');
    await writeFile(daemonEntryPath, 'throw new Error("static action module must not be imported");\n', 'utf8');
    const action = createAction(daemonEntryPath);

    const result = await executeContributedAction({
      registry: createRegistry(action),
      actionId: 'acme.action.plugin/review/start',
      input: { scope: 'diff' },
      context: {
        defaultSessionId: 'sess-1',
        surface: 'cli',
      },
    });

    expect(result).toEqual({
      matched: true,
      result: {
        ok: false,
        errorCode: 'plugin_action_handler_missing',
        error: 'Plugin action is not bound through named activation',
        actionHandlerInvocation: 'notStarted',
      },
    });
  });

  it('activates an Action with CLI and tool presentation through its Action registration', async () => {
    const source = createAction('/unused/daemon.mjs', 'start');
    const action = { ...source, definition: { ...source.definition,
      cli: { path: ['acme'] }, tool: { name: 'acme_start' } } };
    const activationDemands: unknown[] = [];
    let targetActions: TargetActionInvocationRegistration[] = [];
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: targetActions,
      expectedActions: [{ pluginId: 'acme.action.plugin', localId: action.definition.id }],
      readActions: () => targetActions,
    });
    const registry = (await createExecutableRegistry({
      action,
      targetActionInvocations,
      activateContributionsOnDemand: async (demands) => {
        activationDemands.push(...demands);
        targetActions = [createTargetActionRegistration({
          action,
          handler: async (input, context) => ({
            actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
            input,
            pluginId: context.plugin.id,
            surface: context.surface ?? 'cli',
          }),
        })];
        targetActionInvocations.refresh();
        return [{ pluginId: action.pluginId ?? '', diagnostics: [] }];
      },
    }));

    const result = await executeContributedAction({
      runtimeRegistry: registry,
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: { scope: 'command' },
      context: {
        surface: 'cli',
      },
    });

    expect(activationDemands).toEqual([{
      pluginId: 'acme.action.plugin',
      family: 'actions',
      localId: 'start',
    }]);
    expect(result).toEqual({
      matched: true,
      result: {
        ok: true,
        result: {
          actionId: 'acme.action.plugin/start',
          input: {
            scope: 'command',
          },
          pluginId: 'acme.action.plugin',
          surface: 'cli',
        },
      },
    });
  });

  it('returns activation diagnostics before invoking an action handler when lazy activation fails', async () => {
    const action = createAction('/unused/daemon.mjs', 'action/fail');
    const handler = vi.fn(async () => null);
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [],
      expectedActions: [{ pluginId: 'acme.action.plugin', localId: action.definition.id }],
    });
    const diagnostics = [{ code: 'plugin_activation_failed' as const, message: 'Activation failed for Acme' }];
    const registry: ResolvedExecutablePluginRuntimeRegistry = {
      ...await createExecutableRegistry({
        action,
        targetActionInvocations,
        activateContributionsOnDemand: async () => [{ pluginId: action.pluginId ?? '', diagnostics }],
      }),
      targetActivationFacts: [{
        pluginId: action.pluginId ?? '', pluginVersion: '1.0.0', source: 'development',
        occurrenceId: 'activation-failed', host: 'daemon', platform: 'linux', occurredAtMs: 1,
        status: 'unavailable', required: [{ family: 'actions', localId: action.definition.id }], bound: [], diagnostics,
      }],
    };

    const result = await executeContributedAction({
      runtimeRegistry: registry,
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: {},
      context: {
        surface: 'cli',
      },
    });

    expect(handler).not.toHaveBeenCalled();
    expect(result).toEqual({
      matched: true,
      result: {
        ok: false,
        errorCode: 'plugin_activation_failed',
        error: 'Activation failed for Acme',
        actionHandlerInvocation: 'notStarted',
      },
    });
  });

  it('uses the committed target action generation instead of stale sourceSpec trust metadata', async () => {
    const trustedAction = createAction('/unused/daemon.mjs', 'untrusted');
    const action: ResolvedActionContribution = {
      ...trustedAction,
      sourceSpec: {
        ...trustedAction.sourceSpec!,
        kind: 'path',
        trustPolicy: 'prompt',
      },
    };
    const handler = vi.fn(async () => ({ ok: true as const, data: null }));
    const activateContributionsOnDemand = vi.fn(async () => [{ pluginId: action.pluginId ?? '', diagnostics: [] }]);
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [createTargetActionRegistration({ action, handler })],
    });
    const registry = (await createExecutableRegistry({ action, targetActionInvocations, activateContributionsOnDemand }));

    const result = await executeContributedAction({
      runtimeRegistry: registry,
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: {},
      context: { surface: 'cli' },
    });

    expect(handler).toHaveBeenCalledOnce();
    expect(activateContributionsOnDemand).not.toHaveBeenCalled();
    expect(result).toEqual({
      matched: true,
      result: { ok: true, result: { ok: true, data: null } },
    });
  });

  it('fails closed before invoking a plugin action when input does not match inputSchema', async () => {
    const fixture = await createAuthoredAdmittedPluginRuntimeFixture({ plugins: [physicalActionPlugin({
      action: {
        id: 'run', title: 'Run target', dangerLevel: 'safe', scopes: ['global'], surfaces: ['cli'], execution: { target: 'daemon' },
        inputSchema: {
          type: 'object',
          required: ['scope'],
          properties: {
            scope: { type: 'string' },
          },
          additionalProperties: false,
        },
      },
      handlerBody: 'return { ok: true };',
    })] });
    try {
    const result = await executeContributedAction({
      runtimeRegistry: fixture.registry,
      actionId: 'acme.action.plugin/run',
      input: { scope: 123 },
      context: {
        surface: 'cli',
      },
    });

    expect(result).toEqual({
      matched: true,
      result: {
        ok: false,
        errorCode: 'plugin_action_input_schema_invalid',
        error: 'plugin_action_input_schema_invalid',
        // Content-free repair facts name the field and expectation, never the rejected value.
        details: { issues: [{ code: 'type', expected: 'string', path: ['scope'], message: 'Expected string' }] },
        actionHandlerInvocation: 'notStarted',
      },
    });
    expect(readPhysicalInvocationCount(fixture)).toBe(0);
    } finally {
      await fixture.dispose();
    }
  });

  it('validates null-prototype JSON enum inputs and const results without throwing', async () => {
    const baseAction = createAction('/unused/daemon.mjs', 'safe-json');
    const action: ResolvedActionContribution = {
      ...baseAction,
      definition: {
        ...baseAction.definition,
        inputSchema: {
          type: 'object',
          required: ['selection'],
          properties: {
            selection: {
              enum: [{ valueOf: 'literal', nested: [{ enabled: true }], amount: 4 }],
            },
          },
          additionalProperties: false,
        },
        outputSchema: {
          const: { valueOf: 'result', nested: [{ accepted: true }], amount: 4 },
        },
      },
    };
    const selection = Object.assign(Object.create(null) as Record<string, unknown>, {
      amount: 4,
      nested: [Object.assign(Object.create(null) as Record<string, unknown>, { enabled: true })],
      valueOf: 'literal',
    });
    const data = Object.assign(Object.create(null) as Record<string, unknown>, {
      nested: [Object.assign(Object.create(null) as Record<string, unknown>, { accepted: true })],
      valueOf: 'result',
      amount: 4,
    });
    // Deliberately preserve the null prototype to exercise strict JSON normalization.
    const handler = vi.fn(async () => data as never);
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [createTargetActionRegistration({ action, handler })],
    });

    const result = await executeContributedAction({
      runtimeRegistry: (await createExecutableRegistry({
        action,
        targetActionInvocations,
        activateContributionsOnDemand: async () => [],
      })),
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: { selection },
      context: { surface: 'cli' },
    });

    expect(result).toEqual({ matched: true, result: { ok: true, result: data } });
    expect(handler).toHaveBeenCalledOnce();
  });

  it('rejects accessor-backed enum input with a coded result without invoking the accessor', async () => {
    const baseAction = createAction('/unused/daemon.mjs', 'accessor-json');
    const action: ResolvedActionContribution = {
      ...baseAction,
      definition: {
        ...baseAction.definition,
        inputSchema: {
          type: 'object',
          required: ['selection'],
          properties: { selection: { enum: [{ valueOf: 'literal', enabled: true }] } },
          additionalProperties: false,
        },
      },
    };
    let accessorReads = 0;
    const selection = { enabled: true } as Record<string, unknown>;
    Object.defineProperty(selection, 'valueOf', {
      enumerable: true,
      get() {
        accessorReads += 1;
        throw new Error('accessor must not execute');
      },
    });
    const handler = vi.fn(async () => null);
    const targetActionInvocations = createTargetActionInvocationRegistry({
      actions: [createTargetActionRegistration({ action, handler })],
    });

    const result = await executeContributedAction({
      runtimeRegistry: (await createExecutableRegistry({
        action,
        targetActionInvocations,
        activateContributionsOnDemand: async () => [],
      })),
      actionId: buildQualifiedPluginContributionKey({ pluginId: action.pluginId ?? '', localId: action.definition.id }),
      input: { selection },
      context: { surface: 'cli' },
    });

    expect(result).toEqual({
      matched: true,
      result: {
        ok: false,
        errorCode: 'plugin_action_input_schema_invalid',
        error: 'Plugin action input does not match its manifest inputSchema',
        actionHandlerInvocation: 'notStarted',
      },
    });
    expect(accessorReads).toBe(0);
    expect(handler).not.toHaveBeenCalled();
  });

  it('fails closed when a plugin action is not declared for the requested surface', async () => {
    const pluginRoot = await mkdtemp(join(tmpdir(), 'happier-plugin-action-exec-'));
    const daemonEntryPath = await writeActionDaemon(pluginRoot);

    const result = await executeContributedAction({
      registry: createRegistry(createAction(daemonEntryPath)),
      actionId: 'acme.action.plugin/review/start',
      input: {},
      context: {
        defaultSessionId: 'sess-1',
        surface: 'mcp',
      },
    });

    expect(result).toEqual({
      matched: true,
      result: {
        ok: false,
        errorCode: 'plugin_action_unavailable',
        error: 'Plugin action is not available on the requested surface',
        actionHandlerInvocation: 'notStarted',
      },
    });
  });

  it('does not activate plugin runtime while checking built-in action ids', async () => {
    const result = await executeContributedAction({
      actionId: 'session.list',
      input: { limit: 2 },
      context: {
        surface: 'cli',
      },
    });

    expect(result).toEqual({ matched: false });
  });

  it('does not synthesize a process-local runtime for external action ids', async () => {
    const result = await executeContributedAction({
      actionId: 'acme.review.start',
      input: {},
      context: {
        surface: 'cli',
      },
    });

    expect(result).toEqual({ matched: false });
  });
});
