import { randomUUID } from 'node:crypto';
import type { CheckpointCodeRollbackRequest, CheckpointCodeRollbackResult, ToolNormalizationSourceV3, TurnChangeSet } from '@happier-dev/protocol';

import type { ApiSessionClient } from '@/api/session/sessionClient';
import type { ACPProvider } from '@/api/session/sessionMessageTypes';
import { publishRuntimeTurnChangeSet, RuntimeTranscriptRequiredAdmissionError, type RuntimeTurnChangeSetPublication } from '@/agent/runtime/session/transcripts/projectRuntimeTranscriptEvent';
import type { PromptLoopCheckpointLifecycle } from '@/agent/runtime/runPermissionModePromptLoop';
import { runWithScmCommandRunner, ScmExecUnavailableError, type ScmCommandRunner } from '@/scm/runtime';
import { buildRepositoryCheckpointRefs, projectRepositoryCheckpointTurnChangeSet } from '@/scm/checkpoints';
import { projectCheckpointTextEdits } from '@/scm/checkpoints/projection';
import { createGitCheckpointRollbackDependencies, gitCheckpointAdapter, resolveGitCheckpointBackendContext } from '@/scm/checkpoints/gitCheckpointAdapter';
import {
    runRepositoryCheckpointPhase,
    type RepositoryCheckpointPhaseRequest,
    type RepositoryCheckpointPhaseResult,
    type RepositoryCheckpointPhaseRunner,
} from '@/scm/checkpoints/repositoryCheckpointPhase';
import { readGitTurnCommit, snapshotGitHeadReflog, snapshotGitHeadReflogEnd, type GitHeadReflogStart } from '@/scm/checkpoints/gitTurnCommit';
import { executeCheckpointCodeRollback } from '@/scm/checkpoints/rollback';
import { retainRepositoryCheckpointInitialEvidence, retainRepositoryCheckpointTurnEvidence } from '@/scm/checkpoints/sessionEvidence';
import type {
    GitCheckpointBackendContext,
    RepositoryCheckpointAttributionScope,
    RepositoryCheckpointDiffBaseRefSource,
    RepositoryCheckpointDiffResult,
    RepositoryCheckpointReceipt,
    RepositoryCheckpointRefs,
    RepositoryCheckpointTurnProjectionUnavailableReason,
} from '@/scm/checkpoints';
import { logger } from '@/ui/logger';
import { getPathRemainderWithinBase } from '@/session/handoff/paths/sessionHandoffPathNormalization';
import { currentWorkspaceSource } from '@/workspaces/source/workspaceSource';
import { defaultWorktreeAttributionRegistry } from './worktreeAttributionRegistry';
import type { WorktreeAttributionInterval, WorktreeAttributionRegistry } from './worktreeAttributionRegistry';

type ActiveCheckpointBinding = Readonly<{
    scopeId: string;
    context?: GitCheckpointBackendContext;
    directory: string;
    repoRoot?: string;
    /** The message-start commit this lifecycle captured; the turn-start alias and the diff base reuse it. */
    messageStartCommitSha?: string;
    refs: RepositoryCheckpointRefs;
    receipts: readonly RepositoryCheckpointReceipt[];
    unavailableReason?: RepositoryCheckpointTurnProjectionUnavailableReason;
    unavailableError?: string;
    attributionInterval?: WorktreeAttributionInterval;
    startSequence?: number;
    finalSequence?: number;
    turnId?: string;
    headReflogStart?: Promise<GitHeadReflogStart | undefined>;
    headReflogEnd?: ReturnType<typeof snapshotGitHeadReflogEnd>;
    turnCommitSha?: string;
    publication?: RuntimeTurnChangeSetPublication;
}>;

type RepositoryCheckpointPromptLifecycle = PromptLoopCheckpointLifecycle & Readonly<{
    observeTurnEnd: (turnId: string) => ReturnType<typeof snapshotGitHeadReflogEnd> | undefined;
    publishTurnChangeSet: (publication: RuntimeTurnChangeSetPublication) => Promise<void>;
}>;

function buildScopeId(params: Readonly<{
    sessionId: string;
    repoRoot: string;
}>): string {
    return `${params.sessionId}:${params.repoRoot}`;
}

async function resolveGitCheckpointContext(input: Readonly<{
    runtimeDirectory: string;
    sessionId: string;
    scmCommandRunner?: ScmCommandRunner;
}>): Promise<ActiveCheckpointBinding> {
    const source = currentWorkspaceSource();
    const directory = source.kind === 'target' && source.rootPath
        && getPathRemainderWithinBase(input.runtimeDirectory, source.rootPath) === null
        ? source.rootPath : input.runtimeDirectory;
    const unavailableBinding = (reason: RepositoryCheckpointTurnProjectionUnavailableReason, message: string): ActiveCheckpointBinding => ({
        scopeId: buildScopeId({
            sessionId: input.sessionId,
            repoRoot: directory,
        }),
        refs: buildRepositoryCheckpointRefs({
            scopeId: buildScopeId({
                sessionId: input.sessionId,
                repoRoot: directory,
            }),
        }),
        receipts: [],
        directory,
        unavailableReason: reason,
        unavailableError: message,
    });
    let context: GitCheckpointBackendContext | null;
    try {
        context = await resolveGitCheckpointBackendContext({ cwd: directory,
            workingDirectory: directory, scmCommandRunner: input.scmCommandRunner });
    } catch (error) {
        if (error instanceof ScmExecUnavailableError) return unavailableBinding(error.code, error.message);
        throw error;
    }
    if (!context) {
        return unavailableBinding('not_repo', 'Repository checkpoint capture is unavailable outside a source-control repository.');
    }
    if (context.detection.mode !== '.git') {
        return unavailableBinding('unsupported_scm', 'Repository checkpoint capture is currently available for Git repositories only.');
    }
    if (!context.detection.rootPath) {
        return unavailableBinding('missing_repo_root', 'Repository checkpoint capture requires a resolved Git repository root.');
    }
    const scopeId = buildScopeId({
        sessionId: input.sessionId,
        repoRoot: context.detection.rootPath,
    });
    return {
        scopeId,
        context,
        directory,
        repoRoot: context.detection.rootPath,
        refs: buildRepositoryCheckpointRefs({
            scopeId,
        }),
        receipts: [],
    };
}

function appendReceipts(
    existing: readonly RepositoryCheckpointReceipt[],
    next: readonly RepositoryCheckpointReceipt[],
): readonly RepositoryCheckpointReceipt[] {
    return [...existing, ...next];
}

export function createRepositoryCheckpointCodeRollback(params: Readonly<{
    session: Pick<ApiSessionClient, 'sessionId'>;
    runtimeDirectory: string;
    scmCommandRunner?: ScmCommandRunner;
}>): (request: CheckpointCodeRollbackRequest) => Promise<CheckpointCodeRollbackResult> {
    return async (request) => {
        if (request.sessionId !== params.session.sessionId) {
            return {
                status: 'unavailable', changedPaths: [], skippedPaths: [],
                receipts: ['checkpoint.rollback_aborted'], diagnostics: ['checkpoint_rollback_session_mismatch'],
            };
        }
        const binding = await resolveGitCheckpointContext({
            runtimeDirectory: params.runtimeDirectory,
            sessionId: params.session.sessionId,
            scmCommandRunner: params.scmCommandRunner,
        });
        if (!binding.context) {
            return {
                status: 'unavailable', changedPaths: [], skippedPaths: [],
                receipts: ['checkpoint.rollback_aborted'],
                diagnostics: [binding.unavailableReason ?? 'not_repo', binding.unavailableError ?? 'Repository checkpoint rollback is unavailable.'],
            };
        }
        return await executeCheckpointCodeRollback({
            request,
            conversationRollbackSupported: false,
            deps: createGitCheckpointRollbackDependencies({ context: binding.context, rollbackId: randomUUID() }),
        });
    };
}

function buildUnavailableDiffResult(input: Readonly<{
    reason: RepositoryCheckpointTurnProjectionUnavailableReason;
    error: string;
    baseRefSource: RepositoryCheckpointDiffBaseRefSource;
    attributionScope: RepositoryCheckpointAttributionScope;
    receipts: readonly RepositoryCheckpointReceipt[];
}>): RepositoryCheckpointDiffResult {
    return {
        success: false,
        kind: 'unavailable',
        reason: input.reason,
        error: input.error,
        baseRefSource: input.baseRefSource,
        contentConfidence: 'unavailable',
        attributionScope: input.attributionScope,
        receipts: input.receipts,
    };
}

export function createRepositoryCheckpointPromptLifecycle(params: Readonly<{
    session: ApiSessionClient;
    runtimeDirectory: string;
    provider: ACPProvider;
    source: ToolNormalizationSourceV3;
    attributionRegistry?: WorktreeAttributionRegistry;
    sessionIsNew?: boolean;
    scmCommandRunner?: ScmCommandRunner;
    /** Runs a whole capture (and turn-end diff) as one operation where Git runs; absent, the phase runs here. */
    scmCheckpointPhaseRunner?: RepositoryCheckpointPhaseRunner;
}>): RepositoryCheckpointPromptLifecycle {
    const initialSessionId = params.session.sessionId;
    const bindingsByMessageId = new Map<string, ActiveCheckpointBinding>();
    const attributionRegistry = params.attributionRegistry ?? defaultWorktreeAttributionRegistry;
    // A tool-free reply may complete before its opening capture. Keep captures
    // and ref updates in order on the same checkpoint index.
    let checkpointPreparation: Promise<void> = Promise.resolve();
    // Repository discovery is one exec round trip through the Machine's exec service. Prepare it while the
    // Session is idle (at start and when each turn ends) so a send waits only for the baseline capture.
    let sessionEnded = false;
    let preparedContext: Promise<ActiveCheckpointBinding> | null = null;
    const resolveContext = () => resolveGitCheckpointContext({
        runtimeDirectory: params.runtimeDirectory,
        sessionId: params.session.sessionId,
        scmCommandRunner: params.scmCommandRunner,
    });
    const prepareContext = () => {
        if (sessionEnded) return;
        const prepared = resolveContext();
        prepared.catch(() => undefined);
        preparedContext = prepared;
    };
    const takePreparedContext = async (): Promise<ActiveCheckpointBinding> => {
        const prepared = preparedContext;
        preparedContext = null;
        const context = prepared ? await prepared.catch(() => null) : null;
        // A failed discovery or an exec service that was not yet open is not a discovery result.
        return context && context.unavailableReason !== 'scm_exec_unavailable' ? context : await resolveContext();
    };
    prepareContext();

    const runCheckpointPhase = (
        context: GitCheckpointBackendContext,
        request: Omit<RepositoryCheckpointPhaseRequest, 'repository'>,
        onCaptured?: () => void,
    ): Promise<RepositoryCheckpointPhaseResult> => {
        const phase: RepositoryCheckpointPhaseRequest = { ...request, repository: { cwd: context.cwd, projectKey: context.projectKey,
            rootPath: context.detection.rootPath ?? context.cwd,
            ...(context.checkpointGitPaths ? { checkpointGitPaths: context.checkpointGitPaths } : {}) } };
        return runRepositoryCheckpointPhase(phase, { host: params.scmCheckpointPhaseRunner, scmCommandRunner: params.scmCommandRunner, onCaptured });
    };

    function endAttributionInterval(binding: ActiveCheckpointBinding): void {
        if (binding.attributionInterval) {
            attributionRegistry.end(binding.attributionInterval);
        }
    }

    function findTurnBinding(turnId: string): [string, ActiveCheckpointBinding] | undefined {
        for (const entry of bindingsByMessageId) {
            if (entry[1].turnId === turnId) return entry;
        }
        return undefined;
    }

    function resolveAttributionScope(binding: ActiveCheckpointBinding, asOfMs?: number): RepositoryCheckpointAttributionScope {
        return binding.attributionInterval
            ? attributionRegistry.resolveAttributionScope(binding.attributionInterval, asOfMs)
            : 'unknown';
    }

    async function emitProjectedDiff(input: Readonly<{
        binding: ActiveCheckpointBinding;
        turnId: string;
        status: TurnChangeSet['status'];
        checkpointDiff: RepositoryCheckpointDiffResult;
        startRef?: string;
        finalRef?: string;
    }>): Promise<void> {
        let turnChangeSet = projectRepositoryCheckpointTurnChangeSet({
            providerTurnChangeSet: input.binding.publication?.turnChangeSet ?? {
                sessionId: params.session.sessionId,
                turnId: input.turnId,
                // Capture runtime chronology before asynchronous Git work/publication. Both
                // checkpoint and normalized tool evidence consume the same runtime event sequence.
                seqRange: {
                    startSeqInclusive: input.binding.startSequence ?? input.binding.finalSequence ?? 0,
                    endSeqInclusive: input.binding.finalSequence ?? input.binding.startSequence ?? 0,
                },
                status: input.status,
                files: [],
                provider: 'scm:git',
                derivedAt: Date.now(),
            },
            checkpointDiff: input.checkpointDiff,
            repoRootPath: input.binding.repoRoot ?? params.runtimeDirectory,
            scopeId: input.binding.scopeId,
            turnCommitSha: input.binding.turnCommitSha,
            startRef: input.startRef,
            finalRef: input.finalRef,
        });
        const repoRoot = input.binding.repoRoot ?? (input.binding.turnCommitSha ? input.binding.directory : undefined);
        const fileEdits = input.binding.publication?.fileEdits;
        const startCommit = input.binding.messageStartCommitSha;
        const checkpointFiles = input.checkpointDiff.success ? input.checkpointDiff.files : [];
        if (repoRoot && startCommit && checkpointFiles.length && fileEdits?.length) {
            turnChangeSet = await runWithScmCommandRunner(params.scmCommandRunner, () => projectCheckpointTextEdits({
                turnChangeSet, repoRoot, startCommit, checkpointFiles,
                fileEdits,
            }));
        }
        if (repoRoot) {
            try {
                await runWithScmCommandRunner(params.scmCommandRunner, () => retainRepositoryCheckpointTurnEvidence({
                    cwd: repoRoot, scopeId: input.binding.scopeId, turnChangeSet,
                    evidenceRoot: input.binding.context?.checkpointGitPaths?.checkpointEvidence }));
            } catch (error) {
                logger.debug('Repository turn checkpoint retention unavailable (non-fatal)', error);
            }
        }
        await publishRuntimeTurnChangeSet({
            session: params.session,
            provider: params.provider,
            source: params.source,
            ...input.binding.publication,
            eventKind: input.binding.publication?.eventKind ?? 'turn-final',
            turnChangeSet,
        });
    }

    function observeHeadReflogEnd(binding: ActiveCheckpointBinding): ReturnType<typeof snapshotGitHeadReflogEnd> | undefined {
        return binding.headReflogStart?.then(start =>
            runWithScmCommandRunner(params.scmCommandRunner, () => snapshotGitHeadReflogEnd(start)));
    }

    const lifecycle: RepositoryCheckpointPromptLifecycle = {
        ownsOrdering: true,
        observeTurnEnd(turnId) {
            for (const [messageId, binding] of bindingsByMessageId) {
                if (binding.turnId !== turnId) continue;
                if (binding.headReflogEnd) return binding.headReflogEnd;
                // Take the first page before transcript settlement. Only a turn with tools will continue reading.
                const headReflogEnd = observeHeadReflogEnd(binding) ?? Promise.resolve(undefined);
                bindingsByMessageId.set(messageId, { ...binding, headReflogEnd });
                return headReflogEnd;
            }
            return undefined;
        },
        async publishTurnChangeSet(publication) {
            if (publication.hasToolActivity === false) {
                const { turnChangeSet } = publication;
                const { turnId } = turnChangeSet;
                const active = findTurnBinding(turnId);
                if (active) {
                    const [messageId, binding] = active;
                    bindingsByMessageId.set(messageId, { ...binding, publication });
                }
                const published = publishRuntimeTurnChangeSet({ ...publication, session: params.session, provider: params.provider, source: params.source });
                const retainCompletedReply = (binding: ActiveCheckpointBinding | undefined) => {
                    if (turnChangeSet.status !== 'completed' || turnChangeSet.files.length || publication.fileEdits?.length
                        || !binding?.repoRoot || !binding.refs.turnStart || binding.unavailableReason) return;
                    const toolFreeStartCommitSha = binding.receipts.find(receipt => receipt.ref === binding.refs.turnStart?.ref)?.commitSha;
                    if (!toolFreeStartCommitSha) return;

                    const cwd = binding.repoRoot;
                    return published.then(async () => {
                        try {
                            await runWithScmCommandRunner(params.scmCommandRunner, () => retainRepositoryCheckpointTurnEvidence({
                                cwd, scopeId: binding.scopeId, turnChangeSet, toolFreeStartCommitSha,
                                evidenceRoot: binding.context?.checkpointGitPaths?.checkpointEvidence,
                            }));
                        } catch (error) {
                            logger.debug('Repository tool-free turn evidence retention unavailable (non-fatal)', error);
                        }
                    }, () => undefined);
                };
                // A prepared opening needs only a local record write. Opening Git work
                // that is still in flight stays on the checkpoint tail as before.
                const retained = retainCompletedReply(active?.[1]);
                checkpointPreparation = checkpointPreparation.then(async () => {
                    const match = findTurnBinding(turnId);
                    if (!match) return;
                    const [messageId, binding] = match;
                    bindingsByMessageId.delete(messageId);
                    endAttributionInterval(binding);
                    prepareContext();
                    await (retained ?? retainCompletedReply(binding));
                });
                await published;
                await retained;
                return;
            }
            await checkpointPreparation;
            const match = findTurnBinding(publication.turnChangeSet.turnId);
            if (match) {
                const [messageId, binding] = match;
                bindingsByMessageId.set(messageId, { ...binding, publication });
                // Keep the combined durable write inside the original native terminal
                // projection: a refused transcript write must still fail that turn.
                await lifecycle.onTurnFinal?.({ messageId, turnId: publication.turnChangeSet.turnId,
                    status: publication.turnChangeSet.status, sequence: publication.turnChangeSet.seqRange.endSeqInclusive });
                return;
            }
            // Native turns without a dispatched prompt have no checkpoint binding to join.
            await publishRuntimeTurnChangeSet({ ...publication, session: params.session, provider: params.provider, source: params.source });
        },
        onBeforePromptDispatch({ messageId }) {
            // Reserve the binding before an interceptable Agent can start and
            // finish the turn, even if an earlier capture is still staging.
            const directory = params.runtimeDirectory;
            const scopeId = buildScopeId({ sessionId: params.session.sessionId, repoRoot: directory });
            bindingsByMessageId.set(messageId, { directory, scopeId, refs: buildRepositoryCheckpointRefs({ scopeId }), receipts: [] });
            const capture = checkpointPreparation.then(async () => {
                const context = await takePreparedContext();
                const active = bindingsByMessageId.get(messageId);
                const refs = buildRepositoryCheckpointRefs({
                    scopeId: context.scopeId,
                    messageId,
                });
                const reflogDirectory = context.repoRoot ?? (context.unavailableReason === 'not_repo' ? context.directory : undefined);
                let binding: ActiveCheckpointBinding = {
                    ...active,
                    ...context,
                    refs,
                    headReflogStart: runWithScmCommandRunner(params.scmCommandRunner, () => snapshotGitHeadReflog(reflogDirectory)),
                };
                if (context.repoRoot) {
                    binding = {
                        ...binding,
                        attributionInterval: attributionRegistry.begin({
                            repoRoot: context.repoRoot,
                            intervalId: `${params.session.sessionId}:${messageId}`,
                        }),
                    };
                }
                bindingsByMessageId.set(messageId, binding);
                const messageStart = refs.messageStart;
                if (!messageStart || !binding.context) {
                    await binding.headReflogStart;
                    return;
                }
                const { captured } = await runCheckpointPhase(binding.context, { checkpointRef: messageStart });
                await binding.headReflogStart;
                binding = { ...binding, ...bindingsByMessageId.get(messageId) };
                if (!captured.success) {
                    bindingsByMessageId.set(messageId, {
                        ...binding,
                        receipts: appendReceipts(binding.receipts, captured.receipts),
                        unavailableReason: captured.reason,
                        unavailableError: captured.error,
                    });
                    logger.debug('Repository message-start checkpoint unavailable (non-fatal)', captured);
                } else {
                    bindingsByMessageId.set(messageId, {
                        ...binding,
                        messageStartCommitSha: captured.commitSha,
                        receipts: appendReceipts(binding.receipts, captured.receipts),
                    });
                }
                return { binding, messageStart, captured,
                    sessionIsNew: params.sessionIsNew === true && params.session.sessionId === initialSessionId };
            });
            // Only immutable capture guards native writes. Initial evidence retention
            // joins the existing lifecycle tail, so Home I/O cannot delay input collection.
            checkpointPreparation = capture.then(async (result) => {
                if (!result) return;
                try {
                    await runWithScmCommandRunner(params.scmCommandRunner, () => retainRepositoryCheckpointInitialEvidence({
                        cwd: result.binding.repoRoot ?? params.runtimeDirectory, scopeId: result.binding.scopeId,
                        checkpointRef: result.messageStart, captured: result.captured, sessionIsNew: result.sessionIsNew,
                        evidenceRoot: result.binding.context?.checkpointGitPaths?.checkpointEvidence,
                        readEarliestPromptLocalId: () => params.session.fetchEarliestCommittedUserMessageLocalId(),
                    }));
                } catch (error) {
                    logger.debug('Repository initial checkpoint retention unavailable (non-fatal)', error);
                }
            }).catch(() => undefined);
            return capture.then(() => undefined);
        },
        onTurnStarted({ messageId, turnId, sequence }) {
            const activeBinding = bindingsByMessageId.get(messageId);
            if (activeBinding) bindingsByMessageId.set(messageId, { ...activeBinding, turnId });
            const started = checkpointPreparation.then(async () => {
                const binding = bindingsByMessageId.get(messageId);
                if (!binding) return;
                const refs = buildRepositoryCheckpointRefs({
                    scopeId: binding.scopeId,
                    messageId,
                    turnId,
                });
                const nextBinding: ActiveCheckpointBinding = { ...binding, refs, turnId, startSequence: sequence };
                bindingsByMessageId.set(messageId, nextBinding);
                if (binding.unavailableReason || !binding.context) return;
                if (!refs.messageStart || !refs.turnStart) {
                    bindingsByMessageId.set(messageId, {
                        ...nextBinding,
                        unavailableReason: 'missing_source',
                        unavailableError: 'Checkpoint alias source ref is unavailable.',
                    });
                    return;
                }
                try {
                    const aliased = await gitCheckpointAdapter.alias({ context: binding.context, sourceRef: refs.messageStart, targetRef: refs.turnStart,
                        ...(binding.messageStartCommitSha ? { sourceCommitSha: binding.messageStartCommitSha } : {}) });
                    const current = bindingsByMessageId.get(messageId);
                    if (!current) return;
                    bindingsByMessageId.set(messageId, { ...current,
                        receipts: appendReceipts(current.receipts, aliased.receipts),
                        ...(!aliased.success ? { unavailableReason: aliased.reason, unavailableError: aliased.error } : {}),
                    });
                    if (!aliased.success) logger.debug('Repository turn-start checkpoint alias unavailable (non-fatal)', aliased);
                } catch (error) {
                    const current = bindingsByMessageId.get(messageId);
                    if (current) bindingsByMessageId.set(messageId, { ...current, unavailableReason: 'command_failed',
                        unavailableError: 'Repository turn-start checkpoint alias failed.' });
                    logger.debug('Repository turn-start checkpoint alias failed (non-fatal)', error);
                }
            });
            checkpointPreparation = started.catch(() => undefined);
            return started;
        },
        async onTurnFinal({ messageId, turnId, status, sequence }) {
            const pending = bindingsByMessageId.get(messageId);
            if (!pending || (pending.turnId === turnId && pending.publication?.hasToolActivity === false)) return;
            await checkpointPreparation;
            const activeBinding = bindingsByMessageId.get(messageId);
            bindingsByMessageId.delete(messageId);
            if (!activeBinding) return;
            const reflogEnd = activeBinding.publication?.hasToolActivity === true
                ? await (activeBinding.headReflogEnd ?? observeHeadReflogEnd(activeBinding)) : undefined;
            const turnCommitSha = reflogEnd
                ? await runWithScmCommandRunner(params.scmCommandRunner, () => readGitTurnCommit(reflogEnd)) : undefined;
            const binding: ActiveCheckpointBinding = { ...activeBinding, finalSequence: sequence, turnCommitSha };
            let capturedAttributionScope: RepositoryCheckpointAttributionScope | null = null;
            /**
             * Close the capture interval exactly once, at the boundary where no further checkpoint
             * content can be captured: a peer that begins during the final capture still affects the
             * captured bytes, while a peer that begins during the asynchronous diff/publication does
             * not. The snapshot is a local value, so later idempotent cleanup cannot erase it. When the
             * capture and diff run as one operation elsewhere, `capturedAtMs` marks that boundary.
             */
            const snapshotAttributionScope = (activeBinding: ActiveCheckpointBinding, capturedAtMs?: number): RepositoryCheckpointAttributionScope => {
                if (capturedAttributionScope === null) {
                    capturedAttributionScope = resolveAttributionScope(activeBinding, capturedAtMs);
                    endAttributionInterval(activeBinding);
                }
                return capturedAttributionScope;
            };
            const refs = buildRepositoryCheckpointRefs({
                scopeId: binding.scopeId,
                messageId,
                turnId,
            });
            const baseRef = binding.refs.turnStart ?? binding.refs.messageStart;
            const baseRefSource: RepositoryCheckpointDiffBaseRefSource = binding.unavailableReason
                ? 'unavailable'
                : binding.refs.turnStart
                    ? 'turn_start'
                    : binding.refs.messageStart
                        ? 'message_start'
                        : 'unavailable';
            try {
                if (binding.unavailableReason || !binding.context) {
                    await emitProjectedDiff({
                        binding,
                        turnId,
                        status,
                        checkpointDiff: buildUnavailableDiffResult({
                            reason: binding.unavailableReason ?? 'not_repo',
                            error: binding.unavailableError ?? 'Repository checkpoint evidence is unavailable.',
                            baseRefSource,
                            attributionScope: snapshotAttributionScope(binding),
                            receipts: binding.receipts,
                        }),
                        startRef: baseRef?.ref,
                        finalRef: refs.turnFinal?.ref,
                    });
                    return;
                }
                if (!refs.turnFinal) return;
                // One phase: the final capture and, with a base, its diff (known commits, no ref re-reads).
                const phase = await runCheckpointPhase(binding.context, { checkpointRef: refs.turnFinal,
                    ...(baseRef && baseRefSource !== 'unavailable' ? { diff: { baseRef, baseRefSource,
                        ...(binding.messageStartCommitSha ? { baseCommitSha: binding.messageStartCommitSha } : {}) } } : {}) },
                    () => snapshotAttributionScope(binding));
                const finalized = phase.captured;
                const attributionScope = snapshotAttributionScope(binding, phase.capturedAtMs);
                const receiptsAfterFinal = appendReceipts(binding.receipts, finalized.receipts);
                if (!finalized.success) {
                    await emitProjectedDiff({
                        binding,
                        turnId,
                        status,
                        checkpointDiff: buildUnavailableDiffResult({
                            reason: finalized.reason,
                            error: finalized.error,
                            baseRefSource,
                            attributionScope,
                            receipts: receiptsAfterFinal,
                        }),
                        startRef: baseRef?.ref,
                        finalRef: refs.turnFinal.ref,
                    });
                    logger.debug('Repository turn-final checkpoint unavailable (non-fatal)', finalized);
                    return;
                }
                if (!baseRef || baseRefSource === 'unavailable') {
                    await emitProjectedDiff({
                        binding,
                        turnId,
                        status,
                        checkpointDiff: buildUnavailableDiffResult({
                            reason: 'missing_base',
                            error: 'Checkpoint diff base ref is unavailable.',
                            baseRefSource: 'unavailable',
                            attributionScope,
                            receipts: receiptsAfterFinal,
                        }),
                        finalRef: refs.turnFinal.ref,
                    });
                    return;
                }
                const diff = phase.diff;
                if (!diff) throw new Error('Repository checkpoint phase returned no diff');
                const checkpointDiff: RepositoryCheckpointDiffResult = diff.success
                    ? {
                        ...diff,
                        attributionScope,
                        receipts: appendReceipts(receiptsAfterFinal, diff.receipts),
                    }
                    : {
                        ...diff,
                        attributionScope,
                        receipts: appendReceipts(receiptsAfterFinal, diff.receipts),
                    };
                if (!diff.success) {
                    logger.debug('Repository checkpoint diff unavailable (non-fatal)', diff);
                }
                await emitProjectedDiff({
                    binding,
                    turnId,
                    status,
                    checkpointDiff,
                    startRef: baseRef.ref,
                    finalRef: refs.turnFinal.ref,
                });
            } catch (error) {
                if (error instanceof RuntimeTranscriptRequiredAdmissionError) throw error;
                logger.debug('Repository final checkpoint projection failed (non-fatal)', error);
                await emitProjectedDiff({ binding, turnId, status, startRef: baseRef?.ref, finalRef: refs.turnFinal?.ref,
                    checkpointDiff: buildUnavailableDiffResult({ reason: 'capture_failed',
                        error: 'Repository final checkpoint projection failed.', baseRefSource,
                        attributionScope: snapshotAttributionScope(binding), receipts: binding.receipts }) });
            } finally {
                endAttributionInterval(binding);
                prepareContext();
            }
        },
        async onTurnAbortedBeforeStart({ messageId }) {
            await checkpointPreparation;
            const binding = bindingsByMessageId.get(messageId);
            bindingsByMessageId.delete(messageId);
            if (binding) endAttributionInterval(binding);
            prepareContext();
        },
        async onSessionEnd() {
            sessionEnded = true;
            const pendingDiscovery = preparedContext;
            preparedContext = null;
            try {
                await checkpointPreparation;
            } finally {
                await pendingDiscovery?.catch(() => undefined);
            }
            for (const binding of bindingsByMessageId.values()) {
                endAttributionInterval(binding);
            }
            bindingsByMessageId.clear();
        },
    };
    return lifecycle;
}
