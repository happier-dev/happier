import { join } from 'node:path';

import type { ScmRepositoryDiscoverRequest, ScmRepositoryDiscoverResponse } from '@happier-dev/protocol/scm/repositoryDiscovery';
import { normalizeScmHostingRepositoryIdentity, readScmHostingRepositoryIdentity, sameScmHostingRepositoryIdentity } from '@happier-dev/protocol/scm/hostingRepositoryIdentity';
import { SCM_OPERATION_ERROR_CODES } from '@happier-dev/protocol/scm/operationError';

import { authorizeFilesystemPath } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';
import { resolveFilesystemAccessPolicy, type FilesystemAccessPolicy } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { mapWithConcurrency } from '@/utils/async/mapWithConcurrency';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { runWithScmCommandOperation } from './commandOperation';
import { resolveTildePath, runScmCommand } from './runtime';
import { resolveScmHostingRepositoryAddress, withScmHostingProviderRegistry, type ScmHostingAddressRegistry } from './hostingProviders/resolveAddress';
import type { ResolvedScmHostingProviderRegistry } from './hostingProviders/registry';

const DISCOVERY_CONCURRENCY = 16;

function discoveryFailure(error: unknown) {
  const carried = error !== null && typeof error === 'object'
    ? Reflect.get(error, 'errorCode') ?? Reflect.get(error, 'code') : undefined;
  return { success: false as const,
    errorCode: typeof carried === 'string' && carried ? carried : SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
    error: error instanceof Error ? error.message : 'Repository discovery is unavailable.' };
}

/** Search only the person's selected folder, without registering or changing a checkout. */
export async function discoverScmRepositories(input: Readonly<{
  request: ScmRepositoryDiscoverRequest;
  workingDirectory: string;
  accessPolicy?: FilesystemAccessPolicy;
  hostingProviderRegistry?: ResolvedScmHostingProviderRegistry;
  signal?: AbortSignal;
}>): Promise<ScmRepositoryDiscoverResponse> {
  const accessPolicy = input.accessPolicy ?? resolveFilesystemAccessPolicy();
  let authorized: ReturnType<typeof authorizeFilesystemPath>;
  try {
    authorized = authorizeFilesystemPath({ targetPath: resolveTildePath(input.request.cwd),
      defaultDirectory: resolveTildePath(input.workingDirectory), accessPolicy });
  } catch (error) { return discoveryFailure(error); }
  if (!authorized.valid) return { success: false, errorCode: authorized.errorCode, error: authorized.error };
  const source = currentWorkspaceSource();
  const repositories = input.request.repositories.map(repository => normalizeScmHostingRepositoryIdentity(repository));
  return runWithScmCommandOperation(input.signal, async () => {
    try {
      input.signal?.throwIfAborted();
      const children = (await source.readdir(authorized.resolvedPath)).filter((child) => child.isDirectory());

      type MarkerOutcome =
        | Readonly<{ kind: 'skip' }>
        | Readonly<{ kind: 'error'; skipped: Extract<ScmRepositoryDiscoverResponse, { success: true }>['skipped'][number] }>
        | Readonly<{ kind: 'candidate'; rootPath: string }>;

      const markerOutcomes = await mapWithConcurrency<typeof children[number], MarkerOutcome>(
        children,
        DISCOVERY_CONCURRENCY,
        async (child) => {
          input.signal?.throwIfAborted();
          const rootPath = join(authorized.resolvedPath, child.name);
          try {
            const marker = await source.lstat(join(rootPath, '.git')).catch((error: unknown) => {
              if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
              throw error;
            });
            if (!marker || (!marker.isDirectory() && !marker.isFile())) return { kind: 'skip' };
            return { kind: 'candidate', rootPath };
          } catch (error) {
            input.signal?.throwIfAborted();
            const failure = discoveryFailure(error);
            return { kind: 'error', skipped: { rootPath, errorCode: failure.errorCode, error: failure.error } };
          }
        },
      );

      const candidateCount = markerOutcomes.filter((outcome) => outcome.kind === 'candidate').length;
      const resolveCandidates = async (registry?: ScmHostingAddressRegistry) => {
        return await mapWithConcurrency(
          markerOutcomes,
          DISCOVERY_CONCURRENCY,
          async (outcome): Promise<Readonly<{
            match?: Extract<ScmRepositoryDiscoverResponse, { success: true }>['matches'][number];
            skipped?: Extract<ScmRepositoryDiscoverResponse, { success: true }>['skipped'][number];
          }>> => {
            if (outcome.kind === 'skip') return {};
            if (outcome.kind === 'error') return { skipped: outcome.skipped };
            input.signal?.throwIfAborted();
            const { rootPath } = outcome;
            try {
              const origin = await runScmCommand({ bin: 'git', cwd: rootPath,
                args: ['config', '--local', '--get', 'remote.origin.url'], signal: input.signal });
              input.signal?.throwIfAborted();
              // Git's exit 1 with no diagnostic means this repository has no origin.
              if (!origin.success) {
                if (origin.exitCode === 1 && !origin.stderr.trim()) return {};
                return { skipped: { rootPath, errorCode: origin.executableMissing
                  ? SCM_OPERATION_ERROR_CODES.BACKEND_NOT_INSTALLED : SCM_OPERATION_ERROR_CODES.COMMAND_FAILED,
                  error: origin.stderr || 'Repository origin is unavailable.' } };
              }
              const address = await resolveScmHostingRepositoryAddress({
                address: origin.stdout.trim(),
                registry,
                signal: input.signal,
              });
              if (!address.success || address.kind !== 'resolved') {
                return { skipped: { rootPath, origin: address } };
              }
              const repositoryIdentity = readScmHostingRepositoryIdentity({ ...address.selector.provider,
                nameWithOwner: address.selector.repository.nameWithOwner });
              if (repositoryIdentity && repositories.some(repository =>
                sameScmHostingRepositoryIdentity(repositoryIdentity, repository))) {
                return { match: { rootPath, repositoryIdentity } };
              }
              return {};
            } catch (error) {
              input.signal?.throwIfAborted();
              const failure = discoveryFailure(error);
              return { skipped: { rootPath, errorCode: failure.errorCode, error: failure.error } };
            }
          },
        );
      };

      const settled = candidateCount > 0
        ? await withScmHostingProviderRegistry(
          { registry: input.hostingProviderRegistry, signal: input.signal },
          (registry) => resolveCandidates(registry),
        )
        : await resolveCandidates(input.hostingProviderRegistry);

      const matches: Extract<ScmRepositoryDiscoverResponse, { success: true }>['matches'] = [];
      const skipped: Extract<ScmRepositoryDiscoverResponse, { success: true }>['skipped'] = [];
      for (const item of settled) {
        if (item.match) matches.push(item.match);
        if (item.skipped) skipped.push(item.skipped);
      }
      const gitMissing = skipped.filter(item => 'errorCode' in item
        && item.errorCode === SCM_OPERATION_ERROR_CODES.BACKEND_NOT_INSTALLED);
      // No checkout could be asked for its origin: that is a missing tool, not an empty folder.
      if (candidateCount > 0 && gitMissing.length === candidateCount) {
        return { success: false, errorCode: SCM_OPERATION_ERROR_CODES.BACKEND_NOT_INSTALLED, error: 'Git is not installed' };
      }
      return { success: true, matches, skipped };
    } catch (error) {
      input.signal?.throwIfAborted();
      return discoveryFailure(error);
    }
  });
}
