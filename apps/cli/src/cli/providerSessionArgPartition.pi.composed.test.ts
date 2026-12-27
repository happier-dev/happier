import { mkdir, realpath, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { PI_PLUGIN } from '@happier-dev/plugins-pi/manifest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';

import { buildHappySessionControlArgs } from '@/daemon/sessionSpawnArgs';
import { projectAgentCliSessionCommandCatalogEntry } from '@/plugins/projection/registry/agentCatalogEntryHooks';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { partitionProviderSessionArgs } from './providerSessionArgPartition';

it.each(['--continue', '-c'])('opens the newest Pi conversation with %s from a daemon launch', async flag => {
  const root = await realpath(await createTempDir('happier-pi-daemon-'));
  onTestFinished(() => removeTempDir(root));
  const cwd = join(root, 'work');
  const history = join(root, 'history');
  await mkdir(cwd);
  await mkdir(history);
  for (const [id, timestamp] of [
    ['older', '2026-01-01T08:00:00.000Z'],
    ['newest', '2026-01-01T09:00:00.000Z'],
  ]) {
    const file = join(history, `${timestamp.replace(/[:.]/g, '-')}_${id}.jsonl`);
    await writeFile(file, `${JSON.stringify({ type: 'session', version: 3, id, timestamp, cwd })}\n`);
    await utimes(file, new Date(timestamp), new Date(timestamp));
  }
  const plugin = await createPluginTestkit({ manifest: PI_PLUGIN.manifest, module: PI_PLUGIN });
  onTestFinished(() => plugin.dispose());
  const command = plugin.registration('agents', 'pi')!.cliSessionCommand!;
  const entry = projectAgentCliSessionCommandCatalogEntry({ agentId: 'pi', cliSessionCommand: command });
  const argv = buildHappySessionControlArgs({ agentArgs: [flag] });
  const parsed = partitionProviderSessionArgs({ args: ['pi', '--started-by', 'daemon', ...argv],
    providerSubcommand: 'pi', agentSessionFlags: PI_PLUGIN.manifest.agents?.pi?.declaration?.cli?.commandPolicy?.sessionFlags });
  const result = await entry.resolveSessionRuntimePreferences!({
    parsed: { agentArgs: parsed.providerArgs, directory: cwd }, settings: {},
    environment: { HOME: root, PI_CODING_AGENT_SESSION_DIR: history },
    isExplicitCliSubcommand: true, startOrigin: parsed.startedBy,
  });
  expect(result.resume).toBe('newest');
  expect(parsed.typedText).toBeUndefined();
});
