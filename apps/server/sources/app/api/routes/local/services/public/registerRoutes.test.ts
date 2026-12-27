import type {
    LocalServicePreviewResourceV1,
    LocalServicePublicExposureV1,
    LocalServicePublicPreviewSnapshotV1,
    PeerMediationObservabilityEventV1,
} from "@happier-dev/protocol";
import { API_TOKEN_FULL_GRANT_V1 } from "@happier-dev/protocol";
import { auth } from "@/app/auth/auth";
import { createFakeRouteApp, createReplyStub, getRouteEntry, getRouteHandler } from "@/app/api/testkit/routeHarness";
import { createPeerMediationWebSocketEvent } from "@/app/api/socket/peer/mediation/observability/events";
import {
    isRestrictedAuthTokenDeniedForRoute,
    PRESENT_USER_REQUIRED_ERROR,
} from "@/app/api/utils/apiTokenRouteAdmission";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { RegisterLocalServicePublicRoutesOptions } from "./registerRoutes";
import type { OpenLocalServicePublicRelayOrigin } from "@/app/local/services/public/quickTunnel";
import { createLocalServicePreviewRuntime } from '@/app/local/services/preview/runtime';

afterEach(() => vi.unstubAllEnvs());

const dbAccountFindUniqueMock = vi.hoisted(() => vi.fn());
vi.mock("@/storage/db", async () => {
    const { createDbTransactionMock, inTxPostgresControlStatementMock } = await import('@/app/api/testkit/dbMocks');
    const state = {
        ...inTxPostgresControlStatementMock,
        account: {
            findUnique: (...args: unknown[]) => dbAccountFindUniqueMock(...args),
        },
    };
    // Credential revocation reads run in a real inTx; only Prisma is replaced.
    const transactions = createDbTransactionMock(() => state);
    return { db: transactions.wrapDb(state) };
});

type PublicRoutesModule = typeof import("./registerRoutes");

function publicRouteFixture() {
    const runtime = createLocalServicePreviewRuntime({ tokenSecret: 'public-route-test-secret', publicBaseUrl: 'https://app.happier.test', hostOriginBaseDomain: 'preview.happier.test' });
    return { retainMachineAccess: runtime.retainMachineAccess };
}

async function loadPublicRoutesModule(): Promise<PublicRoutesModule | null> {
    return import("./registerRoutes.js").catch(() => null) as Promise<PublicRoutesModule | null>;
}

const preview: LocalServicePreviewResourceV1 = {
    previewId: "preview_1",
    sessionId: "session_1",
    machineId: "machine_1",
    owner: { kind: "session", id: "session_1" },
    target: { scheme: "http", host: "127.0.0.1", port: 5173 },
    initialPath: { pathname: "/", search: "" },
    display: {
        title: "Vite App",
        addressLabel: "127.0.0.1:5173",
    },
    originMode: "host",
};

const exposure: LocalServicePublicExposureV1 = {
    exposureId: "public_preview_1",
    previewId: "preview_1",
    sessionId: "session_1",
    machineId: "machine_1",
    mode: "secret_link",
    state: "active",
    publicUrl: "https://preview.happier.test/v1/local-services/public/public_preview_1?publicToken=token_1",
    issuedAt: 1_000,
    expiresAt: 61_000,
    rateLimitProfileId: "default",
};

const publicSnapshot: LocalServicePublicPreviewSnapshotV1 = {
    v: 1,
    machineId: "machine_1",
    sessionId: "session_1",
    previewId: "preview_1",
    generatedAt: 2_000,
    refreshState: "idle",
    policy: {
        enabled: true,
        allowedModes: ["secret_link"],
        maxTtlMs: 60_000,
        dnsTlsRequired: false,
        auditRequired: true,
        rateLimitProfileIds: [],
    },
    exposures: [exposure],
    diagnostics: [],
};

async function decodeBody(body: AsyncIterable<Uint8Array> | undefined): Promise<string> {
    const decoder = new TextDecoder();
    let out = "";
    for await (const chunk of body ?? []) {
        out += decoder.decode(chunk);
    }
    return out;
}

describe("local service public exposure routes", () => {
    // The upgrade path awaits the caller's identity resolution (S-2) before it writes, so tests
    // that observe an in-flight write must drain the queue rather than count microtasks.
    async function flushAsyncWork(): Promise<void> {
        await new Promise<void>((resolve) => {
            setImmediate(resolve);
        });
    }

    function allowSessionAccess() {
        return vi.fn(() => true);
    }

    function createUpgradeRouteApp() {
        const upgradeHandlers: Array<(request: unknown, socket: unknown, head: Uint8Array) => unknown> = [];
        return {
            ...createFakeRouteApp(),
            server: {
                on: vi.fn((event: string, handler: (request: unknown, socket: unknown, head: Uint8Array) => unknown) => {
                    if (event === "upgrade") upgradeHandlers.push(handler);
                }),
            },
            upgradeHandlers,
        };
    }

    function createUpgradeSocket() {
        return {
            write: vi.fn(),
            end: vi.fn(),
            destroy: vi.fn(),
            async *[Symbol.asyncIterator](): AsyncIterableIterator<Uint8Array> {
                return;
            },
        };
    }

    function createBackpressureUpgradeSocket() {
        const listeners = new Map<string, Array<() => void>>();
        const socket = {
            write: vi.fn((_chunk: Uint8Array) => false),
            end: vi.fn(),
            destroy: vi.fn(),
            once: vi.fn((event: string, listener: () => void) => {
                listeners.set(event, [...(listeners.get(event) ?? []), listener]);
                return socket;
            }),
            on: vi.fn((event: string, listener: () => void) => {
                listeners.set(event, [...(listeners.get(event) ?? []), listener]);
                return socket;
            }),
            off: vi.fn((event: string, listener: () => void) => {
                listeners.set(event, (listeners.get(event) ?? []).filter((entry) => entry !== listener));
                return socket;
            }),
            async *[Symbol.asyncIterator](): AsyncIterableIterator<Uint8Array> {
                return;
            },
            emit(event: string) {
                for (const listener of listeners.get(event) ?? []) {
                    listener();
                }
            },
        };
        return socket;
    }

    function createBackpressureRawReply() {
        const listeners = new Map<string, Array<() => void>>();
        const raw = {
            writeHead: vi.fn(),
            write: vi.fn((_chunk: Uint8Array) => false),
            end: vi.fn(),
            destroy: vi.fn(),
            once: vi.fn((event: string, listener: () => void) => {
                listeners.set(event, [...(listeners.get(event) ?? []), listener]);
                return raw;
            }),
            on: vi.fn((event: string, listener: () => void) => {
                listeners.set(event, [...(listeners.get(event) ?? []), listener]);
                return raw;
            }),
            off: vi.fn((event: string, listener: () => void) => {
                listeners.set(event, (listeners.get(event) ?? []).filter((entry) => entry !== listener));
                return raw;
            }),
            removeListener: vi.fn((event: string, listener: () => void) => {
                listeners.set(event, (listeners.get(event) ?? []).filter((entry) => entry !== listener));
                return raw;
            }),
            emit(event: string) {
                for (const listener of listeners.get(event) ?? []) {
                    listener();
                }
            },
        };
        return raw;
    }

    it("registers authenticated public exposure control routes and an unauthenticated read route", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
        });

        expect(getRouteEntry(app, "POST", "/v1/local-services/public").opts.preHandler).toBe(app.authenticate);
        expect(getRouteEntry(app, "POST", "/v1/local-services/public").opts.config).toMatchObject({
            restrictedCredentialBinding: {
                scope: "session",
                session: "body.sessionId",
                machine: "body.machineId",
            },
        });
        expect(getRouteEntry(app, "POST", "/v1/local-services/public/status").opts.preHandler).toBe(app.authenticate);
        expect(getRouteEntry(app, "POST", "/v1/local-services/public/status").opts.config).toMatchObject({
            restrictedCredentialBinding: {
                scope: "session",
                session: "body.sessionId",
                machine: "body.machineId",
            },
        });
        expect(getRouteEntry(app, "DELETE", "/v1/local-services/public/:exposureId").opts.preHandler).toBe(app.authenticate);
        expect(getRouteEntry(app, "DELETE", "/v1/local-services/public/:exposureId").opts.config).toMatchObject({
            restrictedCredentialBinding: {
                scope: "session",
                session: "body.sessionId",
                machine: "body.machineId",
            },
        });
        const rootReadRoute = getRouteEntry(app, "GET", "/v1/local-services/public/:exposureId");
        expect(rootReadRoute.opts.preHandler).toBeUndefined();
        expect(rootReadRoute.opts.exposeHeadRoute).toBe(false);
        const readRoute = getRouteEntry(app, "GET", "/v1/local-services/public/:exposureId/*");
        expect(readRoute.opts.preHandler).toBeUndefined();
        expect(readRoute.opts.exposeHeadRoute).toBe(false);
        expect(getRouteEntry(app, "POST", "/v1/local-services/public/:exposureId/*").opts.preHandler).toBeUndefined();
        expect(getRouteEntry(app, "OPTIONS", "/v1/local-services/public/:exposureId/*").opts.preHandler).toBeUndefined();
    });

    it("creates a public exposure only for a resolved private preview", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        const createExposure = vi.fn(() => ({ ok: true as const, exposure }));
        const resolvePreview = vi.fn(() => preview);
        const authorizeSessionAccess = allowSessionAccess();
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview,
            createExposure,
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess,
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
            dnsTlsValid: true,
        });

        const handler = getRouteHandler(app, "POST", "/v1/local-services/public");
        const reply = createReplyStub();
        await handler({
            authAuthority: "present_user",
            userId: "user_1",
            body: {
                machineId: "machine_1",
                sessionId: "session_1",
                previewId: "preview_1",
                mode: "secret_link",
                ttlMs: 120_000,
                rateLimitProfileId: "default",
                confirmation: { acknowledged: true },
            },
        }, reply);

        expect(createExposure).toHaveBeenCalledWith({
            preview,
            requestedMode: "secret_link",
            requestedTtlMs: 120_000,
            actorId: "user_1",
            sessionAuthorized: true,
            dnsTlsValid: true,
            rateLimitProfileId: "default",
        });
        expect(authorizeSessionAccess).toHaveBeenCalledWith({
            authentication: expect.objectContaining({ authority: "present_user" }),
            userId: "user_1",
            sessionId: "session_1",
            purpose: "public_exposure",
        });
        expect(reply.statusCode).toBe(201);
        expect(reply.send).toHaveBeenCalledWith({ exposure });
    });

    it('admits the exact temporary share preview through the existing public authorization without minting a Home link', async () => {
        const { registerLocalServicePublicRoutes } = await import('./registerRoutes');
        const app = createFakeRouteApp();
        const createExposure = vi.fn(() => ({ ok: true as const, exposure }));
        const authorizeSessionAccess = allowSessionAccess();
        registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(), resolvePreview: () => preview, createExposure, authorizeSessionAccess,
            revokeExposure: vi.fn(), validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            featureEnabled: () => false, temporaryAdmission: () => ({ maxTtlMs: 60_000 }),
        });
        const handler = getRouteHandler(app, 'POST', '/v1/local-services/public');
        const request = { authAuthority: 'present_user', userId: 'user_1', body: { machineId: preview.machineId,
            sessionId: preview.sessionId, previewId: preview.previewId, mode: 'tailnet', ttlMs: 120_000,
            confirmation: { acknowledged: true }, temporaryProvider: 'tailscaleServe' } };
        const reply = createReplyStub();
        await handler(request, reply);
        expect(reply.statusCode).toBe(200);
        expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({ ttlMs: 60_000,
            binding: expect.objectContaining({ previewId: preview.previewId, target: preview.target }) }));
        expect(authorizeSessionAccess).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'public_exposure', userId: 'user_1' }));
        expect(createExposure).not.toHaveBeenCalled();
        const unconfirmed = createReplyStub();
        const { confirmation: _confirmation, ...unconfirmedBody } = request.body;
        await handler({ ...request, body: unconfirmedBody }, unconfirmed);
        expect(unconfirmed.statusCode).toBe(403);
        expect(unconfirmed.send).toHaveBeenCalledWith(expect.objectContaining({ reasonCode: 'confirmation_required' }));
        expect(createExposure).not.toHaveBeenCalled();
        const foreign = createReplyStub();
        await handler({ ...request, body: { ...request.body, sessionId: 'other-session' } }, foreign);
        expect(foreign.statusCode).toBe(403);
        expect(foreign.send).toHaveBeenCalledWith({ error: 'public_preview_denied', reasonCode: 'preview_binding_mismatch' });
    });

    it("shares through the Home's quick tunnel when the Home has no public address, and no longer admits a direct quick tunnel", async () => {
        const { registerLocalServicePublicRoutes } = await import('./registerRoutes');
        const app = createFakeRouteApp();
        const relay = { origin: 'https://quiet-river.trycloudflare.com', bind: vi.fn(), close: vi.fn(), ended: new Promise<void>(() => {}) };
        const open = vi.fn<OpenLocalServicePublicRelayOrigin>(async () => ({ ok: true as const, relay }));
        const createExposure = vi.fn(() => ({ ok: true as const, exposure }));
        const admission = { kind: 'local_service_public_exposure_admission' as const };
        const admit = vi.fn((): { ok: true; admission: typeof admission } | { ok: false; reasonCode: 'mode_not_allowed' } => ({ ok: true, admission }));
        let current: LocalServicePreviewResourceV1 | null = preview;
        registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(), resolvePreview: () => current, createExposure, authorizeSessionAccess: allowSessionAccess(),
            revokeExposure: vi.fn(), validateAccess: vi.fn(), featureEnabled: () => true,
            quickTunnel: { use: async () => true, admit, release: vi.fn(), open },
        });
        const handler = getRouteHandler(app, 'POST', '/v1/local-services/public');
        const body = { machineId: preview.machineId, sessionId: preview.sessionId, previewId: preview.previewId,
            mode: 'secret_link', ttlMs: 120_000, confirmation: { acknowledged: true } };

        const reply = createReplyStub();
        await handler({ authAuthority: 'present_user', userId: 'user_1', body }, reply);
        expect(reply.statusCode).toBe(201);
        expect(open).toHaveBeenCalledTimes(1);
        expect(createExposure).toHaveBeenCalledWith(expect.objectContaining({ requestedMode: 'secret_link', actorId: 'user_1', relay, admission }));

        // A share the runtime refuses never starts a tunnel.
        admit.mockImplementationOnce(() => ({ ok: false as const, reasonCode: 'mode_not_allowed' as const }));
        const refused = createReplyStub();
        await handler({ authAuthority: 'present_user', userId: 'user_1', body }, refused);
        expect(refused.statusCode).toBe(403);
        expect(open).toHaveBeenCalledTimes(1);

        // The preview ended while the tunnel started: nothing is shared and the tunnel ends.
        open.mockImplementationOnce(async () => { current = null; return { ok: true as const, relay }; });
        const ended = createReplyStub();
        await handler({ authAuthority: 'present_user', userId: 'user_1', body }, ended);
        expect(ended.statusCode).toBe(403);
        expect(relay.close).toHaveBeenCalledTimes(1);
        expect(createExposure).toHaveBeenCalledTimes(1);
        current = preview;

        open.mockImplementationOnce(async () => ({ ok: false as const, reasonCode: 'cloudflared_setup_required' as const }));
        const missing = createReplyStub();
        await handler({ authAuthority: 'present_user', userId: 'user_1', body }, missing);
        expect(missing.statusCode).toBe(503);
        expect(missing.send).toHaveBeenCalledWith({ error: 'public_preview_unavailable', reasonCode: 'cloudflared_setup_required' });

        const direct = createReplyStub();
        await handler({ authAuthority: 'present_user', userId: 'user_1', body: { ...body, mode: 'tailnet', temporaryProvider: 'cloudflareQuick' } }, direct);
        expect(direct.statusCode).toBe(400);
        // A tailnet share always names its Tailscale Serve provider; a Home share never does.
        const bare = createReplyStub();
        await handler({ authAuthority: 'present_user', userId: 'user_1', body: { ...body, mode: 'tailnet' } }, bare);
        expect(bare.statusCode).toBe(400);
        const homeWithProvider = createReplyStub();
        await handler({ authAuthority: 'present_user', userId: 'user_1', body: { ...body, mode: 'secret_link', temporaryProvider: 'tailscaleServe' } }, homeWithProvider);
        expect(homeWithProvider.statusCode).toBe(400);
        expect(createExposure).toHaveBeenCalledTimes(1);
    });

    it("keeps the configured address path when the Home has one", async () => {
        const { registerLocalServicePublicRoutes } = await import('./registerRoutes');
        const app = createFakeRouteApp();
        const open = vi.fn();
        const createExposure = vi.fn(() => ({ ok: true as const, exposure }));
        registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(), resolvePreview: () => preview, createExposure, authorizeSessionAccess: allowSessionAccess(),
            revokeExposure: vi.fn(), validateAccess: vi.fn(), featureEnabled: () => true,
            quickTunnel: { use: async () => false, admit: vi.fn(), release: vi.fn(), open },
        });
        const reply = createReplyStub();
        await getRouteHandler(app, 'POST', '/v1/local-services/public')({ authAuthority: 'present_user', userId: 'user_1', body: {
            machineId: preview.machineId, sessionId: preview.sessionId, previewId: preview.previewId,
            mode: 'secret_link', ttlMs: 120_000, confirmation: { acknowledged: true } } }, reply);
        expect(reply.statusCode).toBe(201);
        expect(open).not.toHaveBeenCalled();
        expect(createExposure).toHaveBeenCalledWith(expect.not.objectContaining({ relay: expect.anything() }));
    });

    it.each([
        { requestedTtlMs: 120_000, admittedTtlMs: 120_000 },
        { requestedTtlMs: 48 * 60 * 60 * 1000, admittedTtlMs: 24 * 60 * 60 * 1000 },
    ])('admits a temporary public preview for $admittedTtlMs ms when Home has no maximum lifetime and the request is $requestedTtlMs ms', async ({ requestedTtlMs, admittedTtlMs }) => {
        const { registerLocalServicePublicRoutes } = await import('./registerRoutes');
        const app = createFakeRouteApp();
        const createExposure = vi.fn();
        const authorizeSessionAccess = allowSessionAccess();
        registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(), resolvePreview: () => preview,
            createExposure, authorizeSessionAccess,
            revokeExposure: vi.fn(), validateAccess: vi.fn(),
            featureEnabled: () => false, temporaryAdmission: () => ({}),
        });
        const request = { authAuthority: 'present_user', userId: 'user_1', body: {
            machineId: preview.machineId, sessionId: preview.sessionId, previewId: preview.previewId,
            mode: 'tailnet', ttlMs: requestedTtlMs, confirmation: { acknowledged: true },
            temporaryProvider: 'tailscaleServe',
        } };
        const reply = createReplyStub();
        await getRouteHandler(app, 'POST', '/v1/local-services/public')(request, reply);
        expect(reply.statusCode).toBe(200);
        expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({ ttlMs: admittedTtlMs,
            binding: expect.objectContaining({ previewId: preview.previewId, target: preview.target }) }));
        expect(authorizeSessionAccess).toHaveBeenCalledWith(expect.objectContaining({ purpose: 'public_exposure', userId: 'user_1' }));
        expect(createExposure).not.toHaveBeenCalled();
    });

    it("rejects every restricted Runner public-preview control request for a sibling Session before resource lookup", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        app.authenticate.mockImplementation((request, reply) => {
            if (isRestrictedAuthTokenDeniedForRoute(request)) {
                return reply.code(403).send({ error: PRESENT_USER_REQUIRED_ERROR });
            }
        });
        const createExposure = vi.fn(() => ({ ok: true as const, exposure }));
        const resolvePreview = vi.fn(() => preview);
        const resolveExposure = vi.fn(() => exposure);
        const getStatus = vi.fn(() => ({
            v: 1 as const,
            machineId: "machine_1",
            sessionId: "session_1",
            generatedAt: 1,
            refreshState: "idle" as const,
            policy: {
                enabled: true,
                allowedModes: ["secret_link" as const],
                dnsTlsRequired: false,
                auditRequired: true,
                rateLimitProfileIds: [],
            },
            exposures: [],
            diagnostics: [],
        }));
        const authorizeSessionAccess = allowSessionAccess();
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview,
            createExposure,
            resolveExposure,
            getStatus,
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess,
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
            dnsTlsValid: true,
        });

        const handler = getRouteHandler(app, "POST", "/v1/local-services/public");
        const reply = createReplyStub();
        await handler({
            authTokenKind: "ephemeral_session_runner",
            authAuthority: "account_automation",
            userId: "user_1",
            sessionRuntimePrincipal: {
                kind: "ephemeral_session_runner",
                authority: "session_runtime",
                accountId: "user_1",
                activationId: "activation_1",
                sessionId: "different_session",
                machineId: "machine_1",
                installationId: "installation_1",
                installationPublicKey: "installation_public_key",
                creatorTokenEpoch: 1,
            },
            body: {
                machineId: "machine_1",
                sessionId: "session_1",
                previewId: "preview_1",
                mode: "secret_link",
                ttlMs: 120_000,
                confirmation: { acknowledged: true },
            },
        }, reply);

        expect(createExposure).not.toHaveBeenCalled();
        expect(resolvePreview).not.toHaveBeenCalled();
        expect(authorizeSessionAccess).not.toHaveBeenCalled();
        expect(reply.statusCode).toBe(403);
        expect(reply.send).toHaveBeenCalledWith({ error: PRESENT_USER_REQUIRED_ERROR });

        const statusReply = createReplyStub();
        await getRouteHandler(app, "POST", "/v1/local-services/public/status")({
            authTokenKind: "ephemeral_session_runner",
            authAuthority: "account_automation",
            userId: "user_1",
            sessionRuntimePrincipal: {
                kind: "ephemeral_session_runner",
                authority: "session_runtime",
                accountId: "user_1",
                activationId: "activation_1",
                sessionId: "different_session",
                machineId: "machine_1",
                installationId: "installation_1",
                installationPublicKey: "installation_public_key",
                creatorTokenEpoch: 1,
            },
            body: { machineId: "machine_1", sessionId: "session_1", previewId: "preview_1" },
        }, statusReply);

        expect(resolvePreview).not.toHaveBeenCalled();
        expect(getStatus).not.toHaveBeenCalled();
        expect(statusReply.statusCode).toBe(403);

        const revokeReply = createReplyStub();
        await getRouteHandler(app, "DELETE", "/v1/local-services/public/:exposureId")({
            authTokenKind: "ephemeral_session_runner",
            authAuthority: "account_automation",
            userId: "user_1",
            sessionRuntimePrincipal: {
                kind: "ephemeral_session_runner",
                authority: "session_runtime",
                accountId: "user_1",
                activationId: "activation_1",
                sessionId: "different_session",
                machineId: "machine_1",
                installationId: "installation_1",
                installationPublicKey: "installation_public_key",
                creatorTokenEpoch: 1,
            },
            params: { exposureId: "public_preview_1" },
            body: {
                machineId: "machine_1",
                sessionId: "session_1",
                previewId: "preview_1",
                exposureId: "public_preview_1",
            },
        }, revokeReply);

        expect(resolveExposure).not.toHaveBeenCalled();
        expect(revokeReply.statusCode).toBe(403);
    });

    it("rejects public exposure creation when confirmation acknowledgement is missing", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        const createExposure = vi.fn(() => ({ ok: true as const, exposure }));
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure,
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
        });

        const handler = getRouteHandler(app, "POST", "/v1/local-services/public");
        const reply = createReplyStub();
        await handler({
            authAuthority: "present_user",
            userId: "user_1",
            body: {
                machineId: "machine_1",
                sessionId: "session_1",
                previewId: "preview_1",
                mode: "secret_link",
                ttlMs: 120_000,
                rateLimitProfileId: "default",
            },
        }, reply);

        expect(createExposure).not.toHaveBeenCalled();
        expect(reply.statusCode).toBe(403);
        expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({
            reasonCode: "confirmation_required",
        }));
    });

    it("rejects public exposure creation before mutation when the requested binding does not match the preview", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        const createExposure = vi.fn(() => ({ ok: true as const, exposure }));
        const authorizeSessionAccess = allowSessionAccess();
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure,
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess,
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
        });

        const handler = getRouteHandler(app, "POST", "/v1/local-services/public");
        const reply = createReplyStub();
        await handler({
            authAuthority: "present_user",
            userId: "user_1",
            body: {
                machineId: "machine_2",
                sessionId: "session_1",
                previewId: "preview_1",
                mode: "secret_link",
                ttlMs: 120_000,
                confirmation: { acknowledged: true },
            },
        }, reply);

        expect(createExposure).not.toHaveBeenCalled();
        expect(authorizeSessionAccess).not.toHaveBeenCalled();
        expect(reply.statusCode).toBe(403);
        expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({
            reasonCode: "preview_binding_mismatch",
        }));
    });

    it("returns an authenticated public preview status snapshot after admin session authorization", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        const getStatus = vi.fn(() => publicSnapshot);
        const authorizeSessionAccess = allowSessionAccess();
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess,
            getStatus,
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
        });

        const handler = getRouteHandler(app, "POST", "/v1/local-services/public/status");
        const reply = createReplyStub();
        await handler({
            authAuthority: "present_user",
            userId: "user_1",
            body: {
                machineId: "machine_1",
                sessionId: "session_1",
                previewId: "preview_1",
            },
        }, reply);

        expect(authorizeSessionAccess).toHaveBeenCalledWith({
            authentication: expect.objectContaining({ authority: "present_user" }),
            userId: "user_1",
            sessionId: "session_1",
            purpose: "public_status",
        });
        expect(getStatus).toHaveBeenCalledWith({
            machineId: "machine_1",
            sessionId: "session_1",
            previewId: "preview_1",
        });
        expect(reply.send).toHaveBeenCalledWith({
            protocolVersion: 1,
            snapshot: publicSnapshot,
        });
    });

    it("keeps public HTTP control and proxy routes behind the featureEnabled gate", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        const createExposure = vi.fn(() => ({ ok: true as const, exposure }));
        const validateAccess = vi.fn(() => ({ ok: true as const, preview }));
        const proxyHttp = vi.fn(async () => ({ ok: true as const }));
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure,
            revokeExposure: vi.fn(),
            validateAccess,
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp,
            featureEnabled: () => false,
        });

        const createReply = createReplyStub();
        await getRouteHandler(app, "POST", "/v1/local-services/public")({
            userId: "user_1",
            body: {
                machineId: "machine_1",
                sessionId: "session_1",
                previewId: "preview_1",
                mode: "secret_link",
                ttlMs: 120_000,
                rateLimitProfileId: "default",
            },
        }, createReply);

        expect(createReply.statusCode).toBe(403);
        expect(createReply.send).toHaveBeenCalledWith({ error: "public_preview_denied", reasonCode: "public_preview_disabled" });
        expect(createExposure).not.toHaveBeenCalled();

        const proxyReply = createReplyStub();
        await getRouteHandler(app, "GET", "/v1/local-services/public/:exposureId/*")({
            params: { exposureId: "public_preview_1", "*": "assets/app.js" },
            query: { publicToken: "token_1" },
            headers: { host: "preview.happier.test" },
            method: "GET",
        }, proxyReply);

        expect(proxyReply.statusCode).toBe(404);
        expect(proxyReply.send).toHaveBeenCalledWith({ error: "not_found" });
        expect(validateAccess).not.toHaveBeenCalled();
        expect(proxyHttp).not.toHaveBeenCalled();
    });

    it("does not assume DNS/TLS readiness when creating a public exposure", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        const createExposure = vi.fn(() => ({ ok: true as const, exposure }));
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure,
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
        });

        const handler = getRouteHandler(app, "POST", "/v1/local-services/public");
        const reply = createReplyStub();
        await handler({
            authAuthority: "present_user",
            userId: "user_1",
            body: {
                machineId: "machine_1",
                sessionId: "session_1",
                previewId: "preview_1",
                mode: "secret_link",
                ttlMs: 120_000,
                confirmation: { acknowledged: true },
            },
        }, reply);

        expect(createExposure).toHaveBeenCalledWith(expect.objectContaining({
            dnsTlsValid: false,
        }));
    });

    it("fails closed before creating a public exposure when session access is denied", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        const createExposure = vi.fn(() => ({ ok: true as const, exposure }));
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure,
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess: vi.fn(() => false),
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
        });

        const handler = getRouteHandler(app, "POST", "/v1/local-services/public");
        const reply = createReplyStub();
        await handler({
            authAuthority: "present_user",
            userId: "user_2",
            body: {
                machineId: "machine_1",
                sessionId: "session_1",
                previewId: "preview_1",
                mode: "secret_link",
                ttlMs: 120_000,
                confirmation: { acknowledged: true },
            },
        }, reply);

        expect(createExposure).not.toHaveBeenCalled();
        expect(reply.statusCode).toBe(403);
        expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({
            reasonCode: "session_not_authorized",
        }));
    });

    it("fails closed before revoking a public exposure when session access is denied", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        const revokeExposure = vi.fn();
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            resolveExposure: vi.fn(() => exposure),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure,
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess: vi.fn(() => false),
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
        });

        const handler = getRouteHandler(app, "DELETE", "/v1/local-services/public/:exposureId");
        const reply = createReplyStub();
        await handler({
            authAuthority: "present_user",
            userId: "user_2",
            params: { exposureId: "public_preview_1" },
            body: {
                machineId: "machine_1",
                sessionId: "session_1",
                previewId: "preview_1",
                exposureId: "public_preview_1",
            },
        }, reply);

        expect(revokeExposure).not.toHaveBeenCalled();
        expect(reply.statusCode).toBe(403);
        expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({
            reasonCode: "session_not_authorized",
        }));
    });

    it("rejects public exposure revocation before mutation when the requested binding does not match the exposure", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        const revokeExposure = vi.fn();
        const authorizeSessionAccess = allowSessionAccess();
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            resolveExposure: vi.fn(() => exposure),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure,
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess,
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
        });

        const handler = getRouteHandler(app, "DELETE", "/v1/local-services/public/:exposureId");
        const reply = createReplyStub();
        await handler({
            authAuthority: "present_user",
            userId: "user_1",
            params: { exposureId: "public_preview_1" },
            body: {
                machineId: "machine_2",
                sessionId: "session_1",
                previewId: "preview_1",
                exposureId: "public_preview_1",
            },
        }, reply);

        expect(revokeExposure).not.toHaveBeenCalled();
        expect(authorizeSessionAccess).not.toHaveBeenCalled();
        expect(reply.statusCode).toBe(403);
        expect(reply.send).toHaveBeenCalledWith(expect.objectContaining({
            reasonCode: "exposure_binding_mismatch",
        }));
    });

    it("validates public access before proxying a public request", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        const validateAccess = vi.fn(() => ({ ok: true as const, preview }));
        const proxyInputs: Parameters<NonNullable<RegisterLocalServicePublicRoutesOptions["proxyHttp"]>>[0][] = [];
        const proxyHttp: NonNullable<RegisterLocalServicePublicRoutesOptions["proxyHttp"]> = async (input) => {
            proxyInputs.push(input);
            return { ok: true };
        };
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess,
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp,
        });

        const handler = getRouteHandler(app, "GET", "/v1/local-services/public/:exposureId/*");
        const reply = createReplyStub();
        await handler({
            raw: { url: "/v1/local-services/public/public_preview_1/assets/app.js?v=1" },
            params: { exposureId: "public_preview_1" },
            query: { v: "1" },
            headers: {
                host: "preview.happier.test",
                cookie: "happier_public_token=cookie_token_1",
            },
            method: "GET",
        }, reply);

        expect(validateAccess).toHaveBeenCalledWith({
            exposureId: "public_preview_1",
            rawToken: "cookie_token_1",
            clientKey: "unknown",
        });
        expect(proxyInputs[0]).toEqual(expect.objectContaining({
            preview,
            request: expect.objectContaining({
                path: "/assets/app.js",
                search: "?v=1",
            }),
        }));
    });

    it("adds no-referrer privacy headers to public preview HTTP responses", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        const proxyHttp: NonNullable<RegisterLocalServicePublicRoutesOptions["proxyHttp"]> = async (input) => {
            input.response.writeHead(200, "OK", {
                "content-type": "text/html",
                "referrer-policy": "unsafe-url",
            });
            input.response.end();
            return { ok: true };
        };
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp,
        });

        const handler = getRouteHandler(app, "GET", "/v1/local-services/public/:exposureId/*");
        const reply = createReplyStub();
        await handler({
            params: { exposureId: "public_preview_1", "*": "index.html" },
            query: {},
            headers: {
                host: "preview.happier.test",
                cookie: "happier_public_token=cookie_token_1",
            },
            method: "GET",
        }, reply);

        expect(reply.headers["Referrer-Policy"]).toBe("no-referrer");
        expect(reply.headers["referrer-policy"]).toBeUndefined();
    });

    it("adds no-referrer privacy headers to public preview access errors", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: false as const, reasonCode: "public_token_mismatch" as const })),
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
        });

        const handler = getRouteHandler(app, "GET", "/v1/local-services/public/:exposureId/*");
        const reply = createReplyStub();
        await handler({
            params: { exposureId: "public_preview_1", "*": "index.html" },
            query: {},
            headers: {
                host: "preview.happier.test",
                cookie: "happier_public_token=cookie_token_1",
            },
            method: "GET",
        }, reply);

        expect(reply.statusCode).toBe(403);
        expect(reply.headers["Referrer-Policy"]).toBe("no-referrer");
    });

    it("keeps disabled application traffic concealed but returns typed refusals for every control handler", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
            featureEnabled: () => false,
        });

        const handler = getRouteHandler(app, "GET", "/v1/local-services/public/:exposureId");
        const reply = createReplyStub();
        await handler({
            params: { exposureId: "public_preview_1" },
            query: { publicToken: "token_1" },
            headers: { host: "preview.happier.test" },
            method: "GET",
        }, reply);

        expect(reply.statusCode).toBe(404);
        expect(reply.headers["Referrer-Policy"]).toBe("no-referrer");
        for (const [method, path] of [
            ['POST', '/v1/local-services/public'],
            ['POST', '/v1/local-services/public/status'],
            ['DELETE', '/v1/local-services/public/:exposureId'],
        ] as const) {
            const refused = createReplyStub();
            await getRouteHandler(app, method, path)({ body: {}, params: { exposureId: 'unknown' } }, refused);
            expect(refused.statusCode).toBe(403);
            expect(refused.send).toHaveBeenCalledWith({ error: 'public_preview_denied', reasonCode: 'public_preview_disabled' });
            expect(refused.headers['Referrer-Policy']).toBe('no-referrer');
        }
    });

    it("exchanges the minted root public exposure URL before proxying", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        const validateAccess = vi.fn(() => ({ ok: true as const, preview }));
        const exchangeAccessToken = vi.fn(() => ({
            ok: true as const,
            exposureId: "public_preview_1",
            rawToken: "cookie_token_1",
            expiresAt: 61_000,
        }));
        const proxyInputs: Parameters<NonNullable<RegisterLocalServicePublicRoutesOptions["proxyHttp"]>>[0][] = [];
        const proxyHttp: NonNullable<RegisterLocalServicePublicRoutesOptions["proxyHttp"]> = async (input) => {
            proxyInputs.push(input);
            return { ok: true };
        };
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess,
            exchangeAccessToken,
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp,
        });

        const publicUrl = new URL(exposure.publicUrl);
        expect(publicUrl.pathname).toBe("/v1/local-services/public/public_preview_1");
        const handler = getRouteHandler(app, "GET", "/v1/local-services/public/:exposureId");
        const reply = createReplyStub();
        await handler({
            params: { exposureId: "public_preview_1" },
            raw: { url: publicUrl.pathname + publicUrl.search },
            query: Object.fromEntries(publicUrl.searchParams),
            headers: { host: publicUrl.host },
            method: "GET",
        }, reply);

        expect(validateAccess).not.toHaveBeenCalled();
        expect(proxyInputs).toEqual([]);
        expect(exchangeAccessToken).toHaveBeenCalledWith({
            exposureId: "public_preview_1",
            rawToken: "token_1",
        });
        expect(reply.statusCode).toBe(303);
        expect(reply.headers["Set-Cookie"]).toContain("happier_public_token=cookie_token_1");
        expect(reply.headers["Set-Cookie"]).toContain("Path=/v1/local-services/public/public_preview_1");
        expect(reply.headers["Set-Cookie"]).toContain("HttpOnly");
        expect(reply.headers.Location).toBe("/v1/local-services/public/public_preview_1/");
    });

    it("proxies public exposure requests with an exchanged public cookie token", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        const validateAccess = vi.fn(() => ({ ok: true as const, preview }));
        const proxyInputs: Parameters<NonNullable<RegisterLocalServicePublicRoutesOptions["proxyHttp"]>>[0][] = [];
        const proxyHttp: NonNullable<RegisterLocalServicePublicRoutesOptions["proxyHttp"]> = async (input) => {
            proxyInputs.push(input);
            return { ok: true };
        };
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess,
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp,
        });

        const handler = getRouteHandler(app, "GET", "/v1/local-services/public/:exposureId");
        const reply = createReplyStub();
        await handler({
            params: { exposureId: "public_preview_1" },
            raw: { url: "/v1/local-services/public/public_preview_1?v=1" },
            query: { v: "1" },
            headers: {
                host: "preview.happier.test",
                cookie: "happier_public_token=cookie_token_1",
            },
            method: "GET",
        }, reply);

        expect(validateAccess).toHaveBeenCalledWith({
            exposureId: "public_preview_1",
            rawToken: "cookie_token_1",
            clientKey: "unknown",
        });
        expect(proxyInputs[0]).toEqual(expect.objectContaining({
            preview,
            request: expect.objectContaining({
                path: "/",
                search: "?v=1",
            }),
        }));
    });

    it("passes downstream connection close as an abort signal to the public HTTP adapter", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        const proxyHttp = vi.fn<NonNullable<RegisterLocalServicePublicRoutesOptions["proxyHttp"]>>(async () => ({ ok: true as const }));
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp,
        });

        const listeners = new Map<string, Set<() => void>>();
        const raw = {
            writeHead: vi.fn(),
            write: vi.fn(),
            end: vi.fn(),
            destroy: vi.fn(),
            on: vi.fn((event: string, listener: () => void) => {
                const eventListeners = listeners.get(event) ?? new Set<() => void>();
                eventListeners.add(listener);
                listeners.set(event, eventListeners);
                return raw;
            }),
            off: vi.fn((event: string, listener: () => void) => {
                listeners.get(event)?.delete(listener);
                return raw;
            }),
            removeListener: vi.fn((event: string, listener: () => void) => {
                listeners.get(event)?.delete(listener);
                return raw;
            }),
        };

        const handler = getRouteHandler(app, "GET", "/v1/local-services/public/:exposureId/*");
        const reply = {
            ...createReplyStub(),
            raw,
        };
        await handler({
            params: { exposureId: "public_preview_1", "*": "assets/app.js" },
            query: {},
            headers: {
                host: "preview.happier.test",
                cookie: "happier_public_token=cookie_token_1",
            },
            method: "GET",
        }, reply);

        expect(proxyHttp).toHaveBeenCalledTimes(1);
        const firstCall = proxyHttp.mock.calls[0];
        if (!firstCall) throw new Error("expected proxyHttp call");
        const signal = firstCall[0].request.signal;
        expect(signal).toBeInstanceOf(AbortSignal);
        expect(signal?.aborted).toBe(false);

        for (const listener of listeners.get("close") ?? []) listener();

        expect(signal?.aborted).toBe(true);
    });

    it("waits for downstream HTTP response drain before resolving public preview response writes", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        const raw = createBackpressureRawReply();
        const proxyHttp = vi.fn<NonNullable<RegisterLocalServicePublicRoutesOptions["proxyHttp"]>>(async (input) => {
            input.response.writeHead(200, "OK", { "content-type": "text/plain" });
            let writeResolved = false;
            void Promise.resolve(input.response.write(new Uint8Array([1]))).then(() => {
                writeResolved = true;
            });

            await Promise.resolve();
            expect(writeResolved).toBe(false);
            raw.emit("drain");
            await Promise.resolve();
            expect(writeResolved).toBe(true);

            return { ok: true as const };
        });
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp,
        });

        const handler = getRouteHandler(app, "GET", "/v1/local-services/public/:exposureId/*");
        await handler({
            params: { exposureId: "public_preview_1", "*": "assets/app.js" },
            query: {},
            headers: {
                host: "preview.happier.test",
                cookie: "happier_public_token=cookie_token_1",
            },
            method: "GET",
        }, {
            ...createReplyStub(),
            raw,
        });

        expect(raw.write).toHaveBeenCalledWith(new Uint8Array([1]));
        expect(raw.once).toHaveBeenCalledWith("drain", expect.any(Function));
    });

    it("forwards public mutation requests through the preview adapter after access validation", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        const proxyInputs: Parameters<NonNullable<RegisterLocalServicePublicRoutesOptions["proxyHttp"]>>[0][] = [];
        const proxyHttp: NonNullable<RegisterLocalServicePublicRoutesOptions["proxyHttp"]> = async (input) => {
            proxyInputs.push(input);
            return { ok: true };
        };
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp,
        });

        const handler = getRouteHandler(app, "POST", "/v1/local-services/public/:exposureId/*");
        const reply = createReplyStub();
        await handler({
            raw: { url: "/v1/local-services/public/public_preview_1/api/save" },
            params: { exposureId: "public_preview_1" },
            query: {},
            headers: {
                "content-type": "application/json",
                cookie: "happier_public_token=cookie_token_1",
            },
            method: "POST",
            body: { name: "preview" },
        }, reply);

        const forwardedInput = proxyInputs[0];
        expect(forwardedInput).toBeDefined();
        if (!forwardedInput) return;
        const forwardedRequest = forwardedInput.request;
        expect(forwardedRequest).toEqual(expect.objectContaining({
            method: "POST",
            path: "/api/save",
            search: "",
        }));
        await expect(decodeBody(forwardedRequest?.body)).resolves.toBe(JSON.stringify({ name: "preview" }));
    });

    it("refuses a write another preview sends with the viewer's cookie", async () => {
        const mod = await loadPublicRoutesModule();
        if (!mod?.registerLocalServicePublicRoutes) throw new Error("Public routes unavailable");
        const app = createFakeRouteApp();
        const proxyHttp = vi.fn(async () => ({ ok: true as const }));
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp,
        });
        const post = async (headers: Record<string, string>) => {
            const reply = createReplyStub();
            await getRouteHandler(app, "POST", "/v1/local-services/public/:exposureId/*")({
                raw: { url: "/v1/local-services/public/public_preview_1/api/save" },
                params: { exposureId: "public_preview_1" }, query: {}, method: "POST",
                headers: { host: "public-preview-1.preview.happier.test", cookie: "happier_public_token=cookie_token_1", ...headers },
            }, reply);
            return reply.statusCode;
        };
        expect(await post({ origin: "https://other.preview.happier.test", "sec-fetch-site": "same-site", "sec-fetch-dest": "empty" })).toBe(403);
        expect(proxyHttp).not.toHaveBeenCalled();
        await post({ origin: "null", "sec-fetch-site": "same-origin", "sec-fetch-dest": "document" });
        expect(proxyHttp).toHaveBeenCalledTimes(1);
    });

    it("forwards public OPTIONS preflight through the preview adapter after access validation", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createFakeRouteApp();
        const proxyInputs: Parameters<NonNullable<RegisterLocalServicePublicRoutesOptions["proxyHttp"]>>[0][] = [];
        const proxyHttp: NonNullable<RegisterLocalServicePublicRoutesOptions["proxyHttp"]> = async (input) => {
            proxyInputs.push(input);
            return { ok: true };
        };
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp,
        });

        const handler = getRouteHandler(app, "OPTIONS", "/v1/local-services/public/:exposureId/*");
        const reply = createReplyStub();
        await handler({
            raw: { url: "/v1/local-services/public/public_preview_1/api/save" },
            params: { exposureId: "public_preview_1" },
            query: {},
            headers: {
                origin: "https://consumer.example",
                "access-control-request-method": "PUT",
                cookie: "happier_public_token=cookie_token_1",
            },
            method: "OPTIONS",
        }, reply);

        expect(proxyInputs[0]?.request).toEqual(expect.objectContaining({
            method: "OPTIONS",
            path: "/api/save",
            search: "",
        }));
    });

    it.each([
        {
            currentness: "current",
            disposition: {
                status: "verified" as const,
                credential: {
                    userId: "user_1",
                    authTokenKind: "ephemeral_session_runner" as const,
                    authority: "session_runtime" as const,
                    legacy: false,
                },
            },
        },
        {
            currentness: "revoked",
            disposition: {
                status: "rejected_restricted" as const,
                authTokenKind: "ephemeral_session_runner" as const,
            },
        },
    ])("rejects a $currentness Runner bearer before public preview HTTP or WebSocket access", async ({ disposition }) => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const verifyToken = vi.spyOn(auth, "verifyTokenDisposition").mockResolvedValue(disposition);
        const app = createUpgradeRouteApp();
        const validateAccess = vi.fn(() => ({ ok: true as const, preview }));
        const authorizeSessionAccess = allowSessionAccess();
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            resolveExposure: vi.fn(() => exposure),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess,
            authorizeSessionAccess,
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
            proxyWebSocket: vi.fn(async () => ({ ok: true as const })),
        });

        const reply = createReplyStub();
        const socket = createUpgradeSocket();
        try {
            await getRouteHandler(app, "GET", "/v1/local-services/public/:exposureId/*")({
                params: { exposureId: "public_preview_1", "*": "" },
                query: {},
                headers: { authorization: "Bearer runner" },
                method: "GET",
            }, reply);

            await app.upgradeHandlers[0]?.({
                url: "/v1/local-services/public/public_preview_1/socket",
                headers: {
                    host: "preview.happier.test",
                    upgrade: "websocket",
                    connection: "Upgrade",
                    authorization: "Bearer runner",
                },
                rawHeaders: [],
            }, socket, new Uint8Array());
        } finally {
            verifyToken.mockRestore();
        }

        expect(reply.statusCode).toBe(403);
        expect(new TextDecoder().decode(socket.write.mock.calls[0]?.[0])).toContain("403 Forbidden");
        expect(validateAccess).not.toHaveBeenCalled();
        expect(authorizeSessionAccess).not.toHaveBeenCalled();
    });

    it("routes exchanged-cookie public WebSocket upgrades through the shared preview adapter", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createUpgradeRouteApp();
        const validateAccess = vi.fn(() => ({ ok: true as const, preview }));
        const proxyWebSocket = vi.fn(async () => ({ ok: true as const }));
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess,
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
            openTunnel: vi.fn(),
            proxyWebSocket,
        } as never);

        expect(app.server.on).toHaveBeenCalledWith("upgrade", expect.any(Function));
        const socket = createUpgradeSocket();
        await app.upgradeHandlers[0]?.({
            url: "/v1/local-services/public/public_preview_1/@vite/client?v=1",
            headers: {
                host: "preview.happier.test",
                upgrade: "websocket",
                connection: "Upgrade",
                cookie: "happier_public_token=cookie_token_1",
                "sec-websocket-protocol": "vite-hmr",
            },
            rawHeaders: [
                "Host", "preview.happier.test",
                "Upgrade", "websocket",
                "Connection", "Upgrade",
                "Cookie", "happier_public_token=cookie_token_1",
                "Sec-WebSocket-Protocol", "vite-hmr",
            ],
        }, socket, new Uint8Array([1, 2, 3]));

        expect(validateAccess).toHaveBeenCalledWith({
            exposureId: "public_preview_1",
            rawToken: "cookie_token_1",
            clientKey: "unknown",
        });
        expect(proxyWebSocket).toHaveBeenCalledWith(expect.objectContaining({
            preview,
            request: expect.objectContaining({
                path: "/@vite/client",
                search: "?v=1",
                headers: expect.objectContaining({
                    upgrade: "websocket",
                    connection: "Upgrade",
                }),
                rawHeaders: expect.arrayContaining(["Sec-WebSocket-Protocol", "vite-hmr"]),
                head: new Uint8Array([1, 2, 3]),
                client: expect.objectContaining({
                    write: expect.any(Function),
                    read: expect.any(Function),
                    end: expect.any(Function),
                    destroy: expect.any(Function),
                }),
            }),
        }));
        expect(socket.destroy).not.toHaveBeenCalled();
    });

    it("rejects public WebSocket upgrades that try to use the URL exchange token directly", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createUpgradeRouteApp();
        const validateAccess = vi.fn(() => ({ ok: true as const, preview }));
        const proxyWebSocket = vi.fn(async () => ({ ok: true as const }));
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess,
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
            openTunnel: vi.fn(),
            proxyWebSocket,
        } as never);

        const socket = createUpgradeSocket();
        await app.upgradeHandlers[0]?.({
            url: "/v1/local-services/public/public_preview_1/@vite/client?publicToken=token_1&v=1",
            headers: {
                host: "preview.happier.test",
                upgrade: "websocket",
                connection: "Upgrade",
            },
            rawHeaders: [],
        }, socket, new Uint8Array());

        expect(validateAccess).not.toHaveBeenCalled();
        expect(proxyWebSocket).not.toHaveBeenCalled();
        expect(new TextDecoder().decode(socket.write.mock.calls[0]?.[0])).toContain("403 Forbidden");
    });

    it("waits for downstream socket drain before resolving public preview WebSocket writes", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createUpgradeRouteApp();
        const socket = createBackpressureUpgradeSocket();
        const proxyWebSocket = vi.fn<NonNullable<RegisterLocalServicePublicRoutesOptions["proxyWebSocket"]>>(async (input) => {
            let writeResolved = false;
            void Promise.resolve(input.request.client.write(new Uint8Array([1]))).then(() => {
                writeResolved = true;
            });

            await Promise.resolve();
            expect(writeResolved).toBe(false);
            socket.emit("drain");
            await Promise.resolve();
            expect(writeResolved).toBe(true);

            return { ok: true as const };
        });

        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
            openTunnel: vi.fn(),
            proxyWebSocket,
        } as never);

        await app.upgradeHandlers[0]?.({
            url: "/v1/local-services/public/public_preview_1/@vite/client",
            headers: {
                host: "preview.happier.test",
                upgrade: "websocket",
                connection: "Upgrade",
                cookie: "happier_public_token=cookie_token_1",
            },
            rawHeaders: [],
        }, socket, new Uint8Array());

        expect(socket.write).toHaveBeenCalledWith(new Uint8Array([1]));
        expect(socket.once).toHaveBeenCalledWith("drain", expect.any(Function));
    });

    it("waits for downstream drain before closing public preview WebSocket error responses", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const app = createUpgradeRouteApp();
        const socket = createBackpressureUpgradeSocket();
        const proxyWebSocket = vi.fn(async () => ({ ok: true as const }));
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: false as const, reasonCode: "public_token_mismatch" })),
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
            openTunnel: vi.fn(),
            proxyWebSocket,
        } as never);

        const pending = Promise.resolve(app.upgradeHandlers[0]?.({
            url: "/v1/local-services/public/public_preview_1/@vite/client",
            headers: {
                host: "preview.happier.test",
                upgrade: "websocket",
                connection: "Upgrade",
                cookie: "happier_public_token=bad",
            },
            rawHeaders: [],
        }, socket, new Uint8Array()));

        await flushAsyncWork();
        expect(socket.write).toHaveBeenCalled();
        expect(socket.once).toHaveBeenCalledWith("drain", expect.any(Function));
        expect(socket.destroy).not.toHaveBeenCalled();

        socket.emit("drain");
        await pending;
        expect(proxyWebSocket).not.toHaveBeenCalled();
        expect(new TextDecoder().decode(socket.write.mock.calls[0]?.[0])).toContain("403 Forbidden");
        expect(socket.destroy).toHaveBeenCalled();
    });

    it.each(["close", "error"] as const)(
        "closes public preview WebSocket error responses when the downstream emits %s before drain",
        async (event) => {
            const mod = await loadPublicRoutesModule();
            expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
            if (!mod?.registerLocalServicePublicRoutes) return;

            const app = createUpgradeRouteApp();
            const socket = createBackpressureUpgradeSocket();
            const proxyWebSocket = vi.fn(async () => ({ ok: true as const }));
            mod.registerLocalServicePublicRoutes(app as never, {
                ...publicRouteFixture(),
                resolvePreview: vi.fn(() => preview),
                createExposure: vi.fn(() => ({ ok: true as const, exposure })),
                revokeExposure: vi.fn(),
                validateAccess: vi.fn(() => ({ ok: false as const, reasonCode: "public_token_mismatch" })),
                authorizeSessionAccess: allowSessionAccess(),
                proxyHttp: vi.fn(async () => ({ ok: true as const })),
                openTunnel: vi.fn(),
                proxyWebSocket,
            } as never);

            const pending = Promise.resolve(app.upgradeHandlers[0]?.({
                url: "/v1/local-services/public/public_preview_1/@vite/client",
                headers: {
                    host: "preview.happier.test",
                    upgrade: "websocket",
                    connection: "Upgrade",
                    cookie: "happier_public_token=bad",
                },
                rawHeaders: [],
            }, socket, new Uint8Array()));

            await flushAsyncWork();
            expect(socket.write).toHaveBeenCalled();
            expect(socket.once).toHaveBeenCalledWith("drain", expect.any(Function));
            expect(socket.destroy).not.toHaveBeenCalled();

            socket.emit(event);
            await expect(pending).resolves.toBeUndefined();
            expect(proxyWebSocket).not.toHaveBeenCalled();
            expect(new TextDecoder().decode(socket.write.mock.calls[0]?.[0])).toContain("403 Forbidden");
            expect(socket.destroy).toHaveBeenCalled();
        },
    );

    it("publishes public-scoped WebSocket observability without leaking preview scope", async () => {
        const mod = await loadPublicRoutesModule();
        expect(mod?.registerLocalServicePublicRoutes).toBeTypeOf("function");
        if (!mod?.registerLocalServicePublicRoutes) return;

        const emitted: PeerMediationObservabilityEventV1[] = [];
        const app = createUpgradeRouteApp();
        const proxyWebSocket: NonNullable<RegisterLocalServicePublicRoutesOptions["proxyWebSocket"]> = async (input) => {
            input.observability?.emit(createPeerMediationWebSocketEvent({
                kind: "websocket.opened",
                accountId: "account_1",
                machineId: "machine_1",
                previewId: "preview_1",
                tunnelId: "tunnel_1",
                substreamId: "substream_1",
                socketId: "socket_1",
                url: "/@vite/client?publicToken=secret&tab=hmr",
                headers: {
                    cookie: "happier_public_token=secret",
                    "sec-websocket-protocol": "vite-hmr",
                },
                nowMs: 1_000,
            }));
            return { ok: true };
        };
        mod.registerLocalServicePublicRoutes(app as never, {
            ...publicRouteFixture(),
            resolvePreview: vi.fn(() => preview),
            createExposure: vi.fn(() => ({ ok: true as const, exposure })),
            revokeExposure: vi.fn(),
            validateAccess: vi.fn(() => ({ ok: true as const, preview })),
            authorizeSessionAccess: allowSessionAccess(),
            proxyHttp: vi.fn(async () => ({ ok: true as const })),
            openTunnel: vi.fn(),
            proxyWebSocket,
            observability: {
                emit: (event: PeerMediationObservabilityEventV1) => {
                    emitted.push(event);
                },
            },
        } as never);

        await app.upgradeHandlers[0]?.({
            url: "/v1/local-services/public/public_preview_1/@vite/client",
            headers: {
                host: "preview.happier.test",
                upgrade: "websocket",
                connection: "Upgrade",
                cookie: "happier_public_token=cookie_token_1",
            },
            rawHeaders: [],
        }, createUpgradeSocket(), new Uint8Array());

        expect(emitted).toHaveLength(1);
        expect(emitted[0]?.scope).toEqual({
            kind: "publicPreview",
            publicExposureId: "public_preview_1",
        });
        expect(emitted[0]?.flow).toMatchObject({
            productRef: {
                kind: "publicExposure",
                id: "public_preview_1",
                redacted: false,
            },
        });
        const serialized = JSON.stringify(emitted[0]);
        expect(serialized).not.toContain("publicToken");
        expect(serialized).not.toContain('"kind":"preview"');
        expect(serialized).not.toContain('"id":"preview_1"');
        expect(serialized).not.toContain("secret");
    });

    // S-2: `authenticated` proved only that the caller held SOME account on this server. The
    // route must resolve access to the exposure's bound session and hand that fact to the runtime,
    // on BOTH data planes.
});
