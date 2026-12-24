import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

const serverRoot = join(import.meta.dirname, '..', '..');
const prohibitedAccountFields = [
    'ownerMetadataKeyGeneration',
    'ownerMetadataKeyFingerprint',
    'ownerMetadataLastMigrationId',
    'ownerMetadataPreparingMigrationId',
    'ownerMetadataPreparingKeyGeneration',
    'ownerMetadataPreparingKeyFingerprint',
] as const;
const prohibitedSessionFields = [
    'ownerMetadataVersion',
    'ownerMetadataKeyGeneration',
    'ownerMetadataMigrationId',
    'ownerMetadataSourceVersion',
    'ownerMetadataSecondary',
    'ownerMetadataSecondaryKeyGeneration',
    'ownerMetadataSecondaryMigrationId',
    'ownerMetadataSecondarySourceVersion',
] as const;
const prohibitedIndexes = [
    'session_owner_slot_primary_completeness_idx',
    'session_owner_slot_secondary_completeness_idx',
] as const;

async function read(relativePath: string): Promise<string> {
    return await readFile(join(serverRoot, relativePath), 'utf8');
}

describe('session metadata privacy envelope schema and migration contract', () => {
    it.each([
        'prisma/schema.prisma',
        'prisma/sqlite/schema.prisma',
        'prisma/mysql/schema.prisma',
    ])('keeps the owner ciphertext and server-readable layout on the canonical Session row: %s', async (schemaPath) => {
        const schema = await read(schemaPath);
        const sessionModel = schema.match(/model Session \{[\s\S]*?\n\}/)?.[0] ?? '';
        expect(sessionModel).toMatch(/\bownerMetadata\s+String\?/);
        expect(sessionModel).toMatch(/\bmetadataLayoutVersion\s+Int\s+@default\(0\)/);
        expect(schema).not.toContain('model SessionOwnerMetadata');
    });

    it('keeps the owner envelope unbounded enough for ciphertext on MySQL', async () => {
        const schema = await read('prisma/mysql/schema.prisma');
        expect(schema).toMatch(/ownerMetadata\s+String\?\s+@db\.LongText/);
    });

    it.each([
        'prisma/schema.prisma',
        'prisma/sqlite/schema.prisma',
        'prisma/mysql/schema.prisma',
    ])('adds no owner rotation, secondary slot, or migration-ledger state: %s', async (schemaPath) => {
        const schema = await read(schemaPath);
        const accountModel = schema.match(/model Account \{[\s\S]*?\n\}/)?.[0] ?? '';
        const sessionModel = schema.match(/model Session \{[\s\S]*?\n\}/)?.[0] ?? '';

        for (const field of prohibitedAccountFields) {
            expect(accountModel).not.toContain(field);
        }
        for (const field of prohibitedSessionFields) {
            expect(sessionModel).not.toContain(field);
        }
        for (const index of prohibitedIndexes) {
            expect(sessionModel).not.toContain(index);
        }
    });


});
