import { BUNDLED_AGENT_CONTRIBUTION_IDENTITIES } from '@happier-dev/agents/agent-ids';
import { describe, expect, it, vi } from 'vitest';

import type { Message } from "@happier-dev/session-core/messages";
import { mergeTurnChangeSets } from '@happier-dev/protocol/sessions/changes/mergeTurnChangeSets';
import { listUnreviewedSessionChangedFilesV1 } from '@happier-dev/protocol/reviews/reviewSessionCoverageV1';
import type { SessionTurnV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnV1';
import { resolveCheckpointRollbackEvidence } from '@/sync/domains/sessionRollback/rollbackUiSupport';

import { buildTurnChangeSetDiffInput } from '../../../../../../../cli/src/agent/tools/diff/buildTurnChangeSetDiffInput';
import { projectRepositoryCheckpointTurnChangeSet } from '../../../../../../../cli/src/scm/checkpoints/projection';

import { NormalizedToolTurnChangeTracker } from '../../../../../../../cli/src/agent/tools/diff/normalizedToolTurnChangeTracker';
import { deriveSessionChangeSet } from '../derivation/deriveSessionChangeSet';
import { deriveTurnChangeSetsFromMessages } from '../derivation/deriveTurnChangeSetsFromMessages';

function makeDiffMessage(): Message {
    return {
        kind: 'tool-call',
        id: 'tool_1',
        localId: null,
        createdAt: 10,
        tool: {
            name: 'Diff',
            state: 'completed',
            input: {
                files: [
                    {
                        file_path: 'src/app.ts',
                        oldText: 'a\n',
                        newText: 'b\n',
                    },
                ],
                _happier: {
                    v: 2,
                    protocol: 'codex',
                    provider: 'codex',
                    rawToolName: 'CodexDiff',
                    canonicalToolName: 'Diff',
                    sessionChangeScope: 'turn',
                    turnId: 'turn_1',
                    sessionId: 'session_1',
                    source: 'provider_native',
                    confidence: 'exact',
                    turnStatus: 'completed',
                    seqRange: {
                        startSeqInclusive: 1,
                        endSeqInclusive: 4,
                    },
                },
            },
            createdAt: 10,
            startedAt: 10,
            completedAt: 11,
            description: null,
            result: { status: 'completed' },
        },
        children: [],
    };
}

function makePatchMessage(): Message {
    return {
        kind: 'tool-call',
        id: 'tool_patch_1',
        localId: null,
        createdAt: 9,
        tool: {
            name: 'Patch',
            state: 'completed',
            input: {
                changes: [
                    {
                        path: 'src/app.ts',
                        kind: { type: 'update', move_path: null },
                        diff: '--- a/src/app.ts\n+++ b/src/app.ts\n@@ -1 +1 @@\n-a\n+b\n',
                    },
                ],
                _happier: {
                    v: 2,
                    protocol: 'codex',
                    provider: 'codex',
                    rawToolName: 'CodexPatch',
                    canonicalToolName: 'Patch',
                    sessionChangeScope: 'turn',
                    turnId: 'turn_1',
                    sessionId: 'session_1',
                    source: 'provider_tool',
                    confidence: 'strong',
                    turnStatus: 'completed',
                    seqRange: {
                        startSeqInclusive: 1,
                        endSeqInclusive: 3,
                    },
                },
            },
            createdAt: 9,
            startedAt: 9,
            completedAt: 10,
            description: null,
            result: { status: 'completed' },
        },
        children: [],
    };
}

function makeResumedChangeScenario() {
    const sessionId = 'session-resumed';
    const change = (turnId: string, start: number, end: number, before: string, after: string,
        provider: 'codex' | 'claude' | 'opencode' = 'codex') => {
        // Each resumed runtime starts a fresh event sequence. The host tracker records those
        // event positions in the Diff recap, independently of the committed transcript rows.
        const tracker = new NormalizedToolTurnChangeTracker({ provider });
        tracker.beginTurn({ turnId, sequence: start });
        tracker.observeFileEdit({ editId: turnId, filePath: 'file.txt', oldContent: before, newContent: after });
        const changeSet = tracker.completeTurn({ sessionId, turnId, sequence: end, status: 'completed' });
        if (!changeSet) throw new Error('Expected a change set');
        const scopeId = sessionId + ':/repo';
        const startRef = 'refs/happier/start/' + turnId;
        const finalRef = 'refs/happier/final/' + turnId;
        const projected = projectRepositoryCheckpointTurnChangeSet({
            providerTurnChangeSet: changeSet,
            checkpointDiff: {
                success: true,
                baseRef: { scopeId, encodedScope: sessionId, phase: 'turn-start', checkpointId: turnId, ref: startRef },
                finalRef: { scopeId, encodedScope: sessionId, phase: 'turn-final', checkpointId: turnId, ref: finalRef },
                baseRefSource: 'turn_start',
                contentConfidence: 'exact',
                attributionScope: 'shared_worktree',
                receipts: [{ id: 'checkpoint.diff_computed' }],
                files: [],
            },
            repoRootPath: '/repo',
            scopeId,
            startRef,
            finalRef,
        });
        const message = makeDiffMessage();
        if (message.kind !== 'tool-call') throw new Error('Expected a tool call');
        message.id = turnId;
        message.tool.input = buildTurnChangeSetDiffInput({
            turnChangeSet: projected,
            source: { protocol: 'native', agent: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES[provider] },
            rawToolName: 'RepositoryCheckpointDiff',
        });
        return message;
    };
    const beforeResume = change('original', 21, 28, 'a\n', 'b\n');
    const afterResume = change('resumed', 2, 5, 'b\n', 'c\n');
    const afterSecondResume = change('resumed-again', 2, 5, 'c\n', 'd\n');
    const messages = [beforeResume, afterResume, afterSecondResume];

    // Home stores the acknowledged user-to-terminal row range with each Session turn.
    const turn = (turnId: string, start: number, end: number): SessionTurnV1 => ({
        turnId, status: 'completed', startedAt: start, updatedAt: end,
        transcriptAnchors: { startUserMessageSeq: start, startSeqInclusive: start, endSeqInclusive: end },
    });
    const turnRows = [turn('original', 31, 39), turn('resumed', 46, 52), turn('resumed-again', 60, 67)];
    // Review records Home's current Session sequence at the start of the round.
    const reviews = [{ state: 'completed' as const, sourceSessionId: sessionId, sourceSessionSeq: 43 }];
    const derive = (rows: readonly SessionTurnV1[]) => deriveTurnChangeSetsFromMessages(messages, null, { sessionId, turns: rows });
    return { sessionId, change, messages, turn, turnRows, reviews, derive };
}

describe('deriveTurnChangeSetsFromMessages', () => {
    it('keeps the original range for older rows without complete committed anchors', () => {
        const { sessionId, messages, turnRows, derive } = makeResumedChangeScenario();
        const fallback = deriveTurnChangeSetsFromMessages(messages);
        expect(fallback.map(({ seqRange }) => [seqRange.startSeqInclusive, seqRange.endSeqInclusive]))
            .toEqual([[21, 28], [2, 5], [2, 5]]);
        expect(derive([{ ...turnRows[1], transcriptAnchors: { startSeqInclusive: 46, endSeqInclusive: null } }]))
            .toEqual(fallback);
        expect(deriveTurnChangeSetsFromMessages(messages, null, { sessionId: 'other-session', turns: turnRows }))
            .toEqual(fallback);
    });

    it('preserves already committed positions for Claude and OpenCode', () => {
        const { sessionId, change, turn } = makeResumedChangeScenario();
        for (const provider of ['claude', 'opencode'] as const) {
            const alreadyCommitted = [change(provider, 31, 39, 'a\n', 'b\n', provider)];
            const projection = { sessionId, turns: [turn(provider, 31, 39)] };
            expect(deriveTurnChangeSetsFromMessages(alreadyCommitted, null, projection))
                .toEqual(deriveTurnChangeSetsFromMessages(alreadyCommitted));
        }
    });

    it('visits each transcript row and each committed Turn anchor once as input doubles', () => {
        const { sessionId, messages, turnRows } = makeResumedChangeScenario();
        function countReads<T>(rows: readonly T[], onRow: () => void): readonly T[] {
            return new Proxy(rows, {
                get(target, property, receiver) {
                    if (typeof property === 'string' && /^\d+$/.test(property)) onRow();
                    return Reflect.get(target, property, receiver);
                },
            });
        }
        for (const copies of [1, 2]) {
            const toolRows = Array.from({ length: copies }, () => messages).flat();
            const anchorRows = Array.from({ length: copies }, (_, index) => turnRows.map((row) =>
                index === 0 ? row : { ...row, turnId: 'more-' + row.turnId },
            )).flat();
            let messageReads = 0;
            let anchorReads = 0;
            const countedMessages = countReads(toolRows, () => messageReads++);
            deriveTurnChangeSetsFromMessages(countedMessages);
            expect(messageReads).toBe(toolRows.length);
            messageReads = 0;
            deriveTurnChangeSetsFromMessages(countedMessages, null, {
                sessionId, turns: countReads(anchorRows, () => anchorReads++),
            });
            expect(messageReads).toBe(toolRows.length);
            expect(anchorReads).toBe(anchorRows.length);
        }
    });

    it('orders Changes by committed positions across two Codex resumes', () => {
        const { sessionId, turnRows, derive } = makeResumedChangeScenario();
        const changeSet = mergeTurnChangeSets({ sessionId, turns: derive(turnRows) });
        expect(changeSet.turns.map(({ turnId }) => turnId)).toEqual(['original', 'resumed', 'resumed-again']);
    });

    it('shows the same-file edits after both Codex resumes as uncovered by Review', () => {
        const { sessionId, turnRows, reviews, derive } = makeResumedChangeScenario();
        const changeSet = mergeTurnChangeSets({ sessionId, turns: derive(turnRows) });
        expect(listUnreviewedSessionChangedFilesV1({ sessionId, changeSet, reviews }).map(({ filePath }) => filePath))
            .toEqual(['file.txt']);
    });

    it('resolves and excludes the resumed Codex turns when rewinding', () => {
        const { sessionId, turnRows, reviews, derive } = makeResumedChangeScenario();
        const turns = derive(turnRows);
        const evidence = resolveCheckpointRollbackEvidence({
            sessionId, turnChangeSets: turns, conversationRollbackSupported: true, messageSeq: 46,
        });
        const afterRewind = deriveSessionChangeSet({
            sessionId,
            turnChangeSets: turns,
            metadata: { sessionRollbackRangesV1: { v: 1, updatedAt: 1, ranges: [{
                target: { type: 'before_user_message', userMessageSeq: 46 },
                startSeqInclusive: 46, endSeqInclusive: 67, rolledBackAt: 1,
            }] } },
        });
        if (!afterRewind) throw new Error('Expected the original change to remain after rewind');
        expect({
            target: evidence?.turnId,
            visible: afterRewind.turns.map(({ turnId }) => turnId),
            removed: afterRewind.rolledBackTurnIds,
            unreviewed: listUnreviewedSessionChangedFilesV1({ sessionId, changeSet: afterRewind, reviews }),
        }).toEqual({ target: 'resumed', visible: ['original'], removed: ['resumed', 'resumed-again'], unreviewed: [] });
    });

    it('composes the CLI provider/checkpoint projection through transcript parsing and the Protocol Session combiner', () => {
        const projected = projectRepositoryCheckpointTurnChangeSet({
            providerTurnChangeSet: {
                sessionId: 'session-composed',
                turnId: 'turn-composed',
                seqRange: { startSeqInclusive: 8, endSeqInclusive: 12 },
                status: 'completed',
                provider: 'codex',
                derivedAt: 20,
                files: [{
                    filePath: 'src/app.ts',
                    changeKind: 'modified',
                    oldText: 'before\n',
                    newText: 'after\n',
                    source: 'provider_tool',
                    confidence: 'exact',
                    provider: 'codex',
                    agentTurnId: 'provider-turn-composed',
                    providerMessageId: 'apply-patch-composed',
                }],
            },
            checkpointDiff: {
                success: true,
                baseRef: {
                    scopeId: 'session-composed:/repo',
                    encodedScope: 'session-composed-repo',
                    phase: 'turn-start',
                    checkpointId: 'turn-composed',
                    ref: 'refs/happier/checkpoints/start',
                },
                finalRef: {
                    scopeId: 'session-composed:/repo',
                    encodedScope: 'session-composed-repo',
                    phase: 'turn-final',
                    checkpointId: 'turn-composed',
                    ref: 'refs/happier/checkpoints/final',
                },
                baseRefSource: 'turn_start',
                contentConfidence: 'exact',
                attributionScope: 'shared_worktree',
                receipts: [{ id: 'checkpoint.diff_computed' }],
                files: [{
                    filePath: 'src/app.ts',
                    changeKind: 'modified',
                    unifiedDiff: '@@ -1 +1 @@\n-before\n+after',
                    binary: false,
                    source: 'scm_checkpoint',
                    confidence: 'exact',
                    provider: 'scm:git',
                }],
            },
            repoRootPath: '/repo',
            scopeId: 'session-composed:/repo',
            startRef: 'refs/happier/checkpoints/start',
            finalRef: 'refs/happier/checkpoints/final',
        });
        const input = buildTurnChangeSetDiffInput({
            turnChangeSet: projected,
            source: { protocol: 'native', agent: BUNDLED_AGENT_CONTRIBUTION_IDENTITIES.codex },
            rawToolName: 'RepositoryCheckpointDiff',
        });
        const message: Message = {
            kind: 'tool-call',
            id: 'turn-diff-composed',
            localId: null,
            createdAt: 20,
            tool: {
                name: 'Diff',
                state: 'completed',
                input,
                createdAt: 20,
                startedAt: 20,
                completedAt: 21,
                description: null,
                result: { status: 'completed' },
            },
            children: [],
        };

        const turns = deriveTurnChangeSetsFromMessages([message]);
        const session = mergeTurnChangeSets({ sessionId: 'session-composed', turns });

        expect(turns).toHaveLength(1);
        expect(session.files).toEqual([
            expect.objectContaining({
                filePath: 'src/app.ts',
                source: 'scm_checkpoint',
                confidence: 'exact',
                attribution: { confidence: 'session_exact', reason: 'provider_correlated' },
                checkpointOverlap: 'observed',
                provider: 'codex',
                agentTurnId: 'provider-turn-composed',
                providerMessageId: 'apply-patch-composed',
            }),
        ]);
        expect(turns[0]?.files).toEqual(expect.arrayContaining([
            expect.objectContaining({ source: 'provider_tool', agentTurnId: 'provider-turn-composed' }),
            expect.objectContaining({ source: 'scm_checkpoint' }),
        ]));
    });

    it('reads canonical turn-scoped Diff tool messages into turn change sets', async () => {
        vi.resetModules();
        const { deriveTurnChangeSetsFromMessages } = await import('../derivation/deriveTurnChangeSetsFromMessages');
        const result = deriveTurnChangeSetsFromMessages([makeDiffMessage()]);

        expect(result).toEqual([
            expect.objectContaining({
                turnId: 'turn_1',
                sessionId: 'session_1',
                files: [
                    expect.objectContaining({
                        filePath: 'src/app.ts',
                        oldText: 'a\n',
                        newText: 'b\n',
                    }),
                ],
            }),
        ]);
    });

    it('reads turn-scoped Patch tool messages into turn change sets', async () => {
        vi.resetModules();
        const { deriveTurnChangeSetsFromMessages } = await import('../derivation/deriveTurnChangeSetsFromMessages');
        const result = deriveTurnChangeSetsFromMessages([makePatchMessage()]);

        expect(result).toEqual([
            expect.objectContaining({
                turnId: 'turn_1',
                sessionId: 'session_1',
                files: [
                    expect.objectContaining({
                        filePath: 'src/app.ts',
                        unifiedDiff: expect.stringContaining('+++ b/src/app.ts'),
                        source: 'provider_tool',
                        confidence: 'strong',
                    }),
                ],
            }),
        ]);
        expect(result[0]?.files[0]).not.toHaveProperty('agentTurnId');
    });

    it('preserves canonical raw apply_patch operations and rename lineage', () => {
        const message = makePatchMessage();
        if (message.kind !== 'tool-call') throw new Error('expected tool-call fixture');
        message.tool.input = {
            patch: [
                '*** Begin Patch',
                '*** Add File: src/added.ts',
                '+added content',
                '*** Delete File: src/deleted.ts',
                '-deleted content',
                '*** Update File: src/old-name.ts',
                '*** Move to: src/new-name.ts',
                '@@',
                '-before rename',
                '+after rename',
                '*** End Patch',
            ].join('\n'),
            _happier: {
                v: 2,
                protocol: 'codex',
                provider: 'codex',
                rawToolName: 'apply_patch',
                canonicalToolName: 'Patch',
                sessionChangeScope: 'turn',
                turnId: 'turn_patch_raw',
                sessionId: 'session_1',
                source: 'provider_tool',
                confidence: 'exact',
                turnStatus: 'completed',
                seqRange: {
                    startSeqInclusive: 5,
                    endSeqInclusive: 5,
                },
            },
        };

        expect(deriveTurnChangeSetsFromMessages([message])[0]?.files).toEqual([
            expect.objectContaining({
                filePath: 'src/added.ts',
                previousFilePath: null,
                changeKind: 'added',
                oldText: '',
                newText: 'added content',
            }),
            expect.objectContaining({
                filePath: 'src/deleted.ts',
                previousFilePath: null,
                changeKind: 'deleted',
                oldText: 'deleted content',
                newText: '',
            }),
            expect.objectContaining({
                filePath: 'src/new-name.ts',
                previousFilePath: 'src/old-name.ts',
                changeKind: 'renamed',
                oldText: 'before rename',
                newText: 'after rename',
            }),
        ]);
    });

    it('prefers canonical Diff evidence over Patch evidence for the same turn', async () => {
        vi.resetModules();
        const { deriveTurnChangeSetsFromMessages } = await import('../derivation/deriveTurnChangeSetsFromMessages');
        const result = deriveTurnChangeSetsFromMessages([makePatchMessage(), makeDiffMessage()]);

        expect(result).toHaveLength(1);
        expect(result[0]?.files).toEqual([
            expect.objectContaining({
                filePath: 'src/app.ts',
                oldText: 'a\n',
                newText: 'b\n',
                source: 'provider_native',
            }),
        ]);
    });

    it('preserves checkpoint metadata and exact file semantics from canonical Diff messages', () => {
        const message = makeDiffMessage();
        if (message.kind !== 'tool-call') throw new Error('expected tool-call fixture');
        message.tool.input = {
            files: [
                {
                    file_path: 'src/new-name.ts',
                    previous_file_path: 'src/old-name.ts',
                    change_kind: 'renamed',
                    unified_diff: 'diff --git a/src/old-name.ts b/src/new-name.ts',
                    binary: true,
                    source: 'scm_checkpoint',
                    confidence: 'exact',
                    provider: 'scm:git',
                },
            ],
            _happier: {
                v: 2,
                protocol: 'codex',
                provider: 'scm:git',
                rawToolName: 'RepositoryCheckpointDiff',
                canonicalToolName: 'Diff',
                sessionChangeScope: 'turn',
                turnId: 'turn_checkpoint_1',
                sessionId: 'session_1',
                source: 'scm_checkpoint',
                confidence: 'exact',
                turnStatus: 'completed',
                seqRange: {
                    startSeqInclusive: 7,
                    endSeqInclusive: 7,
                },
                repositoryCheckpoint: {
                    version: 1,
                    scopeId: 'session_1:/repo',
                    startRef: 'refs/happier/checkpoints/scope/turn-start/turn_checkpoint_1',
                    finalRef: 'refs/happier/checkpoints/scope/turn-final/turn_checkpoint_1',
                    baseRefSource: 'turn_start',
                    contentConfidence: 'exact',
                    attributionScope: 'shared_worktree',
                    receipts: [
                        { id: 'checkpoint.captured', phase: 'message-start' },
                        { id: 'checkpoint.aliased', phase: 'turn-start' },
                        { id: 'checkpoint.finalized', phase: 'turn-final' },
                        { id: 'checkpoint.diff_computed', ref: 'refs/happier/checkpoints/scope/turn-final/turn_checkpoint_1' },
                    ],
                },
            },
        };

        const result = deriveTurnChangeSetsFromMessages([message]);

        expect(result).toEqual([
            expect.objectContaining({
                turnId: 'turn_checkpoint_1',
                provider: 'scm:git',
                repositoryCheckpoint: expect.objectContaining({
                    startRef: 'refs/happier/checkpoints/scope/turn-start/turn_checkpoint_1',
                    finalRef: 'refs/happier/checkpoints/scope/turn-final/turn_checkpoint_1',
                    contentConfidence: 'exact',
                    attributionScope: 'shared_worktree',
                    receipts: expect.arrayContaining([
                        expect.objectContaining({ id: 'checkpoint.diff_computed' }),
                    ]),
                }),
                files: [
                    expect.objectContaining({
                        filePath: 'src/new-name.ts',
                        previousFilePath: 'src/old-name.ts',
                        changeKind: 'renamed',
                        binary: true,
                        source: 'scm_checkpoint',
                        confidence: 'exact',
                        provider: 'scm:git',
                    }),
                ],
            }),
        ]);
    });

    it('keeps legacy canonical Diff payload defaults when checkpoint fields are absent', () => {
        const result = deriveTurnChangeSetsFromMessages([makeDiffMessage()]);

        expect(result[0]?.files).toEqual([
            expect.objectContaining({
                filePath: 'src/app.ts',
                changeKind: 'modified',
                source: 'provider_native',
                confidence: 'exact',
                provider: 'codex',
            }),
        ]);
        expect(result[0]?.files[0]).not.toHaveProperty('agentTurnId');
        expect(result[0]?.repositoryCheckpoint).toBeUndefined();
    });

    it('retains an unavailable checkpoint turn without fabricating file content', () => {
        const message = makeDiffMessage();
        if (message.kind !== 'tool-call') throw new Error('expected tool-call fixture');
        message.tool.input = {
            files: [],
            _happier: {
                v: 2,
                protocol: 'codex',
                provider: 'scm:git',
                rawToolName: 'RepositoryCheckpointDiff',
                canonicalToolName: 'Diff',
                sessionChangeScope: 'turn',
                turnId: 'turn_checkpoint_unavailable',
                sessionId: 'session_1',
                source: 'scm_checkpoint',
                confidence: 'best_effort',
                turnStatus: 'completed',
                seqRange: { startSeqInclusive: 0, endSeqInclusive: 0 },
                repositoryCheckpoint: {
                    version: 1,
                    scopeId: 'session_1:/not-a-repo',
                    baseRefSource: 'unavailable',
                    contentConfidence: 'unavailable',
                    attributionScope: 'unknown',
                    receipts: [],
                    unavailableReason: 'not_repo',
                },
            },
        };

        expect(deriveTurnChangeSetsFromMessages([message])).toEqual([
            expect.objectContaining({
                turnId: 'turn_checkpoint_unavailable',
                files: [],
                repositoryCheckpoint: expect.objectContaining({
                    contentConfidence: 'unavailable',
                    unavailableReason: 'not_repo',
                }),
            }),
        ]);
    });

    it('reconciles provider and checkpoint Diff messages for the same turn', () => {
        const providerMessage = makeDiffMessage();
        const checkpointMessage = makeDiffMessage();
        if (checkpointMessage.kind !== 'tool-call') throw new Error('expected tool-call fixture');
        checkpointMessage.id = 'tool_checkpoint_1';
        checkpointMessage.createdAt = 12;
        checkpointMessage.tool.input = {
            files: [
                {
                    file_path: 'src/app.ts',
                    unified_diff: 'checkpoint diff',
                    source: 'scm_checkpoint',
                    confidence: 'exact',
                    provider: 'scm:git',
                },
            ],
            _happier: {
                v: 2,
                protocol: 'codex',
                provider: 'scm:git',
                rawToolName: 'RepositoryCheckpointDiff',
                canonicalToolName: 'Diff',
                sessionChangeScope: 'turn',
                turnId: 'turn_1',
                sessionId: 'session_1',
                source: 'scm_checkpoint',
                confidence: 'exact',
                turnStatus: 'completed',
                seqRange: {
                    startSeqInclusive: 0,
                    endSeqInclusive: 0,
                },
                repositoryCheckpoint: {
                    version: 1,
                    scopeId: 'session_1:/repo',
                    startRef: 'refs/happier/checkpoints/scope/turn-start/turn_1',
                    finalRef: 'refs/happier/checkpoints/scope/turn-final/turn_1',
                    baseRefSource: 'turn_start',
                    contentConfidence: 'exact',
                    attributionScope: 'shared_worktree',
                    receipts: [{ id: 'checkpoint.diff_computed' }],
                },
            },
        };

        const result = deriveTurnChangeSetsFromMessages([providerMessage, checkpointMessage]);

        expect(result).toHaveLength(1);
        expect(result[0]).toEqual(expect.objectContaining({
            turnId: 'turn_1',
            provider: 'codex',
            seqRange: { startSeqInclusive: 1, endSeqInclusive: 4 },
            repositoryCheckpoint: expect.objectContaining({
                contentConfidence: 'exact',
                attributionScope: 'shared_worktree',
            }),
        }));
        expect(result[0]?.files).toEqual([
            expect.objectContaining({
                filePath: 'src/app.ts',
                source: 'provider_native',
                provider: 'codex',
            }),
            expect.objectContaining({
                filePath: 'src/app.ts',
                source: 'scm_checkpoint',
                provider: 'scm:git',
                unifiedDiff: 'checkpoint diff',
            }),
        ]);
    });
});
