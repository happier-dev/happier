import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import {
    RelationshipStatus,
    applyConfiguredDatabaseConnectionLimit,
    db,
    getDbProviderFromEnv,
    getPrismaConnectionLimit,
    initDbPostgres,
    requireDbProviderFromEnv,
    isPrismaErrorCode,
    isPrismaUniqueConstraintError,
    shutdownDbClient,
} from "./prisma";

function parseEnumValues(schemaText: string, enumName: string): string[] {
    const block = schemaText.match(new RegExp(`enum\\s+${enumName}\\s*\\{([\\s\\S]*?)\\}`, "m"));
    if (!block?.[1]) {
        throw new Error(`enum ${enumName} not found in schema`);
    }
    return block[1]
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith("//"))
        .map((line) => line.split(/\s+/)[0])
        .filter(Boolean);
}

describe("storage/prisma", () => {
    it("throws a helpful error when db is accessed before initialization", () => {
        // `db` is a proxy so simply importing it is fine; accessing properties should fail loudly until initDb* runs.
        // Use a regex match to avoid brittle exact-string assertions.
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        expect(() => (db as any).user).toThrow(/not initialized/i);
    });

    it("RelationshipStatus matches prisma/schema.prisma", () => {
        const root = join(process.cwd());
        const fullSchema = readFileSync(join(root, "prisma", "schema.prisma"), "utf-8");

        const fullValues = parseEnumValues(fullSchema, "RelationshipStatus");

        const exportedValues = Object.values(RelationshipStatus);
        expect(exportedValues.sort()).toEqual([...new Set(fullValues)].sort());
    });

    it("exposes the runtime activity projection in every supported schema", () => {
        for (const providerRoot of ["prisma", "prisma/sqlite", "prisma/mysql"]) {
            const schema = readFileSync(join(providerRoot, "schema.prisma"), "utf8");
            const session = schema.match(/model Session \{([\s\S]*?)\n\}/)?.[1];
            expect(session).toMatch(/^\s*runtimeActivityState\s+/m);
            expect(session).toMatch(/^\s*runtimeActivityActiveCount\s+/m);
            expect(session).toMatch(/^\s*runtimeActivityObservedAt\s+/m);
            expect(session).toMatch(/^\s*runtimeActivityRevision\s+/m);
        }
    });

    it("defines the External Sessions publication authority in every supported schema", () => {
        const root = join(process.cwd());
        const providerRoots = [
            join(root, "prisma"),
            join(root, "prisma", "sqlite"),
            join(root, "prisma", "mysql"),
        ];
        const expectedFields = [
            "currentStorageState",
            "acceptedThroughServerSeq",
            "materializationPublicationId",
            "materializedThroughSourceAt",
            "publishedThroughServerSeq",
        ];

        for (const providerRoot of providerRoots) {
            const schema = readFileSync(join(providerRoot, "schema.prisma"), "utf-8");
            const sessionModel = schema.match(/model Session \{([\s\S]*?)\n\}/)?.[1];
            expect(sessionModel, `${providerRoot} Session model`).toBeDefined();
            for (const field of expectedFields) {
                expect(sessionModel).toMatch(new RegExp(`^\\s*${field}\\s+`, "m"));
            }
            expect(sessionModel).toMatch(/^\s*currentStorageState\s+String\s+@default\("hosted"\)\s*$/m);

        }
    });

    it("detects Prisma-like error codes without relying on Prisma error classes", () => {
        expect(isPrismaErrorCode({ code: "P2034" }, "P2034")).toBe(true);
        expect(isPrismaErrorCode({ code: "P2002" }, "P2034")).toBe(false);
        expect(isPrismaErrorCode(new Error("no code"), "P2034")).toBe(false);
        expect(isPrismaErrorCode(null, "P2034")).toBe(false);
    });

    it("recognizes unique constraints from Prisma model and raw SQL writes on every supported provider", () => {
        const raw = (kind: string, originalCode: string) => ({
            code: "P2010",
            meta: { driverAdapterError: { cause: { kind, originalCode, originalMessage: "constraint failed" } } },
        });
        expect(isPrismaUniqueConstraintError({ code: "P2002" })).toBe(true);
        expect(isPrismaUniqueConstraintError(raw("UniqueConstraintViolation", "23505"))).toBe(true);
        expect(isPrismaUniqueConstraintError(raw("postgres", "23505"))).toBe(true);
        expect(isPrismaUniqueConstraintError(raw("mysql", "1062"))).toBe(true);
        expect(isPrismaUniqueConstraintError(raw("sqlite", "2067"))).toBe(true);
        expect(isPrismaUniqueConstraintError(raw("sqlite", "1555"))).toBe(true);
        expect(isPrismaUniqueConstraintError(raw("sqlite", "787"))).toBe(false);
        expect(isPrismaUniqueConstraintError(raw("postgres", "23503"))).toBe(false);
        expect(isPrismaUniqueConstraintError({ code: "P2010", meta: {} })).toBe(false);
        expect(isPrismaUniqueConstraintError(new Error("UNIQUE constraint failed: table.column"))).toBe(false);
    });

    it("parses DB provider from env with a fallback", () => {
        expect(getDbProviderFromEnv({}, "postgres")).toBe("postgres");
        expect(getDbProviderFromEnv({ HAPPY_DB_PROVIDER: "mysql" }, "postgres")).toBe("mysql");
        expect(getDbProviderFromEnv({ HAPPIER_DB_PROVIDER: " sqlite " }, "postgres")).toBe("sqlite");
        expect(getDbProviderFromEnv({ HAPPY_DB_PROVIDER: "nope" }, "postgres")).toBe("postgres");
    });

    it("can require an explicitly configured DB provider", () => {
        expect(requireDbProviderFromEnv({}, "sqlite")).toBe("sqlite");
        expect(requireDbProviderFromEnv({ HAPPIER_DB_PROVIDER: "postgresql" }, "sqlite")).toBe("postgres");
        expect(() => requireDbProviderFromEnv({ HAPPY_DB_PROVIDER: "postgress" }, "sqlite")).toThrow(/Unsupported/);
    });

    it("applies an explicit database connection limit from env to the database url", () => {
        const limited = applyConfiguredDatabaseConnectionLimit(
            "postgresql://user:pass@db.example.com:5432/happier?sslmode=require",
            { HAPPIER_DB_CONNECTION_LIMIT: "7" },
        );

        expect(limited).toBe("postgresql://user:pass@db.example.com:5432/happier?sslmode=require&connection_limit=7");
    });

    it("leaves the database url unchanged when no explicit connection limit is configured", () => {
        const original = "postgresql://user:pass@db.example.com:5432/happier?sslmode=require";
        expect(applyConfiguredDatabaseConnectionLimit(original, {})).toBe(original);
    });

    it.each(["file:./relative db.sqlite", "file:C:\\Users\\fixture\\data.sqlite"])("preserves the Prisma SQLite path when overriding its pool (%s)", (databaseUrl) => {
        expect(applyConfiguredDatabaseConnectionLimit(`${databaseUrl}?socket_timeout=5&connection_limit=2`, {
            HAPPIER_DB_CONNECTION_LIMIT: "3",
        })).toBe(`${databaseUrl}?socket_timeout=5&connection_limit=3`);
    });

    it.each([
        { query: "", override: "", expected: null },
        { query: "?connection_limit=invalid", override: "", expected: null },
        { query: "?connection_limit=1", override: "", expected: 1 },
        { query: "?connection_limit=3", override: "", expected: 3 },
        { query: "?connection_limit=3", override: "4", expected: 4 },
    ])("captures the initialized pool budget ($query, override $override)", async ({ query, override, expected }) => {
        vi.stubEnv("DATABASE_URL", `postgresql://fixture:fixture@localhost/fixture${query}`);
        vi.stubEnv("HAPPIER_DB_CONNECTION_LIMIT", "");
        vi.stubEnv("HAPPY_DB_CONNECTION_LIMIT", override);
        try {
            // Construct the real Prisma owner without opening a connection.
            initDbPostgres();
            expect(getPrismaConnectionLimit()).toBe(expected);
            vi.stubEnv("DATABASE_URL", "postgresql://fixture:fixture@localhost/fixture?connection_limit=9");
            expect(getPrismaConnectionLimit()).toBe(expected);
            await shutdownDbClient();
            expect(getPrismaConnectionLimit()).toBeNull();
        } finally {
            await shutdownDbClient();
            vi.unstubAllEnvs();
        }
    });
});
