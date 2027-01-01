import { ScmOperationErrorCodeSchema, type ScmOperationErrorCode } from '@happier-dev/protocol/scm/operationError';
import { SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1, SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ScmRepositoryFilesCurrentBranchResultV1Schema, ScmRepositoryFilesPullRequestActionResultV1Schema, type ScmRepositoryFilesPullRequestPartialV1 } from '@happier-dev/protocol/scm/repositoryFilesPullRequest';

import { decodeBase64 } from '@/encryption/base64';
import { encodeHex } from '@/encryption/hex';
import { digest } from '@/platform/digest';
import { runWorkspaceScmMutation } from '@/scm/operations/runSessionScmMutation';
import { getScmUserFacingError } from '@/scm/operations/userFacingErrors';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { machineScmFileRead } from '@/sync/ops/scm/machineScm';
import { invokeUiScmAction, isScmActionNotRun } from '@/sync/ops/scm/scmActionInvocation';
import { workspaceReadFile, workspaceStatFile } from '@/sync/ops/workspaceFileSystem/fileReadWrite';
import { t } from '@/text';

import { CHANGED_CODES, readReviewPullRequestBase, readReviewRepositoryFacts, reviewRepositoryPullRequestTarget } from '../reviewRepositoryFacts';
import { howToTryFolder, howToTryPath, howToTryRepository, howToTryTitle } from './howToTrySkill';

export type HowToTryCheckout = Readonly<{ machineId: string; directory: string }>;
export type HowToTryPlaceKind = 'commit' | 'pullRequest';
export type HowToTrySaved = Readonly<{ kind: 'commit'; branch: string; commitSha: string; /** The commit is there, and something after it went wrong. */ warning: string | null }>
  | Readonly<{ kind: 'pullRequest'; url: string; number: number | null; /** Its host only offered the page that opens one. */ toFinish: boolean; /** The folder it was made in, when that couldn't be removed. */ leftover: string | null }>;

/** One way to keep the file: what is there now, and the press that adds the new text. */
export type HowToTryPlace = Readonly<{
  kind: HowToTryPlaceKind;
  /** The branch that gets the commit, or the one the pull request goes to. */
  branch: string;
  /** The file as it was read; null where there is none yet. */
  text: string | null;
  /** Why this place can't be used. */
  problem: string | null;
  /** A press that failed half way goes on where it stopped. */
  save: (text: string, signal: AbortSignal) => Promise<HowToTrySaved>;
}>;
export type HowToTryFile = Readonly<{ repository: string; path: string; places: readonly HowToTryPlace[] }>;

/** `changed`: the file, the branch or its last commit is another one than was read, and nothing was written. `notRun`: nothing happened, and the person knows why. */
export class HowToTryError extends Error {
  constructor(readonly reason: 'changed' | 'notRun' | 'failed', message = '') { super(message); }
}

type Failure = Readonly<{ errorCode?: string; actionErrorCode?: string; error?: string }>;
const scmError = (failure: Failure) => isScmActionNotRun(failure) || failure.errorCode === 'approval_required' ? new HowToTryError('notRun')
  : new HowToTryError('failed', getScmUserFacingError({ ...failure, errorCode: failure.errorCode as ScmOperationErrorCode | undefined, fallback: failure.error || t('common.error') }));
const read = (contentBase64: string) => { const bytes = decodeBase64(contentBase64, 'base64'); return { bytes, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) }; };

export async function openHowToTryFile(checkout: HowToTryCheckout, lifetime: ServerAccountScopeLifetime, signal: AbortSignal): Promise<HowToTryFile> {
  const { machineId } = checkout;
  const { serverId, accountId } = lifetime.scope;
  const reads = { serverId, accountId, signal };
  const status = await readReviewRepositoryFacts(machineId, checkout.directory, reads);
  if (status.kind === 'failed') throw scmError(status.failure);
  if (status.kind === 'no_repository') throw new HowToTryError('failed', t('reviewTests.howToTry.noBranch'));
  const { snapshot, rootPath } = status;
  const facts = snapshot as Parameters<typeof howToTryRepository>[1];
  const repository = howToTryRepository(checkout.directory, facts);
  const path = howToTryPath(repository);

  /** Writes and commits only this file on the branch and commit it was read at. `expected`: the bytes that were read, or null for no file. */
  const committer = (branch: string, baseCommit: string, before: Readonly<{ text: string | null; expected: string | null }>) => {
    let { expected } = before;
    return async (text: string, current: AbortSignal): Promise<Extract<HowToTrySaved, { kind: 'commit' }>> => {
      const last: { refusal?: ScmRepositoryFilesPullRequestPartialV1; commitSha?: string } = {};
      const scope = { serverId, machineId, rootPath };
      const result = await runWorkspaceScmMutation({ state: storage.getState(), scope, cwd: rootPath, operation: 'commit', fallbackError: t('common.error'),
        run: async call => {
          last.refusal = undefined;
          last.commitSha = undefined;
          const saved = await invokeUiScmAction({
            actionId: SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1,
            schema: ScmRepositoryFilesCurrentBranchResultV1Schema,
            confirmed: true,
            input: { cwd: rootPath, baseCommit, baseBranch: branch, title: `${before.text === null ? 'Add' : 'Update'} how to try ${howToTryTitle(repository)}`,
              files: [{ path, content: text, expectedHash: expected }] },
            context: { externalActionTarget: { kind: 'machine', machineId }, serverId, expectedAccountId: accountId, signal: current },
            onDispatched: call.onDispatched,
          });
          if ('success' in saved) return saved;
          if (saved.kind === 'commit') return { success: true, commitSha: saved.headCommit };
          // The commit is made, so it is never written again: what failed after it is told beside it.
          if (saved.headCommit) {
            last.commitSha = saved.headCommit;
            const errorCode = ScmOperationErrorCodeSchema.safeParse(saved.errorCode).data ?? 'COMMAND_FAILED';
            return { success: false, errorCode, commitSha: saved.headCommit,
              outcome: { v: 1, kind: 'effect_applied_with_warning', effect: { kind: 'commit', commitSha: saved.headCommit }, errorCode, nextActions: [{ kind: 'refresh' }] } };
          }
          last.refusal = saved;
          if (saved.writtenPaths?.includes(path)) expected = encodeHex(await digest('SHA-256', new TextEncoder().encode(text))).toLowerCase();
          return { success: false, errorCode: saved.errorCode, error: saved.errorCode };
        } });
      if (!result.started) throw new HowToTryError('failed', result.message);
      if (result.response === 'cancelled') throw new HowToTryError('notRun');
      const { response } = result;
      if (response.success) return { kind: 'commit', branch, commitSha: response.commitSha, warning: null };
      if (last.commitSha) return { kind: 'commit', branch, commitSha: last.commitSha,
        warning: getScmUserFacingError({ errorCode: response.errorCode as ScmOperationErrorCode, fallback: t('reviewTests.howToTry.afterCommit') }) };
      const written = last.refusal?.writtenPaths?.includes(path);
      if (!written && CHANGED_CODES.has(last.refusal?.errorCode ?? '')) throw new HowToTryError('changed');
      const failure = scmError(response);
      throw written ? new HowToTryError(failure.reason, `${failure.message} ${t('reviewTests.howToTry.uncommitted', { path })}`) : failure;
    };
  };

  const places: HowToTryPlace[] = [];
  const { head, headOid, detached } = snapshot.branch;
  if (head && headOid && !detached) {
    let problem: string | null = null;
    let text: string | null = null;
    let expected: string | null = null;
    const target = { machineId, rootPath, serverId };
    const stat = await workspaceStatFile(target, path, { signal });
    if (!stat.success) problem = stat.error;
    else if (stat.exists) {
      const file = await workspaceReadFile(target, path, { signal });
      if (file.success) {
        const content = read(file.content);
        text = content.text;
        // The bytes shown are the bytes the write expects to find.
        expected = encodeHex(await digest('SHA-256', content.bytes)).toLowerCase();
      } else problem = file.error;
    }
    const commit = committer(head, headOid, { text, expected });
    places.push({ kind: 'commit', branch: head, text, problem, save: commit });
  }

  const pullRequestTarget = reviewRepositoryPullRequestTarget(snapshot);
  if (pullRequestTarget) {
    const { defaultBranch } = pullRequestTarget;
    let problem: string | null = null;
    let text: string | null = null;
    const result = await readReviewPullRequestBase(machineId, rootPath, pullRequestTarget, reads);
    const base = result.kind === 'ready' ? result.base : null;
    if (result.kind === 'failed') problem = scmError(result.failure).message;
    else {
      const file = await machineScmFileRead(machineId, { cwd: rootPath, path, selector: { commit: result.base } }, reads);
      if (file.success && 'contentBase64' in file) text = read(file.contentBase64).text;
      else if (file.success || file.errorCode !== 'not_found') problem = file.success ? t('common.requestFailed') : scmError(file).message;
    }
    let pending: { text: string; continuation: ScmRepositoryFilesPullRequestPartialV1 } | undefined;
    places.push({ kind: 'pullRequest', branch: defaultBranch, text, problem, save: async (next, current) => {
      if (pending?.continuation.worktree && pending.text !== next) {
        throw new HowToTryError('failed', t('reviewTests.howToTry.folderThere', { folder: pending.continuation.worktree.path }));
      }
      const result = await invokeUiScmAction({
        // The window's own button is the person's yes to exactly this.
        actionId: SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1,
        schema: ScmRepositoryFilesPullRequestActionResultV1Schema,
        confirmed: true,
        input: { cwd: rootPath, baseCommit: base, baseBranch: defaultBranch, branchName: howToTryFolder(repository).split('/').at(-1),
          title: `${text === null ? 'Add' : 'Update'} how to try ${howToTryTitle(repository)}`,
          files: [{ path, content: next }], ...(pending ? { continuation: pending.continuation } : {}) },
        context: { externalActionTarget: { kind: 'machine', machineId }, serverId, expectedAccountId: accountId, signal: current },
      });
      if ('success' in result) throw scmError(result);
      if (result.kind === 'partial') {
        if (result.worktree && result.stage !== 'worktree') pending = { text: next, continuation: result };
        const reason = scmError({ errorCode: result.errorCode, error: result.errorCode });
        throw new HowToTryError(reason.reason, result.worktree
          ? `${reason.message} ${t('reviewTests.howToTry.leftover', { folder: result.worktree.path })}` : reason.message);
      }
      return { kind: 'pullRequest', url: result.pullRequest.url, number: result.pullRequest.number ?? null,
        toFinish: false, leftover: result.leftoverWorktreePath ?? null };
    } });
  }
  if (places.length === 0) throw new HowToTryError('failed', t('reviewTests.howToTry.noBranch'));
  return { repository, path, places };
}
