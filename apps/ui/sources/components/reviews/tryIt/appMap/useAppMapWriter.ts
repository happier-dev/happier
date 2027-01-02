import * as React from 'react';
import { mergeAbortSignals, throwIfAborted } from '@happier-dev/protocol/abortSignal';
import { SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1, SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isActionApprovalDeclinedErrorCode, isActionOutcomeUnknownErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { supportsManagedWorkspaceScmRpcMethod } from '@happier-dev/protocol/actions/scmGitActionSpecs';
import { APP_FEATURE_PAGE_FOLDER, parseAppFeaturePageV1, writeAppFeaturePageV1, type AppFeaturePageV1 } from '@happier-dev/protocol/qa/appFeaturePageV1';
import { isScmFileRefusalCode, SCM_OPERATION_ERROR_CODES, ScmHostingProviderRefSchema, ScmOperationErrorCodeSchema } from '@happier-dev/protocol/scm';
import {
    ScmRepositoryFilesActionFailureV1Schema,
    ScmRepositoryFilesCurrentBranchResultV1Schema,
    ScmRepositoryFilesPullRequestActionResultV1Schema,
    type ScmRepositoryFilesCurrentBranchInputV1,
    type ScmRepositoryFilesPullRequestInputV1,
    type ScmRepositoryFilesPullRequestPartialV1,
} from '@happier-dev/protocol/scm/repositoryFilesPullRequest';

import { encodeBase64 } from '@/encryption/base64';
import { encodeHex } from '@/encryption/hex';
import { digest } from '@/platform/digest';
import { getScmUserFacingError } from '@/scm/operations/userFacingErrors';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { WorkspaceScopeBase } from '@/sync/domains/workspaces/workspaceScope';
import { machineScmFileRead } from '@/sync/ops/scm/machineScm';
import { invokeUiScmAction, isScmActionNotRun, type UiScmActionFailure } from '@/sync/ops/scm/scmActionInvocation';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { workspaceReadFile, workspaceStatFile, workspaceWriteFile } from '@/sync/ops/workspaceFileSystem';
import { workspaceFileSystemTargetFromScope, type WorkspaceFileSystemTarget } from '@/sync/ops/workspaceFileSystem/workspaceTarget';
import { decodeWorkspaceFileText, restoreWorkspaceFileTextBom } from '@/sync/ops/workspaceFileSystem/workspaceFileTextDecoding';
import { t } from '@/text';
import { leafFolderName } from '@/utils/path/pathUtils';
import { resolvePathRelativeToRoot } from '@/utils/path/resolvePathRelativeToRoot';
import { openExternalUrl } from '@/utils/url/openExternalUrl';

import { CHANGED_CODES, readReviewPullRequestBase, readReviewRepositoryFacts, reviewRepositoryPullRequestTarget } from '../../reviewRepositoryFacts';
import type { AppMapWriter, AppMapWriteResult, AppMapWriteWay } from './appMapWriter';

type Input = Readonly<{ lifetime: ServerAccountScopeLifetime; scope: WorkspaceScopeBase | null; active: boolean; attempt?: number }>;
type ReviewedFiles = ScmRepositoryFilesPullRequestInputV1['files'];
type Pending = Readonly<{ files: ReviewedFiles; partial: ScmRepositoryFilesPullRequestPartialV1; prFiles?: ReviewedFiles }>;

function sameFiles(previous: ReviewedFiles, current: ReviewedFiles): boolean {
    const contents = new Map(previous.map(file => [file.path, file.content]));
    return previous.length === current.length && current.every(({ path, content }) => {
        const before = contents.get(path);
        return content && typeof content === 'object'
            ? before && typeof before === 'object' && before.base64 === content.base64
            : before === content;
    });
}

function failureMessage(failure: { errorCode?: string; actionErrorCode?: string; error?: string }): string {
    return getScmUserFacingError({ ...failure, errorCode: ScmOperationErrorCodeSchema.safeParse(failure.errorCode).data,
        fallback: failure.error || t('common.requestFailed') });
}

function isUnknown(code: string | undefined): boolean {
    return isActionOutcomeUnknownErrorCodeV1(code) || code === SCM_OPERATION_ERROR_CODES.COMMAND_OUTCOME_UNKNOWN
        || code === 'invalid_action_output' || code === 'result_unavailable';
}

function writeFailure(failure: UiScmActionFailure, dispatched: boolean): AppMapWriteResult {
    const { errorCode } = failure;
    if (isScmActionNotRun(failure) || errorCode === 'approval_required' || isActionApprovalDeclinedErrorCode(errorCode)) return { kind: 'not_run' };
    const message = failureMessage(failure);
    return dispatched && failure.effectAttempted !== false && isUnknown(errorCode)
        ? { kind: 'unknown', message } : { kind: 'refused', message };
}

/** What a text file of the checkout says now, with the hash a write onto exactly this text expects. */
async function readCheckoutText(target: WorkspaceFileSystemTarget, path: string, sizeBytes: number | undefined, signal?: AbortSignal): Promise<
    Readonly<{ kind: 'text'; text: string; hash: string }> | Readonly<{ kind: 'not_text' }> | Readonly<{ kind: 'refused'; error: string; errorCode?: string }>> {
    const file = await workspaceReadFile(target, path, { signal, knownSizeBytes: sizeBytes, wholeFile: true });
    if (!file.success) return { kind: 'refused', error: file.error, errorCode: file.errorCode };
    if (file.eof === false) return { kind: 'refused', error: t('common.requestFailed') };
    const decoded = await decodeWorkspaceFileText(file.content);
    return decoded.kind === 'text' ? { kind: 'text', text: restoreWorkspaceFileTextBom(decoded.text, decoded), hash: decoded.hash } : { kind: 'not_text' };
}

export type AppFeatureTestLink = Readonly<{ state: 'linked' }> | Readonly<{ state: 'failed'; reason: string }>;

/**
 * Names a saved test in the page of its feature, in the checkout the test was saved into and uncommitted as the test is.
 * The page is read as it stands now, so this can be repeated: a link that is there is left alone, and a page that
 * changed while it was read is not written.
 */
export async function linkAppFeatureTest({ lifetime, scope, feature, test }: Readonly<{
    lifetime: ServerAccountScopeLifetime;
    scope: WorkspaceScopeBase;
    /** The name of the feature's page. */
    feature: string;
    test: AppFeaturePageV1['tests'][number];
}>): Promise<AppFeatureTestLink> {
    const failed = ({ error, errorCode }: Readonly<{ error: string; errorCode?: string }>): AppFeatureTestLink => ({ state: 'failed',
        reason: resolveActionExecutionFailureMessage({ ok: false, error, errorCode }, t('common.requestFailed')) ?? t('common.requestFailed') });
    const target = workspaceFileSystemTargetFromScope(scope);
    const path = `${APP_FEATURE_PAGE_FOLDER}/${feature}.md`;
    try {
        const stat = await workspaceStatFile(target, path);
        if (!stat.success) return failed(stat);
        if (!stat.exists) return { state: 'failed', reason: t('reviewTests.featureGone') };
        const read = await readCheckoutText(target, path, stat.sizeBytes);
        if (read.kind === 'refused') return failed(read);
        const page = read.kind === 'text' ? parseAppFeaturePageV1(feature, read.text) : undefined;
        if (read.kind !== 'text' || !page) return { state: 'failed', reason: t('reviewTests.featureGone') };
        if (page.tests.some(item => item.path === test.path)) return { state: 'linked' };
        if (!lifetime.isCurrent()) return { state: 'failed', reason: t('common.requestFailed') };
        const written = await workspaceWriteFile(target, path,
            writeAppFeaturePageV1({ ...page, tests: [...page.tests, test] }, read.text), read.hash, { accountId: lifetime.scope.accountId });
        if (written.success) return { state: 'linked' };
        return written.kind === 'conflict' ? { state: 'failed', reason: t('reviewTests.featureChanged') } : failed(written);
    } catch (error) {
        return { state: 'failed', reason: error instanceof Error && error.message ? error.message : t('common.requestFailed') };
    }
}

/** Null where there is nothing to write into. A repository that couldn't be read throws, so it can be read again. */
async function openWriter(lifetime: ServerAccountScopeLifetime, scope: WorkspaceScopeBase, ownerSignal: AbortSignal): Promise<AppMapWriter | null> {
    const { machineId, serverId, workspace } = scope;
    const { accountId } = lifetime.scope;
    const reads = { serverId, accountId, workspace, signal: ownerSignal };
    const facts = await readReviewRepositoryFacts(machineId, scope.rootPath, reads);
    if (facts.kind === 'failed') throw new Error(failureMessage(facts.failure));
    if (facts.kind !== 'ready') return null;
    const { snapshot, rootPath } = facts;
    const relative = resolvePathRelativeToRoot({ path: scope.rootPath, root: rootPath, preservePathSpelling: true });
    if (relative === null) return null;

    const { head, headOid, detached } = snapshot.branch;
    const commit = head && headOid && !detached ? { branch: head, base: headOid } : null;
    const prAction = SCM_PULL_REQUEST_OPEN_FOR_FILES_ACTION_ID_V1;
    const prTarget = !workspace || supportsManagedWorkspaceScmRpcMethod(prAction) ? reviewRepositoryPullRequestTarget(snapshot) : null;
    const base = prTarget ? await readReviewPullRequestBase(machineId, rootPath, prTarget, reads) : null;
    const pullRequest = prTarget && base?.kind === 'ready' ? { branch: prTarget.defaultBranch, base: base.base } : null;
    const ways: AppMapWriteWay[] = [];
    if (pullRequest) ways.push('pull_request');
    if (commit) ways.push('commit');
    if (!ways.length) return null;

    const hostedName = ScmHostingProviderRefSchema.safeParse(snapshot.hostingProvider).data?.nameWithOwner;
    const target = workspaceFileSystemTargetFromScope(scope);
    const pending: Partial<Record<AppMapWriteWay, Pending>> = {};
    return {
        repository: hostedName || leafFolderName(rootPath) || 'app',
        visibility: 'unknown',
        ways,
        branch: commit?.branch ?? pullRequest!.branch,
        openUrl: url => { void openExternalUrl(url); },
        async write({ way, title, files }, requestedSignal) {
            const merged = mergeAbortSignals([ownerSignal, requestedSignal]);
            const { signal } = merged;
            const current = () => !signal.aborted && lifetime.isCurrent();
            let dispatched = false;
            try {
                if (!current()) return { kind: 'not_run' };
                const destination = way === 'commit' ? commit : pullRequest;
                if (!destination) return { kind: 'refused', message: t('reviewTests.howToTry.noBranch') };

                const reviewed = files.map(({ path, content }) => ({
                    path: relative === '.' ? path : `${relative}/${path}`,
                    content: content instanceof Uint8Array ? { base64: encodeBase64(content) } : content,
                }));
                const prior = pending[way];
                const changed = () => ({ kind: 'refused' as const, message: t('reviewTests.howToTry.changed'), changed: true as const });
                if (prior && !sameFiles(prior.files, reviewed)) return prior.partial.worktree
                    ? { kind: 'refused', message: t('reviewTests.howToTry.folderThere', { folder: prior.partial.worktree.path }) } : changed();
                const continuation = prior?.partial.worktree ? {
                    worktree: prior.partial.worktree, headCommit: prior.partial.headCommit, writtenPaths: prior.partial.writtenPaths,
                } : undefined;
                const commitFiles: ScmRepositoryFilesCurrentBranchInputV1['files'] = [];
                const prFiles: ReviewedFiles = prior?.prFiles ?? [];
                const writtenPaths = new Set(prior?.partial.writtenPaths);
                for (const [index, original] of files.entries()) {
                    if (!current()) return { kind: 'not_run' };
                    const entry = reviewed[index]!;
                    const checkText = typeof original.content === 'string' || original.previousText !== undefined;
                    if (way === 'pull_request') {
                        if (continuation) continue;
                        if (checkText || entry.content === null) {
                            const file = await machineScmFileRead(machineId, { cwd: rootPath, path: entry.path, selector: { commit: destination.base } }, { ...reads, signal });
                            if (!file.success) {
                                if (file.errorCode !== 'not_found') return { kind: 'refused', message: failureMessage(file) };
                                if (entry.content === null) continue;
                                if (original.previousText !== undefined) return changed();
                            } else if (!('contentBase64' in file) || typeof file.contentBase64 !== 'string') {
                                return { kind: 'refused', message: t('common.requestFailed') };
                            } else if (checkText) {
                                const decoded = await decodeWorkspaceFileText(file.contentBase64);
                                if (decoded.kind !== 'text' || restoreWorkspaceFileTextBom(decoded.text, decoded) !== original.previousText) return changed();
                            }
                        }
                        prFiles.push(entry);
                        continue;
                    }

                    const alreadyWritten = writtenPaths.has(entry.path);
                    const stat = await workspaceStatFile(target, original.path, { signal, includeContentHash: alreadyWritten || !checkText });
                    if (!stat.success) return { kind: 'refused', message: stat.error };
                    if (!stat.exists) {
                        if (original.previousText !== undefined || alreadyWritten) return changed();
                        commitFiles.push({ ...entry, expectedHash: null });
                        continue;
                    }
                    if (stat.kind !== 'file') return changed();
                    let expectedHash = stat.contentHash;
                    if (alreadyWritten) {
                        const bytes = typeof original.content === 'string' ? new TextEncoder().encode(original.content) : original.content;
                        if (!bytes || encodeHex(await digest('SHA-256', bytes)).toLowerCase() !== expectedHash) return changed();
                    } else if (checkText) {
                        const read = await readCheckoutText(target, original.path, stat.sizeBytes, signal);
                        if (read.kind === 'refused') return { kind: 'refused', message: read.error };
                        if (read.kind !== 'text' || read.text !== original.previousText) return changed();
                        expectedHash = read.hash;
                    }
                    if (!expectedHash) return { kind: 'refused', message: t('common.requestFailed') };
                    commitFiles.push({ ...entry, expectedHash });
                }
                if (!current()) return { kind: 'not_run' };
                if (!(way === 'commit' ? commitFiles.length : prFiles.length)) return changed();

                const input = { cwd: rootPath, baseCommit: destination.base, baseBranch: destination.branch, title };
                const context = { externalActionTarget: { kind: 'machine' as const, machineId }, serverId, expectedAccountId: accountId, signal };
                const invocation = { confirmed: true as const, context, onDispatched: () => { dispatched = true; }, shouldContinue: current };
                const actionId = way === 'commit' ? SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1 : prAction;
                const result = way === 'commit'
                    ? await invokeUiScmAction({ ...invocation, actionId: SCM_COMMIT_CREATE_FOR_FILES_ACTION_ID_V1,
                        schema: ScmRepositoryFilesCurrentBranchResultV1Schema, input: { ...input, files: commitFiles, ...(workspace ? { workspace } : {}) } })
                    : await invokeUiScmAction({ ...invocation, actionId: prAction, schema: ScmRepositoryFilesPullRequestActionResultV1Schema,
                        input: { ...input, branchName: 'app-map', files: prFiles, ...(continuation ? { continuation } : {}) } });
                let partial: ScmRepositoryFilesPullRequestPartialV1;
                if ('success' in result) {
                    const acknowledged = ScmRepositoryFilesActionFailureV1Schema.safeParse('details' in result ? result.details : undefined);
                    if (!acknowledged.success || acknowledged.data.actionId !== actionId) {
                        if (!dispatched && !current()) return { kind: 'not_run' };
                        return writeFailure({ ...result, error: result.error ?? '' }, dispatched);
                    }
                    partial = acknowledged.data.result;
                } else if (result.kind === 'partial') {
                    partial = result;
                } else {
                    delete pending[way];
                    return result.kind === 'commit' ? { kind: 'committed', branch: result.branchName } :
                        { kind: 'pull_request', number: result.pullRequest.number ?? null, url: result.pullRequest.url };
                }
                const paths = partial.writtenPaths ?? [];
                const moved = CHANGED_CODES.has(partial.errorCode);
                const message = moved ? changed().message : failureMessage({ errorCode: partial.errorCode });
                if (partial.worktree || paths.length || partial.headCommit) {
                    // A PR continuation must receive the same filtered set that reached its worktree.
                    if (way === 'pull_request' && partial.worktree && partial.stage !== 'worktree') {
                        pending[way] = { files: reviewed, partial, prFiles };
                    } else if (way === 'commit' && paths.length) {
                        pending[way] = { files: reviewed, partial };
                    }
                    return { kind: 'partly', message, paths, branch: partial.worktree?.branchName ?? destination.branch, leftover: partial.worktree?.path ?? null };
                }
                if (moved) return changed();
                return isUnknown(partial.errorCode) ? { kind: 'unknown', message }
                    : { kind: 'refused', message, ...(isScmFileRefusalCode(partial.errorCode) ? { readOnly: true } : {}) };
            } catch (error) {
                if (!dispatched && !current()) return { kind: 'not_run' };
                const message = error instanceof Error && error.message ? error.message : t('common.requestFailed');
                return { kind: dispatched ? 'unknown' : 'refused', message };
            } finally {
                merged.dispose();
            }
        },
    };
}

export function useAppMapWriter({ lifetime, scope, active, attempt = 0 }: Input): Readonly<{ writer: AppMapWriter | null; unread: boolean }> {
    const [opened, setOpened] = React.useState<{ lifetime: ServerAccountScopeLifetime; scope: WorkspaceScopeBase; signal: AbortSignal; writer: AppMapWriter | null } | null>(null);
    React.useEffect(() => {
        if (!active || !scope || scope.serverId !== lifetime.scope.serverId || !lifetime.isCurrent()) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        void openWriter(lifetime, scope, controller.signal).then(writer => {
            throwIfAborted(controller.signal);
            if (writer) setOpened({ lifetime, scope, signal: controller.signal, writer });
        }).catch(() => {
            if (!controller.signal.aborted) setOpened({ lifetime, scope, signal: controller.signal, writer: null });
        });
        return () => {
            controller.abort();
            retirement.dispose();
        };
    }, [active, attempt, lifetime, scope]);
    const settled = active && opened?.lifetime === lifetime && opened.scope === scope && !opened.signal.aborted && lifetime.isCurrent() ? opened : null;
    return { writer: settled?.writer ?? null, unread: settled?.writer === null };
}
