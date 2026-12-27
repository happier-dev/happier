import { stat } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { connect, type Socket } from 'node:net';
import { dirname } from 'node:path';
import Fastify from 'fastify';
import { afterEach, describe, expect, it } from 'vitest';

import { installHomeIrohIngress } from '@/app/api/irohIngress';

import { openLocalServicePublicRelayIngress } from './relayIngress';

type Seen = Readonly<{ route: string; url: string; host?: string; forwarded?: string; ip: string }>;

/**
 * A Home's real router: an API route, a share route, an Engine.IO-style raw upgrade listener and
 * the API's early ingress hook that fixes `request.ip`.
 */
async function home() {
    const seen: Seen[] = [];
    const upgrades: string[] = [];
    const app = Fastify();
    installHomeIrohIngress(app);
    const record = (route: string) => async (request: { url: string; ip: string; headers: Record<string, unknown> }) => {
        seen.push({ route, url: request.url, host: request.headers.host as string | undefined,
            forwarded: request.headers['x-forwarded-for'] as string | undefined, ip: request.ip });
        return { route };
    };
    app.get('/v1/account/profile', record('api'));
    app.get('/v1/local-services/public/:exposureId/*', record('share'));
    app.get('/v1/local-services/public/:exposureId', record('share'));
    app.options('*', record('api'));
    app.server.on('upgrade', (request: { url?: string }, socket: { destroy(): void }) => {
        upgrades.push(request.url ?? '');
        socket.destroy();
    });
    await app.ready();
    return { app, seen, upgrades };
}

/** The relay's origin is a Unix socket on Linux and macOS and a loopback port on Windows. */
function connectTo(origin: string, onConnect: () => void): Socket {
    const url = new URL(origin);
    return url.protocol === 'unix:'
        ? connect(decodeURIComponent(url.pathname), onConnect)
        : connect(Number(url.port), url.hostname, onConnect);
}

function get(origin: string, path: string, headers: Record<string, string> = {}): Promise<number> {
    return new Promise((resolve, reject) => {
        const req = httpRequest({ createConnection: () => connectTo(origin, () => {}), path, headers },
            (res) => { res.resume(); resolve(res.statusCode ?? 0); });
        req.once('error', reject);
        req.end();
    });
}

function rawRequest(origin: string, text: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const socket = connectTo(origin, () => socket.end(text));
        let body = '';
        socket.on('data', (chunk) => { body += chunk.toString(); });
        socket.once('close', () => resolve(body));
        socket.once('error', reject);
    });
}

const closers: Array<() => Promise<unknown>> = [];
afterEach(async () => { for (const close of closers.splice(0)) await close(); });

async function bound() {
    const { app, seen, upgrades } = await home();
    const ingress = await openLocalServicePublicRelayIngress(app.server);
    closers.push(() => ingress.close(), () => app.close());
    ingress.bind({ exposureId: 'share-1', publicHost: 'quiet-river.trycloudflare.com' });
    return { ingress, seen, upgrades };
}

const prefix = '/v1/local-services/public/share-1';

describe("a share's relay listener", () => {
    it('refuses everything until its share exists', async () => {
        const { app, seen } = await home();
        const ingress = await openLocalServicePublicRelayIngress(app.server);
        closers.push(() => ingress.close(), () => app.close());
        expect(await get(ingress.url, '/')).toBe(503);
        expect(seen).toEqual([]);
    });

    it("reaches only that share's routes, whatever origin-form path, host or forwarding the visitor sends", async () => {
        const { ingress, seen } = await bound();
        for (const path of ['/', '/v1/account/profile', '/../v1/account/profile', '/%2e%2e/%2E%2E/v1/account/profile',
            '/v1/local-services/public/share-2/x', `${prefix}/app.js?x=1`, prefix]) {
            expect(await get(ingress.url, path, { host: 'home.example.test', 'x-forwarded-for': '203.0.113.9',
                'cf-connecting-ip': '198.51.100.7' })).toBe(200);
        }
        expect(seen.map((entry) => entry.route)).toEqual(Array(7).fill('share'));
        expect(seen.map((entry) => entry.url)).toEqual([
            `${prefix}/`, `${prefix}/v1/account/profile`, `${prefix}/../v1/account/profile`, `${prefix}/%2e%2e/%2E%2E/v1/account/profile`,
            `${prefix}/v1/local-services/public/share-2/x`, `${prefix}${prefix}/app.js?x=1`, `${prefix}${prefix}`,
        ]);
        expect(new Set(seen.map((entry) => entry.host))).toEqual(new Set(['quiet-river.trycloudflare.com']));
        // The visitor's address reaches request.ip (rate limits, logs, the share's bucket); forwarding headers don't.
        expect(seen.every((entry) => entry.forwarded === undefined && entry.ip === '198.51.100.7')).toBe(true);
    });

    it('refuses absolute-form, authority-form, asterisk and scheme-relative targets before routing', async () => {
        const { ingress, seen } = await bound();
        for (const line of [
            'GET http://home.example.test/v1/account/profile HTTP/1.1',
            'GET //home.example.test/v1/account/profile HTTP/1.1',
            'GET /\\home.example.test/v1/account/profile HTTP/1.1',
            'OPTIONS * HTTP/1.1',
            'CONNECT home.example.test:443 HTTP/1.1',
        ]) {
            const response = await rawRequest(ingress.url, `${line}\r\nHost: home.example.test\r\nConnection: close\r\n\r\n`);
            expect(response).not.toMatch(/^HTTP\/1\.1 200/u);
        }
        expect(seen).toEqual([]);
    });

    it('labels a visitor without a usable address as unattributed relay traffic, never loopback', async () => {
        const { ingress, seen } = await bound();
        await get(ingress.url, '/', { 'cf-connecting-ip': 'not-an-address' });
        await get(ingress.url, '/');
        expect(seen.map((entry) => entry.ip)).toEqual(['relay', 'relay']);
    });

    it("hands upgrades to the Home only on the share's path, so Socket.IO's path never matches", async () => {
        const { ingress, upgrades } = await bound();
        await rawRequest(ingress.url, 'GET /v1/updates/?EIO=4&transport=websocket HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
        await rawRequest(ingress.url, 'GET //v1/updates/?EIO=4&transport=websocket HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n');
        expect(upgrades).toEqual([`${prefix}/v1/updates/?EIO=4&transport=websocket`]);
    });

    it.skipIf(process.platform === 'win32')('listens on a Unix socket in a private directory that is removed on close', async () => {
        const { app } = await home();
        const ingress = await openLocalServicePublicRelayIngress(app.server);
        closers.push(() => app.close());
        expect(ingress.url).toMatch(/^unix:\//u);
        const dir = dirname(decodeURIComponent(new URL(ingress.url).pathname));
        expect((await stat(dir)).mode & 0o777).toBe(0o700);
        ingress.bind({ exposureId: 'share-1', publicHost: 'quiet-river.trycloudflare.com' });
        await ingress.close();
        await expect(stat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
        await expect(get(ingress.url, '/')).rejects.toThrow();
    });

    it('listens on loopback only on Windows, with the same share-only routing, and stops listening on close', async () => {
        const { app, seen } = await home();
        const ingress = await openLocalServicePublicRelayIngress(app.server, 'win32');
        closers.push(() => app.close());
        const origin = new URL(ingress.url);
        expect(origin.protocol).toBe('http:');
        expect(origin.hostname).toBe('127.0.0.1');
        ingress.bind({ exposureId: 'share-1', publicHost: 'quiet-river.trycloudflare.com' });
        expect(await get(ingress.url, '/v1/account/profile')).toBe(200);
        expect(seen.map((entry) => [entry.route, entry.url])).toEqual([['share', `${prefix}/v1/account/profile`]]);
        await ingress.close();
        await expect(get(ingress.url, '/')).rejects.toThrow();
    });
});
