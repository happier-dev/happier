import { describe, expect, it, vi } from 'vitest';

import { buildDevinSessionModelsFromConfigOptions } from '@/backends/devin/acp/modelControls';
import { createTestAcpRuntime as createAcpRuntime } from '@/testkit/backends/acpRuntime';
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
}>) {
  const { session, getMetadata } = createSessionClientWithMetadata({ initialMetadata: createTestMetadata() });
  const sendSessionEvent = vi.fn();
  const runtime = createAcpRuntime({
    provider: params.provider,
    directory: '/tmp',
    session: { ...session, getMetadataSnapshot: getMetadata, sendSessionEvent },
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
  return { runtime, notices };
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

  it('labels current_model_update switches from the published model catalog', async () => {
    const backend = createFakeAcpRuntimeBackend();
    const { runtime, notices } = createNoticeHarness({ provider: 'codex', backend });
    await runtime.startOrLoad({ resumeId: null });

    backend.emit({
      type: 'event',
      name: 'session_models_state',
      payload: {
        currentModelId: 'model-a',
        availableModels: [{ id: 'model-a', name: 'Model A' }, { id: 'model-b', name: 'Model B' }],
      },
    });
    backend.emit({ type: 'event', name: 'current_model_update', payload: { currentModelId: 'model-b' } });
    backend.emit({ type: 'event', name: 'current_model_update', payload: { currentModelId: 'model-unlisted' } });

    expect(notices()).toEqual([
      { type: 'message', message: 'Model changed to Model B' },
      { type: 'message', message: 'Model changed to model-unlisted' },
    ]);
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
