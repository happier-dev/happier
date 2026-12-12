import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { countPhysicalCpus, createPrismaDriverAdapter, formatPostgresBeginStatement } from "./prismaDriverAdapters";

const processor = (physical: number, core: number) => `processor\t: 0\nphysical id\t: ${physical}\ncore id\t\t: ${core}\nflags\t\t: fpu\n`;


it("runs a SQLite query in a fresh source process without loading either network driver", () => {
    const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
    const result = execFileSync(process.execPath, [
        "--conditions=happier-source",
        "--import", "./packages/cli-common/registerSourceRuntime.mjs",
        "--input-type=module",
        "--eval", String.raw`
            import assert from 'node:assert/strict';
            import Module from 'node:module';
            import { createPrismaDriverAdapter } from './apps/server/sources/storage/prismaDriverAdapters.ts';

            const { factory } = createPrismaDriverAdapter('sqlite', 'file::memory:', { sqliteBusyTimeoutMs: 1000 });
            const adapter = await factory.connect();
            try {
                const result = await adapter.queryRaw({ sql: 'SELECT 1', args: [], argTypes: [] });
                assert.deepEqual(result.rows.map(row => row.map(Number)), [[1]]);
                const networkDrivers = Object.keys(Module._cache)
                    .filter(path => /[/\\]node_modules[/\\](pg|mariadb)[/\\]/.test(path));
                console.log(networkDrivers.length);
            } finally {
                await adapter.dispose();
            }
        `,
    ], {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, TSX_TSCONFIG_PATH: join(repoRoot, "apps/server/tsconfig.exec.json") },
    });
    expect(Number(result.trim())).toBe(0);
});

it("sends a PostgreSQL startup packet when Prisma and the server load different pg instances", () => {
    const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
    execFileSync(process.execPath, [
        "--conditions=happier-source",
        "--import", "./packages/cli-common/registerSourceRuntime.mjs",
        "--input-type=module",
        "--eval", String.raw`
            import assert from 'node:assert/strict';
            import { once } from 'node:events';
            import { createRequire, registerHooks } from 'node:module';
            import { createServer } from 'node:net';

            const serverManifest = new URL('./apps/server/package.json', import.meta.url);
            const require = createRequire(serverManifest);
            const prismaRequire = createRequire(require.resolve('@prisma/adapter-pg'));
            // Prime Prisma's real driver, then reload pg for the Server import only.
            const prismaPg = prismaRequire('pg');
            await import('@prisma/adapter-pg');
            delete prismaRequire.cache[prismaRequire.resolve('pg')];
            globalThis.fixturePg = prismaRequire('pg');
            assert.notEqual(globalThis.fixturePg.Pool, prismaPg.Pool);
            registerHooks({
                resolve(specifier, context, nextResolve) {
                    if (specifier === 'pg' && context.parentURL?.endsWith('/prismaDriverAdapters.ts')) {
                        return { url: 'data:text/javascript,export default globalThis.fixturePg', shortCircuit: true };
                    }
                    return nextResolve(specifier, context);
                },
            });
            const { createPrismaDriverAdapter } = await import('./apps/server/sources/storage/prismaDriverAdapters.ts');
            let startup;
            const wire = createServer(socket => {
                let packet = Buffer.alloc(0);
                socket.on('data', chunk => {
                    packet = Buffer.concat([packet, chunk]);
                    if (packet.length < 4 || packet.length < packet.readUInt32BE(0)) return;
                    startup = packet.subarray(8, packet.readUInt32BE(0)).toString().split('\0');
                    socket.destroy();
                });
            });
            wire.listen(0, '127.0.0.1');
            await once(wire, 'listening');
            const { port } = wire.address();
            const { factory } = createPrismaDriverAdapter(
                'postgres',
                'postgres://fixture:fixture@127.0.0.1:' + port + '/fixture?schema=fixture',
                { postgresApplicationName: 'happier-fixture' },
            );
            const adapter = await factory.connect();
            try {
                await assert.rejects(adapter.queryRaw({ sql: 'SELECT 1', args: [], argTypes: [] }));
                assert.ok(startup, 'expected a PostgreSQL startup packet');
                const params = new Map(Array.from({ length: (startup.length - 2) / 2 },
                    (_, index) => startup.slice(index * 2, index * 2 + 2)));
                assert.equal(params.get('options'), '-c search_path="fixture"');
                assert.equal(params.get('application_name'), 'happier-fixture');
                assert.equal(params.get('database'), 'fixture');
            } finally {
                await adapter.dispose();
                wire.close();
            }
        `,
    ], {
        cwd: repoRoot,
        encoding: "utf8",
        env: { ...process.env, TSX_TSCONFIG_PATH: join(repoRoot, "apps/server/tsconfig.exec.json") },
    });
});

it("reports SQLite statement attempts to the caller's observer, including a failed preparation", async () => {
    let attempts = 0;
    const { factory } = createPrismaDriverAdapter("sqlite", "file::memory:", {
        sqliteBusyTimeoutMs: 1000,
        onSqliteStatementAttempt: () => { attempts += 1; },
    });
    const adapter = await factory.connect();
    try {
        expect(attempts).toBe(0);
        const result = await adapter.queryRaw({ sql: "SELECT 1", args: [], argTypes: [] });
        expect(result.rows.map(row => row.map(Number))).toEqual([[1]]);
        await expect(adapter.queryRaw({ sql: "SELECT unknown_column", args: [], argTypes: [] })).rejects.toThrow();
        expect(attempts).toBe(2);
    } finally {
        await adapter.dispose();
    }
});

describe("PostgreSQL/MySQL pool default", () => {
    it("counts physical cores the way the Rust engine sized its default pool", () => {
        // Two sockets, two cores each, two hyperthreads per core: 8 logical, 4 physical.
        const cpuInfo = [processor(0, 0), processor(0, 0), processor(0, 1), processor(0, 1),
            processor(1, 0), processor(1, 0), processor(1, 1), processor(1, 1)].join("\n");
        expect(countPhysicalCpus(cpuInfo, 8)).toBe(4);
    });

    it("falls back to the logical count where no core topology is reported", () => {
        expect(countPhysicalCpus(null, 6)).toBe(6);
        expect(countPhysicalCpus("processor\t: 0\nBogoMIPS\t: 50.00\n", 2)).toBe(2);
    });
});

describe("PostgreSQL single-statement BEGIN framing", () => {
    it("combines validated isolation levels, read-only mode, and statement_timeout into one wire statement and fails closed on unknown modes", () => {
        expect(formatPostgresBeginStatement("REPEATABLE READ", true)).toBe("BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY");
        expect(formatPostgresBeginStatement("READ COMMITTED", false)).toBe("BEGIN ISOLATION LEVEL READ COMMITTED");
        expect(formatPostgresBeginStatement("SERIALIZABLE", true)).toBe("BEGIN ISOLATION LEVEL SERIALIZABLE, READ ONLY");
        expect(formatPostgresBeginStatement("SERIALIZABLE", false)).toBe("BEGIN ISOLATION LEVEL SERIALIZABLE");
        expect(formatPostgresBeginStatement(undefined, true)).toBe("BEGIN READ ONLY");
        expect(formatPostgresBeginStatement(undefined, false)).toBeNull();
        expect(formatPostgresBeginStatement("REPEATABLE READ; DROP TABLE users", true)).toBeNull();

        expect(formatPostgresBeginStatement("REPEATABLE READ", true, 15_000)).toBe(
            "BEGIN ISOLATION LEVEL REPEATABLE READ, READ ONLY; SET LOCAL statement_timeout = 15000",
        );
        expect(formatPostgresBeginStatement("READ COMMITTED", false, 15_000)).toBe(
            "BEGIN ISOLATION LEVEL READ COMMITTED; SET LOCAL statement_timeout = 15000",
        );
        expect(formatPostgresBeginStatement(undefined, false, 1_500)).toBe(
            "BEGIN; SET LOCAL statement_timeout = 1500",
        );
        // Invalid/non-positive/non-integer timeout values fail closed and omit SET LOCAL.
        expect(formatPostgresBeginStatement("READ COMMITTED", false, 0)).toBe("BEGIN ISOLATION LEVEL READ COMMITTED");
        expect(formatPostgresBeginStatement("READ COMMITTED", false, -10)).toBe("BEGIN ISOLATION LEVEL READ COMMITTED");
        expect(formatPostgresBeginStatement("READ COMMITTED", false, 12.5)).toBe("BEGIN ISOLATION LEVEL READ COMMITTED");
        expect(formatPostgresBeginStatement("READ COMMITTED", false, Number.NaN)).toBe("BEGIN ISOLATION LEVEL READ COMMITTED");
    });
});
