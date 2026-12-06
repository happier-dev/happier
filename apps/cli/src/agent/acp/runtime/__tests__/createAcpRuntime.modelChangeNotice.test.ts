import { describe, expect, it, vi } from 'vitest';

import { buildDevinSessionModelsFromConfigOptions } from '@/backends/devin/acp/modelControls';
import { createTestAcpRuntime as createAcpRuntime } from '@/testkit/backends/acpRuntime';
import type { Metadata } from '@/api/types';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { createApprovedPermissionHandler } from '@/testkit/backends/permissionHandler';
import { createSessionClientWithMetadata } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createFakeAcpRuntimeBackend, type FakeAcpRuntimeBackend } from '@/testkit/backends/acpRuntimeBackend';

function createNoticeHarness(params: Readonly<{
  provider: string;
  backend: FakeAcpRuntimeBackend;
  deriveSessionModelsFromConfigOptions?: typeof buildDevinSessionModelsFromConfigOptions;
  startupModelId?: string;
  deferMetadata?: boolean;
}>) {
  const { session, getMetadata } = createSessionClientWithMetadata({ initialMetadata: createTestMetadata() });
  const sendSessionEvent = vi.fn();
  const deferredMetadata: Array<(metadata: Metadata) => Metadata> = [];
  const updateMetadata = params.deferMetadata
    ? (updater: (metadata: Metadata) => Metadata) => { deferredMetadata.push(updater); }
    : session.updateMetadata;
  const runtime = createAcpRuntime({
    provider: params.provider,
    directory: '/tmp',
    session: { ...session, updateMetadata, sendSessionEvent },
    messageBuffer: new MessageBuffer(),
    mcpServers: {},
    permissionHandler: createApprovedPermissionHandler(),
    onThinkingChange: () => {},
    ensureBackend: async () => params.backend,
    ...(params.deriveSessionModelsFromConfigOptions
      ? { deriveSessionModelsFromConfigOptions: params.deriveSessionModelsFromConfigOptions }
      : {}),
    ...(params.startupModelId ? { startupOverrides: { model: { modelId: params.startupModelId } } } : {}),
  });
  const notices = () => sendSessionEvent.mock.calls.map(([event]) => event);
  const flushMetadata = async () => {
    for (const updater of deferredMetadata.splice(0)) await session.updateMetadata(updater);
  };
  return { runtime, notices, getMetadata, flushMetadata, updateMetadata: session.updateMetadata };
}

function devinConfigOptions(currentValue: string) {
  return [{
    id: 'model',
    name: 'Model',
    type: 'select',
    currentValue,
    options: [
      { value: 'swe-2-medium', name: 'SWE-2 Medium' },
      { value: 'swe-2-high', name: 'SWE-2 High' },
      { value: 'swe-2-max', name: 'SWE-2 Max' },
      { value: 'swe-1-6-fast', name: 'SWE-1.6 Fast' },
    ],
  }];
}

describe('createAcpRuntime (model change notice)', () => {
  it('announces Devin model switches but not the initial model or effort-only changes', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const { runtime, notices } = createNoticeHarness({
      provider: 'devin',
      backend,
      deriveSessionModelsFromConfigOptions: buildDevinSessionModelsFromConfigOptions,
    });
    await runtime.startOrLoad({ resumeId: null });

    const emitCurrent = (currentValue: string) => backend.emit({
      type: 'event',
      name: 'config_options_update',
      payload: { configOptions: devinConfigOptions(currentValue) },
    });

    emitCurrent('swe-2-max');
    emitCurrent('swe-2-high');
    expect(notices()).toEqual([]);

    emitCurrent('swe-1-6-fast');
    emitCurrent('swe-1-6-fast');
    emitCurrent('swe-2-medium');
    expect(notices()).toEqual([
      { type: 'message', message: 'Model changed to SWE-1.6 Fast' },
      { type: 'message', message: 'Model changed to SWE-2' },
    ]);
  });

  it('uses the normalized live catalog for model updates before metadata catches up', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const { runtime, notices, flushMetadata, getMetadata } = createNoticeHarness({
      provider: 'codex', backend, deferMetadata: true,
    });
    await runtime.startOrLoad({ resumeId: null });

    backend.emit({
      type: 'event',
      name: 'session_models_state',
      payload: {
        currentModelId: 'model-a',
        availableModels: [{ modelId: 'model-a', name: 'Model A' }, { modelId: 'model-b', name: 'Model B' }],
      },
    });
    backend.emit({ type: 'event', name: 'current_model_update', payload: { currentModelId: 'model-b' } });
    backend.emit({ type: 'event', name: 'current_model_update', payload: { currentModelId: 'model-unlisted' } });

    expect(getMetadata().sessionModelsV1).toBeUndefined();
    expect(notices()).toEqual([
      { type: 'message', message: 'Model changed to Model B' },
      { type: 'message', message: 'Model changed to model-unlisted' },
    ]);
    await flushMetadata();
    expect(getMetadata().sessionModelsV1).toMatchObject({
      currentModelId: 'model-unlisted',
      availableModels: [{ id: 'model-a', name: 'Model A' }, { id: 'model-b', name: 'Model B' }],
    });
  });

  it('retains a catalog seed published while a current-only observation is queued', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const { runtime, notices, flushMetadata, getMetadata, updateMetadata } = createNoticeHarness({
      provider: 'codex', backend, deferMetadata: true,
    });
    await runtime.startOrLoad({ resumeId: null });

    backend.emit({ type: 'event', name: 'current_model_update', payload: { currentModelId: 'model-a' } });
    const seed = {
      v: 1 as const, provider: 'codex', updatedAt: 12, currentModelId: 'model-b',
      availableModels: [{ id: 'model-b', name: 'Model B' }],
    };
    await updateMetadata((metadata) => ({ ...metadata, sessionModelsV1: seed, acpSessionModelsV1: seed }));
    await flushMetadata();
    expect(getMetadata().sessionModelsV1).toEqual({ ...seed, currentModelId: 'model-a' });
    backend.emit({ type: 'event', name: 'current_model_update', payload: { currentModelId: 'model-b' } });
    expect(notices()).toEqual([{ type: 'message', message: 'Model changed to Model B' }]);
  });

  it.each([
    { requestedModels: [], firstModel: 'model-b', firstNotice: [], secondModel: 'model-a', secondName: 'Model A' },
    { requestedModels: ['model-b'], firstModel: 'model-b', firstNotice: [], secondModel: 'model-a', secondName: 'Model A' },
    { requestedModels: [], firstModel: 'model-c', firstNotice: ['Model C'], secondModel: 'model-b', secondName: 'Model B' },
    {
      requestedModels: ['model-c', 'model-b'],
      firstModel: 'model-b',
      firstNotice: ['Model B'],
      secondModel: 'model-a',
      secondName: 'Model A',
    },
  ])('handles readback of $firstModel after startup and requests $requestedModels', async ({
    requestedModels, firstModel, firstNotice, secondModel, secondName,
  }) => {
    const models = [
      { id: 'model-a', name: 'Model A' }, { id: 'model-b', name: 'Model B' }, { id: 'model-c', name: 'Model C' },
    ];
    const backend = createFakeAcpRuntimeBackend({
      async startSession() {
        backend.emit({ type: 'event', name: 'session_models_state', payload: { currentModelId: 'model-a', availableModels: models } });
        return { sessionId: 'sess_main' };
      },
      async setSessionModel(_sessionId, modelId) {
        backend.emit({ type: 'event', name: 'current_model_update', payload: { currentModelId: modelId, modelEvidence: 'request_ack' } });
      },
    });
    const { runtime, notices } = createNoticeHarness({ provider: 'codex', backend, startupModelId: 'model-b' });
    await runtime.startOrLoad({ resumeId: null });

    for (const modelId of requestedModels) await runtime.setSessionModel(modelId);
    expect(notices()).toEqual([]);
    const observeModel = (currentModelId: string) =>
      backend.emit({ type: 'event', name: 'current_model_update', payload: { currentModelId } });
    const changes = (names: string[]) => names.map((name) => ({ type: 'message', message: `Model changed to ${name}` }));
    observeModel(firstModel);
    expect(notices()).toEqual(changes(firstNotice));
    observeModel(secondModel);
    expect(notices()).toEqual(changes([...firstNotice, secondName]));
  });

  it.each(['model-a', 'model-b'])('keeps startup quiet when an effort acknowledgement echoes %s', async (cachedModel) => {
    const models = [{ id: 'model-a', name: 'Model A' }, { id: 'model-b', name: 'Model B' }];
    const backend = createFakeAcpRuntimeBackend({
      async startSession() {
        backend.emit({ type: 'event', name: 'session_models_state', payload: { currentModelId: 'model-a', availableModels: models } });
        return { sessionId: 'sess_main' };
      },
      async setSessionModel(_sessionId, modelId) {
        backend.emit({ type: 'event', name: 'current_model_update', payload: { currentModelId: modelId, modelEvidence: 'request_ack' } });
      },
      async setSessionConfigOption(_sessionId, configId) {
        backend.emit({
          type: 'event',
          name: 'config_options_update',
          payload: {
            configOptions: [{ id: 'model', name: 'Model', type: 'select', currentValue: cachedModel,
              options: models.map((model) => ({ value: model.id, name: model.name })) }],
            modelEvidence: 'request_ack',
            acknowledgedConfigId: configId,
          },
        });
      },
    });
    const { runtime, notices } = createNoticeHarness({ provider: 'codex', backend, startupModelId: 'model-b' });
    await runtime.startOrLoad({ resumeId: null });

    await runtime.setSessionConfigOption('reasoning_effort', 'high');
    backend.emit({ type: 'event', name: 'current_model_update', payload: { currentModelId: 'model-b' } });
    expect(notices()).toEqual([]);
  });

  it('does not announce the provider default being replaced by the startup model, only later switches', async () => {
    let backend!: FakeAcpRuntimeBackend;
    const models = [{ id: 'model-a', name: 'Model A' }, { id: 'model-b', name: 'Model B' }];
    backend = createFakeAcpRuntimeBackend({
      async startSession() {
        backend.emit({ type: 'event', name: 'session_models_state', payload: { currentModelId: 'model-a', availableModels: models } });
        return { sessionId: 'sess_main' };
      },
      async setSessionModel(_sessionId, modelId) {
        backend.emit({ type: 'event', name: 'current_model_update', payload: { currentModelId: modelId } });
      },
    });
    const { runtime, notices } = createNoticeHarness({ provider: 'codex', backend, startupModelId: 'model-b' });

    await runtime.startOrLoad({ resumeId: null });
    expect(notices()).toEqual([]);

    await runtime.setSessionModel('model-a');
    expect(notices()).toEqual([{ type: 'message', message: 'Model changed to Model A' }]);
  });
});
