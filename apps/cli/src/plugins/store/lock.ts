import { join } from 'node:path';

import { withJsonOwnerFileLock } from '@/utils/fs/jsonOwnerFileLock';

import type { PluginStorePaths } from './paths';

export const MARKETPLACE_SOURCE_REGISTRY_LOCK_NAME = 'marketplace-source-registry.v1.lock';
export const NPM_REGISTRY_PROFILES_LOCK_NAME = 'npm-registry-profiles.v1.lock';
export const NPM_REGISTRY_SECRETS_LOCK_NAME = 'npm-registry-secrets.v1.lock';
export const NPM_REGISTRY_AUTHORITY_LOCK_NAME = 'npm-registry-authority.v1.lock';

export async function withPluginStoreLock<T>(params: Readonly<{
  paths: PluginStorePaths;
  lockName: string;
  signal?: AbortSignal;
  fn: () => Promise<T>;
}>): Promise<T> {
  const lockFilePath = join(params.paths.locksDir, params.lockName);
  const errorCode = `Plugin store lock '${params.lockName}'`;

  return await withJsonOwnerFileLock({
    lockPath: lockFilePath,
    timeoutMs: Number.POSITIVE_INFINITY,
    // Unknown bytes cannot prove a dead owner. Exact current-schema dead owners
    // remain reclaimable through PID/process-start evidence, never elapsed age.
    staleAfterMs: Number.POSITIVE_INFINITY,
    signal: params.signal,
    errorCode,
  }, async () => {
    params.signal?.throwIfAborted();
    return await params.fn();
  });
}
