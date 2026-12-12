import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, renderHook, standardCleanup } from '@/dev/testkit';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { removeServerProfile, upsertServerProfile } from '@/sync/domains/server/serverProfiles';
import { storage } from '@/sync/domains/state/storage';
import { useMcpAddBinding } from './useMcpServerDraft';

const homes: Array<Readonly<{ id: string; serverUrl: string }>> = [];
const credentials = (accountId: string) => ({
    token: `e30.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
});

afterEach(async () => {
    vi.restoreAllMocks();
    standardCleanup();
    for (const home of homes.splice(0)) {
        await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
        await removeServerProfile(home.id);
    }
    storage.setState(storage.getInitialState(), true);
});

async function signedInHome(url: string, accountId: string) {
    const home = await upsertServerProfile({ serverUrl: url });
    homes.push(home);
    expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials(accountId))).toBe(true);
    return home;
}

function holdCredentialRead(serverUrl: string) {
    const release = createDeferred<void>();
    const read = TokenStorage.getCredentialsForServerUrl.bind(TokenStorage);
    vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockImplementation(async (url, options) => {
        if (url === serverUrl) await release.promise;
        return read(url, options);
    });
    return release.resolve;
}

describe('the MCP Add binding across a credential recheck', () => {
    it('keeps the open draft shown but unable to write while the same Account is rechecked, then writes again', async () => {
        const home = await signedInHome('https://mcp-add-binding-same.example.test', 'account-a');
        const scope = { serverId: home.id, accountId: 'account-a' };
        const hook = await renderHook(() => useMcpAddBinding(scope));
        await vi.waitFor(() => expect(hook.getCurrent().current).toBe(true));
        const settle = holdCredentialRead(home.serverUrl);
        await act(async () => {
            expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials('account-a'))).toBe(true);
        });
        expect(hook.getCurrent().isCurrent()).toBe(false);
        await act(async () => { settle(); });
        // The draft that was open writes again once its own Account is current.
        await vi.waitFor(() => expect(hook.getCurrent().isCurrent()).toBe(true));
        expect(hook.getCurrent()).toMatchObject({ displayed: true, current: true });
    });

    it('never shows the draft to a different Account', async () => {
        const home = await signedInHome('https://mcp-add-binding-different.example.test', 'account-a');
        const scope = { serverId: home.id, accountId: 'account-a' };
        const hook = await renderHook(() => useMcpAddBinding(scope));
        await vi.waitFor(() => expect(hook.getCurrent().current).toBe(true));
        await act(async () => {
            expect(await TokenStorage.setCredentialsForServerUrl(home.serverUrl, { serverId: home.id }, credentials('account-b'))).toBe(true);
        });
        await vi.waitFor(() => expect(hook.getCurrent().displayed).toBe(false));
        expect(hook.getCurrent().isCurrent()).toBe(false);
    });

    it('drops the draft when the Account signs out', async () => {
        const home = await signedInHome('https://mcp-add-binding-signed-out.example.test', 'account-a');
        const scope = { serverId: home.id, accountId: 'account-a' };
        const hook = await renderHook(() => useMcpAddBinding(scope));
        await vi.waitFor(() => expect(hook.getCurrent().displayed).toBe(true));
        await act(async () => {
            await TokenStorage.removeCredentialsForServerUrl(home.serverUrl, { serverId: home.id });
        });
        await vi.waitFor(() => expect(hook.getCurrent().displayed).toBe(false));
        expect(hook.getCurrent().isCurrent()).toBe(false);
    });
});
