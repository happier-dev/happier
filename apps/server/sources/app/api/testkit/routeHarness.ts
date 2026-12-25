import { EventEmitter } from 'node:events';
import type { FastifyReply, FastifyRequest } from "fastify";
import { vi } from "vitest";

type RouteMethod = "GET" | "POST" | "PATCH" | "DELETE" | "PUT" | "HEAD" | "OPTIONS";
type RouteHandler = (request: any, reply: any) => unknown | Promise<unknown>;
type RouteRateLimit = Readonly<{ keyGenerator?: (...args: any[]) => unknown }> & Record<string, unknown>;
// Keep the public assertion shape compatible with existing callers. Route
// registrations enter through `any` and can still carry Fastify's `false`
// sentinel at runtime, which tests such as the voice aliases assert directly.
type RouteConfig = Readonly<{ rateLimit?: RouteRateLimit }> & Record<string, unknown>;
type RouteOpts = Readonly<{ onRequest?: unknown; preHandler?: unknown; config?: RouteConfig }> & Record<string, unknown>;
type RouteEntry = Readonly<{ opts: RouteOpts; handler: RouteHandler }>;
type AuthenticationRequest = Partial<Pick<FastifyRequest, "userId" | "authTokenKind" | "authAuthority">>;

export type FakeRouteApp = {
    authenticate: ReturnType<typeof vi.fn<(request: AuthenticationRequest, reply: Pick<FastifyReply, "code" | "send">) => void>>;
    routes: Map<string, RouteEntry>;
    withTypeProvider: () => FakeRouteApp;
    register: (plugin: (app: FakeRouteApp) => unknown) => void;
    after: (listener: (error: Error | null) => void) => void;
    addHook: (name: string, listener: (...args: any[]) => unknown) => void;
    rateLimit: ReturnType<typeof vi.fn>;
    addContentTypeParser: (...args: any[]) => void;
    removeContentTypeParser: (...args: any[]) => void;
    route: (opts: Readonly<{
        method: RouteMethod | readonly RouteMethod[];
        url: string;
        handler: RouteHandler;
    }> & RouteOpts) => void;
    get: {
        (path: string, handler: RouteHandler): void;
        (path: string, opts: any, handler: RouteHandler): void;
    };
    post: {
        (path: string, handler: RouteHandler): void;
        (path: string, opts: any, handler: RouteHandler): void;
    };
    patch: {
        (path: string, handler: RouteHandler): void;
        (path: string, opts: any, handler: RouteHandler): void;
    };
    delete: {
        (path: string, handler: RouteHandler): void;
        (path: string, opts: any, handler: RouteHandler): void;
    };
    put: {
        (path: string, handler: RouteHandler): void;
        (path: string, opts: any, handler: RouteHandler): void;
    };
    head: {
        (path: string, handler: RouteHandler): void;
        (path: string, opts: any, handler: RouteHandler): void;
    };
    options: {
        (path: string, handler: RouteHandler): void;
        (path: string, opts: any, handler: RouteHandler): void;
    };
};

function resolveOptsAndHandler(
    path: string,
    optsOrHandler: unknown,
    maybeHandler: unknown,
): Readonly<{ opts: RouteOpts; handler: RouteHandler }> {
    if (typeof optsOrHandler === "function") {
        return { opts: {}, handler: optsOrHandler as RouteHandler };
    }
    if (typeof maybeHandler === "function") {
        return { opts: (optsOrHandler ?? {}) as RouteOpts, handler: maybeHandler as RouteHandler };
    }
    throw new Error(`Invalid route registration for "${path}": missing handler function`);
}

export function createFakeRouteApp(): FakeRouteApp {
    const routes = new Map<string, RouteEntry>();
    const sharedRateLimitHandler = vi.fn();
    const authenticate = vi.fn((request: AuthenticationRequest, _reply: Pick<FastifyReply, "code" | "send">) => {
        if (typeof request.userId !== "string") return;
        request.authTokenKind ??= "account";
        request.authAuthority ??= "present_user";
    });
    const register = (method: RouteMethod, path: string, opts: RouteOpts, handler: RouteHandler) => {
        routes.set(`${method} ${path}`, { opts, handler });
    };

    return {
        authenticate,
        routes,
        // Fastify's type-provider selection changes TypeScript inference only.
        withTypeProvider() {
            return this;
        },
        register(plugin) {
            void plugin(this);
        },
        after(listener) {
            listener(null);
        },
        addHook() {},
        rateLimit: vi.fn(() => sharedRateLimitHandler),
        addContentTypeParser() {},
        removeContentTypeParser() {},
        route(opts) {
            const methods = Array.isArray(opts.method) ? opts.method : [opts.method];
            for (const method of methods) {
                register(method, opts.url, opts, opts.handler);
            }
        },
        get(path: string, optsOrHandler: unknown, maybeHandler?: unknown) {
            const { opts, handler } = resolveOptsAndHandler(path, optsOrHandler, maybeHandler);
            register("GET", path, opts ?? {}, handler);
        },
        post(path: string, optsOrHandler: unknown, maybeHandler?: unknown) {
            const { opts, handler } = resolveOptsAndHandler(path, optsOrHandler, maybeHandler);
            register("POST", path, opts ?? {}, handler);
        },
        patch(path: string, optsOrHandler: unknown, maybeHandler?: unknown) {
            const { opts, handler } = resolveOptsAndHandler(path, optsOrHandler, maybeHandler);
            register("PATCH", path, opts ?? {}, handler);
        },
        delete(path: string, optsOrHandler: unknown, maybeHandler?: unknown) {
            const { opts, handler } = resolveOptsAndHandler(path, optsOrHandler, maybeHandler);
            register("DELETE", path, opts ?? {}, handler);
        },
        put(path: string, optsOrHandler: unknown, maybeHandler?: unknown) {
            const { opts, handler } = resolveOptsAndHandler(path, optsOrHandler, maybeHandler);
            register("PUT", path, opts ?? {}, handler);
        },
        head(path: string, optsOrHandler: unknown, maybeHandler?: unknown) {
            const { opts, handler } = resolveOptsAndHandler(path, optsOrHandler, maybeHandler);
            register("HEAD", path, opts ?? {}, handler);
        },
        options(path: string, optsOrHandler: unknown, maybeHandler?: unknown) {
            const { opts, handler } = resolveOptsAndHandler(path, optsOrHandler, maybeHandler);
            register("OPTIONS", path, opts ?? {}, handler);
        },
    };
}

export function getRouteHandler(
    app: FakeRouteApp,
    method: RouteMethod,
    path: string,
): RouteHandler {
    const entry = getRouteEntry(app, method, path);

    const resolvePreHandlers = (raw: unknown): Array<(request: any, reply: any) => unknown | Promise<unknown>> => {
        if (typeof raw === "function") return [raw as any];
        if (Array.isArray(raw)) return raw.filter((h): h is any => typeof h === "function");
        return [];
    };

    const onRequestHandlers = resolvePreHandlers(entry.opts.onRequest);
    const preHandlers = resolvePreHandlers(entry.opts.preHandler);

    return async (request, reply) => {
        request.routeOptions ??= entry.opts;
        for (const handler of [...onRequestHandlers, ...preHandlers]) {
            const result = await handler(request, reply);
            if (reply?.sent === true) {
                return undefined;
            }
            if (typeof result !== "undefined") {
                return result;
            }
        }
        return await entry.handler(request, reply);
    };
}

export function getRouteEntry(
    app: FakeRouteApp,
    method: RouteMethod,
    path: string,
): RouteEntry {
    const entry = app.routes.get(`${method} ${path}`);
    if (!entry) {
        throw new Error(`Missing route handler for ${method} ${path}`);
    }
    return entry;
}

export function createReplyStub() {
    const reply: any = {
        sent: false,
        statusCode: 200,
        headers: {} as Record<string, string>,
        raw: new EventEmitter(),
        send: vi.fn((payload: any) => {
            reply.sent = true;
            reply.raw.emit('finish');
            return payload;
        }),
        code: vi.fn((statusCode: number) => {
            reply.statusCode = statusCode;
            return reply;
        }),
        header: vi.fn((name: string, value: string) => {
            reply.headers[name] = value;
            return reply;
        }),
        // This harness exposes application payloads; Fastify owns wire serialization.
        serializer: vi.fn((_serializer: (payload: unknown) => string) => reply),
    };
    return reply;
}
