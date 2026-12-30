import { readFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { canonicalAbsolutePathsEqual } from '@happier-dev/plugin-sdk/fs';
import type { ClaudeSettingSourceV2 } from '../../agentSettings/definition.js';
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

export function claudeManagedSettingsPaths(systemSettingsDir: string) {
  return {
    settingsFile: join(systemSettingsDir, 'managed-settings.json'),
    dropInsDir: join(systemSettingsDir, 'managed-settings.d'),
  };
}

export async function listClaudeManagedSettingsDropIns(dropInsDir: string): Promise<readonly string[]> {
  const entries = await readdir(dropInsDir).catch((error: unknown) => {
    if (isMissingFile(error)) return [];
    throw error;
  });
  return entries
    .filter((name) => !name.startsWith('.') && name.endsWith('.json'))
    .sort()
    .map((name) => join(dropInsDir, name));
}

export function resolveClaudeSettingsFiles(input: Readonly<{
  configDir: string;
  projectDirectories: readonly string[];
  env: Readonly<Record<string, string | undefined>>;
  settingSources?: readonly ClaudeSettingSourceV2[];
}>) {
  return {
    user: join(input.configDir, 'settings.json'),
    project: ([
      ['project', 'settings.json'],
      ['local', 'settings.local.json'],
    ] as const).flatMap(([source, name]) =>
      input.settingSources === undefined || input.settingSources.includes(source)
        ? input.projectDirectories.map(project => join(project, '.claude', name))
        : []),
    managed: claudeManagedSettingsPaths(resolveClaudeManagedConfigDir(process.platform, input.env)),
  };
}

/** Claude's settings files, a later one above an earlier one: user, project, local, managed. */
export function listClaudeSettingsFiles(input: Parameters<typeof resolveClaudeSettingsFiles>[0]): readonly string[] {
  const { user, project, managed } = resolveClaudeSettingsFiles(input);
  return [
    ...(input.settingSources === undefined || input.settingSources.includes('user') ? [user] : []),
    ...project,
    managed.settingsFile,
  ];
}
