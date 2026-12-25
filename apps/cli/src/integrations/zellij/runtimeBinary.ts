import { existsSync } from 'node:fs';
import { dirname } from 'node:path';

import { INSTALLABLE_KEYS } from '@happier-dev/protocol/installables/keys';

import { resolveCliRuntimeAssetPath } from '@/packagedRuntime/assets/resolveCliRuntimeAssetPath';

import { resolveZellijBinary } from './resolveZellijBinary';

export const BUNDLED_ZELLIJ_VERSION = '0.44.3';

export function resolveZellijToolsDir(): string {
  const installedToolsDir = resolveCliRuntimeAssetPath('tools', 'unpacked');
  if (existsSync(installedToolsDir)) return installedToolsDir;
  return resolveCliRuntimeAssetPath('apps', 'cli', 'tools', 'unpacked');
}

export async function resolveZellijRuntimeBinary(params: Readonly<{
  expectedVersion?: string;
  acquire?: boolean;
}> = {}): Promise<string | null> {
  const expectedVersion = params.expectedVersion ?? BUNDLED_ZELLIJ_VERSION;
  const bundled = await resolveZellijBinary({ toolsDir: resolveZellijToolsDir(), expectedVersion });
  if (bundled) return bundled;

  const { ensureOptionalRuntime, resolveInstalledOptionalRuntime } = await import('@/packagedRuntime/installables/optionalRuntimes');
  const installed = params.acquire
    ? await ensureOptionalRuntime(INSTALLABLE_KEYS.ZELLIJ)
    : await resolveInstalledOptionalRuntime(INSTALLABLE_KEYS.ZELLIJ);
  return installed ? await resolveZellijBinary({ toolsDir: dirname(installed), expectedVersion }) : null;
}
