import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

const serverRoot = join(import.meta.dirname, "..", "..");

async function read(relativePath: string): Promise<string> {
    return await readFile(join(serverRoot, relativePath), "utf8");
}

function model(schema: string, name: string): string {
    const match = schema.match(new RegExp(`model\\s+${name}\\s+\\{([\\s\\S]*?)\\n\\}`, "m"));
    if (!match?.[1]) throw new Error(`model ${name} not found`);
    return match[1];
}

describe("Session message execution-run target schema contract", () => {
    it.each([
        "prisma/schema.prisma",
        "prisma/sqlite/schema.prisma",
        "prisma/mysql/schema.prisma",
    ])("keeps the nullable private binding in %s", async (schemaPath) => {
        const schema = await read(schemaPath);

        expect(model(schema, "SessionMessage")).toMatch(
            /^\s*targetExecutionRunId\s+String\?\s*$/m,
        );
        expect(schema.match(/^\s*targetExecutionRunId\s+String\?\s*$/gm)).toHaveLength(2);
    });

});
