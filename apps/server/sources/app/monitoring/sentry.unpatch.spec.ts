import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import * as Sentry from "@sentry/node";

import { initializeServerSentry, prepareServerSentryInstrumentation } from "./sentry";

const requireFromHere = createRequire(import.meta.url);
const repoRoot = fileURLToPath(new URL("../../../../../", import.meta.url));
const serverRoot = join(repoRoot, "apps/server");

function runRealNodeEsmProbe(script: string): Record<string, unknown> {
    const stdout = execFileSync(process.execPath, [
        "--conditions=happier-source",
        "--import", "tsx",
        "--input-type=module",
        "--eval", script,
    ], {
        cwd: serverRoot,
        encoding: "utf8",
        env: { ...process.env, SENTRY_DSN: "", HAPPIER_SENTRY_DSN: "" },
    });
    const lastLine = stdout.trim().split("\n").pop() ?? "";
    return JSON.parse(lastLine) as Record<string, unknown>;
}

describe("Sentry OpenTelemetry instrumentation lifecycle", () => {
    afterEach(async () => {
        await Sentry.close();
    });

    it("unpatches preloaded pg.Client.prototype.query when SENTRY_DSN is unset", () => {
        prepareServerSentryInstrumentation();
        const pg: typeof import("pg") = requireFromHere("pg");
        expect(Boolean((pg.Client.prototype.query as { __wrapped?: boolean }).__wrapped)).toBe(true);

        initializeServerSentry({});

        expect(Boolean((pg.Client.prototype.query as { __wrapped?: boolean }).__wrapped)).toBe(false);
    });

    it("unpatches preloaded pg.Client.prototype.query when SENTRY_DSN is set with tracesSampleRate=0", () => {
        prepareServerSentryInstrumentation();
        const pg: typeof import("pg") = requireFromHere("pg");

        initializeServerSentry({
            SENTRY_DSN: "https://public@example.invalid/1",
            SENTRY_TRACES_SAMPLE_RATE: "0",
        });

        expect(Boolean((pg.Client.prototype.query as { __wrapped?: boolean }).__wrapped)).toBe(false);
    });

    it("instruments what is imported later without a second loader thread", () => {
        const probe = runRealNodeEsmProbe(String.raw`
            import module from 'node:module';
            import { prepareServerSentryInstrumentation } from './sources/app/monitoring/sentry.ts';
            let loaderThreads = 0;
            const register = module.register;
            module.register = (...args) => { loaderThreads++; return register(...args); };
            module.syncBuiltinESMExports();
            prepareServerSentryInstrumentation();
            const { Client } = await import('pg');
            console.log(JSON.stringify({ loaderThreads, postgres: Boolean(Client.prototype.query.__wrapped) }));
        `);
        expect(probe).toEqual({ loaderThreads: 0, postgres: true });
    });

    it("unpatches pg.Client.prototype.query in a real Node ESM + tsx runtime when SENTRY_DSN is unset or tracesSampleRate=0", () => {
        const disabled = runRealNodeEsmProbe(String.raw`
            import { initializeServerSentry, prepareServerSentryInstrumentation } from './sources/app/monitoring/sentry.ts';
            prepareServerSentryInstrumentation();
            const pg = (await import('pg')).default;
            const before = Boolean(pg.Client.prototype.query.__wrapped);
            initializeServerSentry({});
            const after = Boolean(pg.Client.prototype.query.__wrapped);
            console.log(JSON.stringify({ before, after }));
        `);
        expect(disabled).toEqual({ before: true, after: false });

        const importedAfterwards = runRealNodeEsmProbe(String.raw`
            import { initializeServerSentry, prepareServerSentryInstrumentation } from './sources/app/monitoring/sentry.ts';
            prepareServerSentryInstrumentation();
            initializeServerSentry({});
            const { Client } = await import('pg');
            console.log(JSON.stringify({ wrapped: Boolean(Client.prototype.query.__wrapped) }));
        `);
        expect(importedAfterwards).toEqual({ wrapped: false });

        const tracingOff = runRealNodeEsmProbe(String.raw`
            import * as Sentry from '@sentry/node';
            import { initializeServerSentry, prepareServerSentryInstrumentation } from './sources/app/monitoring/sentry.ts';
            prepareServerSentryInstrumentation();
            const pg = (await import('pg')).default;
            const before = Boolean(pg.Client.prototype.query.__wrapped);
            initializeServerSentry({
                SENTRY_DSN: 'https://public@example.invalid/1',
                SENTRY_TRACES_SAMPLE_RATE: '0',
            });
            const after = Boolean(pg.Client.prototype.query.__wrapped);
            await Sentry.close();
            console.log(JSON.stringify({ before, after }));
        `);
        expect(tracingOff).toEqual({ before: true, after: false });
    });
});
