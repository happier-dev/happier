import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const serverRoot = join(import.meta.dirname, '..', '..');
async function read(relativePath: string): Promise<string> {
    return await readFile(join(serverRoot, relativePath), 'utf8');
}

describe('durable subagent custody schema contract', () => {
    it.each([
        'prisma/schema.prisma',
        'prisma/sqlite/schema.prisma',
        'prisma/mysql/schema.prisma',
    ])('keeps the three Prisma schemas on the dedicated record-and-receipt owner: %s', async (schemaPath) => {
        const schema = await read(schemaPath);
        expect(schema).toContain('model SessionSubagentCustody {');
        expect(schema).toContain('model SessionSubagentCustodyReceipt {');
        expect(schema).toContain('@@unique([accountId, sessionId, custodyKey, subagentKey]');
        expect(schema).toContain('@@unique([accountId, sessionId, custodyKey, operationId]');
        expect(schema).toContain('@@index([accountId, sessionId, custodyKey, expiresAt]');
        expect(schema).not.toMatch(/resultContent|resultCiphertext/);
    });

    it.each([
        'prisma/schema.prisma',
        'prisma/sqlite/schema.prisma',
        'prisma/mysql/schema.prisma',
    ])('stores source custody without a generation-only parallel owner: %s', async (schemaPath) => {
        const schema = await read(schemaPath);
        expect(schema).toContain('model SessionSubagentCustodyRetiredSource {');
        expect(schema.match(/sourceCustodyKind\s+String/g) ?? []).toHaveLength(3);
        expect(schema.match(/sourceCustodyId\s+String/g) ?? []).toHaveLength(3);
        expect(schema).not.toContain('model SessionSubagentCustodyRetiredGeneration {');
        const custodyModels = schema.slice(
            schema.indexOf('model SessionSubagentCustody {'),
            schema.indexOf('model SessionDiscussion {'),
        );
        expect(custodyModels).not.toContain('immutableGenerationId');
    });
});
