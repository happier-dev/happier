import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { act, createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { storage } from '@/sync/domains/state/storageStore';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { readSessionChooserPage } from './readSessionChooserPage';
import { setScreenSharingPrivacyActive } from '@/desktop/capture/useNativeRecordingActive';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';


import type { SessionSelectionRow } from './projectSessionSelectionRows';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});
vi.mock('@/components/ui/popover', async (importOriginal) => ({
    ...await importOriginal<object>(),
    Popover: (props: { open: boolean; children: (render: { maxHeight: number }) => React.ReactNode }) => props.open ? props.children({ maxHeight: 400 }) : null,
}));

const { SessionChooser } = await import('./SessionChooser');

const row = (sessionId: string, extra: Partial<SessionSelectionRow> = {}): SessionSelectionRow => ({
    id: `dev:${sessionId}`, address: { serverId: 'dev', sessionId }, label: sessionId, subtitle: '~/x', agentId: 'claude', machineId: null,
    machineName: 'Mac', place: 'x · Mac', working: false, statusText: '', statusTone: 'neutral', activityLabel: '', group: 'recent', ...extra,
});

async function flush() { await act(async () => { await Promise.resolve(); await Promise.resolve(); }); }

describe('SessionChooser', () => {
    it('reads one page on open and one per query, and keeps only the newest answer', async () => {
        const answers: ((rows: readonly SessionSelectionRow[]) => void)[] = [];
        const readPage = vi.fn(() => new Promise<{ rows: readonly SessionSelectionRow[]; total: number }>((resolve) => {
            answers.push((rows) => resolve({ rows, total: rows.length }));
        }));
        const screen = await renderScreen(
            <SessionChooser open anchorRef={{ current: null }} readPage={readPage} selected={null} title="t" enterHint="here" onSelect={() => {}} onClose={() => {}} />,
        );
        await flush();
        expect(readPage).toHaveBeenCalledTimes(1);
        expect(readPage).toHaveBeenLastCalledWith({ query: '', offset: 0, limit: expect.any(Number) });
        const input = screen.root.findAll((node) => typeof node.props.onChangeText === 'function')[0];
        await act(async () => { input?.props.onChangeText('re'); });
        await flush();
        expect(readPage).toHaveBeenCalledTimes(2);
        await act(async () => { answers[1]?.([row('newest')]); });
        await flush();
        await act(async () => { answers[0]?.([row('stale')]); });
        await flush();
        const list = screen.root.findAll((node) => Array.isArray(node.props.rows))[0];
        expect(list?.props.rows.map((shown: SessionSelectionRow) => shown.label)).toEqual(['newest']);
    });

    it('offers retry for failed first and continuation pages and keeps usable rows', async () => {
        const first = [row('first')];
        const last = [row('last')];
        const readPage = vi.fn()
            .mockRejectedValueOnce(new Error('action_failed'))
            .mockResolvedValueOnce({ rows: first, total: 2 })
            .mockRejectedValueOnce(new Error('action_failed'))
            .mockResolvedValueOnce({ rows: last, total: 2 });
        const screen = await renderScreen(<SessionChooser open anchorRef={{ current: null }}
            readPageAcrossWindow readPage={readPage} selected={null} title="Send to" enterHint="Send"
            onSelect={vi.fn()} onClose={vi.fn()} />);
        const list = () => screen.root.findAll(node => Array.isArray(node.props.rows) && node.props.pagination)[0];
        await flush();
        const retryFirst = screen.root.findAll(node => node.props.testID === 'session-chooser-read-error'
            && typeof node.props.onPress === 'function')[0];
        expect(retryFirst).toBeDefined();
        await act(async () => { await retryFirst?.props.onPress(); });
        expect(list()?.props.rows).toEqual(first);
        await act(async () => { list()?.props.pagination.onEndReached(); });
        expect(list()?.props.rows).toEqual(first);
        expect(list()?.props.pagination.error).toBeTruthy();
        await act(async () => { list()?.props.pagination.onEndReached(); });
        expect(list()?.props.rows).toEqual([...first, ...last]);
        expect(list()?.props.pagination.error).toBeUndefined();
        expect(readPage.mock.calls.map(([request]) => request.offset)).toEqual([0, 0, 1, 1]);
    });

    it('refreshes an open chooser when sharing changes and retains the ordinary destination', async () => {
        const original = storage.getState();
        const home = 'home-a';
        const sessions = Object.fromEntries(['Private destination', 'Ordinary destination'].map((name, index) => {
            const id = String(index);
            return [id, buildSessionListRenderableFromSession(createSessionFixture({
                id, serverId: home, metadata: { name, host: 'machine', path: '/repo' },
            }))];
        }));
        storage.setState({
            settings: { ...original.settings, sessionListHiddenTagIdsWhileRecording: { [home]: ['secret'] } },
            sessionOrganizationTagAssignmentsBySessionKey: {
                [buildSessionOrganizationSessionKey(home, '0')]: { sessionId: '0', tagIds: ['secret'] },
            },
            sessions: {}, sessionListIndexByServerId: {},
            sessionListRowsByServerId: { [home]: sessions },
            ordinarySessionListMembershipByServerId: { [home]: Object.keys(sessions) },
        });
        try {
            const screen = await renderScreen(<SessionChooser open anchorRef={{ current: null }}
                readPage={readSessionChooserPage} selected={null} title="Copy to" enterHint="copy"
                onSelect={vi.fn()} onClose={vi.fn()} />);
            const shown = () => screen.root.findAll(node => Array.isArray(node.props.rows))[0]
                .props.rows.map((item: SessionSelectionRow) => item.label);
            await flush();
            expect(shown()).toEqual(expect.arrayContaining(['Private destination', 'Ordinary destination']));
            await act(async () => setScreenSharingPrivacyActive(true));
            expect(shown()).toEqual(['Ordinary destination']);
            await act(async () => setScreenSharingPrivacyActive(false));
            expect(shown()).toEqual(expect.arrayContaining(['Private destination', 'Ordinary destination']));
        } finally {
            standardCleanup();
            setScreenSharingPrivacyActive(false);
            storage.setState(original, true);
        }
    });

    it('offers New session only when the host can start one, pinned outside the rows', async () => {
        const readPage = vi.fn(async () => ({ rows: [row('one')], total: 1 }));
        const onNewSession = vi.fn();
        const screen = await renderScreen(
            <SessionChooser open anchorRef={{ current: null }} readPage={readPage} selected={null} title="t" enterHint="here" onSelect={() => {}} onNewSession={onNewSession} newSessionContext="x · Mac" onClose={() => {}} />,
        );
        await flush();
        const pressable = screen.root.findAll((node) => node.props.testID === 'session-chooser-new-session')[0];
        expect(pressable).toBeDefined();
        await act(async () => { pressable?.props.onPress(); });
        expect(onNewSession).toHaveBeenCalledTimes(1);
    });
});
