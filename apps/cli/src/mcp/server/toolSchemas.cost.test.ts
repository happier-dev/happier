import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod/mini';
import type { JsonSchemaObject } from '@happier-dev/protocol/actions/actionInputJsonSchema';
import { compactToolJsonSchema } from './compactToolJsonSchema';
import { prepareHappierMcpToolInventory } from './registerHappierMcpBuiltInTools';

describe('Session MCP input schema preparation cost', () => {
    it('converts static schemas on discovery, once per supplied context shape across Sessions', () => {
        let conversions = 0;
        const field = z.string();
        // Instrument the external Zod conversion boundary with the string's real JSON shape.
        field._zod.processJSONSchema = (_ctx, json) => { conversions++; json.type = 'string'; };
        const inputSchema = z.object({ sessionId: field });
        const inventory = { tools: [{ name: 'session_fixture', title: 'Session', description: 'Fixture',
            inputSchema, contextualDefaults: { sessionId: 'current_session' as const } }],
            actionToolNameToId: new Map([['session_fixture', 'session.get']]) };
        const prepare = (sessionId = '') => prepareHappierMcpToolInventory({ inventory, sessionId }).registrations[0]!.meta.inputSchema;
        const prepared = ['one', 'two', 'three'].map(prepare);
        const unbound = prepare();
        expect(prepared[0]!.safeParse({ sessionId: 'target' })).toMatchObject({
            success: true, data: { sessionId: 'target' },
        });
        expect(conversions).toBe(0);
        for (const schema of prepared) expect(z.toJSONSchema(schema).required ?? []).not.toContain('sessionId');
        expect(conversions).toBe(1);
        expect(z.toJSONSchema(unbound).required).toContain('sessionId');
        expect(z.toJSONSchema(prepare('four')).required ?? []).not.toContain('sessionId');
        expect(conversions).toBe(2);
    });

    it('compacts nested schemas in O(1) whole-document JSON.stringify calls instead of O(N^2) per-node serialization', () => {
        const repeatedSubschema = {
            type: 'object',
            description: 'Reusable nested filter predicate describing target entity matching constraints',
            additionalProperties: false,
            properties: {
                field: { type: 'string', minLength: 1, maxLength: 128 },
                operator: { type: 'string', enum: ['eq', 'neq', 'contains', 'prefix', 'suffix'] },
                value: { anyOf: [{ type: 'string' }, { type: 'number' }, { type: 'boolean' }] },
            },
            required: ['field', 'operator', 'value'],
        };
        const repeatedSchema: JsonSchemaObject = {
            type: 'object',
            properties: Object.fromEntries(
                Array.from({ length: 24 }, (_, idx) => [`filter_${idx}`, structuredClone(repeatedSubschema)]),
            ),
        };
        const nonCompactableSchema: JsonSchemaObject = {
            type: 'object',
            properties: Object.fromEntries(
                Array.from({ length: 24 }, (_, idx) => [
                    `unique_${idx}`,
                    { type: 'object', description: `Unique field ${idx}`, properties: { [`k_${idx}`]: { type: 'string' } } },
                ]),
            ),
        };

        const originalSize = JSON.stringify(repeatedSchema).length;
        const stringifySpy = vi.spyOn(JSON, 'stringify');
        try {
            const compacted = compactToolJsonSchema(repeatedSchema);
            // At most 2 document-level JSON.stringify calls (original + compacted size comparison), not 2*N per-node calls.
            expect(stringifySpy.mock.calls.length).toBeLessThanOrEqual(2);
            expect(compacted.$defs).toBeDefined();
            expect(Object.keys(compacted.$defs as Record<string, unknown>).length).toBeGreaterThan(0);
            expect(JSON.stringify(compacted).length).toBeLessThan(originalSize);
            const props = compacted.properties as Record<string, { $ref?: string }>;
            expect(props.filter_0?.$ref).toMatch(/^#\/\$defs\/tool\d+$/);
            expect(props.filter_23?.$ref).toBe(props.filter_0?.$ref);

            stringifySpy.mockClear();
            const unchanged = compactToolJsonSchema(nonCompactableSchema);
            expect(unchanged).toBe(nonCompactableSchema);
            // When nothing is extracted into $defs, Pass 1 returns early with 0 JSON.stringify calls.
            expect(stringifySpy.mock.calls.length).toBe(0);
        } finally {
            stringifySpy.mockRestore();
        }
    });
});
