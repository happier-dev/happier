import { readdir } from 'node:fs/promises';
import { extname, basename, join } from 'node:path';

import type {
  ServiceDefinitionFile,
  ServiceDiscoveryRoot,
  ServiceDefinitionKind,
} from './serviceDiscoveryTypes.js';

function resolveServiceDefinitionKind(filePath: string): ServiceDefinitionKind | null {
  const ext = extname(filePath).toLowerCase();
  if (ext === '.plist') return 'launchd-plist';
  if (ext === '.service') return 'systemd-unit';
  if (ext === '.ps1') return 'windows-wrapper-ps1';
  return null;
}

function resolveLabel(filePath: string): string {
  const name = basename(filePath);
  const suffix = extname(name);
  return suffix ? name.slice(0, name.length - suffix.length) : name;
}

export async function listKnownServiceDefinitionFiles(params: Readonly<{
  roots: readonly ServiceDiscoveryRoot[];
}>): Promise<readonly ServiceDefinitionFile[]> {
  const perRoot = await Promise.all((params.roots ?? []).map(async (root): Promise<ServiceDefinitionFile[]> => {
    const rootPath = String(root?.path ?? '').trim();
    if (!rootPath) return [];

    let entries;
    try {
      entries = await readdir(rootPath, { withFileTypes: true });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return [];
      throw error;
    }

    const rootFiles: ServiceDefinitionFile[] = [];
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const path = join(rootPath, entry.name);
      const kind = resolveServiceDefinitionKind(entry.name);
      if (!kind) continue;
      rootFiles.push({
        path,
        scope: root.scope,
        kind,
        label: resolveLabel(entry.name),
      });
    }
    return rootFiles;
  }));

  const files = perRoot.flat();
  files.sort((a, b) => a.path.localeCompare(b.path));
  return files;
}
