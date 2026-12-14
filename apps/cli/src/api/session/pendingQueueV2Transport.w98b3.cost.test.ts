import axios from '@/api/client/credentialAxios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import {
    listPendingQueueV2LocalIdsFromServer,
    listPendingQueueV2ProviderDeliveryLocalIdsFromServer,
    listPendingQueueV2ResetStartDemands,
} from './pendingQueueV2Transport';

describe('W98B-3 pendingQueueV2Transport ?projection=localIds & old-server compatibility', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('requests ?projection=localIds and keeps its coalescing key isolated from concurrent full-snapshot readers', async () => {
        const urls: string[] = [];
        let releaseLocalIds!: () => void;
        let releaseFull!: () => void;
        const localIdsGate = new Promise<void>((resolve) => {
            releaseLocalIds = resolve;
        });
        const fullGate = new Promise<void>((resolve) => {
            releaseFull = resolve;
        });

        vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            urls.push(url);
            if (url.includes('projection=localIds')) {
                await localIdsGate;
                return {
                    status: 200,
                    data: {
                        pending: [{ localId: 'local-a' }, { localId: 'local-b' }],
                    },
                };
            }
            await fullGate;
            return {
                status: 200,
                data: {
                    pending: [
                        {
                            localId: 'local-a',
                            status: 'queued',
                            deliveryState: null,
                            recipient: null,
                            deliveryStatus: { status: 'delivering', detail: 'awaiting_acceptance' },
                            requestedAction: {
                                v: 1,
                                kind: 'reset_start',
                                reset: {
                                    source: { kind: 'session', sessionId: 'src-1', localId: 'src-local-1' },
                                    target: { kind: 'session', sessionId: 'sess-iso-1' },
                                },
                            },
                            content: { t: 'encrypted', c: 'ciphertext-payload' },
                        },
                    ],
                },
            };
        });

        // Two concurrent localIds calls coalesce into 1 projected GET, while a concurrent
        // full-snapshot caller issues its own full GET so it is never poisoned by omitted fields.
        const pLocal1 = listPendingQueueV2LocalIdsFromServer({ token: 'tok-iso', sessionId: 'sess-iso-1' });
        const pLocal2 = listPendingQueueV2LocalIdsFromServer({ token: 'tok-iso', sessionId: 'sess-iso-1' });
        const pFull1 = listPendingQueueV2ProviderDeliveryLocalIdsFromServer({ token: 'tok-iso', sessionId: 'sess-iso-1' });
        const pFull2 = listPendingQueueV2ResetStartDemands({ token: 'tok-iso', sessionId: 'sess-iso-1' });

        releaseLocalIds();
        releaseFull();

        const [ids1, ids2, deliveringIds] = await Promise.all([pLocal1, pLocal2, pFull1]);
        await pFull2;

        expect(ids1).toEqual(['local-a', 'local-b']);
        expect(ids2).toEqual(['local-a', 'local-b']);
        expect(deliveringIds).toEqual(['local-a']);
        expect(urls).toHaveLength(2);
        expect(urls[0]).toMatch(/\/v2\/sessions\/sess-iso-1\/pending\?projection=localIds$/);
        expect(urls[1]).toMatch(/\/v2\/sessions\/sess-iso-1\/pending$/);
    });

    it('handles an older server that ignores ?projection=localIds and returns full pending objects with 0 extra requests', async () => {
        const getSpy = vi.spyOn(axios, 'get').mockResolvedValueOnce({
            status: 200,
            data: {
                pending: [
                    {
                        localId: 'legacy-1',
                        content: { t: 'encrypted', c: 'X'.repeat(32_768) },
                        status: 'queued',
                        position: 0,
                    },
                    {
                        localId: 'legacy-2',
                        content: { t: 'encrypted', c: 'Y'.repeat(32_768) },
                        status: 'queued',
                        position: 1,
                    },
                ],
            },
        });

        const localIds = await listPendingQueueV2LocalIdsFromServer({
            token: 'tok-legacy-200',
            sessionId: 'sess-legacy-200',
        });

        expect(localIds).toEqual(['legacy-1', 'legacy-2']);
        expect(getSpy).toHaveBeenCalledTimes(1);
        expect(String(getSpy.mock.calls[0]?.[0])).toMatch(/\/v2\/sessions\/sess-legacy-200\/pending\?projection=localIds$/);
    });

    it('transparently falls back to legacy GET without projection when an older server rejects ?projection=localIds with HTTP 400', async () => {
        const urls: string[] = [];
        vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            urls.push(url);
            if (url.includes('projection=localIds')) {
                const err = new Error('Request failed with status code 400') as Error & {
                    response?: { status: number; data: { error: string } };
                };
                err.response = { status: 400, data: { error: 'invalid-params' } };
                throw err;
            }
            return {
                status: 200,
                data: {
                    pending: [
                        { localId: 'fallback-1', content: { t: 'encrypted', c: 'Z'.repeat(1024) } },
                        { localId: 'fallback-2', content: { t: 'encrypted', c: 'W'.repeat(1024) } },
                    ],
                },
            };
        });

        const localIds = await listPendingQueueV2LocalIdsFromServer({
            token: 'tok-legacy-400',
            sessionId: 'sess-legacy-400',
        });

        expect(localIds).toEqual(['fallback-1', 'fallback-2']);
        expect(urls).toHaveLength(2);
        expect(urls[0]).toMatch(/\/v2\/sessions\/sess-legacy-400\/pending\?projection=localIds$/);
        expect(urls[1]).toMatch(/\/v2\/sessions\/sess-legacy-400\/pending$/);
    });

    it.each([
        { label: '401 Unauthorized', status: 401, data: { error: 'Unauthorized' } },
        { label: '403 Forbidden', status: 403, data: { error: 'forbidden' } },
        { label: '404 Not Found', status: 404, data: { error: 'session-not-found' } },
        { label: '500 Internal', status: 500, data: { error: 'internal' } },
        {
            label: '403 session_access_authentication_required',
            status: 403,
            data: { error: 'session_access_authentication_required' },
        },
        {
            label: '503 session_access_authentication_unavailable',
            status: 503,
            data: { error: 'session_access_authentication_unavailable' },
        },
    ])('does NOT fall back or swallow $label errors', async ({ status, data }) => {
        const urls: string[] = [];
        vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
            urls.push(url);
            const err = new Error(`HTTP ${status}`) as Error & {
                response?: { status: number; data: Record<string, unknown> };
            };
            err.response = { status, data };
            throw err;
        });

        await expect(
            listPendingQueueV2LocalIdsFromServer({
                token: 'tok-err',
                sessionId: `sess-err-${status}`,
            }),
        ).rejects.toBeDefined();

        expect(urls).toHaveLength(1);
        expect(urls[0]).toMatch(/\?projection=localIds$/);
    });
});
