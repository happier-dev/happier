import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';

import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { openLocalWorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import { createDeferred } from '@/testkit/async/deferred';
import { startCollaboraHolder } from '../../../../../../../packages/plugins/office-editor/src/collaboraHolder';
import { createLocalServicePublicPreviewServerRoutes } from './routes';

const digits = (text: string) => new TextEncoder().encode(text);
const read = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

describe('Office holder over the daemon-owned connector', () => {
    it.each([
        { requesterAccountId: 'owner', change: 'none', lastSave: 'saved' },
        { requesterAccountId: 'guest', change: 'access withdrawal', lastSave: 'refused' },
        { requesterAccountId: 'guest', change: 'an outside symlink replacement', lastSave: 'refused' },
    ])('reports $lastSave to the $requesterAccountId after $change and connector exit', async ({ requesterAccountId, change, lastSave }) => {
        const operation = new AbortController();
        const daemon = new AbortController();
        const { promise: settled, resolve: loseConnector } = createDeferred<{ reason: 'connector_exited' }>();
        const noHome = vi.fn(async () => { throw new Error('Unexpected Home request'); });
        const routeUrl = 'https://fixture.tailnet.test';
        let localOrigin = '';
        let signal: AbortSignal | undefined;
        const routes = createLocalServicePublicPreviewServerRoutes({
            token: 'fixture', accountId: 'owner', http: { post: noHome, delete: noHome },
            temporary: {
                machineId: 'machine_1', signal: daemon.signal, isEnabled: () => true,
                readDocumentMaxTtlMs: () => 120_000,
                acquire: noHome, inspect: async () => ({ kind: 'available' }),
                async open(_provider, origin) {
                    localOrigin = origin.url;
                    return { kind: 'ready', handle: {
                        route: { url: routeUrl, audience: 'tailnet', testOnly: true },
                        settled, async stop() { return { reason: 'stopped_by_request' }; },
                    } };
                },
            },
        });
        const original = digits('opened from the admitted file');
        const root = await mkdtemp(join(tmpdir(), 'office-holder-checkout-'));
        onTestFinished(() => rm(root, { recursive: true, force: true }));
        const workspace = join(root, 'workspace');
        const relative = 'Private.docx';
        const destination = join(workspace, relative);
        const outside = join(root, 'outside.docx');
        await mkdir(workspace);
        await writeFile(destination, original);
        await writeFile(outside, 'outside edition');
        const checkout = await openLocalWorktreeCheckout({ rootPath: workspace, accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
        if (!checkout) throw new Error('The fixture checkout could not open');
        let head = { revision: 'original', sha256: digest(original) };
        let current = true;
        const vendor = 'https://editor.fixture.test';
        const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
        const { n, e } = keys.publicKey.export({ format: 'jwk' });
        const modulus = Buffer.from(n!, 'base64url').toString('base64');
        const exponent = Buffer.from(e!, 'base64url').toString('base64');
        const discovery = '<wopi-discovery><net-zone><app>' +
            '<action name="edit" ext="docx" urlsrc="' + vendor + '/browser/cool.html?"/>' +
            '</app></net-zone><proof-key modulus="' + modulus + '" exponent="' + exponent +
            '" oldmodulus="' + modulus + '" oldexponent="' + exponent + '"/></wopi-discovery>';
        let holder: Awaited<ReturnType<typeof startCollaboraHolder>> | undefined;
        try {
            holder = await startCollaboraHolder({
                review: { server: vendor, title: 'Private.docx', format: 'docx', parentOrigin: 'https://app.fixture.test',
                    requester: { id: requesterAccountId, name: requesterAccountId }, ownerId: 'owner' },
                requestDiscovery: async () => new Response(discovery),
                lifetime: operation.signal, opened: { bytes: original, head },
                isRequesterCurrent: () => current,
                async write(bytes, expected) {
                    expect(expected).toEqual(head);
                    const result = await checkout.replaceFile({
                        path: relative, bytes, expectedHash: expected.sha256, finishOnCancel: true,
                    });
                    if (!result.success) return { ok: false, reason: result.errorCode };
                    head = { revision: 'saved', sha256: result.hash };
                    return { ok: true, head };
                },
                async publish(port) {
                    const published = await routes.publishDocumentListener!({
                        requesterAccountId, port, signal: operation.signal,
                    });
                    signal = published.signal;
                    return published;
                },
            });
            const source = new URL(holder.launch.editorUrl).searchParams.get('WOPISrc')!;
            const accessToken = holder.launch.form.access_token;
            // Substitute only the connector transport. The actual holder authenticates and handles the WOPI request.
            const request = (path: '' | '/contents', form?: { method: 'LOCK' | 'PUT'; body?: string; timestamp?: string }) => {
                const external = new URL(source + path);
                external.searchParams.set('access_token', accessToken);
                const ticks = BigInt(Date.now()) * 10_000n + 621355968000000000n;
                const token = Buffer.from(accessToken);
                const url = Buffer.from(external.href.toUpperCase());
                const framed = Buffer.alloc(20 + token.length + url.length);
                framed.writeUInt32BE(token.length);
                token.copy(framed, 4);
                framed.writeUInt32BE(url.length, 4 + token.length);
                url.copy(framed, 8 + token.length);
                framed.writeUInt32BE(8, 8 + token.length + url.length);
                framed.writeBigInt64BE(ticks, 12 + token.length + url.length);
                const headers = {
                    'x-wopi-timestamp': String(ticks),
                    'x-wopi-proof': sign('sha256', framed, keys.privateKey).toString('base64'),
                    ...(form && { 'x-wopi-override': form.method, 'x-wopi-lock': 'fixture-lock' }),
                    ...(form?.timestamp && { 'x-cool-wopi-timestamp': form.timestamp }),
                };
                return fetch(new URL(external.pathname + external.search, localOrigin), {
                    method: form ? 'POST' : 'GET', headers, body: form?.body,
                });
            };
            expect(new URL(source).origin).toBe(routeUrl);
            expect((await fetch(new URL('/', localOrigin))).status).toBe(404);
            expect((await fetch(new URL('/wopi/files/wrong/contents', localOrigin))).status).toBe(404);
            expect(await (await request('/contents')).text()).toBe(read(original));
            const metadata = await (await request('')).json();
            expect(metadata).toMatchObject({ UserId: requesterAccountId, OwnerId: 'owner', Version: head.revision });
            expect((await request('', { method: 'LOCK' })).status).toBe(200);
            const saved = await request('/contents', { method: 'PUT', body: 'last saved', timestamp: metadata.LastModifiedTime });
            expect(saved.status).toBe(200);
            expect(await readFile(destination, 'utf8')).toBe('last saved');
            if (change !== 'none') {
                if (change === 'access withdrawal') {
                    current = false;
                } else {
                    await unlink(destination);
                    await symlink(outside, destination, 'file');
                }
                const { LastModifiedTime } = await saved.json();
                const refused = await request('/contents', { method: 'PUT', body: 'refused', timestamp: LastModifiedTime });
                expect(refused.status).toBe(change === 'access withdrawal' ? 403 : 503);
                expect(await readFile(destination, 'utf8')).toBe(change === 'access withdrawal' ? 'last saved' : 'outside edition');
            }
            expect(await readFile(outside, 'utf8')).toBe('outside edition');

            const holderEnded = createDeferred<void>();
            signal!.addEventListener('abort', () => holderEnded.resolve(), { once: true });
            loseConnector({ reason: 'connector_exited' });
            await holderEnded.promise;
            expect(signal!.reason).toBe('connector_exited');
            const outcome = await holder.settled;
            expect(outcome).toEqual({ kind: 'stopped', edition: head, lastSave });
            expect(JSON.stringify(outcome)).not.toContain(routeUrl);
            await holder.close();
            await expect(request('/contents')).rejects.toThrow();
            expect(noHome).not.toHaveBeenCalled();
        } finally {
            await holder?.close();
            operation.abort();
            daemon.abort();
        }
    });
});
