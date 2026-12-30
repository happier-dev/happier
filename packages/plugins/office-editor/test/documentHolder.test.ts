import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';

import { startDocumentHolder } from '../src/documentHolder';

it('gives an editor adapter the admitted edition and keeps its final response on the published route', async () => {
    const owner = new AbortController();
    const route = new AbortController();
    const external = 'https://fixture.ts.net/editor';
    const encode = (value: string) => new TextEncoder().encode(value);
    const opened = encode('opened');
    const changed = encode('last change');
    const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    const initial = { revision: 'opened', sha256: sha256(opened) };
    const saved = { revision: 'saved', sha256: sha256(changed) };
    let current = initial;
    let localOrigin = '';
    let released: () => void = () => {};
    const closed = new Promise<void>(resolve => { released = resolve; });

    const onRead = vi.fn();
    const holder = await startDocumentHolder({
        onRead,
        opened: { bytes: opened, head: initial },
        lifetime: owner.signal,
        isRequesterCurrent: () => !owner.signal.aborted,
        async write(bytes, expected) {
            expect(expected).toEqual(initial);
            expect(bytes).toEqual(changed);
            current = saved;
            return { ok: true, head: saved };
        },
        async publish(port) {
            localOrigin = `http://127.0.0.1:${port}`;
            return { url: external, signal: route.signal, expiresAt: 12345, close: async () => { released(); } };
        },
    }, ({ routeUrl, documentId, expiresAt, document }) => {
        const documentUrl = new URL(`${routeUrl.pathname}/${documentId}`, routeUrl.origin);
        return {
            launch: { documentUrl, expiresAt },
            async handle(request) {
                if (request.url !== documentUrl.href) return new Response(null, { status: 404 });
                if (request.method === 'GET') return new Response(new Uint8Array(document.snapshot().bytes));
                const result = await document.save(new Uint8Array(await request.arrayBuffer()));
                return Response.json({ accepted: result.ok });
            },
        };
    });
    try {
        expect(holder.launch.expiresAt).toBe(12345);
        const url = localOrigin + holder.launch.documentUrl.pathname;
        expect((await fetch(`${url}/other`)).status).toBe(404);
        expect(onRead).not.toHaveBeenCalled();
        const get = await fetch(url);
        expect(new Uint8Array(await get.arrayBuffer())).toEqual(opened);
        expect((await fetch(url)).status).toBe(200);
        expect(onRead).toHaveBeenCalledOnce();
        const put = await fetch(url, { method: 'POST', body: changed });
        await expect(put.json()).resolves.toEqual({ accepted: true });
        expect(current).toEqual(saved);
        expect(owner.signal.aborted).toBe(false);
        route.abort();
        await closed;
        expect(await holder.settled).toEqual({ kind: 'stopped', edition: saved, lastSave: 'saved' });
        await expect(fetch(url)).rejects.toThrow();
    } finally { await holder.close(); }
});
