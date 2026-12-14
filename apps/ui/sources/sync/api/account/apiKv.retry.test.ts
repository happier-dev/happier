import { afterEach, describe, expect, it, vi } from 'vitest';

const runtimeFetchSpy = vi.hoisted(() => vi.fn());

vi.mock('@/utils/system/runtimeFetch', () => {
    // Named first so the getter's `this` is this object, not vi.mock's Partial<unknown> factory type.
    const mocked = {
        runtimeFetch: (...args: unknown[]) => runtimeFetchSpy(...args),
        get runtimeFetchManualResponse() { return this.runtimeFetch; },
    };
    return mocked;
});

import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';

import { encodeBase64 } from '@/encryption/base64';
import { encodeUTF8 } from '@/encryption/text';

function buildTokenWithSub(sub: string): string {
    const payload = encodeBase64(encodeUTF8(JSON.stringify({ sub })), 'base64');
    return `hdr.${payload}.sig`;
}

describe('apiKv retry modes', () => {
    afterEach(async () => {
        const { resetServerReachabilitySupervisors } = await import('@/sync/runtime/connectivity/serverReachabilitySupervisorPool');
        await resetServerReachabilitySupervisors();
        const { stopAllEndpointSupervisorsForTests } = await import('@/sync/runtime/connectivity/endpointSupervisorPool');
        await stopAllEndpointSupervisorsForTests();
        runtimeFetchSpy.mockReset();
        vi.resetModules();
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it('joins identical KV reads until an acknowledged write, then reads the new value independently', async () => {
        const { kvBulkGet, kvMutate } = await import('./apiKv');
        const credentials: AuthCredentials = { token: buildTokenWithSub('kv-account') };
        const before = { key: 'a', value: 'old', version: 1 };
        const after = { key: 'a', value: 'new', version: 2 };
        let row = before;
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        let onIssued!: () => void;
        const issued = new Promise<void>(resolve => { onIssued = resolve; });
        const reads: Array<typeof before> = [];
        const request = async (path: string) => {
            if (path === '/v1/kv') {
                row = after;
                return Response.json({ success: true, results: [{ key: row.key, version: row.version }] });
            }
            const captured = row;
            reads.push(captured);
            if (captured === before) {
                onIssued();
                await held;
            }
            return Response.json({ values: [captured] });
        };
        const options = { request, retry: 'none' } as const;
        const first = kvBulkGet(credentials, ['a'], options);
        const duplicate = kvBulkGet(credentials, ['a'], options);
        try {
            await issued;
            await kvMutate(credentials, [{ key: 'a', value: after.value, version: before.version }], options);
            await expect(kvBulkGet(credentials, ['a'], options)).resolves.toEqual({ values: [after] });
        } finally { release(); }
        await expect(Promise.all([first, duplicate])).resolves.toEqual([{ values: [before] }, { values: [before] }]);
        expect(reads).toEqual([before, after]);
    });

    it('does not retry kvList when retry mode is none', async () => {
        vi.useFakeTimers();
        vi.spyOn(Math, 'random').mockReturnValue(0);

        await upsertAndActivateServer({ serverUrl: 'https://server.example.test', scope: 'device' });
        runtimeFetchSpy.mockImplementation(async (url: unknown) => {
            const href = String(url ?? '');
            if (href.endsWith('/health')) return new Response('{}', { status: 200 });
            if (href.includes('/v1/auth/ping')) return new Response('{}', { status: 200 });
            if (href.includes('/v1/kv')) return new Response('nope', { status: 500 });
            throw new Error(`Unexpected runtimeFetch URL: ${href}`);
        });

        const { kvList } = await import('./apiKv');

        const credentials: AuthCredentials = {
            token: buildTokenWithSub('server-test'),
            secret: encodeBase64(new Uint8Array(32).fill(1), 'base64url'),
        };

        const promise = (kvList as unknown as (credentials: AuthCredentials, params: any) => Promise<unknown>)(
            credentials,
            { prefix: 'todo.', limit: 10, retry: 'none' },
        );

        const assertion = expect(promise).rejects.toThrow();
        await vi.runAllTimersAsync();
        await assertion;

        const listCalls = runtimeFetchSpy.mock.calls.filter(([callUrl]) => String(callUrl ?? '').includes('/v1/kv'));
        expect(listCalls).toHaveLength(1);
    });
});
