import { describe, expect, it } from 'vitest';
import { DatabaseStatementV1Schema } from './index.public';

describe('public database statement schema', () => {
    it('uses the database Action parser for a hosted statement', () => {
        expect(DatabaseStatementV1Schema.safeParse({ sql: 'SELECT ?', parameters: [{ type: 'text', value: 'ok' }] }).success).toBe(true);
        expect(DatabaseStatementV1Schema.safeParse({ sql: '', parameters: [] }).success).toBe(false);
    });
});
