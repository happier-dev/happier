import { mkdir, realpath, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it, onTestFinished } from 'vitest';
import { PI_PLUGIN } from '@happier-dev/plugins-pi/manifest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';

import { buildHappySessionControlArgs } from '@/daemon/sessionSpawnArgs';
import { projectAgentCliSessionCommandCatalogEntry } from '@/plugins/projection/registry/agentCatalogEntryHooks';
import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { createStablePluginEventsBroker } from '@/plugins/runtime/invocation/services/events';
import {
  createAccountSettingsBackedSettingsRecordStore,
  createStablePluginSettingsHost,
  readPluginSettingsValuesWithDefaults,
} from '@/plugins/runtime/invocation/services/settings';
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

it('uses the released Pi Account setting when starting the terminal and honors a later scoped override', async () => {
  const plugin = await createPluginTestkit({ manifest: PI_PLUGIN.manifest, module: PI_PLUGIN });
  onTestFinished(() => plugin.dispose());
  const declaration = PI_PLUGIN.manifest.contributes.settings.find(row => row.id === 'agent-settings')!;
  const pluginId = PI_PLUGIN.manifest.id;
  let scopedValues: Readonly<Record<string, boolean>> = {};
  const host = createStablePluginSettingsHost({
    declarations: [{ pluginId, contribution: declaration }],
    recordStore: createAccountSettingsBackedSettingsRecordStore({
      async bindOperation() {
        return {
          async readRecord() { return { status: 'present', revision: 1, values: scopedValues }; },
          async writeRecord() { throw new Error('Legacy Settings reads must not write'); },
        };
      },
    }),
    broker: createStablePluginEventsBroker(),
  });
  const settings = host.bind({
    plugin: { id: pluginId, version: PI_PLUGIN.manifest.version },
    contribution: { id: 'pi', qualifiedId: `${pluginId}/agents/pi` },
    occurrenceId: 'pi-terminal-settings', correlationId: 'pi-terminal-settings', surface: 'cli',
    signal: new AbortController().signal, isOccurrenceCurrent: () => true,
  })!.forScope({ kind: 'account' });
  const entry = projectAgentCliSessionCommandCatalogEntry({
    agentId: 'pi', cliSessionCommand: plugin.registration('agents', 'pi')!.cliSessionCommand!,
    resolvePluginSettings: async () => ({
      account: await readPluginSettingsValuesWithDefaults(settings, {
        releasedAccountSettings: { settings: { piNativeTerminalEnabled: true }, hostDefaults: {} },
      }),
    }),
  });
  const start = () => entry.resolveSessionRuntimePreferences!({
    parsed: { agentArgs: [] }, settings: {}, environment: {},
    isExplicitCliSubcommand: true, startOrigin: 'terminal',
  });
  await expect(start()).resolves.toMatchObject({ startingMode: 'terminal' });
  scopedValues = { piNativeTerminalEnabled: false };
  expect((await start()).startingMode).toBeUndefined();
});
