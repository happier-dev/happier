import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { probeModelsFromAcpBackend } from '@/capabilities/probes/agentModelsProbe';

import { AcpBackend } from '../AcpBackend';
import { writeAcpTestAgentScript } from '../testkit/subprocessHarness';
import type { AgentMessage } from '../../core/AgentMessage';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createTestAcpRuntime } from '@/testkit/backends/acpRuntime';
import { createSessionClientWithMetadata } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createApprovedPermissionHandler } from '@/testkit/backends/permissionHandler';
import { MessageBuffer } from '@/ui/ink/messageBuffer';
import { createRuntimeOverrideSynchronizers } from '@/agent/runtime/createRuntimeOverrideSynchronizers';
import { reportSessionControlTerminalFailure } from '@/agent/runtime/runStandardAcpProvider';
import { withExecutionRunBackendModelOptions } from '@/agent/executionRuns/runtime/applyExecutionRunBackendModelOptions';

function writeFakeAcpAgentScript(params: { dir: string; emptyModels?: boolean; emptyModelChoices?: boolean; confirmSecondModelRequest?: boolean; modelViaConfig?: boolean; modernModelsOnly?: boolean; rejectModelSelection?: boolean; modelConfigId?: string }): string {
  const src = `
    import { appendFileSync } from 'node:fs';
    const decoder = new TextDecoder();
    let buf = '';
    let modelRequests = 0;
    const modelConfig = currentValue => [{
      id: ${JSON.stringify(params.modelConfigId ?? 'model')}, name: 'Model', category: 'model', type: 'select', currentValue,
      options: [{ value: 'model-a', name: 'Model A' }, { value: 'model-b', name: 'Model B' }],
    }];

    function send(obj) {
      process.stdout.write(JSON.stringify(obj) + '\\n');
    }

    function ok(id, result) {
      if (${params.emptyModels === true} && result.models) result.models.availableModels = [];
      if (${params.emptyModelChoices === true} && result.models) {
        result.configOptions = [{ id: 'model', name: 'Model', type: 'select', currentValue: 'model-a', options: [] }];
        delete result.models;
      }
      send({ jsonrpc: '2.0', id, result });
    }

    process.stdin.on('data', (chunk) => {
      buf += decoder.decode(chunk, { stream: true });
      const lines = buf.split('\\n');
      buf = lines.pop() || '';

      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed) continue;
        let req;
        try { req = JSON.parse(trimmed); } catch { continue; }
        if (!req || typeof req !== 'object') continue;
        const id = req.id;
        const method = req.method;
        if (id === undefined || id === null || typeof method !== 'string') continue;
        appendFileSync(${JSON.stringify(join(params.dir, 'requests.jsonl'))}, JSON.stringify(req) + '\\n');

        if (method === 'initialize') {
          ok(id, { protocolVersion: 1, authMethods: [] });
          continue;
        }

        if (method === 'session/new') {
          if (${params.modelViaConfig === true}) {
            ok(id, { sessionId: 'test-session', configOptions: modelConfig('model-a') });
            continue;
          }
          ok(id, {
            sessionId: 'test-session',
            models: {
              currentModelId: 'model-a',
              availableModels: [
                {
                  id: 'model-a',
                  name: 'Model A',
                  description: 'Fast',
                  modelOptions: [
                    {
                      id: 'reasoning_effort',
                      name: 'Thinking',
                      type: 'select',
                      currentValue: 'medium',
                      options: [
                        { value: 'medium', name: 'Medium' },
                        { value: 'high', name: 'High', description: 'More depth' },
                      ],
                    },
                    {
                      id: 'service_tier',
                      name: 'Speed',
                      type: 'select',
                      currentValue: 'fast',
                      options: [
                        { value: 'standard', name: 'Standard' },
                        { value: 'fast', name: 'Fast' },
                      ],
                    },
                  ],
                },
                { id: 'model-b', name: 'Model B', description: 'Accurate' },
              ],
            },
          });
          continue;
        }

        if (method === 'session/set_config_option') {
          if (${params.rejectModelSelection === true}) {
            send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Model unavailable' } });
            continue;
          }
          if (${params.modernModelsOnly === true}) {
            ok(id, { configOptions: modelConfig(req.params.value) });
            continue;
          }
          if (++modelRequests === 2) send({
            jsonrpc: '2.0', method: 'session/update', params: {
              sessionId: 'test-session',
              update: { sessionUpdate: 'config_option_update', configOptions: modelConfig(req.params.value) },
            },
          });
          ok(id, {});
          continue;
        }

        if (method === 'session/set_model') {
          if (${params.rejectModelSelection === true}) {
            send({ jsonrpc: '2.0', id, error: { code: -32602, message: 'Model unavailable' } });
            continue;
          }
          if (${params.modernModelsOnly === true}) {
            send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
            continue;
          }
          modelRequests++;
          if (${params.confirmSecondModelRequest === true} && modelRequests === 2) send({
            jsonrpc: '2.0', method: 'session/update', params: {
              sessionId: 'test-session',
              update: { sessionUpdate: 'config_option_update', configOptions: modelConfig(req.params.modelId) },
            },
          });
          ok(id, {});
          continue;
        }

        ok(id, {});
      }
    });
  `;

  return writeAcpTestAgentScript({
    dir: params.dir,
    fileName: 'fake-acp-agent.mjs',
    source: src,
  });
}

describe('AcpBackend session models', () => {
  it.each(['model', ' vendor/model '] as const)('uses the advertised %s selector for custom ACP startup and switches in both directions', async (modelConfigId) => {
    await withTempDir('happier-acp-custom-model-', async (dir) => {
      const scriptPath = writeFakeAcpAgentScript({ dir, modelViaConfig: true, modernModelsOnly: true, modelConfigId });
      const backend = new AcpBackend({ agentName: 'custom', cwd: dir, command: process.execPath, args: [scriptPath] });
      const { session, getMetadata } = createSessionClientWithMetadata({ initialMetadata: createTestMetadata({
        modelOverrideV1: { v: 1, updatedAt: 1, modelId: 'model-b' },
      }) });
      const runtime = createTestAcpRuntime({
        provider: 'acp:custom', directory: dir, session, messageBuffer: new MessageBuffer(),
        mcpServers: {}, permissionHandler: createApprovedPermissionHandler(),
        onThinkingChange: () => {}, ensureBackend: async () => backend,
      });
      try {
        await runtime.startOrLoad({});
        expect(getMetadata().sessionModelsV1?.currentModelId).toBe('model-b');
        await runtime.setSessionModel('model-a');
        expect(getMetadata().sessionModelsV1?.currentModelId).toBe('model-a');
        await runtime.setSessionModel('model-b');
        expect(getMetadata().sessionModelsV1?.currentModelId).toBe('model-b');
        const requests: Array<{ method: string; params: { configId?: string; value?: string } }> = readFileSync(join(dir, 'requests.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
        expect(requests.filter((request) => request.method.startsWith('session/set_')).map((request) => [request.method, request.params.configId, request.params.value])).toEqual([
          ['session/set_config_option', modelConfigId, 'model-b'],
          ['session/set_config_option', modelConfigId, 'model-a'],
          ['session/set_config_option', modelConfigId, 'model-b'],
        ]);
      } finally { await runtime.reset(); }
    });
  });

  it('rejects custom ACP startup when the advertised model selection fails before pending input can drain', async () => {
    await withTempDir('happier-acp-custom-model-rejected-', async (dir) => {
      const scriptPath = writeFakeAcpAgentScript({ dir, modelViaConfig: true, modernModelsOnly: true, rejectModelSelection: true });
      const backend = new AcpBackend({ agentName: 'custom', cwd: dir, command: process.execPath, args: [scriptPath] });
      const { session, getMetadata } = createSessionClientWithMetadata({ initialMetadata: createTestMetadata({
        modelOverrideV1: { v: 1, updatedAt: 1, modelId: 'model-b' },
      }) });
      let drained = false;
      const runtime = createTestAcpRuntime({
        provider: 'acp:custom', directory: dir, session, messageBuffer: new MessageBuffer(),
        mcpServers: {}, permissionHandler: createApprovedPermissionHandler(),
        onThinkingChange: () => {}, ensureBackend: async () => backend,
        pendingQueue: { drainAfterStartOrLoad: true, inputConsumer: { drainPending: async () => {
          drained = true;
          return { materialized: 0, stoppedReason: 'no_pending' };
        } } },
      });
      try {
        await expect(runtime.startOrLoad({})).rejects.toThrow('Model unavailable');
        expect(drained).toBe(false);
        expect(getMetadata().sessionModelsV1?.currentModelId).toBe('model-a');
      } finally { await runtime.reset(); }
    });
  });

  const startWithSavedModel = async (dir: string, params: { modelId: string; emptyModels?: boolean; modelViaConfig?: boolean; deferPendingDrain?: boolean }) => {
    const scriptPath = writeFakeAcpAgentScript({ dir, rejectModelSelection: true, emptyModels: params.emptyModels, modelViaConfig: params.modelViaConfig });
    const backend = new AcpBackend({ agentName: 'custom', cwd: dir, command: process.execPath, args: [scriptPath] });
    const fixture = createSessionClientWithMetadata({ initialMetadata: createTestMetadata({
      modelOverrideV1: { v: 1, updatedAt: 1, modelId: params.modelId },
    }) });
    const events: string[] = [];
    const session = {
      ...fixture.session,
      getMetadataSnapshot: fixture.getMetadata,
      updateMetadata: async (updater: Parameters<typeof fixture.session.updateMetadata>[0]) => { fixture.session.updateMetadata(updater); },
      sendSessionEvent: (event: { type: string; message?: string }) => { events.push(event.message ?? event.type); },
    };
    const messageBuffer = new MessageBuffer();
    const runtime = createTestAcpRuntime({
      provider: 'acp:custom', directory: dir, session, messageBuffer,
      mcpServers: {}, permissionHandler: createApprovedPermissionHandler(),
      onThinkingChange: () => {}, ensureBackend: async () => backend,
      pendingQueue: { drainAfterStartOrLoad: true, inputConsumer: { drainPending: async () => {
        events.push('drain');
        return { materialized: 0, stoppedReason: 'no_pending' };
      } } },
    });
    let started = false;
    const overrides = createRuntimeOverrideSynchronizers({
      session, runtime, isStarted: () => started,
      reportTerminalFailure: (failure) => reportSessionControlTerminalFailure({ failure, session, messageBuffer, formatError: String }),
    });
    overrides.syncFromMetadata();
    const start = async () => {
      await runtime.startOrLoad(params.deferPendingDrain === false ? {} : { deferPendingDrain: true });
      started = true;
    };
    return { runtime, overrides, events, start, getMetadata: fixture.getMetadata };
  };

  it.each([true, false])('opens a session whose saved model is no longer offered, with one notice before input (config selector: %s)', async (modelViaConfig) => {
    await withTempDir('happier-acp-retired-model-', async (dir) => {
      const { runtime, overrides, events, start, getMetadata } = await startWithSavedModel(dir, { modelId: 'model-retired', modelViaConfig });
      try {
        await start();
        await overrides.flushPendingAfterStart();
        overrides.syncFromMetadata();
        expect(await overrides.flushPendingAfterStart()).toBe(true);
        await runtime.drainPendingAfterStartOrLoad();
        expect(events).toEqual([expect.stringMatching(/"model-retired".*"model-a"/), 'drain']);
        expect(getMetadata().modelOverrideV1).toMatchObject({ modelId: null });
        expect(getMetadata().sessionModelsV1?.currentModelId).toBe('model-a');
      } finally { await runtime.reset(); }
    });
  });

  it.each([
    ['the model is still offered', { modelId: 'model-b' }],
    ['the provider offers no models', { modelId: 'model-retired', emptyModels: true }],
    ['nothing would handle the rejected choice before input', { modelId: 'model-retired', deferPendingDrain: false }],
  ])('keeps startup closed when %s', async (_reason, params) => {
    await withTempDir('happier-acp-rejected-model-', async (dir) => {
      const { runtime, events, start } = await startWithSavedModel(dir, params);
      try {
        await expect(start()).rejects.toThrow('Model unavailable');
        expect(events).toEqual([]);
      } finally { await runtime.reset(); }
    });
  });

  it('applies execution-run models through advertised config options without a built-in provider policy', async () => {
    await withTempDir('happier-acp-custom-run-model-', async (dir) => {
      const scriptPath = writeFakeAcpAgentScript({ dir, modelViaConfig: true, modernModelsOnly: true });
      const backend = new AcpBackend({ agentName: 'custom', cwd: dir, command: process.execPath, args: [scriptPath] });
      try {
        await withExecutionRunBackendModelOptions(backend, { modelId: 'model-b' }).startSession();
        expect(backend.getSessionConfigOptionsState()?.find((option) => option.id === 'model')?.currentValue).toBe('model-b');
      } finally { await backend.dispose(); }
    });
  });
  it('reports successful empty config model choices through preflight', async () => {
    await withTempDir('happier-acp-empty-config-probe-', async (dir) => {
      const scriptPath = writeFakeAcpAgentScript({ dir, emptyModelChoices: true });
      const backend = new AcpBackend({ agentName: 'test', cwd: dir, command: process.execPath, args: [scriptPath] });
      try {
        expect(await probeModelsFromAcpBackend({ backend, timeoutMs: 10_000 })).toEqual([{ id: 'default', name: 'Default' }]);
      } finally { await backend.dispose(); }
    });
  });

  it.each(['empty', 'empty_config_options', 'legacy_model_ack'] as const)('publishes %s through the real ACP transport and runtime', async (observation) => {
    await withTempDir('happier-acp-model-observation-', async (dir) => {
      const scriptPath = writeFakeAcpAgentScript({ dir, emptyModels: observation === 'empty', emptyModelChoices: observation === 'empty_config_options' });
      const backend = new AcpBackend({ agentName: 'test', cwd: dir, command: process.execPath, args: [scriptPath] });
      const { session, getMetadata } = createSessionClientWithMetadata({ initialMetadata: createTestMetadata({
        sessionModelsV1: {
          v: 1, provider: 'grok', updatedAt: 1, currentModelId: 'old',
          availableModels: [{ id: 'old', name: 'Old' }],
        },
      }) });
      const runtime = createTestAcpRuntime({
        provider: 'grok', directory: dir, session, messageBuffer: new MessageBuffer(),
        mcpServers: {}, permissionHandler: createApprovedPermissionHandler(),
        onThinkingChange: () => {}, ensureBackend: async () => backend,
      });
      try {
        await runtime.startOrLoad({});
        if (observation !== 'legacy_model_ack') {
          expect(getMetadata().sessionModelsV1).toMatchObject({ currentModelId: 'model-a', availableModels: [] });
        } else {
          const catalogObservedAt = getMetadata().sessionModelsV1?.updatedAt;
          await runtime.setSessionModel('model-b');
          await expect.poll(() => getMetadata().sessionModelsV1?.currentModelId).toBe('model-b');
          expect(getMetadata().sessionModelsV1?.updatedAt).toBe(catalogObservedAt);
          expect(getMetadata().sessionModelsV1?.availableModels.map((model) => model.id)).toEqual(['model-a', 'model-b']);
        }
        expect(getMetadata().sessionModelsV1).toEqual(getMetadata().acpSessionModelsV1);
      } finally { await runtime.reset(); }
    });
  });

  it.each(['legacy model', 'config option'] as const)('announces provider readback after an empty %s acknowledgement', async (transport) => {
    await withTempDir('happier-acp-model-notice-', async (dir) => {
      const modelViaConfig = transport === 'config option';
      const scriptPath = writeFakeAcpAgentScript({ dir, confirmSecondModelRequest: true, modelViaConfig });
      const backend = new AcpBackend({ agentName: 'test', cwd: dir, command: process.execPath, args: [scriptPath] });
      const { session, getMetadata } = createSessionClientWithMetadata();
      const notices: unknown[] = [];
      const runtime = createTestAcpRuntime({
        provider: 'grok', directory: dir,
        session: { ...session, sendSessionEvent: (event) => { notices.push(event); } },
        messageBuffer: new MessageBuffer(), mcpServers: {}, permissionHandler: createApprovedPermissionHandler(),
        onThinkingChange: () => {}, ensureBackend: async () => backend,
      });
      try {
        await runtime.startOrLoad({});
        const requestModel = () => modelViaConfig
          ? runtime.setSessionConfigOption('model', 'model-b')
          : runtime.setSessionModel('model-b');
        await requestModel();
        expect(getMetadata().sessionModelsV1?.currentModelId).toBe('model-b');
        expect(notices).toEqual([]);

        await requestModel();
        await expect.poll(() => notices).toEqual([{ type: 'message', message: 'Model changed to Model B' }]);
      } finally { await runtime.reset(); }
    });
  });

  it('captures models from newSession and can set the current model', async () => {
    await withTempDir('happier-acp-models-', async (dir) => {
      const scriptPath = writeFakeAcpAgentScript({ dir });

      let backend: AcpBackend | null = null;
      try {
        backend = new AcpBackend({
          agentName: 'test',
          cwd: dir,
          command: process.execPath,
          args: [scriptPath],
        });

        const events: AgentMessage[] = [];
        backend.onMessage((msg) => {
          if (msg.type === 'event') events.push(msg);
        });

        const started = await backend.startSession();
        expect(started.sessionId).toBe('test-session');

        const models = (backend as any).getSessionModelState?.();
        expect(models).toEqual({
          currentModelId: 'model-a',
          availableModels: [
            {
              id: 'model-a',
              name: 'Model A',
              description: 'Fast',
              modelOptions: [
                {
                  id: 'reasoning_effort',
                  name: 'Thinking',
                  type: 'select',
                  currentValue: 'medium',
                  options: [
                    { value: 'medium', name: 'Medium' },
                    { value: 'high', name: 'High', description: 'More depth' },
                  ],
                },
                {
                  id: 'service_tier',
                  name: 'Speed',
                  type: 'select',
                  currentValue: 'fast',
                  options: [
                    { value: 'standard', name: 'Standard' },
                    { value: 'fast', name: 'Fast' },
                  ],
                },
              ],
            },
            { id: 'model-b', name: 'Model B', description: 'Accurate' },
          ],
        });

        expect(events.some((e) => e.type === 'event' && e.name === 'session_models_state')).toBe(true);

        await (backend as any).setSessionModel(started.sessionId, 'model-b');
        const after = (backend as any).getSessionModelState?.();
        expect(after?.currentModelId).toBe('model-b');

        expect(events.some((e) => e.type === 'event' && e.name === 'current_model_update')).toBe(true);
      } finally {
        try {
          await backend?.dispose();
        } catch {}
      }
    });
  });

  it('rejects setSessionModel when sessionId does not match the active ACP session', async () => {
    await withTempDir('happier-acp-models-', async (dir) => {
      const scriptPath = writeFakeAcpAgentScript({ dir });

      let backend: AcpBackend | null = null;
      try {
        backend = new AcpBackend({
          agentName: 'test',
          cwd: dir,
          command: process.execPath,
          args: [scriptPath],
        });

        const started = await backend.startSession();
        expect(started.sessionId).toBe('test-session');

        await expect((backend as any).setSessionModel('not-the-session', 'model-b')).rejects.toThrow(
          /Session ID does not match the active ACP session/,
        );
      } finally {
        try {
          await backend?.dispose();
        } catch {}
      }
    });
  });
});
