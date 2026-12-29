import assert from 'node:assert/strict';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { isDeepStrictEqual as nodeIsDeepStrictEqual } from 'node:util';

import { PluginManifestV2Schema } from '@happier-dev/protocol';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { PluginApi, PluginClientApi } from '@happier-dev/plugin-sdk';
import type {
  PluginClientActionHandler,
  PluginClientActionUi,
} from '@happier-dev/plugin-sdk/actions';
import type { VoiceClientToolDefinition, VoiceRealtimeToolResult } from '@happier-dev/plugin-sdk/voice/client';

type VoiceProviderRuntime = Parameters<PluginApi['voiceProviders']['register']>[1];

import { activate as activatePackedTargetedClient } from '../../fixtures/plugin-platform/packed-targeted-contribution-projection/contributor/src/clientRuntime';
import { classifyActionFailure } from '../../fixtures/plugin-platform/packed-targeted-contribution-projection/contributor/ui/providerDetailActionFailure';

const APP_CLIENT_PLATFORMS = ['web', 'ios', 'android'] as const;

const PACKED_TARGETED_CONTRIBUTION_FIXTURE = {
  clientActionId: 'inspect-context',
  webOnlyClientActionId: 'inspect-web-only',
  writesLocalClientActionId: 'apply-local-effect',
  clientArtifactId: 'packed-client-runtime',
  voiceProviderId: 'packed-conversation',
  rendererId: 'provider-detail',
  appPageId: 'packed-provider-page',
} as const;

const PACKED_TARGETED_FIXTURE_ROOT = resolve(
  dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/plugin-platform/packed-targeted-contribution-projection',
);

// This is a provider-codec transport vector, not a composer assertion. The
// packed browser spec reads the real current-UI composer/reader boundary.
const CANONICAL_PLUGIN_PAGE_CURRENT_UI_CONTEXT = {
  navigation: { area: 'plugin', screen: 'page' },
  commands: [],
} as const;

async function readPackedTargetedContributorManifest(): Promise<unknown> {
  // Keep the temporary author project below the workspace so its public SDK
  // imports resolve exactly as they do for the source fixture test.
  const fixtureRoot = await mkdtemp(join(
    resolve(dirname(fileURLToPath(import.meta.url)), '../..'),
    '.packed-targeted-manifest-',
  ));
  const contributorRoot = join(fixtureRoot, 'contributor');
  try {
    await cp(join(PACKED_TARGETED_FIXTURE_ROOT, 'contributor'), contributorRoot, {
      recursive: true,
    });
    await cp(
      join(PACKED_TARGETED_FIXTURE_ROOT, 'public-protocol.ts'),
      join(contributorRoot, 'src', 'protocol.ts'),
    );
    const fixtureModule = await import(pathToFileURL(join(contributorRoot, 'src', 'index.ts')).href) as {
      manifest?: unknown;
    };
    assert.ok(fixtureModule.manifest, 'the fixture definePlugin source must export its manifest');
    return PluginManifestV2Schema.parse(fixtureModule.manifest);
  } finally {
    await rm(fixtureRoot, { recursive: true, force: true });
  }
}

function requireClientActionHandler(value: unknown): PluginClientActionHandler {
  assert.equal(typeof value, 'function');
  return value as PluginClientActionHandler;
}

function createPackedTargetedClientApi(
  registrations: Pick<PluginClientApi, 'actions' | 'voiceProviders'>,
): PluginClientApi {
  // This public plugin host boundary captures registrations while keeping the
  // author module and its provider codec real. This fixture declares no drag/drop or work-items families.
  return {
    ...registrations,
    dragSources: { register() { assert.fail('unexpected packed drag source registration'); } },
    dropTargets: { register() { assert.fail('unexpected packed drop target registration'); } },
    workItems: { register() { assert.fail('unexpected packed work items registration'); } },
  };
}

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isDeepStrictEqual(left: unknown, right: unknown): boolean {
  const normalize = (value: unknown): unknown => value === undefined
    ? undefined
    : JSON.parse(JSON.stringify(value));
  return nodeIsDeepStrictEqual(normalize(left), normalize(right));
}

function requireRecord(value: unknown, label: string): JsonRecord {
  if (!isRecord(value)) throw new Error(`${label}_must_be_an_object`);
  return value;
}

function requireArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label}_must_be_an_array`);
  return value;
}

function expectedPackedClientTarget(): JsonRecord {
  return {
    artifactId: PACKED_TARGETED_CONTRIBUTION_FIXTURE.clientArtifactId,
    exportName: 'activate',
  };
}

function expectedPackedClientActionInputSchema(): JsonRecord {
  return {
    '$schema': 'http://json-schema.org/draft-07/schema#',
    type: 'object',
    properties: {
      delayMs: { type: 'integer', minimum: 0, maximum: 60_000 },
    },
    additionalProperties: false,
  };
}

function assertPackedTargetedClientBoundaryManifest(manifest: unknown): void {
  const contributes = requireRecord(
    requireRecord(manifest, 'packed_targeted_client_manifest').contributes,
    'packed_targeted_client_manifest_contributes',
  );
  const actions = requireArray(
    contributes.actions,
    'packed_targeted_client_manifest_actions',
  ).map((value, index) => requireRecord(value, `packed_targeted_client_action_${index}`));
  const clientAction = actions.find(
    (action) => action.id === PACKED_TARGETED_CONTRIBUTION_FIXTURE.clientActionId,
  );
  const expectedTarget = expectedPackedClientTarget();
  if (
    !clientAction
    || !isDeepStrictEqual(clientAction.surfaces, ['ui', 'voice'])
    || !isDeepStrictEqual(clientAction.inputSchema, expectedPackedClientActionInputSchema())
    || !isDeepStrictEqual(clientAction.execution, {
      target: 'client',
      client: expectedTarget,
      platforms: APP_CLIENT_PLATFORMS,
    })
  ) {
    throw new Error('packed_targeted_client_action_boundary_invalid');
  }

  const webOnlyClientAction = actions.find(
    (action) => action.id === PACKED_TARGETED_CONTRIBUTION_FIXTURE.webOnlyClientActionId,
  );
  if (
    !webOnlyClientAction
    || !isDeepStrictEqual(webOnlyClientAction.surfaces, ['ui', 'voice'])
    || !isDeepStrictEqual(webOnlyClientAction.execution, {
      target: 'client',
      client: expectedTarget,
      platforms: ['web'],
    })
  ) {
    throw new Error('packed_targeted_web_only_client_action_boundary_invalid');
  }

  const writesLocalClientAction = actions.find(
    (action) => action.id === PACKED_TARGETED_CONTRIBUTION_FIXTURE.writesLocalClientActionId,
  );
  if (
    !writesLocalClientAction
    || !isDeepStrictEqual(writesLocalClientAction.surfaces, ['ui'])
    || writesLocalClientAction.dangerLevel !== 'writesLocal'
    || !isDeepStrictEqual(writesLocalClientAction.confirmation, {
      title: 'Apply packed local change?',
      body: 'This navigates only the invoking client within the packed fixture.',
      confirmLabel: 'Apply change',
    })
    || !isDeepStrictEqual(writesLocalClientAction.execution, {
      target: 'client',
      client: expectedTarget,
      platforms: APP_CLIENT_PLATFORMS,
    })
  ) {
    throw new Error('packed_targeted_writes_local_client_action_boundary_invalid');
  }

  const voiceProviders = requireArray(
    contributes.voiceProviders,
    'packed_targeted_client_manifest_voice_providers',
  ).map((value, index) => requireRecord(value, `packed_targeted_voice_provider_${index}`));
  const voiceProvider = voiceProviders.find(
    (provider) => provider.id === PACKED_TARGETED_CONTRIBUTION_FIXTURE.voiceProviderId,
  );
  if (
    !voiceProvider
    || !isDeepStrictEqual(voiceProvider.platforms, APP_CLIENT_PLATFORMS)
    || !isDeepStrictEqual(voiceProvider.client, expectedTarget)
    || !isDeepStrictEqual(voiceProvider.capabilities, {
      turn: { cancelResponse: false, bargeIn: false },

    })
  ) {
    throw new Error('packed_targeted_voice_provider_boundary_invalid');
  }

  const ui = requireRecord(contributes.ui, 'packed_targeted_client_manifest_ui');
  const renderers = requireArray(
    ui.renderers,
    'packed_targeted_client_manifest_renderers',
  ).map((value, index) => requireRecord(value, `packed_targeted_renderer_${index}`));
  const renderer = renderers.find(
    (candidate) => candidate.id === PACKED_TARGETED_CONTRIBUTION_FIXTURE.rendererId,
  );
  if (!renderer || !isDeepStrictEqual(renderer, {
    id: PACKED_TARGETED_CONTRIBUTION_FIXTURE.rendererId,
    kind: 'reactNative',
    artifact: PACKED_TARGETED_CONTRIBUTION_FIXTURE.rendererId,
    requiredHostMethods: ['executeAction', 'publishCurrentUiContext'],
  })) {
    throw new Error('packed_targeted_context_renderer_boundary_invalid');
  }

  const views = requireArray(
    ui.views,
    'packed_targeted_client_manifest_views',
  ).map((value, index) => requireRecord(value, `packed_targeted_view_${index}`));
  const appPage = views.find(
    (view) => view.id === PACKED_TARGETED_CONTRIBUTION_FIXTURE.appPageId,
  );
  if (!appPage || !isDeepStrictEqual(appPage, {
    id: PACKED_TARGETED_CONTRIBUTION_FIXTURE.appPageId,
    container: 'appPage',
    target: { kind: 'app' },
    renderer: PACKED_TARGETED_CONTRIBUTION_FIXTURE.rendererId,
    title: 'Packed targeted provider',
    instancePolicy: 'singleton',
    headerActions: [],
  })) {
    throw new Error('packed_targeted_context_app_page_boundary_invalid');
  }
}

test('parses the packed contributor fixture manifest and validates its shared Action and Voice client target', async () => {
  const manifest = await readPackedTargetedContributorManifest();

  assert.doesNotThrow(() => assertPackedTargetedClientBoundaryManifest(manifest));
});

test('activates the fixture client Actions and Voice together and forwards local navigation to the supplied UI port', async () => {
  const actionHandlers = new Map<string, unknown>();
  let voiceRuntime: VoiceProviderRuntime | undefined;
  activatePackedTargetedClient(createPackedTargetedClientApi({
    actions: {
      register(id, handler) {
        actionHandlers.set(id, handler);
      },
    },
    voiceProviders: {
      register(id, runtime) {
        assert.equal(id, PACKED_TARGETED_CONTRIBUTION_FIXTURE.voiceProviderId);
        voiceRuntime = runtime;
      },
    },
  }));

  assert.deepEqual([...actionHandlers.keys()].sort(), [
    PACKED_TARGETED_CONTRIBUTION_FIXTURE.clientActionId,
    PACKED_TARGETED_CONTRIBUTION_FIXTURE.webOnlyClientActionId,
    PACKED_TARGETED_CONTRIBUTION_FIXTURE.writesLocalClientActionId,
  ].sort());
  const actionHandler = requireClientActionHandler(
    actionHandlers.get(PACKED_TARGETED_CONTRIBUTION_FIXTURE.clientActionId),
  );
  assert.strictEqual(
    actionHandlers.get(PACKED_TARGETED_CONTRIBUTION_FIXTURE.webOnlyClientActionId),
    actionHandler,
  );
  const localEffectHandler = requireClientActionHandler(
    actionHandlers.get(PACKED_TARGETED_CONTRIBUTION_FIXTURE.writesLocalClientActionId),
  );
  assert.notStrictEqual(localEffectHandler, actionHandler);
  assert.equal(voiceRuntime?.kind, 'conversation');
  assert.equal(voiceRuntime?.microphoneMode, 'provider_managed');
  const result = await actionHandler({}, {
    invocationSurface: 'voice',
    signal: new AbortController().signal,
    currentUiContext: CANONICAL_PLUGIN_PAGE_CURRENT_UI_CONTEXT,
  } as never);
  assert.deepEqual(result, {
    screen: 'page',
    invocationSurface: 'voice',
  });

  const localEffectSignal = new AbortController().signal;
  const openedSurfaces: Array<Parameters<PluginClientActionUi['openSurface']>> = [];
  const openSurface: PluginClientActionUi['openSurface'] = async (...args) => {
    openedSurfaces.push(args);
  };
  const localEffectResult = await localEffectHandler({}, {
    invocationSurface: 'ui',
    signal: localEffectSignal,
    ui: { openSurface },
  } as never);
  assert.equal(openedSurfaces.length, 1);
  const [view, input, options] = openedSurfaces[0]!;
  assert.equal(view, PACKED_TARGETED_CONTRIBUTION_FIXTURE.appPageId);
  assert.equal(input, undefined);
  assert.equal(options?.subPath, 'local-effect');
  assert.strictEqual(options?.signal, localEffectSignal);
  assert.deepEqual(localEffectResult, {
    screen: 'packed-provider-detail',
    invocationSurface: 'ui',
  });
});

test('runs the packed Voice protocol with a React Native-compatible structural abort signal', async () => {
  let voiceRuntime: VoiceProviderRuntime | undefined;
  activatePackedTargetedClient(createPackedTargetedClientApi({
    actions: { register() {} },
    voiceProviders: {
      register(id, runtime) {
        assert.equal(id, PACKED_TARGETED_CONTRIBUTION_FIXTURE.voiceProviderId);
        voiceRuntime = runtime;
      },
    },
  }));

  assert.ok(voiceRuntime && voiceRuntime.kind === 'conversation');
  const runtime = voiceRuntime;
  const structuralSignal = { aborted: false, reason: undefined } as AbortSignal;
  assert.equal('throwIfAborted' in structuralSignal, false);

  const prepared = await runtime.protocol.prepare({ signal: structuralSignal } as never);
  assert.equal(prepared.kind, 'prepared');

  const connection = await runtime.createConnection({
    signal: structuralSignal,
    tools: [],
  } as never);
  const controlEvents = connection.controlEvents(structuralSignal)[Symbol.asyncIterator]();
  try {
    await connection.connect(structuralSignal);
    const firstControl = await controlEvents.next();
    assert.equal(firstControl.done, false);
  } finally {
    await connection.close({ code: 'user_stop' });
  }
});

test('settles the exact packed Voice invoke call from the canonical provider-redacted success', async () => {
  const actionHandlers = new Map<string, unknown>();
  let voiceRuntime: VoiceProviderRuntime | undefined;
  activatePackedTargetedClient(createPackedTargetedClientApi({
    actions: {
      register(id, handler) {
        actionHandlers.set(id, handler);
      },
    },
    voiceProviders: {
      register(id, runtime) {
        assert.equal(id, PACKED_TARGETED_CONTRIBUTION_FIXTURE.voiceProviderId);
        voiceRuntime = runtime;
      },
    },
  }));

  assert.ok(voiceRuntime && voiceRuntime.kind === 'conversation');
  const runtime = voiceRuntime;
  const tools = [{
    name: 'readCurrentUiContext',
    description: 'Fixture read tool.',
    parameters: { type: 'object' },
    async execute() {
      return {};
    },
  }, {
    name: 'invokeCurrentUiCommand',
    description: 'Fixture invoke tool.',
    parameters: { type: 'object' },
    async execute() {
      return {};
    },
  }] satisfies readonly VoiceClientToolDefinition[];
  const signalController = new AbortController();
  const connection = await runtime.createConnection({
    signal: signalController.signal,
    tools,
  } as never);
  const controlEvents = connection.controlEvents(signalController.signal)[Symbol.asyncIterator]();

  try {
    await connection.connect(signalController.signal);
    const firstControl = await controlEvents.next();
    assert.equal(firstControl.done, false, 'the fixture provider must report its supplied tool catalog');
    const [catalogEvent] = runtime.protocol.decodeControl(firstControl.value);
    assert.equal(catalogEvent?.type, 'transcript');
    assert.ok(catalogEvent && catalogEvent.type === 'transcript');
    assert.equal(
      catalogEvent.event.text,
      'Packed Voice current UI tools: readCurrentUiContext, invokeCurrentUiCommand.',
    );

    const secondControl = await controlEvents.next();
    assert.equal(secondControl.done, false, 'the fixture provider must request its named read tool');
    const [firstEvent] = runtime.protocol.decodeControl(secondControl.value);
    assert.equal(firstEvent?.type, 'tool_calls');
    assert.ok(firstEvent && firstEvent.type === 'tool_calls');
    assert.equal(firstEvent.calls.length, 1);
    const [readCall] = firstEvent.calls;
    assert.ok(readCall);
    assert.equal(readCall?.toolName, 'readCurrentUiContext');

    const readResult = {
      v: 1,
      responseId: readCall.responseId,
      callId: readCall.callId,
      toolName: readCall.toolName,
      order: readCall.order,
      status: 'success',
      image: { kind: 'image', mimeType: 'image/png', bytes: Uint8Array.of(9, 8, 7) },
      output: {
        navigation: CANONICAL_PLUGIN_PAGE_CURRENT_UI_CONTEXT.navigation,
        commands: [{
          id: 'current-ui-command:packed-targeted',
          title: 'Inspect packed provider context',
        }],
      },
    } as const satisfies Parameters<typeof runtime.encodeToolResults>[0][number];
    const encodedReadResult = runtime.encodeToolResults([readResult]);
    assert.deepEqual(encodedReadResult, [{
      kind: 'packed_tool_results',
      results: [{ ...readResult, image: { mimeType: 'image/png', bytes: [9, 8, 7] } }],
    }]);
    for (const control of encodedReadResult) {
      await connection.sendControl(control);
    }

    const thirdControl = await controlEvents.next();
    assert.equal(thirdControl.done, false, 'the fixture provider must request its named invoke tool');
    const [secondEvent] = runtime.protocol.decodeControl(thirdControl.value);
    assert.equal(secondEvent?.type, 'tool_calls');
    assert.ok(secondEvent && secondEvent.type === 'tool_calls');
    assert.equal(secondEvent.calls.length, 1);
    const [invokeCall] = secondEvent.calls;
    assert.ok(invokeCall);
    assert.equal(invokeCall?.toolName, 'invokeCurrentUiCommand');
    assert.deepEqual(invokeCall?.arguments, {
      commandId: 'current-ui-command:packed-targeted',
    });

    const unrelatedInvokeSuccess = {
      v: 1,
      responseId: invokeCall.responseId,
      callId: 'unrelated-packed-current-ui-command-call',
      toolName: invokeCall.toolName,
      order: invokeCall.order,
      status: 'success',
      output: { ok: true },
    } as const satisfies VoiceRealtimeToolResult;
    for (const control of runtime.encodeToolResults([unrelatedInvokeSuccess])) {
      await connection.sendControl(control);
    }
    const automaticContextUpdate = runtime.encodeContextUpdate('CURRENT UI CONTEXT\n\n{"navigation":{"area":"plugin"}}');
    for (const control of automaticContextUpdate) {
      await connection.sendControl(control);
    }
    const unrelatedSuccessProbe = await controlEvents.next();
    assert.equal(unrelatedSuccessProbe.done, false, 'an unrelated success must not settle the pending invoke call');
    const [automaticContextEvent] = runtime.protocol.decodeControl(unrelatedSuccessProbe.value);
    assert.equal(automaticContextEvent?.type, 'transcript');
    assert.ok(automaticContextEvent && automaticContextEvent.type === 'transcript');
    assert.match(automaticContextEvent.event.text, /^Packed Voice automatic context metadata received\./u);

    // The Voice provider boundary intentionally reduces successful Action and
    // current-UI command results to this settlement, retaining no UI result
    // fields. The fixture must correlate it to the call it issued rather than
    // using those private fields as a completion signal.
    const providerRedactedInvokeResult = { ok: true } as const;
    const invokeResult = {
      v: 1,
      responseId: invokeCall.responseId,
      callId: invokeCall.callId,
      toolName: invokeCall.toolName,
      order: invokeCall.order,
      status: 'success',
      output: providerRedactedInvokeResult,
    } as const satisfies VoiceRealtimeToolResult;
    for (const control of runtime.encodeToolResults([invokeResult])) {
      await connection.sendControl(control);
    }

    const completionControl = await new Promise<IteratorResult<unknown>>((resolve, reject) => {
      const timeout = setTimeout(() => {
        reject(new Error('packed_voice_completion_missing_after_provider_redacted_invoke_success'));
      }, 500);
      void controlEvents.next().then(
        (result) => {
          clearTimeout(timeout);
          resolve(result);
        },
        (error: unknown) => {
          clearTimeout(timeout);
          reject(error);
        },
      );
    });
    assert.equal(completionControl.done, false, 'the exact issued invoke call must settle the provider flow');
    const [completionEvent] = runtime.protocol.decodeControl(completionControl.value as never);
    assert.equal(completionEvent?.type, 'transcript');
    assert.ok(completionEvent && completionEvent.type === 'transcript');
    assert.equal(completionEvent.event.text, 'Packed Voice action completed for packed-provider-detail.');
  } finally {
    await connection.close({ code: 'user_stop' });
  }
});

test('round-trips a supplied context update through the fixture provider codec', async () => {
  let voiceRuntime: VoiceProviderRuntime | undefined;
  activatePackedTargetedClient(createPackedTargetedClientApi({
    actions: { register() {} },
    voiceProviders: {
      register(id, runtime) {
        assert.equal(id, PACKED_TARGETED_CONTRIBUTION_FIXTURE.voiceProviderId);
        voiceRuntime = runtime;
      },
    },
  }));

  assert.ok(voiceRuntime && voiceRuntime.kind === 'conversation');
  const runtime = voiceRuntime;
  const navigationUpdate = 'CURRENT UI CONTEXT\n\n{"navigation":{"area":"settings","screen":"voice"}}';
  const controls = runtime.encodeContextUpdate(navigationUpdate);
  assert.equal(controls.length, 1, 'the supplied context update must enter the provider codec');
  assert.match(
    JSON.stringify(controls),
    /CURRENT UI CONTEXT.*navigation.*settings.*voice/u,
    'the fixture codec must preserve the supplied provider-bound update',
  );

  const signalController = new AbortController();
  const connection = await runtime.createConnection({
    signal: signalController.signal,
    tools: [],
  } as never);
  const controlEvents = connection.controlEvents(signalController.signal)[Symbol.asyncIterator]();
  try {
    await connection.connect(signalController.signal);
    const catalogControl = await controlEvents.next();
    assert.equal(catalogControl.done, false, 'the fixture provider must report the empty supplied catalog');
    const [catalogEvent] = runtime.protocol.decodeControl(catalogControl.value);
    assert.equal(catalogEvent?.type, 'transcript');
    assert.ok(catalogEvent && catalogEvent.type === 'transcript');
    assert.equal(
      catalogEvent.event.text,
      'Packed Voice current UI tools: none.',
    );
    const [contextControl] = controls;
    assert.ok(contextControl);
    await connection.sendControl(contextControl);
    const transcriptControl = await controlEvents.next();
    assert.equal(transcriptControl.done, false, 'the encoded context update must be observable');
    const [transcriptEvent] = runtime.protocol.decodeControl(transcriptControl.value);
    assert.equal(transcriptEvent?.type, 'transcript');
    assert.ok(transcriptEvent && transcriptEvent.type === 'transcript');
    assert.equal(
      transcriptEvent.event.text,
      `Packed Voice automatic context metadata received.\n${navigationUpdate}`,
    );
  } finally {
    await connection.close({ code: 'user_stop' });
  }
});

test('aborts the fixture\'s deliberately delayed client Action before it settles', async () => {
  let registeredActionHandler: unknown;
  activatePackedTargetedClient(createPackedTargetedClientApi({
    actions: {
      register(id, handler) {
        if (id === PACKED_TARGETED_CONTRIBUTION_FIXTURE.clientActionId) {
          registeredActionHandler = handler;
        }
      },
    },
    voiceProviders: { register() {} },
  }));

  const actionHandler = requireClientActionHandler(registeredActionHandler);
  const controller = new AbortController();
  const pending = Promise.resolve(actionHandler({ delayMs: 60_000 }, {
    invocationSurface: 'ui',
    signal: controller.signal,
  } as never));
  controller.abort();
  await assert.rejects(
    pending,
    /packed_targeted_fixture_action_cancelled/u,
  );
});

test('only canonical PluginErrors map packed Action failures to retired or unavailable states', () => {
  assert.equal(classifyActionFailure({ code: 'stale_surface' }), 'action-error');
  assert.equal(
    classifyActionFailure(new PluginError({ code: 'stale_surface' })),
    'retired',
  );
  assert.equal(classifyActionFailure({ code: 'plugin_action_unavailable' }), 'action-error');
  assert.equal(
    classifyActionFailure(new PluginError({ code: 'plugin_action_unavailable' })),
    'platform-unavailable',
  );
});

