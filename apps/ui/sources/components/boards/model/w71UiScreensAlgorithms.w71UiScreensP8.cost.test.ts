import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock();
});

import { createScmCapabilities, ScmWorkingSnapshotSchema } from '@happier-dev/protocol/scm';
import { SessionHumanPresenceViewerV1Schema } from '@happier-dev/protocol/sessions';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import {
    computeVisibleSessionListProjection,
    keepVisibleSessionListProjectionForRowChanges,
    type ComputeVisibleSessionListIndexParams,
} from '@/sync/domains/session/listing/computeVisibleSessionListIndex';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { createSessionHumanPresenceStore } from '@/sync/domains/session/humanPresence/sessionHumanPresenceStore';
import { areRememberedEngineSelectionsEquivalent } from '@/sync/domains/session/authoring/rememberedEngineSelections';
import { areScmWorkingSnapshotsEquivalentIgnoringFetchedAt } from '@/scm/sync/snapshotDiff';
import { reconcileScmReviewedMarksState } from '@/sync/domains/scm/diffSummary/reviewedMarks';
import { resolveSessionListBaseConditionFields } from '@/components/sessions/shell/search/sessionListConditionFields';
import { resolveSessionSurfaceKeyboardRoute } from '@/components/sessions/board/sessionSurfaceKeyboardDestination';
import { reconcileBoardCards, type BoardCard } from './boardCards';
import type { ScmWorkingSnapshot } from '@/sync/domains/state/storageTypes';
import type { SessionListViewFilters } from '@/components/sessions/shell/search/sessionListViewFilters';
import type { EntityDropDestination } from '@/components/ui/treeDragDrop';

afterEach(() => {
    vi.restoreAllMocks();
});

describe('W71 UI Screens Algorithms & Structural Equality Cost Contracts', () => {
    it('keepVisibleSessionListProjectionForRowChanges avoids JSON.stringify on row status checks', () => {
        const nowMs = 1_000_000;
        const source: SessionListIndexItem[] = [
            { type: 'header', title: 'Repo', groupKey: 'proj-1', workspaceKey: 'proj-1', serverId: 'home', headerKind: 'project' },
        ];
        const rows = new Map<string, SessionListRenderableSession>();
        for (let i = 0; i < 60; i += 1) {
            const id = `sess-${i}`;
            source.push({
                type: 'session',
                sessionId: id,
                serverId: 'home',
                groupKey: 'proj-1',
                groupKind: 'project',
            });
            rows.set(
                id,
                createSessionListRenderableSessionFixture({
                    id,
                    serverId: 'home',
                    active: true,
                    activeAt: nowMs - i * 1000,
                    updatedAt: nowMs - i * 1000,
                    createdAt: nowMs - 10_000_000 - i * 1000,
                }),
            );
        }
        const baseParams: ComputeVisibleSessionListIndexParams = {
            source,
            nowMs,
            hideInactiveSessions: false,
            pinnedSessionKeysV1: [],
            sessionListGroupOrderV1: {},
            sessionListAttentionPlacementV1: 'inPlace',
            presentation: { enabled: false, presentation: 'grouped' },
            resolveSessionRow: (_serverId, id) => rows.get(id) ?? null,
        };
        let previous = computeVisibleSessionListProjection(baseParams);
        const currentRows = new Map(rows);

        const origStringify = JSON.stringify;
        let statusStringifyCalls = 0;
        vi.spyOn(JSON, 'stringify').mockImplementation(((value: unknown, replacer?: unknown, space?: unknown) => {
            if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
                statusStringifyCalls += 1;
            }
            return origStringify(value, replacer as never, space as never);
        }) as typeof JSON.stringify);
        for (let i = 0; i < 25; i += 1) {
            const targetId = `sess-${i}`;
            const priorRow = currentRows.get(targetId)!;
            const updated: SessionListRenderableSession = { ...priorRow, seq: 100 + i };
            currentRows.set(targetId, updated);
            const kept = keepVisibleSessionListProjectionForRowChanges({
                params: { ...baseParams, resolveSessionRow: (_serverId, id) => currentRows.get(id) ?? null },
                previous,
                changedSessionIds: new Set([targetId]),
                resolvePreviousSessionRow: (_serverId, id) => (id === targetId ? priorRow : currentRows.get(id) ?? null),
            });
            expect(kept).not.toBeNull();
            previous = kept!;
        }

        expect(statusStringifyCalls).toBe(0);
    });

    it('reconcileBoardCards retains unchanged task cards without JSON.stringify', () => {
        const makeTaskCard = (i: number): BoardCard => ({
            key: `task:${i}`,
            ref: { kind: 'task', qualifiedId: { serverId: 'home-a', id: `t-${i}` } } as BoardCard['ref'],
            picked: true,
            availability: 'available',
            title: `Task ${i}`,
            status: { bucket: 'idle', tone: 'neutral', word: 'Open', state: 'idle', attentionType: null, glyph: 'circle' },
            body: {
                kind: 'task',
                item: { id: `t-${i}`, title: `Task ${i}`, priority: 'medium', tags: ['ui', 'perf'] } as never,
            },
        } as unknown as BoardCard);

        const previous = Array.from({ length: 40 }, (_, i) => makeTaskCard(i));
        const next = Array.from({ length: 40 }, (_, i) => makeTaskCard(i));

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        const reconciled = reconcileBoardCards(previous, next);
        expect(reconciled).toBe(previous);
        expect(stringifySpy).toHaveBeenCalledTimes(0);
    });

    it('sessionHumanPresenceStore skips equal viewer heartbeats without JSON.stringify', () => {
        const store = createSessionHumanPresenceStore();
        const address = { serverId: 'home-a', sessionId: 'session-1' };
        const viewer = (accountId: string, typing = false) => SessionHumanPresenceViewerV1Schema.parse({
            account: { kind: 'account', accountId, firstName: accountId, lastName: null, username: null, avatarUrl: null },
            typing,
        });
        const home = store.attachHome(address.serverId, 'self');
        home.beginDeclaration([address.sessionId]);
        home.receiveSnapshot({ v: 1, sessionId: address.sessionId, observedAt: 100, viewers: [viewer('alice'), viewer('bob')] });

        let notifications = 0;
        const off = store.subscribe(address, () => { notifications += 1; });

        const stringifySpy = vi.spyOn(JSON, 'stringify');
        for (let i = 0; i < 20; i += 1) {
            home.receiveSnapshot({ v: 1, sessionId: address.sessionId, observedAt: 200 + i, viewers: [viewer('alice'), viewer('bob')] });
        }
        expect(notifications).toBe(0);
        expect(stringifySpy).toHaveBeenCalledTimes(0);

        home.receiveSnapshot({ v: 1, sessionId: address.sessionId, observedAt: 500, viewers: [viewer('alice', true), viewer('bob')] });
        expect(notifications).toBe(1);
        expect(stringifySpy).toHaveBeenCalledTimes(0);
        off();
    });

    it('search filter, composer selection, SCM diff/reviewed marks, and board keyboard routing avoid JSON.stringify', () => {
        const filters: SessionListViewFilters = {
            source: 'all',
            status: ['running'],
            agents: ['claude'],
        } as unknown as SessionListViewFilters;
        const baseFilters: SessionListViewFilters = {
            source: 'all',
            status: ['running'],
            agents: ['claude'],
        } as unknown as SessionListViewFilters;

        const baseSnapshot: ScmWorkingSnapshot = ScmWorkingSnapshotSchema.parse({
            projectKey: 'repo-1',
            fetchedAt: 1,
            repo: { isRepo: true, rootPath: '/repo', backendId: 'git', mode: '.git' },
            capabilities: createScmCapabilities({ readStatus: true }),
            branch: { head: 'main', upstream: null, ahead: 0, behind: 0, detached: false },
            hasConflicts: false,
            entries: [],
            totals: {
                includedFiles: 0, pendingFiles: 0, untrackedFiles: 0,
                includedAdded: 0, includedRemoved: 0, pendingAdded: 0, pendingRemoved: 0,
            },
        });
        const clonedSnapshot: ScmWorkingSnapshot = {
            ...baseSnapshot,
            fetchedAt: 2,
            repo: { ...baseSnapshot.repo },
            capabilities: createScmCapabilities({ readStatus: true }),
            branch: { ...baseSnapshot.branch },
            totals: { ...baseSnapshot.totals },
        };

        const destinations: EntityDropDestination[] = [
            { targetId: 'col-1', group: 'col-1', destination: { slot: 0, side: 'before' }, admission: { status: 'allowed' } } as unknown as EntityDropDestination,
            { targetId: 'col-1', group: 'col-1', destination: { slot: 1, side: 'after' }, admission: { status: 'allowed' } } as unknown as EntityDropDestination,
        ];

        const stringifySpy = vi.spyOn(JSON, 'stringify');

        const hidden = resolveSessionListBaseConditionFields({
            filters,
            base: baseFilters,
            includeInactive: false,
            baseIncludeInactive: false,
        });
        expect(hidden.size).toBeGreaterThan(0);

        expect(areRememberedEngineSelectionsEquivalent(
            {
                v: 1,
                modelSelection: { modelId: 'claude-sonnet', reasoningEffort: 'high' } as never,
                acpSessionModeId: 'code',
                sessionConfigOptionOverrides: { a: '1', b: '2' } as never,
                updatedAt: 100,
            },
            {
                v: 1,
                modelSelection: { modelId: 'claude-sonnet', reasoningEffort: 'high' } as never,
                acpSessionModeId: 'code',
                sessionConfigOptionOverrides: { a: '1', b: '2' } as never,
                updatedAt: 200,
            },
        )).toBe(true);

        expect(areScmWorkingSnapshotsEquivalentIgnoringFetchedAt(baseSnapshot, clonedSnapshot)).toBe(true);

        const marksA = {
            status: 'ready' as const,
            version: 2,
            record: {
                scopeId: 'scope-1',
                reviewedChangeKeys: ['k1', 'k2'],
                viewedFiles: [{ path: 'a.ts', changeKeys: ['k1', 'k2'] }],
            } as never,
        };
        const marksB = {
            status: 'ready' as const,
            version: 2,
            record: {
                scopeId: 'scope-1',
                reviewedChangeKeys: ['k1', 'k2'],
                viewedFiles: [{ path: 'a.ts', changeKeys: ['k1', 'k2'] }],
            } as never,
        };
        expect(reconcileScmReviewedMarksState(marksA, marksB)).toBe(marksA);

        const nextDest = resolveSessionSurfaceKeyboardRoute({
            intent: 'next',
            selected: { ...destinations[0]!, destination: { slot: 0, side: 'before' } } as unknown as EntityDropDestination,
            destinations,
            sourceTargetId: 'col-1',
        });
        expect(nextDest).toBe(destinations[1]);

        expect(stringifySpy).toHaveBeenCalledTimes(0);
    });
});
