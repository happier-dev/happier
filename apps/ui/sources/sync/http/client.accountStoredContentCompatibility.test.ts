import {
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
    PLUGIN_DATA_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { REQUEST_ORIGIN_HEADER } from '@happier-dev/protocol/telemetryRequestOrigin';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TokenStorage } from '@/auth/storage/tokenStorage';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';
import { resetRuntimeFetch, setRuntimeFetch } from '@/utils/system/runtimeFetch';
import { resetServerReachabilitySupervisors } from '@/sync/runtime/connectivity/serverReachabilitySupervisorPool';

describe('serverFetch account-stored-content compatibility', () => {
    afterEach(async () => {
        await resetServerReachabilitySupervisors();
        resetRuntimeFetch();
        vi.restoreAllMocks();
    });

    it('loads the public Supporters wall without sending Home headers', async () => {
        const wall = { schemaVersion: 1, generatedAt: '2026-12-09', total: 1, entries: [{ number: 1 }] };
        const runtimeFetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
            Response.json(wall));
        await upsertAndActivateServer({ serverUrl: 'https://server.example', name: 'Compatibility Home' });
        setRuntimeFetch(runtimeFetch);
        const { fetchSupportersWall, SUPPORTERS_WALL_URL } = await import('@/sync/api/supporters/fetchSupportersWall');

        await expect(fetchSupportersWall()).resolves.toEqual(wall);

        const request = runtimeFetch.mock.calls.find(([url]) => url === SUPPORTERS_WALL_URL);
        expect(request).toBeDefined();
        const headers = new Headers(request?.[1]?.headers);
        expect(Array.from(headers.keys()).filter((name) => name.startsWith('x-happier-'))).toEqual([]);
        expect(headers.has('authorization')).toBe(false);
    });

    it('strips Home headers while preserving public request headers on another origin', async () => {
        const url = 'https://public.example/doc.json';
        const runtimeFetch = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) =>
            Response.json({}));
        await upsertAndActivateServer({ serverUrl: 'https://server.example', name: 'Compatibility Home' });
        setRuntimeFetch(runtimeFetch);
        const { serverFetch } = await import('./client');

        await serverFetch(url, {
            headers: {
                accept: 'application/json',
                'x-happier-account-stored-content-protocol': '3',
                [REQUEST_ORIGIN_HEADER]: 'caller-supplied-home-origin',
            },
        }, { includeAuth: false, retry: 'none' });

        const request = runtimeFetch.mock.calls.find(([input]) => input === url);
        expect(request).toBeDefined();
        const headers = new Headers(request?.[1]?.headers);
        expect(Array.from(headers.keys()).filter((name) => name.startsWith('x-happier-'))).toEqual([]);
        expect(headers.get('accept')).toBe('application/json');
    });

    it('keeps the feature bootstrap header-free and advertises cumulative V4 before and after discovery', async () => {
        const runtimeFetch = vi.fn(async (
            _input: RequestInfo | URL,
            _init?: RequestInit,
        ) => new Response('{}', { status: 200 }));
        await upsertAndActivateServer({ serverUrl: 'https://server.example', name: 'Compatibility Home' });
        vi.spyOn(TokenStorage, 'getCredentialsForServerUrl').mockResolvedValue({ token: createAccountTokenForTests('compatibility-account') });
        setRuntimeFetch(runtimeFetch);

        const {
            recordAccountStoredContentServerRequirements,
            withAccountStoredContentCompatibilityRequestDeclaration,
        } = await import('./accountStoredContentCompatibility');
        const { serverFetch } = await import('./client');

        await serverFetch('/v2/account/settings', {
            method: 'POST',
            headers: {
                'content-type': 'application/json',
                'x-happier-account-stored-content-protocol': '3',
            },
            body: JSON.stringify({ content: null, expectedVersion: 0 }),
        }, { retry: 'none' });

        let init = runtimeFetch.mock.calls.at(-1)?.[1] ?? {};
        let headers = new Headers(init.headers);
        expect(headers.get('x-happier-account-stored-content-protocol')).toBe(
            String(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION.protocolVersion),
        );

        await serverFetch('/v1/features', {
            headers: {
                'x-happier-account-stored-content-protocol': '3',
            },
        }, {
            includeAuth: false,
            retry: 'none',
        });

        init = runtimeFetch.mock.calls.at(-1)?.[1] ?? {};
        headers = new Headers(init.headers);
        expect(headers.has('x-happier-account-stored-content-protocol')).toBe(false);

        recordAccountStoredContentServerRequirements({
            serverUrl: 'https://server.example',
            requirements: {
                v: 1,
                minimumProtocolVersion: 2,
                currentProtocolVersion: 3,
                declarationTransport: 'http-header-and-socket-auth-v1',
            },
        });
        await serverFetch('/v1/machines', {
            headers: { 'x-caller-header': 'kept' },
        }, { retry: 'none' });

        init = runtimeFetch.mock.calls.at(-1)?.[1] ?? {};
        headers = new Headers(init.headers);
        expect(headers.get('x-happier-account-stored-content-protocol')).toBe(
            String(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION.protocolVersion),
        );
        expect(headers.get('x-caller-header')).toBe('kept');

        await serverFetch('/v1/plugins/data/ui-query',
            withAccountStoredContentCompatibilityRequestDeclaration({
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
            }, PLUGIN_DATA_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
            { includeAuth: false, retry: 'none' },
        );

        init = runtimeFetch.mock.calls.at(-1)?.[1] ?? {};
        headers = new Headers(init.headers);
        expect(headers.get('x-happier-account-stored-content-protocol')).toBe('3');
    });
});
