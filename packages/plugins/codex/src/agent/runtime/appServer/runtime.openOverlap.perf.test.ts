import { describe, expect, it, vi } from 'vitest';
import type { AgentSessionModelsSource } from '@happier-dev/plugin-sdk/agents/runtime';

import type { DisposableCodexAppServerClient } from './client.js';
import {
  createCodexAppServerRuntime,
  startCodexAppServerRuntime,
  type CodexAppServerRuntimeHost,
} from './runtime.js';

function createOverlapHarness(options: Readonly<{
  rejectThreadOpen?: boolean;
  rejectModelList?: boolean;
  providerBinding?: boolean;
  resumeId?: string;
}> = {}) {
  let inFlight = 0;
  let maxInFlight = 0;
  let threadOpenResolved = false;
  let modelListStartedBeforeThreadResolved = false;
  const methods: string[] = [];

  let releaseThreadOpen!: () => void;
  const threadOpenGate = new Promise<void>((resolve) => { releaseThreadOpen = resolve; });

  const client: DisposableCodexAppServerClient = {
    launchFeatures: {},
    onNativeEvent: () => () => undefined,
    onExit: () => () => undefined,
    registerRequestHandler: () => () => undefined,
    registerNotificationHandler: () => () => undefined,
    notify: async () => undefined,
    dispose: async () => undefined,
    async request(method) {
      methods.push(method);
      if (method === 'thread/start' || method === 'thread/resume') {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        const timer = setTimeout(() => releaseThreadOpen(), 40);
        try {
          await threadOpenGate;
          if (options.rejectThreadOpen) throw new Error('thread open failed');
          threadOpenResolved = true;
          return {
            thread: { id: options.resumeId ?? 'thread-overlap-1' },
            model: 'gpt-5.5',
            reasoningEffort: 'low',
          };
        } finally {
          clearTimeout(timer);
          inFlight -= 1;
        }
      }
      if (method === 'model/list') {
        if (!threadOpenResolved) modelListStartedBeforeThreadResolved = true;
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        try {
          await new Promise((r) => setTimeout(r, 15));
          if (options.rejectModelList) throw new Error('model list failed');
          return {
            data: [{
              id: 'gpt-5.5',
              displayName: 'GPT-5.5',
              supported_reasoning_efforts: [
                { reasoning_effort: 'low', description: 'Low' },
                { reasoning_effort: 'high', description: 'High' },
              ],
              default_reasoning_effort: 'high',
            }],
          };
        } finally {
          inFlight -= 1;
        }
      }
      return {};
    },
  };

  let readModels: AgentSessionModelsSource['read'] | undefined;
  const host: CodexAppServerRuntimeHost = {
    baseProcessEnv: {},
    logger: { debug: vi.fn(), warn: vi.fn() },
    models: {
      bind(source) {
        readModels = source.read;
        return { dispose() {} };
      },
    },
    createClient: async () => client,
  };

  const runtime = createCodexAppServerRuntime({
    host,
    directory: '/tmp/codex-overlap-test',
    happierSessionId: 'session-overlap-test',
    ...(options.providerBinding ? {
      initialProviderBinding: {
        v: 1,
        modelProvider: 'happier_0123456789abcdef0123456789abcdef',
        config: {
          model_reasoning_effort: 'none',
          'model_providers.happier_0123456789abcdef0123456789abcdef': {
            name: 'Happier provider',
            base_url: 'https://provider.example/v1',
            wire_api: 'responses',
            env_key: 'HAPPIER_CODEX_PROVIDER_API_KEY',
            requires_openai_auth: false,
            supports_websockets: false,
          },
        },
      } as const,
    } : {}),
  });

  return {
    runtime,
    methods,
    readModels: () => readModels?.(),
    getStats: () => ({ maxInFlight, modelListStartedBeforeThreadResolved }),
  };
}

describe('Codex app-server openSessionOnce model/list overlap', () => {
  it('overlaps model/list with thread/start and still populates modelsSnapshot before open resolves', async () => {
    const h = createOverlapHarness();
    try {
      await startCodexAppServerRuntime(h.runtime);
      expect(h.getStats()).toEqual({ maxInFlight: 2, modelListStartedBeforeThreadResolved: true });
      const snapshot = h.readModels();
      expect(snapshot?.currentModelId).toBe('gpt-5.5');
      expect(snapshot?.currentModelEvidence).toBe('provider_observed');
      const effort = snapshot?.models?.find((m) => m.id === 'gpt-5.5')
        ?.modelOptions?.find((o) => o.id === 'reasoning_effort')?.currentValue;
      expect(effort).toBe('low');
    } finally {
      await h.runtime.dispose();
    }
  });

  it('overlaps model/list with thread/resume on sleeping-session wake', async () => {
    const h = createOverlapHarness({ resumeId: 'thread-wake-1' });
    try {
      await startCodexAppServerRuntime(h.runtime, { resumeId: 'thread-wake-1', preserveRequestedThreadId: true });
      expect(h.getStats()).toEqual({ maxInFlight: 2, modelListStartedBeforeThreadResolved: true });
      expect(h.readModels()?.currentModelId).toBe('gpt-5.5');
    } finally {
      await h.runtime.dispose();
    }
  });

  it('sends zero model/list requests when initialProviderBinding owns the model catalog', async () => {
    const h = createOverlapHarness({ providerBinding: true });
    try {
      await startCodexAppServerRuntime(h.runtime);
      expect(h.methods.filter((m) => m === 'model/list')).toHaveLength(0);
    } finally {
      await h.runtime.dispose();
    }
  });

  it('publishes observedModelId when model/list fails while thread/start succeeds', async () => {
    const h = createOverlapHarness({ rejectModelList: true });
    try {
      await startCodexAppServerRuntime(h.runtime);
      expect(h.readModels()).toMatchObject({ currentModelId: 'gpt-5.5', currentModelEvidence: 'provider_observed' });
    } finally {
      await h.runtime.dispose();
    }
  });

  it('causes zero unhandled rejections when both thread/start and overlapped model/list fail', async () => {
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on('unhandledRejection', onUnhandled);
    const h = createOverlapHarness({ rejectThreadOpen: true, rejectModelList: true });
    try {
      await expect(startCodexAppServerRuntime(h.runtime)).rejects.toThrow('thread open failed');
      await new Promise((r) => setTimeout(r, 30));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandled);
      await h.runtime.dispose();
    }
  });
});
