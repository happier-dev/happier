import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { startCollaboraHolder } from '../src/collaboraHolder';

async function openHolder() {
    const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const { n, e } = keys.publicKey.export({ format: 'jwk' });
    const [modulus, exponent] = [n!, e!].map(value => Buffer.from(value, 'base64url').toString('base64'));
    const discovery = '<wopi-discovery><net-zone><app><action name="edit" ext="docx" urlsrc="https://code.tail.test/browser/tag/cool.html?"/>' +
        '</app></net-zone><proof-key modulus="' + modulus + '" exponent="' + exponent + '" oldmodulus="' + modulus +
        '" oldexponent="' + exponent + '"/></wopi-discovery>';
    const encode = (text: string) => new TextEncoder().encode(text);
    const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
    const opened = encode('original');
    const changed = 'new draft';
    const retry = 'new draft (different bytes)';
    const initial = { revision: 'opened', sha256: digest(opened) };
    const accepted = { revision: 'saved', sha256: digest(encode(changed)) };
    const retried = { revision: 'retried', sha256: digest(encode(retry)) };
    let stored = { head: initial, bytes: opened };
    const write = vi.fn(async (bytes: Uint8Array, expected: typeof initial) => {
        if (expected.revision !== stored.head.revision) {
            return { ok: false as const, reason: 'version_mismatch', recovery: { id: 'existing-stage' } };
        }
        const head = expected.revision === initial.revision ? accepted : retried;
        expect(digest(bytes)).toBe(head.sha256);
        stored = { head, bytes };
        return { ok: true as const, head };
    });
    let localOrigin = '';
    const lifetime = new AbortController();
    const route = new AbortController();
    const close = vi.fn(async () => { route.abort(); });
    const holder = await startCollaboraHolder({
        review: {
            server: 'https://code.tail.test/',
            format: 'docx',
            title: 'Result.docx',
            requester: { id: 'guest', name: 'Guest' },
            ownerId: 'owner',
            parentOrigin: 'https://app.test',
        },
        opened: { bytes: opened, head: initial },
        lifetime: lifetime.signal,
        isRequesterCurrent: () => !lifetime.signal.aborted,
        write,
        requestDiscovery: async (url, options) => {
            expect(url).toBe('https://code.tail.test/hosting/discovery');
            expect(options.redirect).toBe('error');
            return new Response(discovery);
        },
        async publish(port) {
            localOrigin = 'http://127.0.0.1:' + port;
            return { url: 'https://machine.tail.test/', expiresAt: 12345, signal: route.signal, close };
        },
    });
    const source = new URL(holder.launch.editorUrl).searchParams.get('WOPISrc')!;
    expect(new URL(source).origin).toBe('https://machine.tail.test');
    const accessToken = holder.launch.form.access_token;
    const request = (path: string, options?: {
        override: 'LOCK' | 'UNLOCK' | 'PUT' | 'PUT_RELATIVE' | 'RENAME_FILE'; name?: string; lock?: string; body?: string; timestamp?: string; exit?: true;
    }, signedOrigin = 'https://machine.tail.test', suppliedToken = accessToken) => {
        const external = new URL(source + path + '?access_token=' + suppliedToken);
        const signedUrl = signedOrigin + external.pathname + external.search;
        const ticks = BigInt(Date.now()) * 10_000n + 621355968000000000n;
        const token = Buffer.from(accessToken);
        const url = Buffer.from(signedUrl.toUpperCase());
        const framed = Buffer.alloc(20 + token.length + url.length);
        framed.writeUInt32BE(token.length);
        token.copy(framed, 4);
        framed.writeUInt32BE(url.length, 4 + token.length);
        url.copy(framed, 8 + token.length);
        framed.writeUInt32BE(8, 8 + token.length + url.length);
        framed.writeBigInt64BE(ticks, 12 + token.length + url.length);
        const headers = {
            'x-forwarded-host': new URL(signedOrigin).host,
            'x-wopi-timestamp': String(ticks),
            'x-wopi-proof': sign('sha256', framed, keys.privateKey).toString('base64'),
            ...(options ? { 'x-wopi-override': options.override } : {}),
            ...(options?.name ? { 'x-wopi-suggestedtarget': options.name, 'x-wopi-requestedname': options.name } : {}),
            ...(options?.lock ? { 'x-wopi-lock': options.lock } : {}),
            ...(options?.exit ? { 'x-cool-wopi-isexitsave': 'true' } : {}),
            ...(options?.timestamp ? { 'x-cool-wopi-timestamp': options.timestamp } : {}),
        };
        return fetch(localOrigin + external.pathname + external.search, {
            method: options ? 'POST' : 'GET', headers, body: options?.body,
        });
    };
    return { accepted, changed, close, encode, holder, initial, localOrigin, request, retried, retry, route, write,
        stored: () => stored, setStored: (head: typeof initial) => { stored = { ...stored, head }; } };
}

const lock = 'code-lock';
const acquire = { override: 'LOCK', lock } as const;
const unlock = { override: 'UNLOCK', lock } as const;
const put = { override: 'PUT', lock } as const;

it('authenticates WOPI locks and completes a clean close only on matching UNLOCK', async () => {
    const { close, holder, initial, localOrigin, request, write } = await openHolder();
    try {
        expect(await (await request('')).json()).toMatchObject({ UserId: 'guest', OwnerId: 'owner', SupportsLocks: true });
        expect((await request('', acquire, 'https://other.tail.test')).status).toBe(500);
        expect((await request('', acquire, 'https://machine.tail.test', 'wrong')).status).toBe(401);
        const unlocked = await request('', unlock);
        expect(unlocked.status).toBe(409);
        expect(unlocked.headers.get('x-wopi-lock')).toBe('');
        expect((await request('', { override: 'LOCK' })).status).toBe(400);
        expect((await request('', acquire)).status).toBe(200);
        expect((await request('', acquire)).status).toBe(200);
        for (const override of ['LOCK', 'UNLOCK'] as const) {
            const mismatch = await request('', { override, lock: 'another-lock' });
            expect(mismatch.status).toBe(409);
            expect(mismatch.headers.get('x-wopi-lock')).toBe(lock);
        }
        expect((await request('', unlock, 'https://other.tail.test')).status).toBe(500);
        expect(await Promise.race([holder.settled, Promise.resolve('active')])).toBe('active');
        expect((await request('', unlock)).status).toBe(200);
        expect(await holder.settled).toEqual({ kind: 'unchanged', edition: initial });
        expect((await request('', acquire)).headers.get('x-wopi-lock')).toBe('');
        expect(write).not.toHaveBeenCalled();
    } finally {
        await holder.close();
    }
    await expect(fetch(localOrigin)).rejects.toThrow();
    expect(close).toHaveBeenCalledTimes(1);
});

it('keeps accepted WOPI editions ordered and waits for UNLOCK after exit PutFile', async () => {
    const { accepted, changed, encode, holder, initial, request, retried, retry, stored, write } = await openHolder();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now());
    try {
        const metadata = await request('');
        expect(metadata.status).toBe(200);
        const opened = await metadata.json();
        expect(opened).toMatchObject({ Version: initial.revision, LastModifiedTime: expect.any(String) });
        expect((await request('/elsewhere')).status).toBe(404);
        expect((await request('/contents', undefined, 'https://other.tail.test')).status).toBe(500);
        await expect((await request('/contents')).text()).resolves.toBe('original');
        expect((await request('', acquire)).status).toBe(200);
        const lockMismatch = await request('/contents', { ...put, lock: 'wrong', body: changed, timestamp: opened.LastModifiedTime });
        expect(lockMismatch.status).toBe(409);
        expect(lockMismatch.headers.get('x-wopi-lock')).toBe(lock);
        expect(write).not.toHaveBeenCalled();

        const firstSave = await request('/contents', { ...put, body: changed, timestamp: opened.LastModifiedTime, exit: true });
        expect(firstSave.status).toBe(200);
        const saved = await firstSave.json();
        expect(Date.parse(saved.LastModifiedTime)).toBeGreaterThan(Date.parse(opened.LastModifiedTime));
        expect(stored()).toEqual({ head: accepted, bytes: encode(changed) });
        expect(await Promise.race([holder.settled, Promise.resolve('active')])).toBe('active');

        const current = await (await request('')).json();
        expect(current).toMatchObject({ Version: accepted.revision, LastModifiedTime: saved.LastModifiedTime });
        await expect((await request('/contents')).text()).resolves.toBe(changed);
        const repeat = await request('/contents', { ...put, body: retry });
        expect(repeat.status).toBe(200);
        const committed = await repeat.json();
        expect(Date.parse(committed.LastModifiedTime)).toBeGreaterThan(Date.parse(current.LastModifiedTime));
        expect(write.mock.calls).toEqual([[encode(changed), initial], [encode(retry), accepted]]);
        expect(stored()).toEqual({ head: retried, bytes: encode(retry) });
        expect((await request('', unlock)).status).toBe(200);
        expect(await holder.settled).toEqual({ kind: 'saved', edition: retried });
        await expect((await request('/contents')).text()).resolves.toBe(retry);
    } finally {
        clock.mockRestore();
        await holder.close();
    }
});

it.each(['UNLOCK', 'route retirement'] as const)('reports the guarded refusal at %s with the last accepted edition', async end => {
    const { accepted, changed, holder, request, retry, route, setStored, stored, write } = await openHolder();
    try {
        const initial = await (await request('')).json();
        expect((await request('', acquire)).status).toBe(200);
        const firstSave = await request('/contents', { ...put, body: changed, timestamp: initial.LastModifiedTime });
        expect(firstSave.status).toBe(200);
        const saved = await firstSave.json();
        setStored({ revision: 'changed-by-someone-else', sha256: 'unrelated' });
        const stale = await request('/contents', { ...put, body: retry, timestamp: saved.LastModifiedTime });
        expect(stale.status).toBe(409);
        const forced = await request('/contents', { ...put, body: changed });
        expect(forced.status).toBe(409);
        await expect(forced.json()).resolves.toEqual({ COOLStatusCode: 1010 });
        expect(write).toHaveBeenLastCalledWith(new TextEncoder().encode(changed), accepted);
        expect(stored().head.revision).toBe('changed-by-someone-else');
        if (end === 'UNLOCK') {
            expect((await request('', unlock)).status).toBe(200);
        } else {
            route.abort();
        }
        const ending = end === 'UNLOCK'
            ? { kind: 'refused', code: 'version_mismatch' }
            : { kind: 'stopped', lastSave: 'refused' };
        expect(await holder.settled).toMatchObject({ ...ending, edition: accepted, recovery: { id: 'existing-stage' } });
    } finally {
        await holder.close();
    }
});

it('refuses editor Save As and rename without changing the open document', async () => {
    const { holder, initial, request, stored, write } = await openHolder();
    try {
        expect((await request('', acquire)).status).toBe(200);
        expect((await request('', { override: 'PUT_RELATIVE', lock, name: 'copy.docx', body: 'copy' })).status).toBe(405);
        expect((await request('', { override: 'RENAME_FILE', lock, name: 'renamed.docx' })).status).toBe(405);
        expect(stored().head).toEqual(initial);
        expect(write).not.toHaveBeenCalled();
    } finally {
        await holder.close();
    }
});
