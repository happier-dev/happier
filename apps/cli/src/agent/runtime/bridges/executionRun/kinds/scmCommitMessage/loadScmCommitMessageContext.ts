import type { ScmStatusSnapshotRequest, ScmWorkingSnapshot } from '@happier-dev/protocol';
import { ExecutionRunScmCommitMessageScopeV1Schema } from '@happier-dev/protocol/execution/runs/startRequest';
import { ScmDiffFileResponseSchema, ScmStatusSnapshotResponseSchema } from '@happier-dev/protocol/scm';

import {
  createNonRepositoryScmSnapshotResponse,
  runScmRoute,
} from '@/scm/rpc/dispatch';
import type { ScmBackendRegistry } from '@/scm/registry';

type ScmSnapshotEntry = Readonly<{
  path: string;
  hasIncludedDelta?: boolean;
  hasPendingDelta?: boolean;
}>;

function isScmSnapshotEntry(value: unknown): value is ScmSnapshotEntry {
  if (!value || typeof value !== 'object') return false;
  const anyValue = value as { path?: unknown };
  return typeof anyValue.path === 'string' && anyValue.path.length > 0;
}

export type ScmCommitMessageContextInput = Readonly<{
  workingDirectory: string;
  maxFiles: number;
  maxTotalDiffChars: number;
  scope?: unknown;
}>;

export type ScmCommitMessageContext =
  | { ok: true; snapshot: ScmWorkingSnapshot; diffsByPath: ReadonlyArray<{ path: string; diff: string }> }
  | { ok: false; errorCode: string; error: string };

const COMMIT_MESSAGE_DIFF_BATCH_CONCURRENCY = 4;
const MAX_DIFF_EXCERPTS = 10;
const MAX_DIFF_EXCERPT_CHARS = 12_000;

type ScmCommitMessageRouteResponse = Readonly<{
  success: boolean;
  error?: string;
  errorCode?: string;
  snapshot?: ScmWorkingSnapshot;
  diffsByPath?: ReadonlyArray<{ path: string; diff: string }>;
}>;

export async function loadScmCommitMessageContext(
  params: ScmCommitMessageContextInput & Readonly<{ registry?: ScmBackendRegistry }>,
): Promise<ScmCommitMessageContext> {
  const workingDirectory = params.workingDirectory;
  const maxFiles = Math.max(0, params.maxFiles);
  const parsedScope = ExecutionRunScmCommitMessageScopeV1Schema.safeParse(params.scope);
  const scopeInclude = parsedScope.success ? parsedScope.data.include ?? [] : [];

  const routeRes = await runScmRoute<ScmStatusSnapshotRequest, ScmCommitMessageRouteResponse>({
    registry: params.registry,
    request: {},
    workingDirectory,
    onNonRepository: async ({ cwd }) => {
      const nonRepo = createNonRepositoryScmSnapshotResponse({
        workingDirectory,
        cwd,
      });
      return {
        success: false,
        errorCode: 'not_repository',
        error: 'Not a repository',
        snapshot: nonRepo.snapshot,
      };
    },
    runWithBackend: async ({ context, selection }) => {
      const snapshotRes = await selection.backend.statusSnapshot({ context, request: {} });
      const parsedSnapshot = ScmStatusSnapshotResponseSchema.safeParse(snapshotRes);
      if (!parsedSnapshot.success) {
        return { success: false, errorCode: 'task_failed', error: 'Unsupported SCM snapshot response' };
      }
      if (!parsedSnapshot.data.success || !parsedSnapshot.data.snapshot) {
        return {
          success: false,
          errorCode: parsedSnapshot.data.errorCode ?? 'not_repository',
          error: parsedSnapshot.data.error ?? 'Not a repository',
        };
      }

      const snapshot = parsedSnapshot.data.snapshot;
      if (!snapshot.repo?.isRepo) {
        return { success: false, errorCode: 'not_repository', error: 'Not a repository' };
      }

      const candidatePaths: string[] = (() => {
        if (parsedScope.success && parsedScope.data.kind === 'paths' && scopeInclude.length > 0) {
          const seen = new Set<string>();
          const out: string[] = [];
          for (const path of scopeInclude) {
            if (!path || seen.has(path)) continue;
            seen.add(path);
            out.push(path);
            if (out.length >= maxFiles) break;
          }
          return out;
        }

        const out: string[] = [];
        for (const entry of snapshot.entries ?? []) {
          if (out.length >= maxFiles) break;
          if (!isScmSnapshotEntry(entry)) continue;
          if (!entry.hasIncludedDelta && !entry.hasPendingDelta) continue;
          out.push(entry.path);
        }
        return out;
      })();

      const diffsByPath: Array<{ path: string; diff: string }> = [];
      let remaining = params.maxTotalDiffChars;

      // Reuse the single resolved backend/context and fetch diffs in bounded-concurrency waves
      // while applying slices strictly in candidatePaths order.
      for (let offset = 0; offset < candidatePaths.length && remaining > 0 && diffsByPath.length < MAX_DIFF_EXCERPTS;) {
        const batchSize = Math.min(COMMIT_MESSAGE_DIFF_BATCH_CONCURRENCY, MAX_DIFF_EXCERPTS - diffsByPath.length);
        const batch = candidatePaths.slice(offset, offset + batchSize);
        offset += batch.length;
        const batchResults = await Promise.all(
          batch.map((path) =>
            selection.backend.diffFile({ context, request: { path, area: 'both' } }).catch(() => null),
          ),
        );
        for (let i = 0; i < batch.length; i += 1) {
          if (remaining <= 0) break;
          const diffRes = batchResults[i];
          if (!diffRes) continue;
          const parsedDiff = ScmDiffFileResponseSchema.safeParse(diffRes);
          if (!parsedDiff.success || !parsedDiff.data.success) continue;
          const diff = parsedDiff.data.diff ?? '';
          if (!diff) continue;

          const maxChars = Math.min(remaining, MAX_DIFF_EXCERPT_CHARS);
          const excerpt = diff.length > maxChars ? diff.slice(0, maxChars - 1) + '…' : diff;
          remaining -= excerpt.length;
          diffsByPath.push({ path: batch[i]!, diff: excerpt });
        }
      }

      return { success: true, snapshot, diffsByPath };
    },
  });

  if (!routeRes.success || !routeRes.snapshot || !routeRes.diffsByPath) {
    return {
      ok: false,
      errorCode: routeRes.errorCode ?? 'not_repository',
      error: routeRes.error ?? 'Not a repository',
    };
  }

  return { ok: true, snapshot: routeRes.snapshot, diffsByPath: routeRes.diffsByPath };
}
