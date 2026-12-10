// @vitest-environment jsdom
import * as React from 'react';
import { Platform } from 'react-native';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import * as storageSubscriptions from '@/sync/domains/state/storageSubscriptions';
import type { Session } from '@/sync/domains/state/storageTypes';
import * as terminalPresentation from './terminal/presentation/useSessionTerminalPresentation';
import { SessionTerminalRailBadge } from './terminal/strip/SessionTerminalRailBadge';
import * as sessionListLookup from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { useSessionConversationAttentionReason } from './collaboration/sessionConversationAttention';
import * as reportSubtree from './work/reportSubtree';
import { useSessionLineage } from './work/sessionLineage';
import { useWorkflowSections } from '@/components/workflows/library/useWorkflowSections';
import { retainCodeLineLanding } from '@/components/ui/code/view/scrollCodeLineIntoView';
import { useChromeSafeAreaInsets } from '@/components/ui/layout/useChromeSafeAreaInsets';
import { attachWebScrollReadingAnchor } from '@/components/ui/scroll/webScrollReadingAnchor';
import * as codeLinesBuilder from '@/components/ui/code/model/buildCodeLinesFromUnifiedDiff';
import { createWalkthroughCaptionFocus, WalkthroughCaptionLane } from './files/walkthrough/WalkthroughCaptions';

const baselineState = storage.getState();

afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
    storage.setState(baselineState, true);
});

function makeSession(id: string, serverId: string, name: string): Session {
    return {
        id,
        seq: 1,
        serverId,
        createdAt: 1_000,
        updatedAt: 1_000,
        active: true,
        activeAt: 1_000,
        metadata: { path: `/repo/${id}`, host: 'box', name },
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
    } as unknown as Session;
}

describe('W70 UI Screens Selectors, Captions & Passive DOM Cost Contracts', () => {
    it('SessionTerminalRailBadge does not wake its selector on unrelated session writes', async () => {
        const s1 = makeSession('sess-target', 'home-a', 'Target');
        const s2 = makeSession('sess-other', 'home-a', 'Other');
        storage.setState({ sessions: { [s1.id]: s1, [s2.id]: s2 } });

        const spy = vi.spyOn(terminalPresentation, 'selectSessionAgentAsksInTerminal');
        const rendered = await renderScreen(
            <SessionTerminalRailBadge sessionId="sess-target" serverId="home-a" />,
        );
        const baselineCalls = spy.mock.calls.length;

        await act(async () => {
            for (let i = 0; i < 15; i += 1) {
                storage.setState((prev) => ({
                    sessions: { ...prev.sessions, 'sess-other': { ...s2, updatedAt: 2_000 + i } },
                }));
            }
        });

        expect(spy.mock.calls.length - baselineCalls).toBe(0);
        await rendered.unmount();
    });

    it('useSessionConversationAttentionReason does not wake on other Homes sessionListRows writes', async () => {
        storage.setState({
            sessionListRowsByServerId: {
                'home-a': {},
                'home-b': {},
            } as unknown as typeof baselineState.sessionListRowsByServerId,
        });

        const spy = vi.spyOn(sessionListLookup, 'readSessionListRowForServerId');
        const { unmount } = await renderHook(() =>
            useSessionConversationAttentionReason({ serverId: 'home-a', sessionId: 'sess-1' }),
        );
        const baselineCalls = spy.mock.calls.length;

        await act(async () => {
            for (let i = 0; i < 12; i += 1) {
                storage.setState((prev) => ({
                    sessionListRowsByServerId: {
                        ...prev.sessionListRowsByServerId,
                        'home-b': { [`other-${i}`]: { id: `other-${i}` } } as never,
                    },
                }));
            }
        });

        expect(spy.mock.calls.length - baselineCalls).toBe(0);
        await unmount();
    });

    it('useSessionLineage does not wake on other Homes sessionRelations or unrelated sessions writes', async () => {
        const lead = makeSession('sess-lead', 'home-a', 'Lead');
        const other = makeSession('sess-unrelated', 'home-a', 'Other');
        storage.setState({
            sessions: { [lead.id]: lead, [other.id]: other },
            sessionRelationsByServerId: {
                'home-a': {
                    managerBySessionId: { 'sess-child': 'sess-lead' },
                    reportsByManagerId: { 'sess-lead': ['sess-child'] },
                },
                'home-b': { managerBySessionId: {}, reportsByManagerId: {} },
            } as unknown as typeof baselineState.sessionRelationsByServerId,
        });

        const homeKeySpy = vi.spyOn(sessionListLookup, 'resolveSessionListHomeKey');
        const relationRecordSpy = vi.spyOn(reportSubtree, 'readSessionRelationRecord');
        const { unmount } = await renderHook(() => useSessionLineage('sess-child', 'home-a'));
        const baselineHomeCalls = homeKeySpy.mock.calls.length;
        const baselineRelCalls = relationRecordSpy.mock.calls.length;

        await act(async () => {
            for (let i = 0; i < 10; i += 1) {
                storage.setState((prev) => ({
                    sessions: { ...prev.sessions, 'sess-unrelated': { ...other, updatedAt: 5_000 + i } },
                    sessionRelationsByServerId: {
                        ...prev.sessionRelationsByServerId,
                        'home-b': { managerBySessionId: { [`s-${i}`]: 'lead' }, reportsByManagerId: {} } as never,
                    },
                }));
            }
        });

        expect(homeKeySpy.mock.calls.length - baselineHomeCalls).toBe(0);
        expect(relationRecordSpy.mock.calls.length - baselineRelCalls).toBe(0);
        await unmount();
    });

    it('useWorkflowSections does not re-render or wake on other Homes workflow folder assignments', async () => {
        storage.setState({
            organizationWorkflowFolderAssignmentsByServerId: {
                'home-a': {},
                'home-b': {},
            } as unknown as typeof baselineState.organizationWorkflowFolderAssignmentsByServerId,
        });

        const lifetime = {
            scope: { serverId: 'home-a', accountId: 'acct-1' },
            isCurrent: () => true,
            onRetire: () => ({ dispose() {} }),
        } as unknown as Parameters<typeof useWorkflowSections>[1];

        let assignmentWakes = 0;
        const origSubscribePaths = storageSubscriptions.subscribeStoragePaths;
        const subscribeSpy = vi.spyOn(storageSubscriptions, 'subscribeStoragePaths').mockImplementation((paths, listener) => {
            const watchesAssignments = paths.some((path) => path[1] === 'organizationWorkflowFolderAssignmentsByServerId');
            return origSubscribePaths(paths, (event) => {
                if (watchesAssignments) assignmentWakes += 1;
                listener(event);
            });
        });

        const { unmount } = await renderHook(() => useWorkflowSections(false, lifetime, []));
        expect(subscribeSpy).toHaveBeenCalled();
        const baselineRuns = assignmentWakes;

        await act(async () => {
            for (let i = 0; i < 10; i += 1) {
                storage.setState((prev) => ({
                    organizationWorkflowFolderAssignmentsByServerId: {
                        ...prev.organizationWorkflowFolderAssignmentsByServerId,
                        'home-b': { [`wf-${i}`]: 'folder-b' } as never,
                    },
                }));
            }
        });

        expect(assignmentWakes - baselineRuns).toBe(0);
        await unmount();
    });

    it('WalkthroughCaptions placeCaptions indexes lines once instead of O(C * L) nested scanning', async () => {
        const lineCount = 400;
        const diffLines = ['@@ -1,400 +1,400 @@'];
        for (let i = 1; i <= lineCount; i += 1) {
            diffLines.push(` const line_${i} = ${i};`);
        }
        const unifiedDiff = diffLines.join('\n');
        const captions = Array.from({ length: 120 }, (_, i) => ({
            key: `cap-${i}`,
            letter: String.fromCharCode(65 + (i % 26)),
            changeRef: 'src/big.ts',
            path: 'src/big.ts',
            hunkIndex: 0,
            side: 'after' as const,
            startLine: i * 3 + 1,
            endLine: i * 3 + 2,
            text: `Note ${i}`,
            summary: `Note ${i}`,
            stopId: 'stop-1',
            stopNumber: 1,
            stopTitle: 'Stop 1',
            stopIndex: 0,
            stopCount: 1,
        }));

        let newLineReads = 0;
        const originalBuild = codeLinesBuilder.buildCodeLinesFromUnifiedDiff;
        vi.spyOn(codeLinesBuilder, 'buildCodeLinesFromUnifiedDiff').mockImplementation((input) => {
            const raw = originalBuild(input);
            return raw.map((line) => new Proxy(line, {
                get(target, prop, receiver) {
                    if (prop === 'newLine') newLineReads += 1;
                    return Reflect.get(target, prop, receiver);
                },
            }));
        });

        const focus = createWalkthroughCaptionFocus();
        const rendered = await renderScreen(
            <WalkthroughCaptionLane
                path="src/big.ts"
                unifiedDiff={unifiedDiff}
                captions={captions}
                focus={focus}
            >
                {() => null}
            </WalkthroughCaptionLane>,
        );

        expect(newLineReads).toBeLessThan(2_500);
        await rendered.unmount();
    });

    it('scrollCodeLineIntoView, useChromeSafeAreaInsets, and webScrollReadingAnchor attach passive scroll/resize listeners', async () => {
        const scroller = document.createElement('div');
        const node = document.createElement('div');
        scroller.appendChild(node);
        document.body.appendChild(scroller);
        Object.defineProperty(scroller, 'scrollHeight', { value: 2000, configurable: true });
        Object.defineProperty(scroller, 'clientHeight', { value: 400, configurable: true });
        scroller.style.overflowY = 'auto';
        const scrollerAddSpy = vi.spyOn(scroller, 'addEventListener');
        const stopKeep = retainCodeLineLanding(node);
        const scrollCall = scrollerAddSpy.mock.calls.find(([event]) => event === 'scroll');
        expect(scrollCall?.[2]).toEqual(expect.objectContaining({ passive: true }));
        stopKeep();
        scroller.remove();

        const originalPlatform = Platform.OS;
        Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
        try {
            const winAddSpy = vi.spyOn(window, 'addEventListener');
            const { unmount } = await renderHook(() => useChromeSafeAreaInsets());
            const resizeCall = winAddSpy.mock.calls.find(([event]) => event === 'resize');
            expect(resizeCall?.[2]).toEqual(expect.objectContaining({ passive: true }));
            await unmount();
        } finally {
            Object.defineProperty(Platform, 'OS', { value: originalPlatform, configurable: true });
        }

        const anchorScroller = {
            scrollTop: 0,
            clientWidth: 600,
            clientHeight: 400,
            scrollHeight: 1200,
            contains: () => false,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            getBoundingClientRect: () => ({ top: 0, left: 0, width: 600, height: 400 }),
        };
        const anchorWin = {
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            requestAnimationFrame: (cb: () => void) => { cb(); return 1; },
            cancelAnimationFrame: vi.fn(),
            document: { activeElement: null },
            ResizeObserver: class { observe() {} disconnect() {} },
        };
        const stopAnchor = attachWebScrollReadingAnchor({
            scroller: anchorScroller,
            content: null,
            win: anchorWin,
        });
        const anchorResizeCall = anchorWin.addEventListener.mock.calls.find(([event]) => event === 'resize');
        expect(anchorResizeCall?.[2]).toEqual(expect.objectContaining({ passive: true }));
        stopAnchor();
    });
});
