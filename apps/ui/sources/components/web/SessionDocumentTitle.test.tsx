// @vitest-environment jsdom
import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { createSessionFixture, renderScreen, standardCleanup } from '@/dev/testkit';
import { useHydrateSessionForRoute } from '@/hooks/session/useHydrateSessionForRoute';
import { apiSocket } from '@/sync/api/session/apiSocket';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { buildSessionListRenderableFromSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { SessionListViewItem } from '@/sync/domains/session/listing/sessionListViewData';
import { storage } from '@/sync/domains/state/storageStore';
import { Encryption } from '@/sync/encryption/encryption';
import { sync } from '@/sync/sync';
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

it('publishes the selected title without rerendering on unrelated cached rows or rescanning unchanged lists', async () => {
    route.segments = ['(app)', 'session', '[id]'];
    route.params = { id: 'alpha', serverId: 'server-a' };
    const metadata = { path: '/project', host: 'host', machineId: 'machine', name: 'Alpha' };
    const alpha = buildSessionListRenderableFromSession(createSessionFixture({ id: 'alpha', metadata }));
    const beta = buildSessionListRenderableFromSession(createSessionFixture({ id: 'beta', metadata: { ...metadata, name: 'Beta' } }));
    const alphaRow = { type: 'session', serverId: 'server-a', session: alpha } as const;
    const rows: SessionListViewItem[] = [alphaRow];
    const findRow = vi.spyOn(rows, 'find');
    storage.setState({ sessions: {}, sessionListViewDataByServerId: { 'server-a': rows } });
    const onRender = vi.fn();
    const screen = await renderScreen(
        <React.Profiler id="document-title" onRender={onRender}>
            <SessionDocumentTitle enabled />
        </React.Profiler>,
    );
    expect(document.title).toBe('Happier - Alpha');
    expect(findRow).toHaveBeenCalledTimes(1);
    onRender.mockClear();

    await React.act(async () => storage.setState({ sessions: { beta: createSessionFixture({ id: 'beta' }) } }));
    expect(findRow).toHaveBeenCalledTimes(1);
    expect(onRender).not.toHaveBeenCalled();

    await React.act(async () => storage.setState({
        sessionListViewDataByServerId: { 'server-a': [alphaRow, { type: 'session', serverId: 'server-a', session: beta }] },
    }));
    expect(document.title).toBe('Happier - Alpha');
    expect(onRender).not.toHaveBeenCalled();

    const renamedAlpha = buildSessionListRenderableFromSession(createSessionFixture({ id: 'alpha', metadata: { ...metadata, name: 'Renamed' } }));
    await React.act(async () => storage.setState({
        sessionListViewDataByServerId: { 'server-a': [{ ...alphaRow, session: renamedAlpha }] },
    }));
    expect(document.title).toBe('Happier - Renamed');
    await screen.unmount();
});

it('clears a refused title and recovers when a later visit finds an authoritative record', async () => {
    const serverId = getActiveServerSnapshot().serverId;
    const sessionId = 'refused-title';
    route.segments = ['(app)', 'session', '[id]'];
    route.params = { id: sessionId, serverId };
    const metadata = { path: '/project', host: 'host', machineId: 'machine', name: 'Private session' };
    const renderable = buildSessionListRenderableFromSession(createSessionFixture({ id: sessionId, metadata }));
    storage.setState({
        sessions: {},
        sessionListViewDataByServerId: { [serverId]: [{ type: 'session', serverId, session: renderable }] },
    });
    Object.assign(sync, { credentials: { token: 'test-token' } });
    sync.encryption = await Encryption.createWithoutKeyMaterial();
    let respond: (response: Response) => void = () => {};
    const response = new Promise<Response>(resolve => { respond = resolve; });
    const request = vi.spyOn(apiSocket, 'request').mockReturnValue(response);
    const observed = vi.fn();
    function RouteHydration() {
        const state = useHydrateSessionForRoute(sessionId, 'SessionDocumentTitle.test', { serverId });
        React.useEffect(() => { observed(state); }, [state]);
        return null;
    }
    try {
        const screen = await renderScreen(<><SessionDocumentTitle enabled /><RouteHydration /></>);
        expect(document.title).toBe('Happier - Private session');
        expect(request).toHaveBeenCalledTimes(1);
        await React.act(async () => respond(Response.json({ error: 'Forbidden' }, { status: 403 })));
        expect(observed).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'missing', cause: 'unauthorized' }));
        expect(document.title).toBe('Happier');

        route.segments = ['(app)', 'settings', 'index'];
        await screen.update(<><SessionDocumentTitle enabled /></>);
        expect(document.title).toBe('Happier');
        const restoredSession = { ...createSessionFixture({ id: sessionId, metadata }), serverId, encryptionMode: 'plain' as const };
        await React.act(async () => storage.setState({ sessions: { [sessionId]: restoredSession } }));
        route.segments = ['(app)', 'session', '[id]'];
        await screen.update(<><SessionDocumentTitle enabled /><RouteHydration /></>);
        expect(observed).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'available', serverId }));
        expect(document.title).toBe('Happier - Private session');
        expect(request).toHaveBeenCalledTimes(1);
        await screen.unmount();
    } finally {
        request.mockRestore();
        sync.disconnectServer();
    }
});

it('follows the route’s active-server fallback when the requested server has a cached name for the same ID', async () => {
    const activeServerId = getActiveServerSnapshot().serverId;
    const requestedServerId = 'removed-server';
    const sessionId = 'shared-id';
    route.segments = ['(app)', 'session', '[id]'];
    route.params = { id: sessionId, serverId: requestedServerId };
    const metadata = { path: '/project', host: 'host', machineId: 'machine', name: 'Active session' };
    const activeSession = { ...createSessionFixture({ id: sessionId, metadata }), serverId: activeServerId, encryptionMode: 'plain' as const };
    const staleRow = buildSessionListRenderableFromSession({ ...activeSession, metadata: { ...metadata, name: 'Different server session' } });
    storage.setState({
        sessions: { [sessionId]: activeSession },
        sessionListViewDataByServerId: { [requestedServerId]: [{ type: 'session', serverId: requestedServerId, session: staleRow }] },
    });
    const observed = vi.fn();
    const request = vi.spyOn(apiSocket, 'request');
    function RouteHydration() {
        const state = useHydrateSessionForRoute(sessionId, 'SessionDocumentTitle.test', { serverId: requestedServerId });
        React.useEffect(() => { observed(state); }, [state]);
        return null;
    }
    try {
        const screen = await renderScreen(<><SessionDocumentTitle enabled /><RouteHydration /></>);
        expect(observed).toHaveBeenLastCalledWith(expect.objectContaining({ kind: 'available', serverId: activeServerId }));
        expect(document.title).toBe('Happier - Active session');
        expect(request).not.toHaveBeenCalled();
        await screen.unmount();
    } finally {
        request.mockRestore();
    }
});
