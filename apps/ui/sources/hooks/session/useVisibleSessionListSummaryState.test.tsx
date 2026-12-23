import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createSessionFixture, flushHookEffects, renderHook, standardCleanup } from '@/dev/testkit';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { useSessionListIndexByServerId } from '@/sync/store/hooks';
import { storage } from '@/sync/domains/state/storageStore';

const selectionState = vi.hoisted(() => ({
    selection: {
        enabled: true,
        presentation: 'grouped',
        activeServerId: 'srv-a',
        allowedServerIds: ['srv-a'],
        explicit: false,
        activeTarget: { kind: 'server', id: 'srv-a', serverId: 'srv-a' },
    } as any,
}));

vi.mock('./useSessionListSelectionState', () => ({
    useSessionListSelectionState: () => selectionState.selection,
}));

const initialState = storage.getState();

describe('useVisibleSessionListSummaryState', () => {
    afterEach(async () => {
        await standardCleanup();
        storage.setState(initialState, true);
        selectionState.selection = {
            enabled: true,
            presentation: 'grouped',
            activeServerId: 'srv-a',
            allowedServerIds: ['srv-a'],
            explicit: false,
            activeTarget: { kind: 'server', id: 'srv-a', serverId: 'srv-a' },
        };
    });

    it('returns the canonical summary together with the current selection', async () => {
        const directItem: SessionListIndexItem = {
            type: 'session',
            sessionId: 'session-1',
            storageKind: 'direct',
            serverId: 'srv-a',
            serverName: 'Server A',
        };
        storage.setState({
            sessionListIndexByServerId: {
                'srv-a': [directItem],
            },
        });

        const { useVisibleSessionListSummaryState } = await import('./useVisibleSessionListSummaryState');
        const hook = await renderHook(() => useVisibleSessionListSummaryState('direct'));
        await flushHookEffects();

        expect(hook.getCurrent()).toEqual(expect.objectContaining({
            selection: selectionState.selection,
            summary: expect.objectContaining({
                sessionsReady: true,
                sessionCount: 1,
            }),
        }));
    });

    it('does not re-render consumers when sessionListIndexByServerId republishes with unchanged summary counts, and updates when sessionCount changes', async () => {
        const itemA: SessionListIndexItem = {
            type: 'session',
            sessionId: 'session-1',
            storageKind: 'persisted',
            serverId: 'srv-a',
            serverName: 'Server A',
        };
        const itemB: SessionListIndexItem = {
            type: 'session',
            sessionId: 'session-2',
            storageKind: 'persisted',
            serverId: 'srv-a',
            serverName: 'Server A',
        };
        storage.setState({
            sessionListIndexByServerId: {
                'srv-a': [itemA, itemB],
            },
        });

        const { useVisibleSessionListSummaryState } = await import('./useVisibleSessionListSummaryState');
        let renders = 0;
        const hook = await renderHook(() => {
            renders += 1;
            return useVisibleSessionListSummaryState('all', false);
        });
        await flushHookEffects();

        expect(hook.getCurrent().summary).toEqual({ sessionsReady: true, sessionCount: 2 });
        const settledRenders = renders;

        // Three index publications that reorder/rebuild entries without changing sessionsReady or sessionCount.
        await act(async () => {
            storage.setState({
                sessionListIndexByServerId: {
                    'srv-a': [itemB, itemA],
                },
            });
        });
        await act(async () => {
            storage.setState({
                sessionListIndexByServerId: {
                    'srv-a': [{ ...itemA }, { ...itemB }],
                },
            });
        });
        await act(async () => {
            storage.setState({
                sessionListIndexByServerId: {
                    'srv-a': [{ ...itemB }, { ...itemA }],
                },
            });
        });
        expect(renders).toBe(settledRenders);

        // Positive control: adding a session changes sessionCount 2 -> 3 and notifies the consumer.
        const itemC: SessionListIndexItem = {
            type: 'session',
            sessionId: 'session-3',
            storageKind: 'persisted',
            serverId: 'srv-a',
            serverName: 'Server A',
        };
        await act(async () => {
            storage.setState({
                sessionListIndexByServerId: {
                    'srv-a': [itemA, itemB, itemC],
                },
            });
        });
        expect(hook.getCurrent().summary).toEqual({ sessionsReady: true, sessionCount: 3 });
        expect(renders).toBeGreaterThan(settledRenders);
    });

    it('counts the last Session while it has a pending archive operation retained by the list, and drops to 0 once settled', async () => {
        const lastRow = buildSessionListRenderableFromSession(createSessionFixture({
            id: 'session-last',
            serverId: 'srv-a',
            active: true,
        }));
        storage.setState({
            sessionListIndexByServerId: { 'srv-a': [] },
            sessionListRowsByServerId: { 'srv-a': { 'session-last': lastRow } },
            sessionArchiveOperations: { 'srv-a': { 'session-last': { serverId: 'srv-a', sessionId: 'session-last' } } },
        });

        const { useVisibleSessionListSummaryState } = await import('./useVisibleSessionListSummaryState');
        const hook = await renderHook(() => ({
            listByServerId: useSessionListIndexByServerId(['srv-a']),
            summaryState: useVisibleSessionListSummaryState('all', false),
        }));
        await flushHookEffects();

        const listedSessions = (hook.getCurrent().listByServerId['srv-a'] ?? []).filter((item) => item.type === 'session');
        expect(listedSessions.map((item) => item.sessionId)).toEqual(['session-last']);
        expect(hook.getCurrent().summaryState.summary).toEqual({ sessionsReady: true, sessionCount: 1 });

        await act(async () => {
            storage.setState({ sessionArchiveOperations: {} });
        });
        expect((hook.getCurrent().listByServerId['srv-a'] ?? []).filter((item) => item.type === 'session')).toEqual([]);
        expect(hook.getCurrent().summaryState.summary).toEqual({ sessionsReady: true, sessionCount: 0 });
    });
});
