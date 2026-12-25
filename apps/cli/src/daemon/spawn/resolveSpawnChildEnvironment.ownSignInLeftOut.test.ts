import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { writeExecutableShimSync } from '@/testkit/fs/executableShim';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { resolveSpawnChildEnvironment } from './resolveSpawnChildEnvironment';

const LEFT_OUT = 'HAPPIER_SESSION_START_LEFT_SIGN_IN_OUT';
const KEYS = { grok: 'XAI_API_KEY', claude: 'ANTHROPIC_API_KEY', codex: 'OPENAI_API_KEY' } as const;
const AGENTS = Object.keys(KEYS) as (keyof typeof KEYS)[];

let fixture: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
let root: string;
beforeAll(async () => {
  root = await createTempDir('happier-own-sign-in-', tmpdir());
  fixture = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: AGENTS.map(agentId => `happier.agent.${agentId}`) } });
});
afterAll(async () => {
  await fixture.dispose();
  await removeTempDir(root);
});

async function start(agentId: keyof typeof KEYS, input: Readonly<{
  provider: boolean; exported?: string; savedKey?: string;
}>) {
  const program = writeExecutableShimSync({ dir: root, fileName: agentId, contents: '#!/bin/sh\necho 1.0.0\n' });
  const key = KEYS[agentId];
  const child = await resolveSpawnChildEnvironment({
    happyHomeDir: fixture.happyHomeDir, pluginRuntimeRegistry: fixture.registry,
    options: { directory: root, backendTarget: { kind: 'backend', backendId: agentId, sourceKind: 'built_in' } },
    profileEnvironmentVariables: input.savedKey ? { [key]: input.savedKey } : {},
    savedSecretEnvironmentNames: input.savedKey ? [key] : [],
    processEnv: { PATH: '/usr/bin:/bin', HOME: root, [`HAPPIER_${agentId.toUpperCase()}_PATH`]: program,
      ...(input.exported === undefined ? {} : { [key]: input.exported }) },
    providerEnvironmentOverlay: input.provider ? [{ name: 'PROVIDER_KEY', value: 'provider-key', source: 'provider' }] : [],
    daemonSpawnHooks: null, connectedServiceAuth: null, logDebug() {}, logInfo() {}, logWarn() {},
  });
  if (!child.ok) throw new Error(child.errorMessage);
  return child.extraEnvForChild;
}

describe.skipIf(process.platform === 'win32')('a start on a Provider beside the person\'s own key', () => {
  it.each(AGENTS)('says that %s started without it, and nothing of the key itself', async agentId => {
    for (const own of [{ exported: 'own-key' }, { savedKey: 'own-key' }]) {
      const values = await start(agentId, { provider: true, ...own });
      expect(values[LEFT_OUT]).toBe('1');
      expect(JSON.stringify(values)).not.toContain('own-key');
    }
  });

  it.each(AGENTS)('says nothing for %s when nothing was left out', async agentId => {
    expect(await start(agentId, { provider: true })).not.toHaveProperty(LEFT_OUT);
    expect(await start(agentId, { provider: true, exported: ' ' })).not.toHaveProperty(LEFT_OUT);
    expect(await start(agentId, { provider: false, exported: 'own-key' })).not.toHaveProperty(LEFT_OUT);
  });
});
