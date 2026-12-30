import { afterEach, describe, expect, it, vi } from 'vitest';

import { encodeBase64StoredJsonContentEnvelope } from '@/sync/encryption/base64StoredJsonContent';
import { createAccountTokenForTests } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createPlainAccountEncryptionCurrentnessFixture } from '@/dev/testkit/fixtures/accountEncryptionCurrentness';
import { resetRuntimeFetch } from '@/utils/system/runtimeFetch';
import type { ServerFetch } from '@/sync/http/client';
import { REQUESTER_MACHINE_NOTICE_PREFIX, requesterMachineNoticeKey } from '@happier-dev/protocol/machines/managed/requesterMachineNotice';
import { dispatchKvBatchUpdate, dispatchKvFeedChanges } from '@/sync/engine/socket/kvUpdateDispatcher';
import { observeRequesterMachineNotices } from './requesterMachineNotice';

vi.mock('@/components/machines/managed/requesterDisclosureNotice', async (importOriginal) => ({
    ...await importOriginal<typeof import('@/components/machines/managed/requesterDisclosureNotice')>(),
    presentRequesterMachineNotice: vi.fn(),
}));

const plain = (value: unknown) => encodeBase64StoredJsonContentEnvelope({ t: 'plain', v: value });
const currentness = createPlainAccountEncryptionCurrentnessFixture();

describe('observeRequesterMachineNotices pagination (B3A) and cross-key stability (B1 Root 3)', () => {
    afterEach(() => {
        vi.clearAllMocks();
        resetRuntimeFetch();
    });

    it('stops after 1 GET /v1/kv page when items.length < limit instead of fetching an empty 2nd page', async () => {
        const credentials = { token: createAccountTokenForTests('notice-page-short') };
        const kvListCalls: URL[] = [];
        const request: ServerFetch = async (path) => {
            const url = new URL(path, 'https://notice-short.test');
            if (url.pathname === '/v1/account/encryption/currentness') return Response.json(currentness);
            if (url.pathname === '/v1/kv') {
                kvListCalls.push(url);
                return Response.json({
                    items: url.searchParams.has('afterKey')
                        ? []
                        : [{ key: requesterMachineNoticeKey('machine-1'), value: plain(true), version: 1 }],
                });
            }
            return Response.json({}, { status: 404 });
        };
        const dispose = observeRequesterMachineNotices({
            serverId: 'server-short',
            serverIdentityId: 'server-short',
            credentials,
            request,
            accountLifetime: { scope: { serverId: 'server-short', accountId: 'notice-page-short' }, isCurrent: () => true, isReleased: () => false, onRetire: () => ({ dispose: () => {} }) },
            resolveAccountEncryption: async () => ({ accountMode: 'plain' as const, encryption: null }),
        });
        try {
            await vi.waitFor(() => expect(kvListCalls).toHaveLength(1));
            await new Promise(resolve => setTimeout(resolve, 40));
            expect(kvListCalls).toHaveLength(1);
            expect(kvListCalls[0]!.searchParams.has('afterKey')).toBe(false);
            expect(kvListCalls[0]!.searchParams.get('prefix')).toBe(REQUESTER_MACHINE_NOTICE_PREFIX);
            expect(kvListCalls[0]!.searchParams.get('limit')).toBe('100');
        } finally {
            dispose();
        }
    });

    it('continues paginating to page 2 when page 1 returns a full page (items.length === limit)', async () => {
        const credentials = { token: createAccountTokenForTests('notice-page-full') };
        const kvListCalls: URL[] = [];
        const page1Items = Array.from({ length: 100 }, (_, index) => ({
            key: requesterMachineNoticeKey(`machine-${String(index).padStart(3, '0')}`),
            value: plain(true),
            version: 1,
        }));
        const page2Items = [{
            key: requesterMachineNoticeKey('machine-100'),
            value: plain(true),
            version: 1,
        }];
        const request: ServerFetch = async (path) => {
            const url = new URL(path, 'https://notice-full.test');
            if (url.pathname === '/v1/account/encryption/currentness') return Response.json(currentness);
            if (url.pathname === '/v1/kv') {
                kvListCalls.push(url);
                const afterKey = url.searchParams.get('afterKey');
                return Response.json({
                    items: afterKey === null ? page1Items : afterKey === page1Items[99]!.key ? page2Items : [],
                });
            }
            return Response.json({}, { status: 404 });
        };
        const dispose = observeRequesterMachineNotices({
            serverId: 'server-full',
            serverIdentityId: 'server-full',
            credentials,
            request,
            accountLifetime: { scope: { serverId: 'server-full', accountId: 'notice-page-full' }, isCurrent: () => true, isReleased: () => false, onRetire: () => ({ dispose: () => {} }) },
            resolveAccountEncryption: async () => ({ accountMode: 'plain' as const, encryption: null }),
        });
        try {
            await vi.waitFor(() => expect(kvListCalls).toHaveLength(2));
            await new Promise(resolve => setTimeout(resolve, 40));
            expect(kvListCalls).toHaveLength(2);
            expect(kvListCalls[1]!.searchParams.get('afterKey')).toBe(page1Items[99]!.key);
        } finally {
            dispose();
        }
    });

    it('does not re-fetch already-claimed notices on unrelated workspace:tabs:v1 writes or coalesced feed hints, and borrows readBorrowedAccountEncryptionCurrentness', async () => {
        const credentials = { token: createAccountTokenForTests('notice-no-cross-key') };
        const noticeKey = requesterMachineNoticeKey('machine-claimed');
        const bulkReads: string[][] = [];
        let directCurrentnessCalls = 0;
        let borrowedCurrentnessCalls = 0;
        let kvListCalls = 0;
        const request: ServerFetch = async (path, init) => {
            const url = new URL(path, 'https://notice-cross.test');
            if (url.pathname === '/v1/account/encryption/currentness') {
                directCurrentnessCalls += 1;
                return Response.json(currentness);
            }
            if (url.pathname === '/v1/kv') {
                kvListCalls += 1;
                return Response.json({ items: [{ key: noticeKey, value: plain(true), version: 2 }] });
            }
            if (url.pathname === '/v1/kv/bulk') {
                const body = JSON.parse(String(init?.body)) as { keys: string[] };
                bulkReads.push(body.keys);
                return Response.json({ values: [{ key: noticeKey, value: plain(true), version: 2 }] });
            }
            return Response.json({}, { status: 404 });
        };
        const dispose = observeRequesterMachineNotices({
            serverId: 'server-cross',
            serverIdentityId: 'server-cross',
            credentials,
            request,
            accountLifetime: { scope: { serverId: 'server-cross', accountId: 'notice-no-cross-key' }, isCurrent: () => true, isReleased: () => false, onRetire: () => ({ dispose: () => {} }) },
            resolveAccountEncryption: async () => ({ accountMode: 'plain' as const, encryption: null }),
            readBorrowedAccountEncryptionCurrentness: async () => {
                borrowedCurrentnessCalls += 1;
                return currentness;
            },
        });
        try {
            await vi.waitFor(() => expect(kvListCalls).toBe(1));
            await new Promise(resolve => setTimeout(resolve, 40));
            expect(borrowedCurrentnessCalls).toBe(1);
            expect(directCurrentnessCalls).toBe(0);
            expect(bulkReads).toEqual([]);

            // Unrelated workspace:tabs:v1 socket push must never touch notices.
            await dispatchKvBatchUpdate({
                kvUpdate: { changes: [{ key: 'workspace:tabs:v1', value: null, version: 5 }] },
                credentials, cursor: 10, shouldContinue: () => true,
            });
            // Even if a coalesced /v2/changes KV row re-lists the already-claimed notice key alongside workspace:tabs:v1:
            dispatchKvFeedChanges({ credentials, keys: [noticeKey, 'workspace:tabs:v1'], cursor: 11 });
            await new Promise(resolve => setTimeout(resolve, 40));
            expect(bulkReads).toEqual([]);

            // A brand-new machine's notice key MUST still be read via borrowed currentness without hitting direct HTTP currentness.
            const freshKey = requesterMachineNoticeKey('machine-brand-new');
            dispatchKvFeedChanges({ credentials, keys: [freshKey], cursor: 12 });
            await vi.waitFor(() => expect(bulkReads).toEqual([[freshKey]]));
            expect(directCurrentnessCalls).toBe(0);
            expect(borrowedCurrentnessCalls).toBe(2);
        } finally {
            dispose();
        }
    });
});
