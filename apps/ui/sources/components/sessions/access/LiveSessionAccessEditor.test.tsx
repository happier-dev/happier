import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { storage } from '@/sync/domains/state/storage';
import { LiveSessionAccessEditor } from './LiveSessionAccessEditor';
import { createSessionRouteServerScope } from '@/hooks/session/sessionRouteServerScope';

const credentials = vi.hoisted(() => ({ serverId: '', accountId: 'collaboration-account', deviceStorageFails: false, hold: null as null | Promise<void> }));
type CredentialMutation = Readonly<{ kind: 'credentials_set' | 'credentials_removed'; serverId: string; serverUrl: string }>;
const credentialMutations = vi.hoisted(() => {
    const listeners = new Set<(event: CredentialMutation) => void>();
    return {
        /** The latest subscriber only. */
        listener: null as null | ((event: CredentialMutation) => void),
        listeners,
        /** Every subscriber, as in the real store: the scope lifetime retires and the hook re-reads. */
        emitToAll: (event: CredentialMutation) => { for (const listener of [...listeners]) listener(event); },
    };
});
const editorLifecycle = vi.hoisted(() => ({ mounts: 0, unmounts: 0 }));
const editorProps = vi.hoisted(() => ({
    last: null as null | Readonly<{ linkPath?: string; onRequestClose?: () => void; onOpenFullSurface?: () => void }>,
}));

// Device credential storage is the boundary; scope resolution and Session projections remain real.
vi.mock('@/auth/storage/tokenStorage', async (importOriginal) => {
    const { createTokenStorageModuleMock } = await import('@/dev/testkit/mocks/tokenStorage');
    return createTokenStorageModuleMock({
        importOriginal,
        tokenStorage: {
            getCredentialsForServerUrl: async (_url, options) => (await credentials.hold, credentials.deviceStorageFails)
                ? Promise.reject(new Error('device secure storage unavailable'))
                : options?.serverId === credentials.serverId ? {
                token: `header.${Buffer.from(JSON.stringify({ sub: credentials.accountId })).toString('base64')}.signature`,
                secret: 'test-secret',
            } : null,
        },
        subscribeHomeCredentialMutations: (listener) => {
            credentialMutations.listener = listener;
            credentialMutations.listeners.add(listener);
            return () => {
                credentialMutations.listeners.delete(listener);
                if (credentialMutations.listener === listener) credentialMutations.listener = null;
            };
        },
    });
});

vi.mock('./useLiveSessionAccessEditorController', async () => {
    const ReactModule = await import('react');
    return {
        useLiveSessionAccessEditorController: () => {
            ReactModule.useEffect(() => {
                editorLifecycle.mounts += 1;
                return () => {
                    editorLifecycle.unmounts += 1;
                };
            }, []);
            return {};
        },
    };
});

vi.mock('./SessionAccessEditor', async () => {
    const ReactModule = await import('react');
    const { Text } = await import('react-native');
    return {
        SessionAccessEditor: (props: Readonly<{ testID?: string; linkPath?: string; onRequestClose?: () => void; onOpenFullSurface?: () => void }>) => {
            editorProps.last = props;
            return ReactModule.createElement(Text, { testID: props.testID }, 'editor');
        },
    };
});

afterEach(() => {
    standardCleanup();
    storage.setState(storage.getInitialState(), true);
    credentialMutations.listener = null;
    credentials.deviceStorageFails = false;
    credentials.hold = null;
    editorLifecycle.mounts = 0;
    editorLifecycle.unmounts = 0;
    editorProps.last = null;
});

describe('LiveSessionAccessEditor', () => {
    it('preserves an inactive Home Session projection while resolving its credential identity', async () => {
        const profile = await upsertServerProfile({ name: 'Access test Home', serverUrl: 'https://access-inactive.example.test' });
        credentials.serverId = profile.id;
        const rows = {};
        const index: SessionListIndexItem[] = [];
        storage.setState((state) => ({
            sessionListRowsByServerId: { ...state.sessionListRowsByServerId, [profile.id]: rows },
            sessionListIndexByServerId: { ...state.sessionListIndexByServerId, [profile.id]: index },
        }));

        const screen = await renderScreen(<LiveSessionAccessEditor target={{ serverId: profile.id, sessionId: 'same-id' }} presentation="compact" testID="session-access-editor" />);
        await vi.waitFor(() => expect(screen.findByTestId('session-access-editor')).not.toBeNull());
        expect(storage.getState().sessionListRowsByServerId[profile.id]).toBe(rows);
        expect(storage.getState().sessionListIndexByServerId[profile.id]).toBe(index);
    });

    it('opens the compact Share link on its Home when the Session is absent from the recipient device', async () => {
        const first = await upsertServerProfile({ name: 'First Home', serverUrl: 'https://share-first.example.test' });
        const second = await upsertServerProfile({ name: 'Second Home', serverUrl: 'https://share-second.example.test' });
        credentials.serverId = second.id;
        await renderScreen(<LiveSessionAccessEditor target={{ serverId: second.id, sessionId: 'uncached-session' }} presentation="compact" />);

        await vi.waitFor(() => expect(editorProps.last?.linkPath).toBeDefined());
        const link = new URL(editorProps.last!.linkPath!, first.serverUrl);
        const destination = createSessionRouteServerScope({
            id: link.pathname.split('/').at(-1),
            serverId: link.searchParams.get('serverId') ?? undefined,
        }, null, { homeServerIds: [first.id, second.id] });
        expect(destination.serverId).toBe(second.id);
    });

    it('forwards the compact host close and full-surface handoff to the mounted editor', async () => {
        const profile = await upsertServerProfile({ name: 'Handoff test Home', serverUrl: 'https://access-handoff.example.test' });
        credentials.serverId = profile.id;
        const onRequestClose = vi.fn();
        const onOpenFullSurface = vi.fn();

        const screen = await renderScreen(<LiveSessionAccessEditor target={{ serverId: profile.id, sessionId: 'handoff' }}
            presentation="compact" onRequestClose={onRequestClose} onOpenFullSurface={onOpenFullSurface}
            testID="session-access-editor" />);
        await vi.waitFor(() => expect(screen.findByTestId('session-access-editor')).not.toBeNull());

        editorProps.last?.onRequestClose?.();
        editorProps.last?.onOpenFullSurface?.();
        expect(onRequestClose).toHaveBeenCalledTimes(1);
        expect(onOpenFullSurface).toHaveBeenCalledTimes(1);
    });

    it('states an unknown Home instead of holding the compact host on Loading forever', async () => {
        credentials.serverId = '';
        const screen = await renderScreen(<LiveSessionAccessEditor target={{ serverId: 'home-this-device-does-not-address', sessionId: 'scope' }} presentation="compact" testID="session-access-editor" />);
        await vi.waitFor(() => expect(screen.findByTestId('session-access-editor-unknown-home')).not.toBeNull());
        // The editor body — and therefore every privileged detail request it
        // owns — never mounts for a settled non-bound Home. `findByTestId` is
        // not the check: the host element itself carries `testID` as a prop, so
        // it matches whatever this host renders.
        expect(editorLifecycle.mounts).toBe(0);
        expect(screen.findByTestId('session-access-editor-signed-out')).toBeNull();
    });

    it('states a signed-out Home rather than a spinner', async () => {
        const profile = await upsertServerProfile({ name: 'Signed out Home', serverUrl: 'https://access-signed-out.example.test' });
        credentials.serverId = 'a-different-home';
        const screen = await renderScreen(<LiveSessionAccessEditor target={{ serverId: profile.id, sessionId: 'scope' }} presentation="compact" testID="session-access-editor" />);
        await vi.waitFor(() => expect(screen.findByTestId('session-access-editor-signed-out')).not.toBeNull());
        expect(editorLifecycle.mounts).toBe(0);
    });

    it('does not tell a device whose secure storage failed that it signed out', async () => {
        const profile = await upsertServerProfile({ name: 'Unreadable credential Home', serverUrl: 'https://access-unavailable.example.test' });
        credentials.serverId = profile.id;
        credentials.deviceStorageFails = true;
        const screen = await renderScreen(<LiveSessionAccessEditor target={{ serverId: profile.id, sessionId: 'scope' }} presentation="compact" testID="session-access-editor" />);
        await vi.waitFor(() => expect(screen.findByTestId('session-access-editor-home-unavailable')).not.toBeNull());
        expect(screen.findByTestId('session-access-editor-signed-out')).toBeNull();
        expect(editorLifecycle.mounts).toBe(0);
    });

    it('remounts its Account-scoped controller when delimiter-bearing Account and Session identities change', async () => {
        const profile = await upsertServerProfile({ name: 'Identity test Home', serverUrl: 'https://access-identity.example.test' });
        credentials.serverId = profile.id;
        credentials.accountId = 'account:left';

        const screen = await renderScreen(<LiveSessionAccessEditor target={{ serverId: profile.id, sessionId: 'tail' }} presentation="compact" testID="session-access-editor" />);
        await vi.waitFor(() => expect(screen.findByTestId('session-access-editor')).not.toBeNull());
        expect(editorLifecycle.mounts).toBe(1);

        credentials.accountId = 'account';
        credentialMutations.listener?.({
            kind: 'credentials_set',
            serverId: profile.id,
            serverUrl: profile.serverUrl,
        });
        await screen.update(<LiveSessionAccessEditor target={{ serverId: profile.id, sessionId: 'left:tail' }} presentation="compact" testID="session-access-editor" />);

        await vi.waitFor(() => expect(editorLifecycle.mounts).toBe(2));
        expect(editorLifecycle.unmounts).toBe(1);
    });

    it('keeps the mounted editor through a same-Account credential recheck and drops it for a different Account', async () => {
        const profile = await upsertServerProfile({ name: 'Recheck test Home', serverUrl: 'https://access-recheck.example.test' });
        credentials.serverId = profile.id;
        credentials.accountId = 'recheck-account';
        const target = { serverId: profile.id, sessionId: 'recheck' };
        const screen = await renderScreen(<LiveSessionAccessEditor target={target} presentation="compact" testID="session-access-editor" />);
        await vi.waitFor(() => expect(screen.findByTestId('session-access-editor')).not.toBeNull());
        let release: () => void = () => {};
        credentials.hold = new Promise<void>(resolve => { release = resolve; });
        await act(async () => {
            credentialMutations.emitToAll({ kind: 'credentials_set', serverId: profile.id, serverUrl: profile.serverUrl });
        });
        expect(editorLifecycle.unmounts).toBe(0);
        expect(screen.findByTestId('session-access-editor')).not.toBeNull();
        release();
        await vi.waitFor(() => expect(screen.findByTestId('session-access-editor')).not.toBeNull());
        expect(editorLifecycle).toMatchObject({ mounts: 1, unmounts: 0 });
        credentials.hold = null;
        credentials.accountId = 'another-account';
        await act(async () => {
            credentialMutations.emitToAll({ kind: 'credentials_set', serverId: profile.id, serverUrl: profile.serverUrl });
        });
        await vi.waitFor(() => expect(editorLifecycle.mounts).toBe(2));
        expect(editorLifecycle.unmounts).toBe(1);
    });
});
