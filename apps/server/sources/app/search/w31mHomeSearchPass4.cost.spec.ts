import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MemorySearchQueryV1Schema } from '@happier-dev/protocol/memory/memorySearch';
import { SessionStoredMessageContentSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createPresentUserSessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication.testkit';
import { db } from '@/storage/db';
import * as sessionStoredContent from '@/storage/sessionMachineStoredContent';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { readCanonicalSessionMessagesPage } from './homeSearchCanonicalSessionMessages';
import { openHomeSearchDb } from './homeSearchDb';
import { registerHomeSearchRoutes } from './homeSearchRoutes';
import { createHomeSearchService } from './homeSearchService';
import { readHomeSearchVisibleSessionConstraints } from './readHomeSearchVisibleSessionConstraints';

describe('W31-M Server Home search & FTS Pass 4 cost contracts', () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w31m-server-search-',
            initAuth: false,
            env: { HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only' },
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    it('readCanonicalSessionMessagesPage avoids per-row Zod safeParse while preserving plain/e2ee mode compatibility', async () => {
        const plainAcc = await db.account.create({ data: { publicKey: `w31m-plain-${randomUUID()}`, encryptionMode: 'plain' }, select: { id: true } });
        const e2eeAcc = await db.account.create({ data: { publicKey: `w31m-e2ee-${randomUUID()}`, encryptionMode: 'e2ee' }, select: { id: true } });
        const plainSession = await db.session.create({
            data: { tag: `w31m-p-${randomUUID()}`, accountId: plainAcc.id, metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted' },
            select: { id: true },
        });
        const e2eeSession = await db.session.create({
            data: { tag: `w31m-e-${randomUUID()}`, accountId: e2eeAcc.id, metadata: '{}', encryptionMode: 'e2ee', currentStorageState: 'hosted' },
            select: { id: true },
        });

        await db.sessionMessage.createMany({
            data: Array.from({ length: 90 }, (_, i) => ({
                id: `w31m-msg-${String(i).padStart(4, '0')}`,
                sessionId: i % 3 === 0 ? e2eeSession.id : plainSession.id,
                seq: i + 1,
                localId: `w31m-loc-${i}`,
                messageRole: 'user',
                content: i % 3 === 0
                    ? (i % 6 === 0
                        ? { t: 'encrypted', c: `cipher-${i}` }
                        : { t: 'plain', v: { role: 'user', content: { type: 'text', text: 'must drop mismatched plain in e2ee' } } })
                    : { t: 'plain', v: { role: 'user', content: { type: 'text', text: `plain text ${i}` } } },
            })),
        });

        const safeParseSpy = vi.spyOn(SessionStoredMessageContentSchema, 'safeParse');
        try {
            const page = await readCanonicalSessionMessagesPage({
                sessionIds: [plainSession.id, e2eeSession.id],
                limit: 250,
            });
            // 60 plain + 15 valid encrypted survive; 15 mismatched plain-in-e2ee rows excluded.
            expect(page.messages).toHaveLength(75);
            expect(page.messages.some((m) => m.sessionId === e2eeSession.id && (m.content as { t: string }).t === 'plain')).toBe(false);
            // Previously ran SessionStoredMessageContentSchema.safeParse 90 times per page.
            expect(safeParseSpy).toHaveBeenCalledTimes(0);
        } finally {
            safeParseSpy.mockRestore();
        }
    });

    it('registerHomeSearchRoutes short-circuits project scope and unavailable index before DB visibility lookup and skips redundant service Zod parse', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-w31m-route-'));
        const index = await openHomeSearchDb({ dbPath: join(root, 'search.sqlite') });
        try {
            index.upsert({ id: 'm-1', sessionId: 's-1', seq: 1, createdAtMs: 1, text: 'hello search world' });
            const service = createHomeSearchService({
                db: index,
                homeServerIdentityId: 'srv-home',
                storagePolicy: 'plaintext_only',
            });
            const disabledService = createHomeSearchService({
                db: null,
                homeServerIdentityId: 'srv-home',
                storagePolicy: 'e2ee',
            });

            const resolveVisibleSessions = vi.fn(async () => [{ sessionId: 's-1', maximumSeq: null }]);
            const prepare = vi.fn(async () => {});

            await withAuthenticatedTestApp((app) => registerHomeSearchRoutes(app, {
                service: { ...service, prepare, invalidateAndRebuild: vi.fn() },
                resolveVisibleSessions,
                env: { HAPPIER_FEATURE_SEARCH__ENABLED: '1' },
            }), async (app) => {
                // 1. Project scope must return memory_project_scope_unsupported with 0 visibility/prepare calls.
                const projectRes = await app.inject({
                    method: 'POST',
                    url: '/v1/home/search',
                    headers: { 'x-test-user-id': 'u-1' },
                    payload: {
                        v: 1,
                        query: 'hello',
                        scope: { type: 'project', projectRef: { serverId: 'srv-home', projectKey: 'proj' } },
                        mode: 'auto',
                    },
                });
                expect(projectRes.json()).toMatchObject({ ok: false, errorCode: 'memory_project_scope_unsupported' });
                expect(resolveVisibleSessions).toHaveBeenCalledTimes(0);
                expect(prepare).toHaveBeenCalledTimes(0);

                // 2. Admitted route request must not re-run MemorySearchQueryV1Schema.safeParse inside service.search.
                const querySafeParseSpy = vi.spyOn(MemorySearchQueryV1Schema, 'safeParse');
                try {
                    const okRes = await app.inject({
                        method: 'POST',
                        url: '/v1/home/search',
                        headers: { 'x-test-user-id': 'u-1' },
                        payload: { v: 1, query: 'hello', scope: { type: 'global' }, mode: 'auto' },
                    });
                    expect(okRes.json()).toMatchObject({
                        ok: true,
                        hits: [expect.objectContaining({ sessionId: 's-1' })],
                    });
                    expect(resolveVisibleSessions).toHaveBeenCalledTimes(1);
                    expect(prepare).toHaveBeenCalledTimes(1);
                    expect(querySafeParseSpy).toHaveBeenCalledTimes(0);
                } finally {
                    querySafeParseSpy.mockRestore();
                }
            });

            // 3. Disabled/E2EE home must short-circuit with 0 visibility/prepare calls.
            resolveVisibleSessions.mockClear();
            prepare.mockClear();
            await withAuthenticatedTestApp((app) => registerHomeSearchRoutes(app, {
                service: { ...disabledService, prepare, invalidateAndRebuild: vi.fn() },
                resolveVisibleSessions,
                env: { HAPPIER_FEATURE_SEARCH__ENABLED: '1' },
            }), async (app) => {
                const disabledRes = await app.inject({
                    method: 'POST',
                    url: '/v1/home/search',
                    headers: { 'x-test-user-id': 'u-1' },
                    payload: { v: 1, query: 'hello', scope: { type: 'global' }, mode: 'auto' },
                });
                expect(disabledRes.json()).toMatchObject({ ok: false, errorCode: 'memory_disabled' });
                expect(resolveVisibleSessions).toHaveBeenCalledTimes(0);
                expect(prepare).toHaveBeenCalledTimes(0);
            });
        } finally {
            index.close();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('homeSearchService scans visibleSessions at most once for session-scoped search and avoids redundant Set->Array->Set filtering', async () => {
        const root = await mkdtemp(join(tmpdir(), 'happier-w31m-svc-'));
        const index = await openHomeSearchDb({ dbPath: join(root, 'search.sqlite') });
        try {
            index.upsert({ id: 'm-1', sessionId: 's-1999', seq: 1, createdAtMs: 1, text: 'needle single pass' });
            const service = createHomeSearchService({
                db: index,
                homeServerIdentityId: 'srv-home',
                storagePolicy: 'plaintext_only',
            });
            const visibleSessions = Array.from({ length: 2_000 }, (_, i) => ({
                sessionId: `s-${i}`,
                maximumSeq: null as number | null,
            }));

            const someSpy = vi.spyOn(Array.prototype, 'some');
            const filterSpy = vi.spyOn(Array.prototype, 'filter');
            try {
                const res = service.search(
                    { v: 1, query: 'needle', scope: { type: 'session', sessionId: 's-1999' }, mode: 'auto' },
                    { visibleSessions },
                );
                expect(res).toMatchObject({ ok: true, hits: [expect.objectContaining({ sessionId: 's-1999' })] });
                const scansOfVisible =
                    someSpy.mock.instances.filter((inst) => inst === visibleSessions).length
                    + filterSpy.mock.instances.filter((inst) => inst === visibleSessions).length;
                // Previously called visibleSessions.some(...) AND visibleSessions.filter(...) = 2 scans.
                expect(scansOfVisible).toBeLessThanOrEqual(1);
            } finally {
                someSpy.mockRestore();
                filterSpy.mockRestore();
            }
        } finally {
            index.close();
            await rm(root, { recursive: true, force: true });
        }
    });

    it('readHomeSearchVisibleSessionConstraints skips no-op withSessionContentSelect and decodeSessionStoredContent passes', async () => {
        const acc = await db.account.create({ data: { publicKey: `w31m-vis-${randomUUID()}`, encryptionMode: 'plain' }, select: { id: true } });
        const session = await db.session.create({
            data: { tag: `w31m-vis-${randomUUID()}`, accountId: acc.id, metadata: '{}', encryptionMode: 'plain', currentStorageState: 'hosted' },
            select: { id: true },
        });
        const withSelectSpy = vi.spyOn(sessionStoredContent, 'withSessionContentSelect');
        const decodeSpy = vi.spyOn(sessionStoredContent, 'decodeSessionStoredContent');
        try {
            const constraints = await readHomeSearchVisibleSessionConstraints({
                accountId: acc.id,
                authentication: createPresentUserSessionAccessAuthentication(),
                scope: { type: 'session', sessionId: session.id },
            });
            expect(constraints).toEqual([{ sessionId: session.id, maximumSeq: null }]);
            expect(withSelectSpy).toHaveBeenCalledTimes(0);
            expect(decodeSpy).toHaveBeenCalledTimes(0);
        } finally {
            decodeSpy.mockRestore();
            withSelectSpy.mockRestore();
        }
    });
});
