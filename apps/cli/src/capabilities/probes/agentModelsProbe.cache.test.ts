import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { probeCommandEnvironment, writeFakeOpenCodeModelServer } from './agentModelsProbe.testkit';
import { withAgentPreflightCatalog } from './withAgentPreflightCatalog';

import { probeAgentModelsBestEffort, resetAgentModelsProbeCacheForTests } from './agentModelsProbe';

const runtime = await createAdmittedPluginRuntimeFixture({
  controller: pluginReloadController, runtimeOptions: { pluginIds: ['happier.agent.opencode'] },
});
afterAll(async () => { await runtime.dispose(); });

async function createNativeProbe(tempDir: string, requireSanitizedEnvironment = false) {
  const native = await writeFakeOpenCodeModelServer({
    dir: tempDir,
    ...(requireSanitizedEnvironment ? {
      expectedVersionEnvironment: { PATH: tempDir },
      absentVersionEnvironment: ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'CODEX_API_KEY',
        'OPENAI_ACCESS_TOKEN', 'HAPPIER_CLIPROXYAPI_REQUEST_AUTH_CAPABILITY_PATH'],
    } : {}),
  });
  return { ...native, env: probeCommandEnvironment(tempDir) };
}

async function probe(cwd: string, env: NodeJS.ProcessEnv) {
  return await withAgentPreflightCatalog({ agentId: 'opencode' }, async context =>
    await probeAgentModelsBestEffort({ agentId: 'opencode', cwd, env, timeoutMs: 2_000,
      catalogEntry: context.catalogEntry, registrySnapshot: context.registrySnapshot, runtimeCacheKey: context.runtimeCacheKey }));
}

describe('probeAgentModelsBestEffort (cache)', () => {
  it('caches dynamic CLI results and avoids re-running the CLI probe', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'happier-agent-model-probe-cache-'));
    try {
      const nativeProbe = await createNativeProbe(tempDir);

      resetAgentModelsProbeCacheForTests();

      const first = await probe(tempDir, nativeProbe.env);
      expect(first.source, JSON.stringify(first)).toBe('dynamic');
      expect(first.availableModels.map((model) => model.id)).toEqual(['default', 'openai/gpt-4.1', 'openai/gpt-4.1-mini']);

      const second = await probe(tempDir, nativeProbe.env);
      expect(second.source).toBe('dynamic');
      expect(second.availableModels.map((model) => model.id)).toEqual(['default', 'openai/gpt-4.1', 'openai/gpt-4.1-mini']);
      await expect(readFile(nativeProbe.counterPath, 'utf8')).resolves.toBe('model\n');
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }, 20_000);

  it('passes only approved runtime values to the declared version command', async () => {
    const tempDir = await mkdtemp(join(tmpdir(), 'happier-agent-model-probe-cold-environment-'));

    try {
      const nativeProbe = await createNativeProbe(tempDir, true);
      resetAgentModelsProbeCacheForTests();

      const result = await probe(tempDir, {
          ...nativeProbe.env,
          OPENAI_API_KEY: 'ambient-openai-api-key',
          ANTHROPIC_API_KEY: 'ambient-anthropic-api-key',
          CODEX_API_KEY: 'ambient-codex-api-key',
          OPENAI_ACCESS_TOKEN: 'ambient-openai-access-token',
          HAPPIER_CLIPROXYAPI_REQUEST_AUTH_CAPABILITY_PATH: '/private/cliproxy-capability.json',
      });

      expect(result, JSON.stringify(result)).toMatchObject({
        agentId: 'opencode',
        source: 'dynamic',
      });
      expect(result.availableModels.map((model) => model.id)).toEqual(['default', 'openai/gpt-4.1', 'openai/gpt-4.1-mini']);
      await expect(readFile(nativeProbe.counterPath, 'utf8')).resolves.toBe('model\n');
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  }, 20_000);
});
