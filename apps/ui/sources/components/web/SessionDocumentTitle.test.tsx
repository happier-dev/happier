// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import { storage } from '@/sync/domains/state/storageStore';
import { SessionDocumentTitle } from './SessionDocumentTitle';

const route = vi.hoisted(() => ({
    segments: ['(app)', 'index'],
    params: {} as Record<string, string>,
}));

vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({
        segments: () => route.segments,
        params: () => route.params,
    }).module;
});

const initialState = storage.getState();
afterEach(() => {
    standardCleanup();
    storage.setState(initialState, true);
});

it('tracks the active session name as it loads, changes, and leaves the foreground route', async () => {
    document.title = 'Happier';
    route.segments = ['(app)', 'session', '[id]'];
    route.params = { id: 'alpha', serverId: 'server-a' };
    storage.setState({ sessions: {}, sessionListRenderables: {}, sessionListViewDataByServerId: {} });
    const screen = await renderScreen(<SessionDocumentTitle enabled />);
    expect(document.title).toBe('Happier');

    const metadata = { path: '/project', host: 'host', machineId: 'machine', name: 'Alpha' };
    const alpha = { ...createSessionFixture({ id: 'alpha', metadata }), serverId: 'server-a' };
    const beta = createSessionFixture({ id: 'beta', metadata: { ...metadata, name: 'Beta' } });
    const cachedAlpha = buildSessionListRenderableFromSession(alpha);
    await React.act(async () => storage.setState({
        sessionListViewDataByServerId: {
            'server-a': [{ type: 'session', serverId: 'server-a', session: cachedAlpha }],
        },
    }));
    expect(document.title).toBe('Happier - Alpha');

    await React.act(async () => storage.setState({ sessions: { alpha, beta } }));
    expect(document.title).toBe('Happier - Alpha');

    const renamedAlpha = { ...alpha, metadata: { ...metadata, summary: { text: 'Renamed Alpha', updatedAt: 1 } } };
    await React.act(async () => storage.setState({ sessions: { alpha: renamedAlpha, beta } }));
    expect(document.title).toBe('Happier - Renamed Alpha');

    await React.act(async () => storage.setState({ sessions: { beta }, sessionListViewDataByServerId: {} }));
    expect(document.title).toBe('Happier - Renamed Alpha');

    route.params = { id: 'alpha', serverId: 'server-b' };
    await screen.update(<SessionDocumentTitle enabled />);
    expect(document.title).toBe('Happier');

    route.segments = ['(app)', 'session', '[id]', 'info'];
    route.params = { id: 'beta' };
    await screen.update(<SessionDocumentTitle enabled />);
    expect(document.title).toBe('Happier - Beta');

    route.segments = ['(app)', 'settings', 'index'];
    await screen.update(<SessionDocumentTitle enabled />);
    expect(document.title).toBe('Happier');

    route.segments = ['(app)', 'session', '[id]'];
    await screen.update(<SessionDocumentTitle enabled />);
    expect(document.title).toBe('Happier - Beta');
    await screen.update(<SessionDocumentTitle enabled={false} />);
    expect(document.title).toBe('Happier');
    await screen.update(<SessionDocumentTitle enabled />);
    expect(document.title).toBe('Happier - Beta');
    await screen.unmount();
    expect(document.title).toBe('Happier');
});

it('takes a scoped cached name without lending its server identity to an unscoped record', async () => {
    route.segments = ['(app)', 'session', '[id]'];
    route.params = { id: 'shared-id', serverId: 'server-b' };
    const metadata = { path: '/project', host: 'host', machineId: 'machine', name: 'Unscoped record' };
    const record = createSessionFixture({ id: 'shared-id', metadata });
    const cachedRow = buildSessionListRenderableFromSession({ ...record, metadata: { ...metadata, name: 'Scoped row' } });
    storage.setState({
        sessions: { [record.id]: record },
        sessionListViewDataByServerId: {
            'server-b': [{ type: 'session', serverId: 'server-b', session: cachedRow }],
        },
    });

    const screen = await renderScreen(<SessionDocumentTitle enabled />);
    expect(document.title).toBe('Happier - Scoped row');
    await screen.unmount();
});
