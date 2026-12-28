import { vi } from "vitest";

// Keep the real Node SQLite connection, including all of Prisma's generated SQL.
// Home on macOS 13 runs against the system SQLite (3.39.4).
vi.mock("node:sqlite", async (importOriginal) => {
    const sqlite = await importOriginal<typeof import("node:sqlite")>();
    const unavailableFunctions = {
        unhex: [1, 2],
        octet_length: [1],
        timediff: [2],
        json_error_position: [1],
        concat: [-1],
        concat_ws: [-1],
        string_agg: [2],
        jsonb: [1],
        jsonb_array: [-1],
        jsonb_object: [-1],
        jsonb_extract: [-1],
        jsonb_insert: [-1],
        jsonb_replace: [-1],
        jsonb_set: [-1],
        jsonb_remove: [-1],
        jsonb_patch: [2],
        jsonb_group_array: [1],
        jsonb_group_object: [2],
        json_valid: [2],
        json_pretty: [1, 2],
        if: [-1],
        iif: [2],
        unistr: [1],
        unistr_quote: [1],
        jsonb_array_insert: [-1],
        json_array_insert: [-1],
        median: [1],
        percentile: [2],
        percentile_cont: [2],
        percentile_disc: [2],
    } as const;

    class Macos13SqliteDatabase extends sqlite.DatabaseSync {
        constructor(...args: ConstructorParameters<typeof sqlite.DatabaseSync>) {
            super(...args);
            for (const [name, arities] of Object.entries(unavailableFunctions)) {
                for (const arity of arities) {
                    const unavailable = () => {
                        throw new Error(`${name} is unavailable in SQLite on macOS 13.`);
                    };
                    Object.defineProperty(unavailable, "length", { value: Math.max(0, arity) });
                    this.function(name, { varargs: arity === -1 }, unavailable);
                }
            }
        }
    }

    return { ...sqlite, DatabaseSync: Macos13SqliteDatabase };
});
