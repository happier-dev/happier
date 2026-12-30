import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import { ANTIGRAVITY_APP_DATA_DIR } from '../install/cliRuntime.js';

type NativeRunRestriction = 'read-only' | 'no-tools';

function asSettings(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function overlayPermissions(settings: Readonly<Record<string, unknown>>, restriction: NativeRunRestriction) {
  const permissions = asSettings(settings.permissions);
  const existing = (key: 'ask' | 'deny') => {
    const rules = permissions?.[key];
    return Array.isArray(rules) ? rules.filter((rule): rule is string => typeof rule === 'string') : [];
  };
  const noTools = restriction === 'no-tools';
  // agy classifies both write_file and edit_file under write_file(*).
  const deny = noTools ? ['read_file(*)', 'write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)'] : ['write_file(*)'];
  // Even a closed Run uses the host's decision for MCP requests.
  const ask = noTools ? ['mcp(*)'] : ['command(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)'];
  return {
    ...settings,
    agentMode: '',
    toolPermission: noTools ? 'strict' : 'request-review',
    permissions: { allow: [], ask: [...new Set([...existing('ask'), ...ask])], deny: [...new Set([...existing('deny'), ...deny])] },
  };
}

async function readUserSettings(path: string): Promise<Record<string, unknown>> {
  try {
    const settings = asSettings(JSON.parse((await readFile(path, 'utf8')).replace(/^\uFEFF/u, '')));
    if (!settings) throw new Error('Expected a settings object');
    return settings;
  } catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') return {};
    throw new Error('Could not read Antigravity settings for a restricted Run', { cause: error });
  }
}

/** agy resolves --cli_dir_name inside the selected profile's app-data directory. */
export async function prepareAntigravityRestrictedRunSettings(
  profileDir: string,
  restriction: NativeRunRestriction,
  warn: () => void,
): Promise<Readonly<{ cliDirName: string; dispose(): Promise<void> }>> {
  const appData = join(profileDir, ANTIGRAVITY_APP_DATA_DIR);
  const settings = overlayPermissions(await readUserSettings(join(appData, 'settings.json')), restriction);
  await mkdir(appData, { recursive: true, mode: 0o700 });
  const dir = await mkdtemp(join(appData, '.happier-run-'));
  const dispose = () => rm(dir, { recursive: true, force: true });
  try {
    await writeFile(join(dir, 'settings.json'), JSON.stringify(settings), { mode: 0o600, flag: 'wx' });
    return { cliDirName: basename(dir), dispose };
  } catch (error) {
    await dispose().catch(warn);
    throw error;
  }
}
