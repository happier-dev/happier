import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@/dev/testkit';

import { computeVisibleSessionListProjection } from './computeVisibleSessionListIndex';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import type { SessionListRenderableSession } from './sessionListRenderable';
import {
    markSessionSurfaceHidden,
    markSessionSurfaceVisible,
    resetSessionSurfaceVisibilityForTests,
    retainVisibleSessionListSurfaces,
    setFocusedSessionId,
    setRouteAnchorSessionId,
    useFocusedSessionAddress,
    useFocusedSessionId,
} from '../sessionSurfaceVisibility';
import {
    compareScmPaths,
    selectScmChangedFiles,
    snapshotToScmStatusFiles,
} from '@/scm/scmStatusFiles';
import {
    createWorkspaceFileSearchIndex,
    rankFileSearchResults,
} from '@/sync/domains/workspaces/files/workspaceFileSearchMatcher';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import type { FileSearchItem } from '@/sync/domains/fileSystem/fileSearchItem';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeSessionRow(id: string, createdAt: number, updatedAt = createdAt): SessionListRenderableSession {
    return {
        id,
        seq: 1,
        createdAt,
        updatedAt,
        meaningfulActivityAt: updatedAt,
        active: true,
        activeAt: updatedAt,
        metadata: {
            path: `/repo/${id}`,
            host: 'devbox',
            summary: { text: `Session ${id}`, updatedAt },
        } as any,
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
    } as unknown as SessionListRenderableSession;
}

describe('W68-MOBILE-P8 Hermes hot-loop, selector locality, and Intl safety cost contracts', () => {
    beforeEach(() => {
        resetSessionSurfaceVisibilityForTests();
    });

    afterEach(() => {
        vi.restoreAllMocks();
        resetSessionSurfaceVisibilityForTests();
    });

    it('Contract 6a: computeVisibleSessionListProjection memoizes pair keys per membership (<=1 JSON.stringify per unique session on cold projection, 0 on warm re-projection)', () => {
        const rowsByKey = new Map<string, SessionListRenderableSession>();
        const source: SessionListIndexItem[] = [];
        for (let i = 0; i < 80; i += 1) {
            const sessionId = `sess_${String(i).padStart(4, '0')}`;
            const serverId = i % 2 === 0 ? 'srv-primary' : 'srv-secondary';
            const row = makeSessionRow(sessionId, 1_700_000_000_000 + i * 1_000);
            rowsByKey.set(`${serverId}:${sessionId}`, row);
            source.push({
                type: 'session',
                sessionId,
                serverId,
                section: 'active',
                groupKey: 'active',
                groupKind: 'active',
                storageKind: 'persisted',
            } as unknown as SessionListIndexItem);
        }

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const result = computeVisibleSessionListProjection({
            source,
            resolveSessionRow: (serverId, sessionId) => rowsByKey.get(`${serverId ?? ''}:${sessionId}`) ?? null,
            hideInactiveSessions: false,
            pinnedSessionKeysV1: [],
            sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' },
            nowMs: 1_700_000_500_000,
        });

        expect(result.items?.filter((item) => item.type === 'session')).toHaveLength(80);
        // Baseline without pair-key memoization executed 800 JSON.stringify calls across the projection passes (10x per session).
        // With per-membership 2-level memoization, cold projection encodes each unique session key at most once (<= 80).
        expect(stringifySpy.mock.calls.length).toBeLessThanOrEqual(80);

        // Warm re-projection reusing previousMembership must perform 0 JSON.stringify calls for existing sessions.
        stringifySpy.mockClear();
        const warmResult = computeVisibleSessionListProjection({
            source,
            previousMembership: result.membership,
            resolveSessionRow: (serverId, sessionId) => rowsByKey.get(`${serverId ?? ''}:${sessionId}`) ?? null,
            hideInactiveSessions: false,
            pinnedSessionKeysV1: [],
            sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' },
            nowMs: 1_700_000_501_000,
        });
        expect(warmResult.items?.filter((item) => item.type === 'session')).toHaveLength(80);
        expect(stringifySpy).toHaveBeenCalledTimes(0);

        // Edge case with quotes/backslashes must still produce exact matching keys
        const specialId = 'sess"with\\quote';
        const specialRow = makeSessionRow(specialId, 1_700_000_999_000);
        rowsByKey.set(`srv-primary:${specialId}`, specialRow);
        const specialKey = JSON.stringify(['srv-primary', specialId]);
        const specialResult = computeVisibleSessionListProjection({
            source: [
                {
                    type: 'session',
                    sessionId: specialId,
                    serverId: 'srv-primary',
                    section: 'active',
                    groupKey: 'active',
                    groupKind: 'active',
                    storageKind: 'persisted',
                } as unknown as SessionListIndexItem,
            ],
            resolveSessionRow: (serverId, sessionId) => rowsByKey.get(`${serverId ?? ''}:${sessionId}`) ?? null,
            hideInactiveSessions: false,
            pinnedSessionKeysV1: [],
            sessionListGroupOrderV1: {},
            presentation: { enabled: false, presentation: 'grouped' },
            nowMs: 1_700_000_500_000,
            sessionFolderAssignmentsBySessionKey: {
                [specialKey]: 'folder-1',
            },
        });
        expect(specialResult.membership.sessions.get(specialKey)?.sectionId).toBe('folder-1');
    });

    it('Contract 6b: useFocusedSessionId & useFocusedSessionAddress do not re-render on unrelated visibility/anchor churn and skip localeCompare on equal serverIds', async () => {
        setFocusedSessionId('sess-focus', 'srv-1');
        let idRenders = 0;
        let addrRenders = 0;
        const idHook = await renderHook(() => {
            idRenders += 1;
            return useFocusedSessionId();
        });
        const addrHook = await renderHook(() => {
            addrRenders += 1;
            return useFocusedSessionAddress();
        });
        expect(idHook.getCurrent()).toBe('sess-focus');
        expect(addrHook.getCurrent()).toEqual({ serverId: 'srv-1', sessionId: 'sess-focus' });
        idRenders = 0;
        addrRenders = 0;

        const localeCompareSpy = vi.spyOn(String.prototype, 'localeCompare');
        const releases: Array<() => void> = [];
        await act(async () => {
            for (let i = 0; i < 8; i += 1) {
                markSessionSurfaceVisible(`sess-other-${i}`, 'srv-1');
                setRouteAnchorSessionId(`sess-anchor-${i}`, 'srv-1');
                releases.push(retainVisibleSessionListSurfaces([
                    { serverId: 'srv-1', sessionId: `sess-row-b-${i}` },
                    { serverId: 'srv-1', sessionId: `sess-row-a-${i}` },
                ]));
            }
            for (let i = 0; i < 8; i += 1) {
                markSessionSurfaceHidden(`sess-other-${i}`, 'srv-1');
            }
            for (const release of releases) release();
        });

        expect(idRenders).toBe(0);
        expect(addrRenders).toBe(0);
        // Equal serverId pairs short-circuit via === before calling localeCompare
        const serverIdCompareCalls = localeCompareSpy.mock.calls.filter(([arg]) => arg === 'srv-1').length;
        expect(serverIdCompareCalls).toBe(0);

        // Genuine focus change still delivers immediately
        await act(async () => {
            setFocusedSessionId('sess-next', 'srv-2');
        });
        expect(idHook.getCurrent()).toBe('sess-next');
        expect(addrHook.getCurrent()).toEqual({ serverId: 'srv-2', sessionId: 'sess-next' });
        expect(idRenders).toBe(1);
        expect(addrRenders).toBe(1);

        await idHook.unmount();
        await addrHook.unmount();
    });

    it('Contract 7: Hermes-safe constructor-identity Intl.Collator caching & zero split() in scmStatusFiles/workspaceFileSearchMatcher', () => {
        const OriginalCollator = Intl.Collator;
        let ctorACalls = 0;
        let ctorBCalls = 0;
        const TrackedCollatorA = function TrackedCollatorA(locales?: string | string[], options?: Intl.CollatorOptions) {
            ctorACalls += 1;
            return new OriginalCollator(locales, options);
        } as unknown as typeof Intl.Collator;
        const TrackedCollatorB = function TrackedCollatorB(locales?: string | string[], options?: Intl.CollatorOptions) {
            ctorBCalls += 1;
            return new OriginalCollator(locales, options);
        } as unknown as typeof Intl.Collator;

        try {
            // 1. Tracked constructor A: constructs once per collator slot, reuses across 50 calls
            (Intl as any).Collator = TrackedCollatorA;
            for (let i = 0; i < 50; i += 1) {
                expect(compareScmPaths('src/file-2.ts', 'src/file-10.ts')).toBeLessThan(0);
            }
            expect(ctorACalls).toBe(1); // Tiebreak collator only constructed when base returns 0
            expect(compareScmPaths('src/A.ts', 'src/a.ts')).not.toBe(0);
            expect(ctorACalls).toBe(2); // Now both base + tiebreak cached

            const searchItems: FileSearchItem[] = [
                { fileName: 'item-10.ts', filePath: 'src', fullPath: 'src/item-10.ts', fileType: 'file' },
                { fileName: 'item-2.ts', filePath: 'src', fullPath: 'src/item-2.ts', fileType: 'file' },
                { fileName: 'item-1.ts', filePath: 'src', fullPath: 'src/item-1.ts', fileType: 'file' },
            ];
            const index = createWorkspaceFileSearchIndex(searchItems);
            const matches = index.search('item');
            for (let i = 0; i < 20; i += 1) {
                const ranked = rankFileSearchResults(matches, 'item');
                expect(ranked.map((r) => r.fileName)).toEqual(['item-1.ts', 'item-2.ts', 'item-10.ts']);
            }
            expect(ctorACalls).toBe(3); // +1 for workspaceFileSearchMatcher

            // 2. Swapping constructor invalidates cached instances
            (Intl as any).Collator = TrackedCollatorB;
            expect(compareScmPaths('src/file-2.ts', 'src/file-10.ts')).toBeLessThan(0);
            expect(rankFileSearchResults(matches, 'item').map((r) => r.fileName)).toEqual(['item-1.ts', 'item-2.ts', 'item-10.ts']);
            expect(ctorBCalls).toBe(2);

            // 3. Hermes missing Intl.Collator fallback never throws
            (Intl as any).Collator = undefined;
            expect(() => compareScmPaths('src/a.ts', 'src/b.ts')).not.toThrow();
            expect(() => rankFileSearchResults(matches, 'item')).not.toThrow();
        } finally {
            (Intl as any).Collator = OriginalCollator;
        }

        // 4. snapshotToScmStatusFiles & selectScmChangedFiles avoid String.prototype.split per entry
        const snapshot: ScmWorkingSnapshot = {
            projectKey: 'proj-1',
            fetchedAt: 1_700_000_000_000,
            repo: { isRepo: true, rootPath: '/repo' },
            branch: { head: 'main', upstream: 'origin/main', ahead: 0, behind: 0, detached: false },
            hasConflicts: false,
            entries: Array.from({ length: 120 }, (_, i) => ({
                path: `apps/ui/sources/dir${i % 10}/file-${i}.ts`,
                previousPath: null,
                kind: i % 7 === 0 ? 'deleted' : 'modified',
                includeStatus: i % 3 === 0 ? 'M' : ' ',
                pendingStatus: 'M',
                hasIncludedDelta: i % 3 === 0,
                hasPendingDelta: true,
                stats: {
                    includedAdded: i % 3 === 0 ? 2 : 0,
                    includedRemoved: 0,
                    pendingAdded: 3,
                    pendingRemoved: 1,
                    isBinary: false,
                },
            })),
            totals: {
                includedFiles: 40,
                pendingFiles: 120,
                untrackedFiles: 0,
                includedAdded: 80,
                includedRemoved: 0,
                pendingAdded: 360,
                pendingRemoved: 120,
            },
        };
        const splitSpy = vi.spyOn(String.prototype, 'split');
        const statusFiles = snapshotToScmStatusFiles(snapshot);
        const changedFiles = selectScmChangedFiles(snapshot);
        expect(statusFiles.pendingFiles).toHaveLength(120);
        expect(statusFiles.pendingFiles[0]?.fileName).toBe('file-0.ts');
        expect(statusFiles.pendingFiles[0]?.filePath).toBe('apps/ui/sources/dir0');
        expect(changedFiles).toHaveLength(120);
        expect(splitSpy).toHaveBeenCalledTimes(0);
    });
});
