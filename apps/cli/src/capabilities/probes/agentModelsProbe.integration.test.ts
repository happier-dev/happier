import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { AcpBackend, type AcpBackendOptions, type AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import type { AcpProbeBackend } from '@/agent/acp/runtime/acpRuntimeBackendContract';
import { probeAgentModelsBestEffort, probeModelsFromAcpBackend } from './agentModelsProbe';
import { createFxConfigOptionsFixture } from '@/agent/acp/testkit/fxConfigOptionsFixture';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { withAgentPreflightCatalog } from './withAgentPreflightCatalog';
import { createApprovedPermissionHandler } from '@/testkit/backends/permissionHandler';
import {
  createProbeTempDir,
  probeCommandEnvironment,
  writeProbeCommand,
  resolveAcpSdkEntryFromCwd,
  writeFakeOpenCodeModelServer,
  writeFakeAcpAgentScript,
} from './agentModelsProbe.testkit';

const CLI_MODELS_PROBE_TEST_TIMEOUT_MS = 5_000;

function createProbeBackendOptions(params: {
  cwd: string;
  agentPath: string;
  permissionHandler?: AcpPermissionHandler;
}): AcpBackendOptions {
  return {
    agentName: 'fake',
    cwd: params.cwd,
    command: process.execPath,
    args: [params.agentPath],
    env: { NODE_ENV: 'production' },
    permissionHandler: params.permissionHandler ?? createApprovedPermissionHandler(),
  };
}

type ProbeBackendLike = Pick<AcpProbeBackend, 'dispose' | 'startSession'> & {
  getSessionModelState: () => { availableModels?: unknown } | null;
  getSessionConfigOptionsState: () => unknown;
};

describe('probeModelsFromAcpBackend', () => {
  it('projects the captured FX configuration through the real backend and model probe', async () => {
    const fixture = await createProbeTempDir('happier-acp-model-probe-fx-config');
    const agentPath = await writeFakeAcpAgentScript({
      dir: fixture.dir,
      sdkEntry: resolveAcpSdkEntryFromCwd(process.cwd()),
      sessionPayloadSource: JSON.stringify({ sessionId: 'fx-config-probe', configOptions: createFxConfigOptionsFixture() }),
    });
    const backend = new AcpBackend({
      ...createProbeBackendOptions({ cwd: fixture.dir, agentPath }), modelConfigOptionId: 'model',
    });
    try {
      const models = await probeModelsFromAcpBackend({ backend, timeoutMs: 10_000 });
      expect(models?.find((model) => model.id === 'gpt-6.1-sol')?.modelOptions).toMatchObject([
        { id: 'effort', category: 'thought_level', currentValue: 'auto' },
        { id: 'fast', category: 'model', currentValue: 'false' },
      ]);
      expect(models?.some((model) => model.id === 'codex')).toBe(false);
      expect(models?.find((model) => model.id === 'gpt-6-astra')?.modelOptions).toBeUndefined();
    } finally {
      await backend.dispose();
      await fixture.cleanup();
    }
  }, 20_000);

  it('extracts available models from ACP session/new and normalizes Default', async () => {
    const fixture = await createProbeTempDir('happier-acp-model-probe');
    const sdkEntry = resolveAcpSdkEntryFromCwd(process.cwd());

    const agentPath = await writeFakeAcpAgentScript({
      dir: fixture.dir,
      sdkEntry,
      sessionPayloadSource: `{
      sessionId: randomUUID(),
      models: {
        currentModelId: " model-a ",
        availableModels: [
          { id: " model-a ", name: " Model A " },
          { id: "model-b", name: "Model B" },
        ],
      },
    }`,
    });

    const backend = new AcpBackend(
      createProbeBackendOptions({
        cwd: fixture.dir,
        agentPath,
      }),
    );
    try {
      const models = await probeModelsFromAcpBackend({ backend, timeoutMs: 10_000 });
      expect(models).not.toBeNull();
      expect(models?.[0]).toEqual({ id: 'default', name: 'Default', capabilities: { structuredOutput: 'unknown' } });
      expect(models?.some((m) => m.id === ' model-a ' && m.name === ' Model A ')).toBe(true);
      expect(models?.some((m) => m.id === 'model-b' && m.name === 'Model B')).toBe(true);
    } finally {
      await backend.dispose().catch(() => {});
      await fixture.cleanup();
    }
  }, 20_000);

  it('extracts Kimi-style modelId values from ACP session/new available models', async () => {
    const fixture = await createProbeTempDir('happier-acp-model-probe-kimi');
    const sdkEntry = resolveAcpSdkEntryFromCwd(process.cwd());

    const agentPath = await writeFakeAcpAgentScript({
      dir: fixture.dir,
      sdkEntry,
      sessionPayloadSource: `{
      sessionId: randomUUID(),
      models: {
        currentModelId: "kimi-code/kimi-for-coding",
        availableModels: [
          { modelId: "kimi-code/kimi-for-coding", name: "Kimi for Coding" },
          { modelId: "kimi-code/kimi-for-coding,thinking", name: "Kimi for Coding Thinking" },
        ],
      },
    }`,
    });

    const backend = new AcpBackend(
      createProbeBackendOptions({
        cwd: fixture.dir,
        agentPath,
      }),
    );
    try {
      const models = await probeModelsFromAcpBackend({ backend, timeoutMs: 10_000 });
      expect(models).not.toBeNull();
      expect(models).toEqual(expect.arrayContaining([
        { id: 'kimi-code/kimi-for-coding', name: 'Kimi for Coding' },
        { id: 'kimi-code/kimi-for-coding,thinking', name: 'Kimi for Coding Thinking' },
      ]));
    } finally {
      await backend.dispose().catch(() => {});
      await fixture.cleanup();
    }
  }, 20_000);

  it('extracts available models from ACP session/new configOptions when models are absent', async () => {
    const fixture = await createProbeTempDir('happier-acp-model-probe-config');
    const sdkEntry = resolveAcpSdkEntryFromCwd(process.cwd());

    const agentPath = await writeFakeAcpAgentScript({
      dir: fixture.dir,
      sdkEntry,
      sessionPayloadSource: `{
      sessionId: randomUUID(),
      configOptions: [
        {
          id: "model",
          name: "Model",
          type: "enum",
          currentValue: "model-a",
          options: [
            { value: "model-a", name: "Model A" },
            { value: "model-b", name: "Model B" },
          ],
        },
      ],
    }`,
    });

    const backend = new AcpBackend(
      createProbeBackendOptions({
        cwd: fixture.dir,
        agentPath,
      }),
    );
    try {
      const models = await probeModelsFromAcpBackend({ backend, timeoutMs: 10_000 });
      expect(models).not.toBeNull();
      expect(models?.[0]).toEqual({ id: 'default', name: 'Default', capabilities: { structuredOutput: 'unknown' } });
      expect(models?.some((m) => m.id === 'model-a' && m.name === 'Model A')).toBe(true);
      expect(models?.some((m) => m.id === 'model-b' && m.name === 'Model B')).toBe(true);
    } finally {
      await backend.dispose().catch(() => {});
      await fixture.cleanup();
    }
  }, 20_000);

  it('does not leak unhandled rejections when startSession times out first', async () => {
    let rejectStartSession!: (reason?: unknown) => void;
    const startSessionPromise = new Promise<Awaited<ReturnType<AcpProbeBackend['startSession']>>>((_resolve, reject) => {
      rejectStartSession = reject;
    });
    const backend: ProbeBackendLike = {
      startSession: () => startSessionPromise,
      getSessionModelState: () => null,
      getSessionConfigOptionsState: () => null,
      dispose: async () => undefined,
    };

    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandledRejection);
    try {
      await expect(probeModelsFromAcpBackend({ backend, timeoutMs: 1 })).rejects.toThrow(/ACP startSession timeout/i);
      rejectStartSession(new Error('late startSession rejection'));
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it('does not leak unhandled rejections when startSession resolves before timeout', async () => {
    const backend: ProbeBackendLike = {
      startSession: async () =>
        ({ sessionId: 'session-ok' }) as Awaited<ReturnType<AcpProbeBackend['startSession']>>,
      getSessionModelState: () => ({
        availableModels: [{ id: 'model-a', name: 'Model A' }],
      }),
      getSessionConfigOptionsState: () => null,
      dispose: async () => undefined,
    };

    const unhandled: unknown[] = [];
    const onUnhandledRejection = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandledRejection);
    try {
      const models = await probeModelsFromAcpBackend({
        backend,
        timeoutMs: 250,
      });
      expect(models).toEqual([
        { id: 'default', name: 'Default', capabilities: { structuredOutput: 'unknown' } },
        { id: 'model-a', name: 'Model A' },
      ]);
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(unhandled).toEqual([]);
    } finally {
      process.off('unhandledRejection', onUnhandledRejection);
    }
  });

  it('clears the startSession timeout timer when startSession resolves first', async () => {
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout');
    const backend: ProbeBackendLike = {
      startSession: async () =>
        ({ sessionId: 'session-ok' }) as Awaited<ReturnType<AcpProbeBackend['startSession']>>,
      getSessionModelState: () => ({
        availableModels: [{ id: 'model-a', name: 'Model A' }],
      }),
      getSessionConfigOptionsState: () => null,
      dispose: async () => undefined,
    };

    try {
      const models = await probeModelsFromAcpBackend({
        backend,
        timeoutMs: 250,
      });
      expect(models).toEqual([
        { id: 'default', name: 'Default', capabilities: { structuredOutput: 'unknown' } },
        { id: 'model-a', name: 'Model A' },
      ]);
      expect(clearTimeoutSpy).toHaveBeenCalled();
    } finally {
      clearTimeoutSpy.mockRestore();
    }
  });
});

describe('probeAgentModelsBestEffort', () => {
  let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>> | undefined;
  beforeAll(async () => {
    runtime = await createAdmittedPluginRuntimeFixture({
      controller: pluginReloadController,
      runtimeOptions: { pluginIds: ['happier.agent.opencode', 'happier.agent.auggie', 'happier.agent.codex'] },
    });
  });
  afterAll(async () => { await runtime?.dispose(); });

  async function probe(agentId: 'opencode' | 'auggie' | 'codex', cwd: string, env: NodeJS.ProcessEnv, accountSettings?: Readonly<Record<string, unknown>>) {
    return await withAgentPreflightCatalog({ agentId }, async context =>
      await probeAgentModelsBestEffort({ agentId, cwd, env, timeoutMs: CLI_MODELS_PROBE_TEST_TIMEOUT_MS,
        catalogEntry: context.catalogEntry, runtimeCacheKey: context.runtimeCacheKey, registrySnapshot: context.registrySnapshot, accountSettings }));
  }

  it.each(['opencode', 'opencode2'] as const)('reads OpenCode models from the managed %s server', async name => {
    const fixture = await createProbeTempDir('happier-cli-opencode-model-probe');
    try {
      await writeFakeOpenCodeModelServer({ dir: fixture.dir, name });
      const result = await probe('opencode', fixture.dir, probeCommandEnvironment(fixture.dir),
        name === 'opencode2' ? { opencodeCliGeneration: 'v2' } : undefined);
      expect(result.source, JSON.stringify(result)).toBe('dynamic');
      expect(result.availableModels[0]).toMatchObject({ id: 'default', name: 'Default' });
      expect(result.availableModels).toContainEqual(expect.objectContaining({
        id: 'openai/gpt-4.1',
        modelOptions: [expect.objectContaining({ id: 'reasoning_effort' })],
      }));
      expect(result.availableModels).toContainEqual(expect.objectContaining({ id: 'openai/gpt-4.1-mini' }));
    } finally {
      await fixture.cleanup();
    }
  }, 20_000);

  it('returns dynamic models from the Auggie JSON model list', async () => {
    const fixture = await createProbeTempDir('happier-cli-model-probe-auggie');
    try {
      await writeProbeCommand(fixture.dir, 'auggie', `
const args = process.argv.slice(2);
if (args.join(' ') !== 'model list --json') process.exit(42);
process.stdout.write(JSON.stringify({ models: [
  { shortName: 'gpt5', displayName: 'GPT-5', description: 'OpenAI GPT-5 legacy' },
  { shortName: 'opus4.6', displayName: 'Claude Opus 4.6', description: 'Best for complex tasks' },
] }));
`);
      const result = await probe('auggie', fixture.dir, probeCommandEnvironment(fixture.dir));
      expect(result.source, JSON.stringify(result)).toBe('dynamic');
      expect(result.availableModels[0]).toMatchObject({ id: 'default', name: 'Default' });
      expect(result.availableModels).toEqual(expect.arrayContaining([
        expect.objectContaining({ id: 'gpt5', name: 'GPT-5' }),
        expect.objectContaining({ id: 'opus4.6', name: 'Claude Opus 4.6' }),
      ]));
    } finally {
      await fixture.cleanup();
    }
  }, 20_000);

  it('reports an unavailable Codex catalog when the native probe cannot run', async () => {
    const fixture = await createProbeTempDir('happier-cli-model-probe-codex');
    try {
      await writeProbeCommand(fixture.dir, 'codex', 'process.exitCode = 1;');
      const result = await probe('codex', fixture.dir, probeCommandEnvironment(fixture.dir));
      expect(result).toMatchObject({ source: 'unavailable', availableModels: [], refreshError: true });
    } finally {
      await fixture.cleanup();
    }
  });
});
