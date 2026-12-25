import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalAbsolutePathsEqual } from '@happier-dev/plugin-sdk/fs';
import { resolveClaudeManagedConfigDir } from '../environment.js';
import { resolveClaudeProjectScope } from '../projectScope.js';

export function isMissingFile(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && Reflect.get(error, 'code') === 'ENOENT');
}

export function requireClaudeRecord(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid Claude record');
  return value as Record<string, unknown>;
}

/** One of Claude's own JSON files, or null when there is none. */
export async function readClaudeJsonFile(path: string): Promise<Record<string, unknown> | null> {
  try {
    if (!(await stat(path)).isFile()) throw new TypeError('Claude configuration is not a regular file');
    return requireClaudeRecord(JSON.parse(await readFile(path, 'utf8')));
  }
  catch (error) { if (isMissingFile(error)) return null; throw error; }
}

export async function resolveClaudeProjectSettingsDirectories(directory: string): Promise<readonly string[]> {
  const { workspaceRoot, settingsRoot } = await resolveClaudeProjectScope(directory);
  return canonicalAbsolutePathsEqual(settingsRoot, workspaceRoot) ? [workspaceRoot] : [settingsRoot, workspaceRoot];
}

/** Claude's settings files, a later one above an earlier one: user, project, local, managed. */
export function listClaudeSettingsFiles(input: Readonly<{
  configDir: string;
  projectDirectories: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
}>): readonly string[] {
  return [
    join(input.configDir, 'settings.json'),
    ...['settings.json', 'settings.local.json'].flatMap(name => input.projectDirectories.map(project => join(project, '.claude', name))),
    join(resolveClaudeManagedConfigDir(process.platform, input.env), 'managed-settings.json'),
  ];
}
