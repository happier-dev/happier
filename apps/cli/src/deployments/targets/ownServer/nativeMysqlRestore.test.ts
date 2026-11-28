import { describe, expect, it } from 'vitest';

import { verifyNativeMysqlRestore } from './nativeMysqlRestore';

const metadata = {
    family: 'mysql' as const,
    version: '8.4.10',
    imageConfigDigest: `sha256:${'a'.repeat(64)}`,
    objects: { tables: ['child', 'parent'], views: ['child_view'], triggers: [], procedures: [], functions: [], events: [] },
};

const hex = (value: string) => Buffer.from(value).toString('hex').toUpperCase();
const foreignKeys = [
    ['child', 'child_parent_fk', 'tenant', 'app', 'parent', 'tenant'],
    ['child', 'child_parent_fk', 'parent_id', 'app', 'parent', 'id'],
].map(row => row.map(hex).join('\t')).join('\n');

describe('native MySQL restore verification', () => {
    function verify(options: Readonly<{ check?: string; orphan?: string; inventory?: typeof metadata.objects; logBin?: string }> = {}) {
        return verifyNativeMysqlRestore({ database: 'app', metadata,
            async readInventory() { return { version: metadata.version, objects: options.inventory ?? metadata.objects }; },
            async query(sql) {
                if (sql.includes('@@GLOBAL.event_scheduler')) return `${hex('8.4.10')}\tOFF\t${hex('app')}\t${hex('app@%')}\t${options.logBin ?? '0'}\n`;
                if (sql.startsWith('CHECK TABLE ')) return options.check ?? ['child', 'parent', 'child_view']
                    .map(name => `app.${name}\tcheck\tstatus\tOK`).join('\n');
                if (sql.includes('information_schema.KEY_COLUMN_USAGE')) return foreignKeys;
                if (sql.includes('NOT EXISTS')) {
                    expect(sql).toContain('c.`tenant` IS NOT NULL AND c.`parent_id` IS NOT NULL');
                    expect(sql).toContain('p.`tenant` = c.`tenant` AND p.`id` = c.`parent_id`');
                    return options.orphan ?? '0\n';
                }
                throw new Error('Unexpected SQL at the native query boundary');
            },
        });
    }

    it('accepts verified tables, a view and a composite foreign key', async () => {
        await expect(verify()).resolves.toBeUndefined();
    });

    it('rejects a CHECK TABLE run that omitted an expected object', async () => {
        await expect(verify({ check: 'app.parent\tcheck\tstatus\tOK' })).rejects.toMatchObject({ code: 'backup_integrity_failed' });
    });

    it('rejects unsuccessful per-object engine check rows', async () => {
        await expect(verify({ check: 'app.parent\tcheck\terror\tCorrupt' })).rejects.toMatchObject({ code: 'backup_integrity_failed' });
    });

    it('rejects inventory drift even if table checks are healthy', async () => {
        await expect(verify({ inventory: { ...metadata.objects, triggers: ['unexpected'] } }))
            .rejects.toMatchObject({ code: 'backup_integrity_failed' });
    });

    it('rejects orphaned composite foreign keys even if table checks are healthy', async () => {
        await expect(verify({ orphan: '1\n' })).rejects.toMatchObject({ code: 'backup_integrity_failed' });
    });

    it('rejects a fresh database that still has binary logging enabled', async () => {
        await expect(verify({ logBin: '1' })).rejects.toMatchObject({ code: 'backup_integrity_failed' });
    });
});
