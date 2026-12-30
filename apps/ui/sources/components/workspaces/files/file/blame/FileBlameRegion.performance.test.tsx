import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ScmBlameFileResponse } from '@happier-dev/protocol/scm';

import { act, pressTestInstance, renderScreen } from '@/dev/testkit';
import type { CodeLine } from '@/components/ui/code/model/codeLineTypes';
import { storage } from '@/sync/domains/state/storage';
import type { Session } from '@/sync/domains/state/storageTypes';
import { useFileBlameRegion, type FileBlameRegion, type FileBlameRegionInput } from './FileBlameRegion';

const { blameMock } = vi.hoisted(() => ({ blameMock: vi.fn() }));
vi.mock('@/sync/ops/machineScmBlame', () => ({ machineScmBlameFile: blameMock }));

const SERVER_ID = 'srv_l6_perf';
const SESSION_ID = 'sess_l6_perf';

const committed: ScmBlameFileResponse = {
    success: true,
    commits: [
        {
            sha: 'a'.repeat(40),
            shortSha: 'aaaaaaa',
            authorName: 'Ada Lovelace',
            authoredAtMs: Date.now() - 2 * 86_400_000,
            summary: 'Commit A',
        },
        {
            sha: 'b'.repeat(40),
            shortSha: 'bbbbbbb',
            authorName: 'Grace Hopper',
            authoredAtMs: Date.now() - 86_400_000,
            summary: 'Commit B',
        },
    ],
    ranges: [
        { startLine: 1, lineCount: 2, commitIndex: 0 },
        { startLine: 3, lineCount: 2, commitIndex: 1 },
    ],
};

function makeSession(turnCount: number, name: string): Session {
    return {
        id: SESSION_ID,
        serverId: SERVER_ID,
        seq: turnCount,
        createdAt: 1_000,
        updatedAt: 1_000 + turnCount * 100,
        active: true,
        activeAt: 1_000 + turnCount * 100,
        metadata: {
            path: '/repo',
            host: 'devbox',
            name,
            flavor: 'codex',
        },
        metadataVersion: turnCount,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        sessionTurns: {
            v: 1,
            turns: Array.from({ length: turnCount }, (_, idx) => ({
                turnId: `turn-${idx + 1}`,
                status: 'completed',
            })),
        },
    } as unknown as Session;
}

const makeLine = (newLine: number): CodeLine => ({
    id: `l${newLine}`,
    kind: 'file',
    oldLine: null,
    newLine,
    renderCodeText: `line ${newLine}`,
    renderPrefixText: '',
    renderIsHeaderLine: false,
}) as unknown as CodeLine;

const baseInput: FileBlameRegionInput = {
    scope: {
        machineId: 'machine-1',
        rootPath: '/repo',
        serverId: SERVER_ID,
        accountId: 'acct-1',
    },
    path: 'src/a.ts',
    content: { text: 'one\ntwo\nthree\nfour\n', hash: 'h'.repeat(64) },
    enabled: false,
    active: true,
    readBlame: true,
    sessionAddress: { serverId: SERVER_ID, sessionId: SESSION_ID },
    compact: false,
    revision: null,
};

describe('useFileBlameRegion performance & hook safety (L6)', () => {
    beforeEach(() => {
        blameMock.mockReset();
        blameMock.mockResolvedValue(committed);
        storage.setState((state) => ({
            ...state,
            sessions: {
                ...state.sessions,
                [SESSION_ID]: makeSession(1, 'Initial session'),
            },
        }));
    });

    afterEach(() => {
        storage.setState((state) => {
            const next = { ...state.sessions };
            delete next[SESSION_ID];
            return { ...state, sessions: next };
        });
    });

    it('causes 0 host re-renders on session turn updates while Blame is OFF and transitions OFF -> ON -> OFF cleanly', async () => {
        let hostRenders = 0;
        const latestRegion: { current: FileBlameRegion | null } = { current: null };

        function Host(props: Readonly<{ enabled: boolean }>) {
            hostRenders += 1;
            latestRegion.current = useFileBlameRegion({ ...baseInput, enabled: props.enabled });
            return null;
        }

        const screen = await renderScreen(<Host enabled={false} />);
        const rendersAfterMount = hostRenders;
        expect(blameMock).not.toHaveBeenCalled();

        // Mutate sessionTurns & title while Blame is OFF -> must trigger 0 host re-renders!
        await act(async () => {
            storage.setState((state) => ({
                ...state,
                sessions: {
                    ...state.sessions,
                    [SESSION_ID]: makeSession(2, 'Updated session 2'),
                },
            }));
        });
        await act(async () => {
            storage.setState((state) => ({
                ...state,
                sessions: {
                    ...state.sessions,
                    [SESSION_ID]: makeSession(3, 'Updated session 3'),
                },
            }));
        });
        expect(hostRenders - rendersAfterMount).toBe(0);

        // Transition OFF -> ON -> OFF (verifies Rules-of-Hooks safety and active behavior).
        await act(async () => {
            screen.update(<Host enabled={true} />);
        });
        expect(blameMock).toHaveBeenCalledTimes(1);
        expect(latestRegion.current?.runs.length).toBe(2);

        await act(async () => {
            screen.update(<Host enabled={false} />);
        });
        const rendersAfterDisable = hostRenders;
        await act(async () => {
            storage.setState((state) => ({
                ...state,
                sessions: {
                    ...state.sessions,
                    [SESSION_ID]: makeSession(4, 'Updated session 4'),
                },
            }));
        });
        expect(hostRenders - rendersAfterDisable).toBe(0);
    });

    it('keeps renderLeadingLane referentially stable when clicking a blame run so unaffected lines do not re-render', async () => {
        const lines = [makeLine(1), makeLine(2), makeLine(3), makeLine(4)];
        const laneRefHistory: Array<FileBlameRegion['renderLeadingLane']> = [];

        const CodeLineRow = React.memo(function CodeLineRow(props: Readonly<{
            line: CodeLine;
            renderLeadingLane: FileBlameRegion['renderLeadingLane'];
            onRender: (lineNumber: number) => void;
        }>) {
            props.onRender(props.line.newLine!);
            return <>{props.renderLeadingLane?.(props.line)}</>;
        });

        const renderedLines: number[] = [];
        const onLineRender = (n: number) => { renderedLines.push(n); };

        function Host() {
            const region = useFileBlameRegion({ ...baseInput, enabled: true });
            laneRefHistory.push(region.renderLeadingLane);
            return (
                <>
                    {lines.map((line) => (
                        <CodeLineRow
                            key={line.id}
                            line={line}
                            renderLeadingLane={region.renderLeadingLane}
                            onRender={onLineRender}
                        />
                    ))}
                </>
            );
        }

        const screen = await renderScreen(<Host />);
        const laneBeforeClick = laneRefHistory.at(-1);
        expect(laneBeforeClick).toBeDefined();
        renderedLines.length = 0;

        // Click run starting at line 1.
        const runButton = screen.findByTestId('blame-run:1');
        expect(runButton).toBeTruthy();
        await act(async () => {
            pressTestInstance(runButton!);
        });

        expect(laneRefHistory.at(-1)).toBe(laneBeforeClick);
        expect(renderedLines).toEqual([]);
    });
});
