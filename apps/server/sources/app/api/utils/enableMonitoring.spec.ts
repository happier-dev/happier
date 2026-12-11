import Fastify from "fastify";
import { type ZodTypeProvider } from "fastify-type-provider-zod";
import { afterEach, describe, expect, it, vi } from "vitest";

import { register } from "@/app/monitoring/metrics/registry";
import { createPrismaDriverAdapter } from "@/storage/prismaDriverAdapters";
import { log } from "@/utils/logging/log";
import { recordWebLatencySqliteStatementAttempt } from "@/utils/webLatencyTrace";
import { enableMonitoring } from "./enableMonitoring";
import type { Fastify as HappierFastify } from "../types";

// Logging is a process-output boundary; keep expected failure-path tests quiet.
vi.mock("@/utils/logging/log", () => ({
    log: vi.fn(),
    logger: { isLevelEnabled: () => true },
}));

type MetricSample = {
    labels: Record<string, string>;
    value: number;
};

async function readMetricSamples(name: string): Promise<MetricSample[]> {
    const metrics = await register.getMetricsAsJSON();
    const metric = metrics.find((entry) => entry.name === name);
    if (!metric) return [];
    return metric.values.map((value) => ({
        labels: Object.fromEntries(
            Object.entries(value.labels ?? {}).map(([key, labelValue]) => [key, String(labelValue)]),
        ),
        value: Number(value.value),
    }));
}

function createMonitoringApp(): HappierFastify {
    return Fastify({ logger: false }).withTypeProvider<ZodTypeProvider>() as unknown as HappierFastify;
}

describe("enableMonitoring", () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it("logs SQLite statement attempts under their own completed HTTP request", async () => {
        vi.stubEnv("HAPPIER_WEB_LATENCY_TRACE", "1");
        vi.mocked(log).mockClear();
        const app = createMonitoringApp();
        const { factory } = createPrismaDriverAdapter("sqlite", "file::memory:", {
            sqliteBusyTimeoutMs: 0,
            onSqliteStatementAttempt: recordWebLatencySqliteStatementAttempt,
        });
        const adapter = await factory.connect();
        const sql = (statement: string) => ({ sql: statement, args: [], argTypes: [] });
        enableMonitoring(app);
        app.get("/transaction", async () => {
            const tx = await adapter.startTransaction();
            try {
                await tx.queryRaw(sql("SELECT 1 AS private_alias"));
                await tx.executeRaw(sql("COMMIT"));
            } finally {
                await tx.commit();
            }
            return { ok: true };
        });
        app.get("/read", async () => {
            await adapter.queryRaw(sql("SELECT 2 AS private_alias"));
            return { ok: true };
        });

        try {
            const replies = await Promise.all([
                app.inject({ url: "/transaction", headers: { "request-id": "caller-supplied" } }),
                app.inject("/read"),
            ]);
            expect(replies.map(reply => reply.statusCode)).toEqual([200, 200]);
            expect(replies.map(reply => reply.headers["x-request-id"])).toEqual(["req-1", "req-2"]);
            const summaries = vi.mocked(log).mock.calls
                .map(([fields]) => fields)
                .filter(fields => fields && typeof fields === "object" && "phase" in fields);
            expect(summaries).toEqual(expect.arrayContaining([
                expect.objectContaining({ phase: "http.GET./transaction", requestId: "req-1", sqliteStatementAttempts: 4 }),
                expect.objectContaining({ phase: "http.GET./read", requestId: "req-2", sqliteStatementAttempts: 1 }),
            ]));
            expect(JSON.stringify(summaries)).not.toContain("private_alias");
        } finally {
            vi.unstubAllEnvs();
            await app.close();
            await adapter.dispose();
        }
    });

    it("does not retain a separate metric series for every unmatched request path", async () => {
        register.resetMetrics();
        const app = createMonitoringApp();
        enableMonitoring(app);
        app.get("/known/:id", async () => ({ ok: true }));
        await app.ready();

        try {
            for (let index = 0; index < 1000; index += 1) {
                const response = await app.inject({ method: "GET", url: `/missing/${index}` });
                expect(response.statusCode).toBe(404);
            }
            await app.inject({ method: "GET", url: "/known/one" });
            await app.inject({ method: "GET", url: "/known/two" });
            expect((await app.inject({ method: "POST", url: "/known/one" })).statusCode).toBe(404);

            for (const metric of ["http_requests_total", "http_request_duration_seconds"]) {
                const samples = await readMetricSamples(metric);
                const unmatchedRoutes = new Set(samples
                    .filter((sample) => sample.labels.status === "404")
                    .map((sample) => sample.labels.route));
                expect(unmatchedRoutes.size).toBe(1);
                expect(samples.some((sample) => sample.labels.route === "/known/:id")).toBe(true);

                const recorded = await register.getSingleMetric(metric)!.get();
                const counts = recorded.values.filter((sample) => !('metricName' in sample)
                    || sample.metricName === `${metric}_count`);
                expect(counts).toEqual(expect.arrayContaining([
                    expect.objectContaining({ labels: { method: "GET", route: [...unmatchedRoutes][0], status: "404" }, value: 1000 }),
                    expect.objectContaining({ labels: { method: "POST", route: [...unmatchedRoutes][0], status: "404" }, value: 1 }),
                    expect.objectContaining({ labels: { method: "GET", route: "/known/:id", status: "200" }, value: 2 }),
                ]));
            }
        } finally {
            await app.close();
        }
    });

    it("records hot endpoint metrics only for auth and changes route families", async () => {
        register.resetMetrics();
        const app = createMonitoringApp();
        enableMonitoring(app);
        app.get("/v2/changes", async () => ({ ok: true }));
        app.post("/v1/auth", async () => ({ ok: true }));
        app.get("/v1/other", async () => ({ ok: true }));
        await app.ready();

        try {
            await app.inject({ method: "GET", url: "/v2/changes" });
            await app.inject({ method: "POST", url: "/v1/auth" });
            await app.inject({ method: "GET", url: "/v1/other" });

            const samples = await readMetricSamples("http_hot_endpoint_requests_total");
            expect(samples).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        labels: { family: "changes", route: "/v2/changes", method: "GET", status: "200" },
                        value: 1,
                    }),
                    expect.objectContaining({
                        labels: { family: "auth", route: "/v1/auth", method: "POST", status: "200" },
                        value: 1,
                    }),
                ]),
            );
            expect(
                samples.find((sample) => sample.labels.route === "/v1/other"),
            ).toBeUndefined();
        } finally {
            await app.close();
        }
    });

    it("returns process liveness for /health when the database is unavailable", async () => {
        register.resetMetrics();
        const app = createMonitoringApp();

        try {
            enableMonitoring(app);
            await app.ready();

            const res = await app.inject({ method: "GET", url: "/health" });
            expect(res.statusCode).toBe(200);
            const body = res.json() as { status?: string; timestamp?: string; service?: string };
            expect(body.status).toBe("ok");
            expect(body.service).toBe("happier-server");
            expect(typeof body.timestamp).toBe("string");
            expect(await readMetricSamples("db_readiness_checks_total")).toEqual([]);
            expect(await readMetricSamples("db_readiness_duration_seconds")).toEqual([]);
        } finally {
            await app.close().catch(() => {});
        }
    });

    it.each(["/live", "/health/db"])("does not register removed monitoring alias %s", async (url) => {
        const app = createMonitoringApp();

        try {
            enableMonitoring(app);
            await app.ready();

            const res = await app.inject({ method: "GET", url });
            expect(res.statusCode).toBe(404);
        } finally {
            await app.close().catch(() => {});
        }
    });

    it("records successful database readiness checks with duration telemetry", async () => {
        register.resetMetrics();
        const app = createMonitoringApp();

        try {
            enableMonitoring(app, { databaseReadinessProbe: async () => [{ one: 1 }] });
            await app.ready();

            const res = await app.inject({ method: "GET", url: "/ready" });
            expect(res.statusCode).toBe(200);
            expect(await readMetricSamples("db_readiness_checks_total")).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        labels: { result: "ok", reason: "none" },
                        value: 1,
                    }),
                ]),
            );
            expect(await readMetricSamples("db_readiness_duration_seconds")).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        labels: { result: "ok", reason: "none", le: expect.any(String) },
                    }),
                ]),
            );
        } finally {
            await app.close().catch(() => {});
        }
    });

    it("coalesces concurrent database readiness checks into a single probe", async () => {
        register.resetMetrics();
        const app = createMonitoringApp();
        const query = { resolve: null as ((value: unknown) => void) | null };
        const databaseReadinessProbe = vi.fn(() => new Promise((resolve) => {
            query.resolve = resolve;
        }));

        try {
            enableMonitoring(app, { databaseReadinessProbe });
            await app.ready();

            const first = app.inject({ method: "GET", url: "/ready" });
            const second = app.inject({ method: "GET", url: "/ready" });

            await vi.waitFor(() => {
                expect(databaseReadinessProbe).toHaveBeenCalledTimes(1);
            });

            query.resolve?.([{ one: 1 }]);
            const [firstRes, secondRes] = await Promise.all([first, second]);

            expect(firstRes.statusCode).toBe(200);
            expect(secondRes.statusCode).toBe(200);
            expect(databaseReadinessProbe).toHaveBeenCalledTimes(1);
            expect(await readMetricSamples("db_readiness_checks_total")).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        labels: { result: "ok", reason: "none" },
                        value: 2,
                    }),
                ]),
            );
        } finally {
            await app.close().catch(() => {});
        }
    });

    it("returns sanitized 503 readiness details and metrics when database readiness is unavailable", async () => {
        register.resetMetrics();
        const app = createMonitoringApp();

        try {
            enableMonitoring(app, { databaseReadinessProbe: async () => { throw new Error("SQLITE_CANTOPEN: cannot open database"); } });
            await app.ready();

            const res = await app.inject({ method: "GET", url: "/ready" });
            expect(res.statusCode).toBe(503);
            const body = res.json() as { status?: string; service?: string; error?: string };
            expect(body.status).toBe("error");
            expect(body.service).toBe("happier-server");
            expect(body.error).toBe("Database connectivity failed");
            expect(await readMetricSamples("db_readiness_checks_total")).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        labels: { result: "error", reason: "db_error" },
                        value: 1,
                    }),
                ]),
            );
            expect(await readMetricSamples("db_readiness_duration_seconds")).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        labels: { result: "error", reason: "db_error", le: expect.any(String) },
                    }),
                ]),
            );
        } finally {
            await app.close().catch(() => {});
        }
    });

    it("returns 503 when database readiness exceeds the configured timeout", async () => {
        register.resetMetrics();
        vi.useFakeTimers();
        const app = createMonitoringApp();

        try {
            enableMonitoring(app, {
                env: { HAPPIER_DB_READINESS_TIMEOUT_MS: "25" },
                databaseReadinessProbe: () => new Promise(() => {}),
            });
            await app.ready();

            const response = app.inject({ method: "GET", url: "/ready" });
            await vi.advanceTimersByTimeAsync(25);

            const res = await response;
            expect(res.statusCode).toBe(503);
            const body = res.json() as { status?: string; service?: string; error?: string };
            expect(body.status).toBe("error");
            expect(body.service).toBe("happier-server");
            expect(body.error).toBe("Database connectivity failed");
            expect(await readMetricSamples("db_readiness_checks_total")).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        labels: { result: "timeout", reason: "db_timeout" },
                        value: 1,
                    }),
                ]),
            );
            expect(await readMetricSamples("db_readiness_duration_seconds")).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        labels: { result: "timeout", reason: "db_timeout", le: expect.any(String) },
                    }),
                ]),
            );
        } finally {
            vi.useRealTimers();
            await app.close().catch(() => {});
        }
    });

    it("uses a 15s default database readiness timeout", async () => {
        register.resetMetrics();
        vi.useFakeTimers();
        const app = createMonitoringApp();

        try {
            enableMonitoring(app, {
                env: {},
                databaseReadinessProbe: () => new Promise(() => {}),
            });
            await app.ready();

            const response = app.inject({ method: "GET", url: "/ready" });
            let settled = false;
            void response.finally(() => {
                settled = true;
            });

            await vi.advanceTimersByTimeAsync(5_000);
            expect(settled).toBe(false);

            await vi.advanceTimersByTimeAsync(10_000);
            const res = await response;
            expect(res.statusCode).toBe(503);
            expect(await readMetricSamples("db_readiness_checks_total")).toEqual(
                expect.arrayContaining([
                    expect.objectContaining({
                        labels: { result: "timeout", reason: "db_timeout" },
                        value: 1,
                    }),
                ]),
            );
        } finally {
            vi.useRealTimers();
            await app.close().catch(() => {});
        }
    });

    it("returns 503 from /health during shutdown without querying the database", async () => {
        vi.resetModules();
        register.resetMetrics();
        const app = createMonitoringApp();
        const databaseReadinessProbe = vi.fn(async () => [{ one: 1 }]);

        try {
            const { enableMonitoring: enableMonitoringAfterReset } = await import("./enableMonitoring");
            const { initiateShutdown } = await import("@/utils/process/shutdown");
            enableMonitoringAfterReset(app, { databaseReadinessProbe });
            await app.ready();
            await initiateShutdown("test");

            const res = await app.inject({ method: "GET", url: "/health" });
            expect(res.statusCode).toBe(503);
            const body = res.json() as { status?: string; service?: string; reason?: string };
            expect(body.status).toBe("error");
            expect(body.service).toBe("happier-server");
            expect(body.reason).toBe("shutting_down");
            expect(databaseReadinessProbe).not.toHaveBeenCalled();
            expect(await readMetricSamples("db_readiness_checks_total")).toEqual([]);
        } finally {
            await app.close().catch(() => {});
        }
    });

    it("returns 503 from /ready during shutdown without querying the database", async () => {
        vi.resetModules();
        register.resetMetrics();
        const app = createMonitoringApp();
        const databaseReadinessProbe = vi.fn(async () => [{ one: 1 }]);

        try {
            const { enableMonitoring: enableMonitoringAfterReset } = await import("./enableMonitoring");
            const { initiateShutdown } = await import("@/utils/process/shutdown");
            enableMonitoringAfterReset(app, { databaseReadinessProbe });
            await app.ready();
            await initiateShutdown("test");

            const res = await app.inject({ method: "GET", url: "/ready" });
            expect(res.statusCode).toBe(503);
            const body = res.json() as { status?: string; service?: string; reason?: string };
            expect(body.status).toBe("error");
            expect(body.service).toBe("happier-server");
            expect(body.reason).toBe("shutting_down");
            expect(databaseReadinessProbe).not.toHaveBeenCalled();
            expect(await readMetricSamples("db_readiness_checks_total")).toEqual([]);
        } finally {
            await app.close().catch(() => {});
        }
    });
});
