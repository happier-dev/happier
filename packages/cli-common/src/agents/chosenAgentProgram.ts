import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expandHomeDirPath } from '../path/expandHomeDirPath.js';
import { resolveHappyHomeDirFromEnvironment } from './resolveHappyHomeDir.js';

/** Keys under this prefix belong to the host, never to the plugin. */
export const PLUGIN_HOST_STORAGE_KEY_PREFIX = '@happier/';
export const PLUGIN_SETTINGS_STORAGE_KEY = `${PLUGIN_HOST_STORAGE_KEY_PREFIX}settings/v1`;

/** Where one computer keeps what its plugins store. */
export function resolvePluginStorageDir(happyHomeDir: string): string {
  return join(happyHomeDir, 'plugins', 'plugins', 'storage');
}

export function normalizePluginStorageNamespace(pluginId: string): string {
  const trimmed = pluginId.trim();
  if (!trimmed) return 'unknown';
  return trimmed
    .replace(/[\\/]/g, '_')
    .replace(/\.\.+/g, '_')
    .replace(/[^a-zA-Z0-9._@-]/g, '_');
}

export function resolvePluginDaemonStorageFilePath(storageDir: string, pluginId: string): string {
  return join(storageDir, normalizePluginStorageNamespace(pluginId), 'daemon.v1.json');
}

/** The computer-scoped plugin setting in which a person names the Agent's program. */
export type AgentProgramPathSetting = Readonly<{ pluginId: string; settingId: string }>;

function readMember(value: unknown, key: string): unknown {
  return value !== null && typeof value === 'object' && Object.hasOwn(value, key) ? Reflect.get(value, key) : undefined;
}

/**
 * The program a person chose for this Agent in its settings, or null. Read at each resolution, so a change counts
 * from the next start without a restart. The Settings owner validates the record and reports a damaged one.
 */
export function readChosenAgentProgram(
  setting: AgentProgramPathSetting | undefined,
  processEnv: Readonly<Record<string, string | undefined>> = process.env,
): string | null {
  if (!setting) return null;
  let file: unknown;
  try {
    file = JSON.parse(readFileSync(resolvePluginDaemonStorageFilePath(
      resolvePluginStorageDir(resolveHappyHomeDirFromEnvironment(processEnv)), setting.pluginId), 'utf8'));
  } catch {
    return null;
  }
  const record = readMember(readMember(file, 'values'), PLUGIN_SETTINGS_STORAGE_KEY);
  const chosen = readMember(readMember(record, 'values'), setting.settingId);
  return typeof chosen === 'string' ? expandHomeDirPath(chosen.trim(), processEnv) || null : null;
}
