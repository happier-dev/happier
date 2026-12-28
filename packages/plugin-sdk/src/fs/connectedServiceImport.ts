/** @moduleRealm daemon */
import { createHash } from 'node:crypto';
import { lstat, readdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';

import type { PluginConnectedAccountConfigurationFieldV2 } from '../connectedAccounts.js';
import { HAPPIER_PROFILE_IMPORT_FIELD } from '../connected-accounts/serviceDeclarations.js';
import { resolveConfiguredPath, resolveHomeDirFromEnvironment } from '../sessions/fileStores/paths.js';
import { listConnectedServiceNativeHomes } from './nativeHome.js';

type ImportProfile = Readonly<{ id: string; title: string; location: string; file: string }>;

type CanImportCredentialFile = (file: string, signal: AbortSignal) => Promise<boolean>;

async function directories(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
  return entries.filter(entry => entry.isDirectory()).map(entry => entry.name);
}

export function createConnectedServiceProfileImport(layout: Readonly<{
  serviceId: string;
  agentId: string;
  homeDirectoryName: string;
  credentialFile: string;
}>) {
  async function profiles(signal: AbortSignal, canImport?: CanImportCredentialFile): Promise<ImportProfile[]> {
    signal.throwIfAborted();
    const userHome = resolveHomeDirFromEnvironment(process.env);
    const defaultHome = join(userHome, '.happier');
    const stacks = join(defaultHome, 'stacks');
    const configuredHome = process.env.HAPPIER_HOME_DIR?.trim();
    const roots = [
      { path: defaultHome, title: 'Happier' },
      ...(configuredHome ? [{ path: configuredHome, title: 'Current Happier' }] : []),
      ...(await directories(stacks)).map(stack => ({ path: join(stacks, stack, 'cli'), title: stack })),
    ];
    const profiles = new Map<string, ImportProfile>();
    const seenRoots = new Set<string>();
    for (const root of roots) {
      const cliHome = await realpath(resolveConfiguredPath(root.path, { homeDir: userHome })).catch(() => null);
      if (!cliHome || seenRoots.has(cliHome)) continue;
      seenRoots.add(cliHome);
      const servers = join(cliHome, 'servers');
      for (const server of await directories(servers)) {
        signal.throwIfAborted();
        const homes = await listConnectedServiceNativeHomes({
          ...layout, activeServerDir: join(servers, server), profilesOnly: true, throwIfStopped: () => signal.throwIfAborted(),
        });
        for (const { profileId, homePath } of homes) {
          if (!profileId) continue;
          const file = join(homePath, layout.credentialFile);
          if (!(await lstat(file).catch(() => null))?.isFile() || await realpath(file).catch(() => null) !== file) continue;
          if (canImport && !await canImport(file, signal)) continue;
          const id = createHash('sha256').update(homePath).digest('hex');
          profiles.set(id, { id, title: profileId, location: `${root.title} / ${server}`, file });
        }
      }
    }
    signal.throwIfAborted();
    return [...profiles.values()].sort((a, b) => a.title.localeCompare(b.title) || a.location.localeCompare(b.location));
  }

  return {
    async selectionField(
      signal: AbortSignal,
      canImport?: CanImportCredentialFile,
    ): Promise<PluginConnectedAccountConfigurationFieldV2 | null> {
      const choices = await profiles(signal, canImport);
      if (choices.length === 0) return null;
      const titleCounts = new Map<string, number>();
      for (const choice of choices) titleCounts.set(choice.title, (titleCounts.get(choice.title) ?? 0) + 1);
      return {
        ...HAPPIER_PROFILE_IMPORT_FIELD, required: true,
        schema: { type: 'string', enum: choices.map(choice => choice.id) },
        presentation: { control: 'select', options: choices.map(choice => ({
          value: choice.id, title: titleCounts.get(choice.title) === 1 ? choice.title : `${choice.title} (${choice.location})`,
        })) },
      };
    },
    async selectedCredentialFile(values: Readonly<Record<string, unknown>>, signal: AbortSignal): Promise<string | null> {
      const selectedId = values[HAPPIER_PROFILE_IMPORT_FIELD.id];
      if (typeof selectedId !== 'string') return null;
      return (await profiles(signal)).find(profile => profile.id === selectedId)?.file ?? null;
    },
  };
}
