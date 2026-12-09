import * as React from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Message, ToolCallMessage } from '@happier-dev/session-core/messages';
import {
    act,
    createSessionFixture,
    createTestSessionTranscriptSource,
    makeToolCall,
    renderHook,
    renderWithSessionTranscriptSource,
    standardCleanup,
} from '@/dev/testkit';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const daemonProjectionEnabledCalls: boolean[] = [];

vi.mock('@/agents/backendCatalog/useDaemonMergedProjectionInputs', () => ({
    useDaemonMergedProjectionInputs: (input: { enabled?: boolean }) => {
        daemonProjectionEnabledCalls.push(Boolean(input.enabled));
        return { phase: 'idle', inputs: null };
    },
}));

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

const { storage } = await import('@/sync/domains/state/storageStore');
const { AppPaneProvider } = await import('@/components/appShell/panes/AppPaneProvider');
const { AskUserQuestionView } = await import('./AskUserQuestionView');
const { useAskUserQuestionHandler } = await import('./useAskUserQuestionHandler');
const { useOpenAttachedSessionTerminal } = await import('@/components/sessions/terminal/openAttachedSessionTerminal');
const { resolvePermissionToolCallLocations } = await import('@/utils/sessions/permissions/resolvePermissionToolCallLocations');

const initialStorageState = storage.getState();

afterEach(() => {
    standardCleanup();
    daemonProjectionEnabledCalls.length = 0;
    storage.setState(initialStorageState, true);
});

describe('AskUserQuestion & pending prompt full-loop cost contracts', () => {
    it('commits 0 extra renders on completed and active AskUserQuestionView across 20 unrelated permission arrivals and disables unused daemon projection', async () => {
        const sharedMetadata = { flavor: 'claude', machineId: 'm-1' } as any;
        const source = createTestSessionTranscriptSource({
            sessionId: 's-q-cost',
            serverId: 'srv-1',
            metadata: sharedMetadata,
            agentState: {
                requests: {
                    'q-active': {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        arguments: {
                            questions: [{ question: 'Pick env?', header: 'Env', options: [{ label: 'Staging' }] }],
                        },
                        createdAt: 100,
                    },
                },
                completedRequests: {
                    'q-done': {
                        tool: 'AskUserQuestion',
                        kind: 'user_action',
                        arguments: {
                            questions: [{ question: 'Done?', header: 'Done', options: [{ label: 'Yes' }] }],
                        },
                        status: 'approved',
                        createdAt: 50,
                        completedAt: 60,
                    },
                },
            },
        });

        const completedTool = makeToolCall({
            id: 'q-done',
            name: 'AskUserQuestion',
            state: 'completed',
            input: {
                questions: [{ question: 'Done?', header: 'Done', options: [{ label: 'Yes' }] }],
            },
            result: { answers: { 'Done?': 'Yes' } },
            permission: { id: 'q-done', status: 'approved' } as any,
        });

        const activeTool = makeToolCall({
            id: 'q-active',
            name: 'AskUserQuestion',
            state: 'running',
            input: {
                questions: [{ question: 'Pick env?', header: 'Env', options: [{ label: 'Staging' }] }],
            },
            permission: { id: 'q-active', status: 'pending' } as any,
        });

        let completedRenders = 0;
        let activeRenders = 0;

        function Probe() {
            return (
                <>
                    <React.Profiler id="q-completed" onRender={() => { completedRenders += 1; }}>
                        <AskUserQuestionView
                            tool={completedTool}
                            metadata={sharedMetadata}
                            messages={[]}
                            sessionId="s-q-cost"
                            serverId="srv-1"
                        />
                    </React.Profiler>
                    <React.Profiler id="q-active" onRender={() => { activeRenders += 1; }}>
                        <AskUserQuestionView
                            tool={activeTool}
                            metadata={sharedMetadata}
                            messages={[]}
                            sessionId="s-q-cost"
                            serverId="srv-1"
                        />
                    </React.Profiler>
                </>
            );
        }

        const screen = await renderWithSessionTranscriptSource(
            <AppPaneProvider><Probe /></AppPaneProvider>,
            source,
        );
        const initialCompleted = completedRenders;
        const initialActive = activeRenders;

        // Neither normal completed nor normal active AskUserQuestion has a happierDialog settingMutation.
        expect(daemonProjectionEnabledCalls.every((enabled) => enabled === false)).toBe(true);

        // Simulate 20 unrelated tool permission arrivals & settlements on the same session.
        for (let i = 0; i < 20; i += 1) {
            await act(async () => {
                source.update({
                    messages: [],
                    reducerState: null,
                    metadata: sharedMetadata,
                    agentState: {
                        requests: {
                            'q-active': {
                                tool: 'AskUserQuestion',
                                kind: 'user_action',
                                arguments: {
                                    questions: [{ question: 'Pick env?', header: 'Env', options: [{ label: 'Staging' }] }],
                                },
                                createdAt: 100,
                            },
                            [`perm-${i}`]: {
                                tool: 'Bash',
                                arguments: { command: `echo ${i}` },
                                createdAt: 1000 + i,
                            },
                        },
                        completedRequests: {
                            'q-done': {
                                tool: 'AskUserQuestion',
                                kind: 'user_action',
                                arguments: {
                                    questions: [{ question: 'Done?', header: 'Done', options: [{ label: 'Yes' }] }],
                                },
                                status: 'approved',
                                createdAt: 50,
                                completedAt: 60,
                            },
                        },
                    },
                });
            });
        }

        expect(completedRenders - initialCompleted).toBe(0);
        expect(activeRenders - initialActive).toBe(0);
        await screen.unmount();
    });

    it('invokes 0 re-renders in useAskUserQuestionHandler and useOpenAttachedSessionTerminal across 20 streaming message updates', async () => {
        const session = createSessionFixture({ id: 's-stream', serverId: 'srv-1', active: true });
        storage.setState({ sessions: { 's-stream': session } });

        const PaneWrapper = ({ children }: { children?: React.ReactNode }) => (
            <AppPaneProvider>{children}</AppPaneProvider>
        );
        let handlerRenders = 0;
        let terminalRenders = 0;
        const scopedHandler = await renderHook(() => {
            handlerRenders += 1;
            return useAskUserQuestionHandler(undefined, 'srv-1', undefined);
        }, { wrapper: PaneWrapper });
        const scopedTerminal = await renderHook(() => {
            terminalRenders += 1;
            return useOpenAttachedSessionTerminal('s-stream', 'srv-1');
        }, { wrapper: PaneWrapper });
        const baseHandler = handlerRenders;
        const baseTerminal = terminalRenders;

        for (let i = 0; i < 20; i += 1) {
            await act(async () => {
                storage.setState((state) => ({
                    sessionMessages: {
                        ...state.sessionMessages,
                        's-stream': {
                            ...(state.sessionMessages['s-stream'] ?? {
                                messagesMap: {},
                                messagesById: {},
                                messageIdsOldestFirst: [],
                                messagesVersion: 0,
                                isLoaded: true,
                                reducerState: null as any,
                            }),
                            messagesVersion: i + 1,
                        } as any,
                    },
                }));
            });
        }
        expect(handlerRenders - baseHandler).toBe(0);
        expect(terminalRenders - baseTerminal).toBe(0);
        await scopedHandler.unmount();
        await scopedTerminal.unmount();
    });

    it('skips O(N) transcript walk in resolvePermissionToolCallLocations when reducer index is complete and a pending request has no transcript tool message', () => {
        const ids: string[] = [];
        const rawById: Record<string, Message> = {};
        for (let i = 0; i < 1000; i += 1) {
            const id = `msg-${i}`;
            ids.push(id);
            rawById[id] = {
                kind: 'tool-call',
                id,
                localId: null,
                createdAt: i,
                seq: i,
                tool: {
                    id: `call:${id}`,
                    name: 'Bash',
                    state: 'completed',
                    input: { command: `cmd-${i}` },
                    createdAt: i,
                    startedAt: i,
                    completedAt: i + 1,
                    description: null,
                    result: {},
                },
                children: [],
            } as unknown as ToolCallMessage;
        }
        let reads = 0;
        const countingById = new Proxy(rawById, {
            get(target, prop, receiver) {
                if (typeof prop === 'string') reads += 1;
                return Reflect.get(target, prop, receiver);
            },
        });

        const out = resolvePermissionToolCallLocations({
            permissionIds: ['needs-you-question-without-tool-row'],
            messageIdsOldestFirst: ids,
            messagesById: countingById,
            toolIdToMessageId: new Map(),
            sidechainToolIdToMessageId: new Map(),
            indexComplete: true,
        });

        expect(out.get('needs-you-question-without-tool-row')).toBeNull();
        expect(reads).toBe(0);
    });
});
