import assert from "node:assert/strict";
import http from "node:http";
import { gunzipSync } from "node:zlib";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { Writable } from "node:stream";
import { expect, it } from "vitest";
import * as Sentry from "@sentry/node";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { enableErrorHandlers } from "@/app/api/utils/enableErrorHandlers";

import { initializeServerSentry, prepareServerSentryInstrumentation } from "./sentry";

it.each([0, 1])("exports redacted telemetry with tracing sample rate %s", async (tracesSampleRate) => {
    const envelopes: string[] = [];
    const canaries = {
        body: randomUUID(), query: randomUUID(), cookie: randomUUID(), header: randomUUID(),
        outgoing: randomUUID(), error: randomUUID(), cause: randomUUID(), thrownObject: randomUUID(),
    };
    let outboundRequestSeen = false;
    // The ingest transport is the external boundary; SDK integrations and native profiling remain real.
    const ingest = http.createServer((request, response) => {
        if (request.url === `/outgoing?q=${canaries.outgoing}`) {
            outboundRequestSeen = true;
            response.end();
            return;
        }
        const chunks: Buffer[] = [];
        request.on("data", (chunk: Buffer) => chunks.push(chunk));
        request.on("end", () => {
            const bytes = Buffer.concat(chunks);
            envelopes.push((request.headers["content-encoding"] === "gzip" ? gunzipSync(bytes) : bytes).toString());
            response.writeHead(200, { "content-type": "application/json" });
            response.end("{}");
        });
    });
    await new Promise<void>((resolve) => ingest.listen(0, "127.0.0.1", resolve));
    const address = ingest.address();
    assert.ok(address && typeof address !== "string");

    let closeApp: (() => Promise<void>) | undefined;
    try {
        // Runtime values distinguish submitted secrets from the SDK's source-code context lines.
        const password = randomUUID();
        const token = randomUUID();
        const causeToken = randomUUID();
        const pinoMarker = randomUUID();
        prepareServerSentryInstrumentation();
        initializeServerSentry({
            SENTRY_DSN: `http://public@127.0.0.1:${address.port}/1`,
            SENTRY_ENABLE_LOGS: "true",
            SENTRY_TRACES_SAMPLE_RATE: String(tracesSampleRate),
            SENTRY_PROFILE_SESSION_SAMPLE_RATE: String(tracesSampleRate),
        });
        expect(Sentry.getClient()?.getDataCollectionOptions()).toMatchObject({
            httpBodies: [],
            graphQL: { document: false, variables: false },
            genAI: { inputs: false, outputs: false },
        });
        const fastify: typeof import("fastify").default = createRequire(import.meta.url)("fastify");
        const app = fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();
        closeApp = () => app.close();
        enableErrorHandlers(app);
        app.post("/mcp", async () => {
            await new Promise<void>((resolve, reject) => {
                http.get(`http://127.0.0.1:${address.port}/outgoing?q=${canaries.outgoing}`, (response) => {
                    response.on("end", resolve);
                    response.resume();
                }).on("error", reject);
            });
            const cause = Object.assign(new SyntaxError(`cause quoted ${canaries.cause}`), { code: "ENOENT" });
            throw Object.assign(new TypeError(`request quoted ${canaries.error}`, { cause }), { code: "EINVAL" });
        });
        app.post("/mcp/object-failure", async () => {
            throw { input: canaries.thrownObject };
        });
        const baseUrl = await app.listen({ host: "127.0.0.1", port: 0 });
        const response = await fetch(`${baseUrl}/mcp?q=${canaries.query}`, {
            method: "POST",
            headers: {
                "content-type": "application/json",
                cookie: `fixture=${canaries.cookie}`,
                "x-fixture": canaries.header,
            },
            body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: {
                name: "artifact_update", arguments: { markdown: canaries.body },
            } }),
        });
        expect(response.status).toBe(500);
        await response.arrayBuffer();
        expect(outboundRequestSeen).toBe(true);
        const objectFailure = await fetch(`${baseUrl}/mcp/object-failure`, { method: "POST" });
        expect(objectFailure.status).toBe(500);
        await objectFailure.arrayBuffer();

        Sentry.withScope((scope) => {
            scope.setContext("fixture", { password, safe: "retained-context-577" });
            const cause = Object.assign(new Error("runtime-cause-577"), { botToken: causeToken });
            Sentry.captureException(new Error(`runtime-error-577 ${causeToken}`, { cause }));
        });
        Sentry.logger.error("runtime-log-577", { token });
        const pino: typeof import("pino") = createRequire(import.meta.url)("pino");
        const quietOutput = new Writable({ write(_chunk, _encoding, done) { done(); } });
        pino({ level: "error" }, quietOutput).error(pinoMarker);
        if (tracesSampleRate > 0) {
            Sentry.profiler.startProfiler();
            await Sentry.startSpan({ name: "runtime-transaction-577" }, async (span) => {
                span.setAttribute("password", password);
                let checksum = 0;
                for (let i = 0; i < 1_000_000; i++) checksum += Math.sqrt(i);
                expect(checksum).toBeGreaterThan(0);
            });
            Sentry.profiler.stopProfiler();
        }
        expect(await Sentry.flush()).toBe(true);

        const sent = envelopes.join("\n");
        expect(sent).toContain("runtime-error-577");
        expect(sent).toContain("runtime-cause-577");
        expect(sent).toContain("runtime-log-577");
        expect(sent).toContain(pinoMarker);
        expect(sent).toContain("retained-context-577");
        const mcpEvent = envelopes.find((envelope) =>
            envelope.includes('"type":"event"') && envelope.includes('"http.path":"/mcp"'));
        expect(mcpEvent).toBeDefined();
        expect(envelopes.some((envelope) =>
            envelope.includes('"type":"event"') && envelope.includes('"http.path":"/mcp/object-failure"'))).toBe(true);
        const exportedCanaries = Object.entries(canaries)
            .filter(([, canary]) => sent.includes(canary))
            .map(([source]) => source);
        expect(exportedCanaries).toEqual([]);
        expect(mcpEvent).toContain('"value":"TypeError (EINVAL)"');
        expect(mcpEvent).toContain('"value":"SyntaxError (ENOENT)"');
        expect(mcpEvent).toContain('"stacktrace":{"frames":');
        expect(sent).not.toContain(password);
        expect(sent).not.toContain(token);
        expect(sent).not.toContain(causeToken);
        if (tracesSampleRate > 0) {
            expect(sent).toContain('"type":"transaction"');
            expect(sent).toContain("runtime-transaction-577");
            expect(sent).toContain('"type":"profile_chunk"');
        }
    } finally {
        await closeApp?.();
        await Sentry.close();
        Sentry.getCurrentScope().setClient(undefined);
        await new Promise<void>((resolve, reject) => ingest.close((error) => error ? reject(error) : resolve()));
    }
});
