import Fastify from "fastify";
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { LocalServicePreviewResourceV1 } from "@happier-dev/protocol";
import { LocalServicePublicPreviewCreateFailureV1Schema } from '@happier-dev/protocol/local/services/public/v1';
import { DaemonLocalServicePublicPreviewStatusResponseV1Schema } from '@happier-dev/protocol/local/services/public/v1';
import { encodePlainMachineStoredContent, MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { db } from '@/storage/db';
import * as inTxModule from '@/storage/inTx';

import { installHomeIrohIngress } from "@/app/api/irohIngress";
import { peerMediationGrantSigningEnv } from "@/testkit/env";
import { registerLocalServiceRoutes, type RegisterLocalServiceRoutesOptions } from "./registerRoutes";
import type { LocalServicePreviewTunnelStream } from "@/app/local/services/preview/httpAdapter";

const accessFixture = vi.hoisted(() => ({ sessionOwnerId: 'user_1' }));
afterEach(() => { accessFixture.sessionOwnerId = 'user_1'; });
// Machine target admission reads through a storage-owned SQLite snapshot connection; the mocked database is that snapshot here.
beforeEach(() => {
    vi.spyOn(inTxModule, 'inReadSnapshot').mockImplementation(async (read) => await read(db as unknown as Parameters<typeof read>[0]));
});

// Database boundary only; Machine and Session authorization execute their real owners.
vi.mock("@/storage/db", async () => {
    const { createDbMocks, createDbTransactionMock, inTxPostgresControlStatementMock } = await import("@/app/api/testkit/dbMocks");
    const storage = createDbMocks({ machine: ["findFirst", "findMany"], session: ['findUnique'], teamMembership: ['findFirst'] });
    storage.db.teamMembership.findFirst.mockResolvedValue(null);
    storage.db.machine.findFirst.mockImplementation(async (query: { where: { id: string; accountId: string } }) => (
        query.where.id === "machine_1" && query.where.accountId === "user_1" ? { id: "machine_1" } : null
    ));
    storage.db.machine.findMany.mockImplementation(async (query: { where: { id: { in: string[] } } }) => (
        query.where.id.in.includes('machine_1') ? [{
            id: 'machine_1', kind: 'persistent', accountId: 'user_1',
            account: { status: 'active', encryptionMode: 'plain' },
            metadata: encodePlainMachineStoredContent({}), daemonState: null,
            dataEncryptionKey: Buffer.from(MACHINE_PLAIN_DATA_KEY_MARKER, 'base64'),
            installationId: 'installation_1', active: true, revokedAt: null, replacedByMachineId: null,
            grants: [],
        }] : []
    ));
    storage.db.session.findUnique.mockImplementation(async (query: { where: { id: string } }) => ({
        id: query.where.id, accountId: accessFixture.sessionOwnerId, account: { status: 'active' },
        currentStorageState: 'hosted', grants: [],
    }));
    const state = { ...storage.db, ...inTxPostgresControlStatementMock };
    return { db: createDbTransactionMock(() => state).wrapDb(state) };
});

/**
 * Composed data-plane coverage for the PUBLIC local-service exposure vertical (lane C1, R-4).
 *
 * Every other test on this corridor drives the route handlers directly with a synthetic params
 * bag, which cannot observe the defect S-1 actually exploits: Fastify's router percent-DECODES
 * the proxy wildcard, so `%0d%0a` becomes a real CRLF before any handler runs. These tests
 * therefore register the real composed route stack on a real Fastify instance and inject raw
 * URLs, so `find-my-way`'s decoding, raw target extraction, `proxyLocalServicePreviewHttpRequest`
 * and the raw HTTP/1.1 serializer all run for real.
 *
 * The only faked collaborators are genuine system boundaries: the PMS tunnel (a socket to another
 * machine) and session-access authorization (a database read).
 */

const PREVIEW_PORT = 5173;

const preview: LocalServicePreviewResourceV1 = {
    previewId: "preview_1",
    sessionId: "session_1",
    machineId: "machine_1",
    owner: { kind: "session", id: "session_1" },
    target: { scheme: "http", host: "127.0.0.1", port: PREVIEW_PORT },
    initialPath: { pathname: "/", search: "" },
    display: {
        title: "Vite App",
        addressLabel: `127.0.0.1:${PREVIEW_PORT}`,
    },
    originMode: "host",
};

function publicPreviewEnv(): NodeJS.ProcessEnv {
    return {
        ...peerMediationGrantSigningEnv(),
        NODE_ENV: "test",
        HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__ENABLED: "1",
        HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: "preview.other.test",
        HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ENABLED: "1",
        HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOWED_MODES: "secret_link",
        HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__MAX_TTL_MS: "300000",
        HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_AUDIT_SINK: "1",
        HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__RATE_LIMIT_PROFILE_IDS: "default",
        HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER: "1",
        HAPPIER_FEATURE_MACHINES_TUNNEL_SERVER_ROUTED__ENABLED: "1",
        HAPPIER_FEATURE_MACHINES_TUNNEL_ALLOWED_PORTS: String(PREVIEW_PORT),
        HAPPIER_PUBLIC_SERVER_URL: "https://app.example.test",
        HANDY_MASTER_SECRET: "public-exposure-data-plane-secret",
    } as NodeJS.ProcessEnv;
}

type UpstreamRecorder = Readonly<{ writes: string[] }>;

function createRecordingTunnel(recorder: UpstreamRecorder): LocalServicePreviewTunnelStream {
    let upgrade = false;
    let requestWritten!: () => void;
    const request = new Promise<void>((resolve) => { requestWritten = resolve; });
    return {
        tunnelId: "tunnel_1",
        substreamId: "substream_1",
        write: (bytes) => {
            const chunk = new TextDecoder().decode(bytes);
            recorder.writes.push(chunk);
            upgrade ||= /\r\nupgrade: websocket\r\n/iu.test(chunk);
            requestWritten();
        },
        endWrite: () => undefined,
        read: async function* () {
            await request;
            yield new TextEncoder().encode(upgrade
                ? "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n"
                    + "Sec-WebSocket-Accept: s3pPLMBiTxaQ9kYGzzhZRbK+xOo=\r\n\r\n"
                : "HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok");
        },
        close: () => undefined,
        abort: () => undefined,
    };
}

async function buildPublicPreviewApp(recorder: UpstreamRecorder, env: NodeJS.ProcessEnv = {}) {
    const app = Fastify({ logger: false });
    // The shared bearer preHandler; the public DATA plane is deliberately unauthenticated, so the
    // stub only needs to establish the actor identity the CONTROL routes read.
    (app as unknown as { authenticate: unknown }).authenticate = async (request: { userId?: string; authAuthority?: "present_user" }) => {
        request.userId = "user_1";
        request.authAuthority = "present_user";
    };

    registerLocalServiceRoutes(app as never, {
        env: { ...publicPreviewEnv(), ...env },
        openTunnel: async () => createRecordingTunnel(recorder),
    });
    await app.ready();
    return app;
}

async function createExposure(app: Awaited<ReturnType<typeof buildPublicPreviewApp>>) {
    const registration = await app.inject({
        method: "POST",
        url: "/v1/local-services/preview",
        payload: preview,
    });
    expect(registration.statusCode).toBe(201);

    const created = await app.inject({
        method: "POST",
        url: "/v1/local-services/public",
        payload: {
            machineId: preview.machineId,
            sessionId: preview.sessionId,
            previewId: preview.previewId,
            mode: "secret_link",
            ttlMs: 120_000,
            rateLimitProfileId: "default",
            confirmation: { acknowledged: true },
        },
    });
    return created;
}

describe("public local-service exposure data plane (composed Fastify)", () => {
    it('tells a guest who reloads a page on the share\'s own address that the share has ended', async () => {
        const app = await buildPublicPreviewApp({ writes: [] });
        try {
            const created = (await createExposure(app)).json();
            const url = new URL(created.exposure.publicUrl);
            const reload = (accept: string) => app.inject({ method: 'GET', url: '/dashboard', headers: { host: url.host, accept } });
            expect((await app.inject({ method: 'DELETE', url: `/v1/local-services/public/${created.exposure.exposureId}`,
                payload: { machineId: preview.machineId, sessionId: preview.sessionId, previewId: preview.previewId, exposureId: created.exposure.exposureId } })).statusCode).toBe(200);
            const page = await reload('text/html,*/*;q=0.8');
            expect(page.statusCode).toBe(404);
            expect(page.headers['content-type']).toContain('text/html');
            expect(page.headers['cache-control']).toBe('no-store');
            expect((await reload('application/json')).json()).toMatchObject({ error: 'preview_not_found' });
        } finally { await app.close(); }
    });

    it('returns a typed disabled refusal for status while keeping the public data plane concealed', async () => {
        const recorder = { writes: [] as string[] };
        const app = await buildPublicPreviewApp(recorder, { HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ENABLED: '0' });
        try {
            for (const payload of [{ machineId: preview.machineId }, { machineId: preview.machineId, sessionId: preview.sessionId }]) {
                const status = await app.inject({ method: 'POST', url: '/v1/local-services/public/status', payload });
                expect(status.statusCode).toBe(403);
                expect(LocalServicePublicPreviewCreateFailureV1Schema.parse(status.json())).toEqual({
                    error: 'public_preview_denied', reasonCode: 'public_preview_disabled',
                });
                expect(status.json()).not.toHaveProperty('snapshot');
            }
            for (const method of ['POST', 'DELETE'] as const) {
                const control = await app.inject({ method,
                    url: method === 'POST' ? '/v1/local-services/public' : '/v1/local-services/public/unknown',
                    payload: { machineId: preview.machineId, sessionId: preview.sessionId, previewId: preview.previewId,
                        exposureId: 'unknown', mode: 'secret_link', ttlMs: 60_000 },
                });
                expect(control.statusCode).toBe(403);
                expect(LocalServicePublicPreviewCreateFailureV1Schema.parse(control.json())).toEqual({
                    error: 'public_preview_denied', reasonCode: 'public_preview_disabled',
                });
            }
            const data = await app.inject({ method: 'GET', url: '/v1/local-services/public/unknown/index.html' });
            expect(data.statusCode).toBe(404);
            expect(recorder.writes).toHaveLength(0);
        } finally { await app.close(); }
    });

    it('reads Machine-only public status with no registered private previews and refuses an unknown Machine', async () => {
        const app = await buildPublicPreviewApp({ writes: [] });
        try {
            vi.mocked(db.machine.findMany).mockClear();
            vi.mocked(db.session.findUnique).mockClear();
            const status = await app.inject({ method: 'POST', url: '/v1/local-services/public/status',
                payload: { machineId: preview.machineId } });
            expect(status.statusCode).toBe(200);
            expect(DaemonLocalServicePublicPreviewStatusResponseV1Schema.parse(status.json())).toMatchObject({
                protocolVersion: 1, snapshot: { machineId: preview.machineId, refreshState: 'idle', exposures: [] },
            });
            expect(db.machine.findMany).toHaveBeenCalledTimes(1);
            expect(db.session.findUnique).not.toHaveBeenCalled();
            const denied = await app.inject({ method: 'POST', url: '/v1/local-services/public/status',
                payload: { machineId: 'unknown-machine' } });
            expect(denied.statusCode).toBe(403);
            expect(denied.json()).not.toHaveProperty('snapshot');
        } finally { await app.close(); }
    });

    it('reads populated Machine-only public status without changing the Session-scoped response', async () => {
        const app = await buildPublicPreviewApp({ writes: [] });
        try {
            const created = await createExposure(app);
            expect(created.statusCode).toBe(201);
            const status = await app.inject({ method: 'POST', url: '/v1/local-services/public/status',
                payload: { machineId: preview.machineId } });
            expect(status.statusCode).toBe(200);
            const parsed = DaemonLocalServicePublicPreviewStatusResponseV1Schema.parse(status.json());
            expect(parsed.snapshot.exposures).toEqual([created.json().exposure]);
            expect(parsed.snapshot).not.toHaveProperty('sessionId');
            const scoped = await app.inject({ method: 'POST', url: '/v1/local-services/public/status',
                payload: { machineId: preview.machineId, sessionId: preview.sessionId, previewId: preview.previewId } });
            expect(scoped.statusCode).toBe(200);
            expect(DaemonLocalServicePublicPreviewStatusResponseV1Schema.parse(scoped.json()).snapshot.exposures)
                .toEqual(parsed.snapshot.exposures);
            // Machine custody does not grant access to another actor's Session URLs.
            accessFixture.sessionOwnerId = 'another-account';
            const hidden = await app.inject({ method: 'POST', url: '/v1/local-services/public/status',
                payload: { machineId: preview.machineId } });
            expect(hidden.statusCode).toBe(200);
            expect(DaemonLocalServicePublicPreviewStatusResponseV1Schema.parse(hidden.json()).snapshot.exposures).toEqual([]);
        } finally { await app.close(); }
    });

    it('reports an unavailable durable audit sink as availability failure without creating an exposure', async () => {
        const scratch = await mkdtemp(join(tmpdir(), 'happier-fx89-audit-'));
        const parentFile = join(scratch, 'not-a-directory');
        await writeFile(parentFile, 'occupied');
        const app = await buildPublicPreviewApp({ writes: [] }, {
            HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__AUDIT_SINK: 'jsonl_file',
            HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__AUDIT_LOG_PATH: join(parentFile, 'audit.jsonl'),
            HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_AUDIT_SINK: '0',
        });
        try {
            const created = await createExposure(app);
            expect(created.statusCode).toBe(503);
            expect(created.json()).toEqual({ error: 'public_preview_unavailable', reasonCode: 'audit_sink_unavailable' });
            expect(LocalServicePublicPreviewCreateFailureV1Schema.safeParse(created.json()).success).toBe(true);
            const status = await app.inject({ method: 'POST', url: '/v1/local-services/public/status',
                payload: { machineId: preview.machineId, sessionId: preview.sessionId, previewId: preview.previewId } });
            expect(status.statusCode).toBe(200);
            expect(status.json().snapshot.exposures).toEqual([]);
        } finally {
            await app.close();
            await rm(scratch, { recursive: true, force: true });
        }
    });

    it("mints the exposure on an isolated per-exposure origin, never the API origin", async () => {
        const recorder: UpstreamRecorder = { writes: [] };
        const app = await buildPublicPreviewApp(recorder);
        try {
            const created = await createExposure(app);
            expect(created.statusCode).toBe(201);
            const body = created.json() as { exposure: { publicUrl: string; exposureId: string } };
            const origin = new URL(body.exposure.publicUrl).origin;

            expect(origin).not.toBe("https://app.example.test");
            expect(origin).toMatch(/^https:\/\/[a-z0-9-]+\.preview\.other\.test$/u);
            expect(origin).toContain(
                body.exposure.exposureId.toLowerCase().replace(/[^a-z0-9-]+/gu, "-").slice(0, 63),
            );
        } finally {
            await app.close();
        }
    });

    it("does not smuggle a second upstream request when the router decodes %0d%0a in the proxy path", async () => {
        const recorder: UpstreamRecorder = { writes: [] };
        const app = await buildPublicPreviewApp(recorder);
        try {
            const created = await createExposure(app);
            expect(created.statusCode).toBe(201);
            const { exposure } = created.json() as {
                exposure: { exposureId: string; publicUrl: string };
            };
            const publicUrl = new URL(exposure.publicUrl);
            const publicToken = publicUrl.searchParams.get("publicToken");
            expect(typeof publicToken).toBe("string");

            // The URL->cookie exchange. Its `Location` is the second CRLF-terminated sink.
            const exchanged = await app.inject({
                method: "GET",
                url: `/v1/local-services/public/${exposure.exposureId}/foo%0d%0aX-Injected:%20yes%0d%0a%0d%0aGET%20/admin%20HTTP/1.1?publicToken=${encodeURIComponent(publicToken ?? "")}`,
                headers: { host: publicUrl.host },
            });
            expect(exchanged.statusCode).toBe(303);
            const location = exchanged.headers.location;
            expect(typeof location).toBe("string");
            expect(String(location)).not.toMatch(/[\r\n]/u);

            const setCookie = String(exchanged.headers["set-cookie"] ?? "").split(";")[0] ?? "";
            expect(setCookie).toContain("happier_public_token=");

            // The data-plane request. Its raw HTTP/1.1 request line is the first sink.
            const proxied = await app.inject({
                method: "GET",
                url: String(location),
                headers: { host: publicUrl.host, cookie: setCookie },
            });
            expect(proxied.statusCode).toBe(200);

            const upstream = recorder.writes.join("");
            expect(upstream.length).toBeGreaterThan(0);
            // Exactly one request line and no injected header, including native chunked framing.
            expect(upstream.split("\r\n").filter((line) => /\sHTTP\/1\.1$/u.test(line))).toHaveLength(1);
            expect(upstream).not.toMatch(/\r\nX-Injected:/u);
            expect(upstream.split("\r\n")[0]).toBe(
                "GET /foo%0d%0aX-Injected:%20yes%0d%0a%0d%0aGET%20/admin%20HTTP/1.1 HTTP/1.1",
            );
        } finally {
            await app.close();
        }
    });

    it("keeps the public data plane 404 when the exposure feature gate is off", async () => {
        const recorder: UpstreamRecorder = { writes: [] };
        const app = Fastify({ logger: false });
        // The shared bearer preHandler establishes the verified CONTROL-route principal.
        (app as unknown as { authenticate: unknown }).authenticate = async (request: { userId?: string; authAuthority?: "present_user" }) => {
            request.userId = "user_1";
            request.authAuthority = "present_user";
        };
        registerLocalServiceRoutes(app as never, {
            // DEC-7: default configuration keeps public preview disabled.
            env: { NODE_ENV: "test" } as NodeJS.ProcessEnv,
            authorizeSessionAccess: async () => true,
            openTunnel: async () => createRecordingTunnel(recorder),
        });
        await app.ready();
        try {
            const response = await app.inject({
                method: "GET",
                url: "/v1/local-services/public/any_exposure/index.html",
            });
            expect(response.statusCode).toBe(404);
            expect(recorder.writes).toHaveLength(0);
        } finally {
            await app.close();
        }
    });
});

/** Raw HTTP/1.1 over the share relay's own socket, as cloudflared would deliver a visitor's request. */
function sendThroughRelay(socketPath: string, text: string): Promise<string> {
    return new Promise((resolve, reject) => {
        const socket = connect(socketPath, () => socket.write(text));
        let response = '';
        socket.on('data', (chunk) => { response += chunk.toString(); });
        socket.once('close', () => resolve(response));
        socket.once('error', reject);
    });
}

describe.skipIf(process.platform === 'win32')('a share from a Home without a public address (composed Fastify, stand-in cloudflared)', () => {
    it("exposes only the share's routes through its quick tunnel and lets a secret-link visitor reach the dev server", async () => {
        // Cloudflare at the process boundary: records its arguments, announces a tunnel, runs until stopped.
        const scratch = await mkdtemp(join(tmpdir(), 'happier-relay-composed-'));
        const argsFile = join(scratch, 'args');
        const cloudflared = join(scratch, 'cloudflared');
        await writeFile(cloudflared, `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\n`
            + `echo '2026-12-14T00:00:00Z INF |  https://stand-in.trycloudflare.com  |' >&2\n`
            + `echo '2026-12-14T00:00:01Z INF Registered tunnel connection connIndex=0' >&2\nexec sleep 600\n`, { mode: 0o755 });
        const recorder: UpstreamRecorder = { writes: [] };
        const app = Fastify({ logger: false });
        installHomeIrohIngress(app as never);
        (app as unknown as { authenticate: unknown }).authenticate = async (request: { userId?: string; authAuthority?: "present_user" }) => {
            request.userId = "user_1";
            request.authAuthority = "present_user";
        };
        const reached: string[] = [];
        app.addHook('onRequest', async (request) => { reached.push(request.routeOptions.url ?? '(no route)'); });
        // A Home API route the tunnel must never reach.
        app.get('/v1/account/profile', async () => ({ leaked: true }));
        const upgrades: string[] = [];
        app.server.on('upgrade', (request: { url?: string }) => { upgrades.push(request.url ?? ''); });
        registerLocalServiceRoutes(app as never, {
            env: { ...publicPreviewEnv(), HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: '' },
            openTunnel: async () => createRecordingTunnel(recorder),
            resolveCloudflared: async () => ({ ok: true, executablePath: cloudflared }),
        });
        await app.ready();
        try {
            const created = await createExposure(app);
            expect(created.statusCode).toBe(201);
            const exposureId = created.json().exposure.exposureId as string;
            const link = new URL(created.json().exposure.publicUrl as string);
            expect(link.origin).toBe('https://stand-in.trycloudflare.com');
            expect(link.pathname).toBe('/');
            const args = (await readFile(argsFile, 'utf8')).trim().split('\n');
            const config = JSON.parse(await readFile(args[args.indexOf('--config') + 1], 'utf8')) as { ingress: Array<{ service: string }> };
            const socketPath = config.ingress[0].service.replace(/^unix:/u, '');
            const send = (line: string, headers = 'Connection: close\r\n') => sendThroughRelay(socketPath,
                `${line}\r\nHost: stand-in.trycloudflare.com\r\ncf-connecting-ip: 198.51.100.7\r\n${headers}\r\n`);

            reached.length = 0;
            for (const line of ['GET /../v1/account/profile HTTP/1.1', 'GET /%2e%2e/%2E%2E/v1/account/profile HTTP/1.1',
                'GET //v1/account/profile HTTP/1.1', 'GET https://home.example.test/v1/account/profile HTTP/1.1',
                `DELETE /v1/local-services/public/${exposureId} HTTP/1.1`, 'POST /v1/local-services/public/status HTTP/1.1',
                'GET /%2fv1/account/profile HTTP/1.1', 'GET /%5cv1/account/profile HTTP/1.1', 'GET /a//v1/account/profile HTTP/1.1']) {
                expect(await send(line)).not.toMatch(/^HTTP\/1\.1 2/u);
            }
            for (const path of ['/socket.io/?EIO=4&transport=websocket', '/v1/updates/?EIO=4&transport=websocket']) {
                await send(`GET ${path} HTTP/1.1`, 'Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n'
                    + 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n');
            }
            const ownRoutes = new Set(['/v1/local-services/public/:exposureId/*']);
            expect(reached.filter((route) => !ownRoutes.has(route))).toEqual([]);
            expect(upgrades.filter((url) => !url.startsWith(`/v1/local-services/public/${exposureId}/`))).toEqual([]);
            expect(recorder.writes).toEqual([]);

            // The relay's Home route prefix is private to the relay.
            const target = '/folder/../asset%2fpart?x=a%20b&a=1&b=2&a=3&flag&&publicTokenHint=app&empty=';
            const exchanged = await send(`GET ${target}&%70ublicToken=${encodeURIComponent(link.searchParams.get('publicToken') ?? '')} HTTP/1.1`);
            expect(exchanged).toMatch(/^HTTP\/1\.1 303/u);
            expect.soft(/\r\nlocation: ([^\r]*)/iu.exec(exchanged)?.[1]).toBe(target);
            const setCookie = /\r\nset-cookie: ([^\r]*)/iu.exec(exchanged)?.[1] ?? '';
            expect(setCookie).toMatch(/; Path=\/(;|$)/u);
            expect(setCookie).toMatch(/; Secure/u);
            // An encoded scheme-relative path cannot turn the token redirect into another host.
            const probe = await send(`GET /%2F%2Fevil.example?publicToken=${encodeURIComponent(link.searchParams.get('publicToken') ?? '')} HTTP/1.1`);
            const probeLocation = /\r\nlocation: ([^\r]*)/iu.exec(probe)?.[1] ?? '';
            expect(probeLocation.startsWith('//')).toBe(false);
            expect(probeLocation).not.toContain('publicToken');
            const page = await send(`GET ${target}&publicToken=&%70ublicToken= HTTP/1.1`, `Cookie: ${setCookie.split(';')[0]}\r\nConnection: close\r\n`);
            expect(page).toMatch(/^HTTP\/1\.1 200/u);
            expect(page.endsWith('\r\n\r\nok')).toBe(true);
            expect.soft(recorder.writes.join('').split('\r\n')[0]).toBe(`GET ${target} HTTP/1.1`);

            const socketTarget = '/folder/../socket%2fpart?x=a%20b&a=1&b=2&a=3&flag&&empty=';
            const upgraded = await send(`GET ${socketTarget}&publicToken=&%70ublicToken= HTTP/1.1`,
                `Cookie: ${setCookie.split(';')[0]}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n`
                + 'Sec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n');
            expect.soft(recorder.writes.at(-1)?.split('\r\n')[0]).toBe(`GET ${socketTarget} HTTP/1.1`);
            expect(upgraded).toMatch(/^HTTP\/1\.1 101/u);

            const homeExchange = await app.inject({ method: 'POST', url: `/v1/local-services/public-access/${exposureId}/exchange`,
                payload: { publicToken: link.searchParams.get('publicToken') } });
            expect(homeExchange.statusCode).toBe(404);

            // The dev server owns /exchange on its share's origin, including the POST body.
            const applicationBody = '{"item":"preview"}';
            const posted = await send('POST /exchange HTTP/1.1', `Cookie: ${setCookie.split(';')[0]}\r\n`
                + `Content-Type: application/json\r\nContent-Length: ${Buffer.byteLength(applicationBody)}\r\nConnection: close\r\n`
                + `\r\n${applicationBody}`);
            expect(posted).toMatch(/^HTTP\/1\.1 200/u);
            expect(recorder.writes.join('')).toMatch(/POST \/exchange HTTP\/1\.1\r\n/u);
            expect(recorder.writes.join('')).toContain(applicationBody);

            // Stopping the share ends its tunnel, and the socket's private directory goes with it.
            const revoked = await app.inject({ method: 'DELETE', url: `/v1/local-services/public/${exposureId}`,
                payload: { machineId: preview.machineId, sessionId: preview.sessionId, previewId: preview.previewId, exposureId } });
            expect(revoked.statusCode).toBeLessThan(300);
            await vi.waitFor(() => { expect(existsSync(dirname(socketPath))).toBe(false); });
        } finally {
            await app.close();
            await rm(scratch, { recursive: true, force: true });
        }
    });

    it('reserves capacity while the quick tunnel starts and releases it after a failed start', async () => {
        const scratch = await mkdtemp(join(tmpdir(), 'happier-relay-refused-'));
        const started = join(scratch, 'started');
        const cloudflared = join(scratch, 'cloudflared');
        await writeFile(cloudflared, `#!/bin/sh\ntouch '${started}'\n`
            + `echo '2026-12-14T00:00:00Z INF |  https://stand-in.trycloudflare.com  |' >&2\n`
            + `echo '2026-12-14T00:00:01Z INF Registered tunnel connection connIndex=0' >&2\nexec sleep 600\n`, { mode: 0o755 });
        let release!: () => void;
        const held = new Promise<void>(resolve => { release = resolve; });
        let entered!: () => void;
        const starting = new Promise<void>(resolve => { entered = resolve; });
        const resolveCloudflared = vi.fn<NonNullable<RegisterLocalServiceRoutesOptions['resolveCloudflared']>>(
            async () => ({ ok: true, executablePath: cloudflared }),
        )
            .mockImplementationOnce(async () => {
                entered();
                await held;
                return { ok: false as const, errorCode: 'cloudflared_setup_required' as const };
            });
        const app = Fastify({ logger: false });
        installHomeIrohIngress(app as never);
        (app as unknown as { authenticate: unknown }).authenticate = async (request: { userId?: string; authAuthority?: "present_user" }) => {
            request.userId = "user_1";
            request.authAuthority = "present_user";
        };
        registerLocalServiceRoutes(app as never, {
            env: { ...publicPreviewEnv(), HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: '',
                HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__MAX_CONCURRENT_EXPOSURES: '1' },
            openTunnel: async () => createRecordingTunnel({ writes: [] }),
            resolveCloudflared,
        });
        await app.ready();
        try {
            expect((await app.inject({ method: 'POST', url: '/v1/local-services/preview', payload: preview })).statusCode).toBe(201);
            const create = (rateLimitProfileId = 'default') => app.inject({
                method: 'POST', url: '/v1/local-services/public', payload: {
                    machineId: preview.machineId, sessionId: preview.sessionId, previewId: preview.previewId, mode: 'secret_link',
                    ttlMs: 120_000, rateLimitProfileId, confirmation: { acknowledged: true },
                },
            });
            const refused = await create('not-a-profile');
            expect(refused.json()).toMatchObject({ reasonCode: 'rate_limit_profile_not_allowed' });
            expect(existsSync(started)).toBe(false);

            const first = create().then(response => response);
            try {
                await Promise.race([starting, first.then(() => { throw new Error('First share did not start a connector'); })]);
                const overlapping = await create();
                expect(overlapping.json()).toMatchObject({ reasonCode: 'too_many_public_exposures' });
                LocalServicePublicPreviewCreateFailureV1Schema.parse(overlapping.json());
                expect(resolveCloudflared).toHaveBeenCalledTimes(1);
            } finally {
                release();
                await first;
            }
            expect((await first).json()).toMatchObject({ reasonCode: 'cloudflared_setup_required' });

            expect((await create()).statusCode).toBe(201);
            expect(existsSync(started)).toBe(true);
            expect((await create()).json()).toMatchObject({ reasonCode: 'too_many_public_exposures' });
            expect(resolveCloudflared).toHaveBeenCalledTimes(2);
        } finally {
            await app.close();
            await rm(scratch, { recursive: true, force: true });
        }
    });
});
