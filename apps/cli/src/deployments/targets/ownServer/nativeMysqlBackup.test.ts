import { Duplex } from 'node:stream';
import { describe, expect, it } from 'vitest';
import type { ProjectNativeDockerPort } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { backupOwnServerNativeMysql } from './nativeMysqlBackup';

const digest = `sha256:${'a'.repeat(64)}`;
const result = { kind: 'completed', exitCode: 0, stdout: '', stdoutTruncated: false } as const;

function engine(rows: readonly unknown[][], options: { refuseLock?: boolean; loseLock?: boolean } = {}) {
    let locked = false;
    const sql: string[] = [];
    const stream = new Duplex({
        read() {},
        write(chunk, _encoding, done) {
            const query = chunk.toString();
            sql.push(query);
            if (query.includes('happier_locked')) {
                if (!options.refuseLock) {
                    locked = true;
                    this.push(`happier_locked\n${rows.map(row => JSON.stringify(row)).join('\n')}\nhappier_inventory\n`);
                } else this.push(null);
            } else if (query.includes('happier_released')) {
                locked = false;
                this.push(options.loseLock ? null : 'happier_released\n');
            }
            done();
        },
    });
    const docker: ProjectNativeDockerPort = {
        engineId: 'docker-engine',
        async openStream() {
            return { stream, async close() { locked = false; stream.destroy(); } };
        },
        async run() {
            return { exitCode: 0, stdout: 'happier@%\napp\ninformation_schema\n' };
        },
    };
    return { docker, sql, locked: () => locked, disconnect: () => stream.destroy() };
}

const rows = [['version', '8.4.13'], ['table', 'events', 'InnoDB'], ['trigger', 'on_insert', 'happier@%']];

describe('native MySQL logical backup', () => {
    it('uses the first-party guard through the scoped dump and releases it before repository settlement', async () => {
        const boundary = engine(rows);
        const backedUp = await backupOwnServerNativeMysql({
            family: 'mysql', database: 'app', imageConfigDigest: digest,
            docker: boundary.docker, containerId: 'container', signal: new AbortController().signal,
            async dump(argv, producerSettled) {
                expect(argv).toContain('mysqldump');
                expect(argv).toContain('--single-transaction');
                expect(boundary.locked()).toBe(true);
                await producerSettled();
                expect(boundary.locked()).toBe(false);
                return result;
            },
        });
        expect(backedUp.mysql).toEqual({ family: 'mysql', version: '8.4.13', imageConfigDigest: digest,
            objects: { tables: ['events'], views: [], triggers: ['on_insert'], procedures: [], functions: [], events: [] } });
        expect(boundary.sql[0]).toContain('LOCK INSTANCE FOR BACKUP');
        expect(boundary.sql.at(-1)).toContain('UNLOCK INSTANCE');
    });

    it.each([
        { rows, refuseLock: true, code: 'mysql_backup_lock_unavailable' },
        { rows: [...rows, ['table', 'legacy', 'MyISAM']], code: 'mysql_backup_nontransactional_table' },
        { rows: [...rows, ['view', 'other_definer', 'root@localhost']], code: 'mysql_backup_unsupported_definer' },
        { rows: [...rows, ['event', 'on_timer', 'happier@%', 'ENABLED']], code: 'mysql_backup_active_event' },
        { rows: [...rows, ['cross_schema']], code: 'mysql_backup_cross_schema' },
    ])('refuses safely with $code', async ({ rows, code, refuseLock }) => {
        const boundary = engine(rows, { refuseLock });
        await expect(backupOwnServerNativeMysql({ family: 'mysql', database: 'app', imageConfigDigest: digest,
            docker: boundary.docker, containerId: 'container', signal: new AbortController().signal,
            async dump() { throw new Error('The source must be refused before a dump is attempted'); },
        })).rejects.toMatchObject({ code });
        expect(boundary.locked()).toBe(false);
    });

    it('refuses to commit the repository when the guard cannot acknowledge producer completion', async () => {
        const boundary = engine(rows, { loseLock: true });
        await expect(backupOwnServerNativeMysql({ family: 'mysql', database: 'app', imageConfigDigest: digest,
            docker: boundary.docker, containerId: 'container', signal: new AbortController().signal,
            async dump(_argv, producerSettled) { await producerSettled(); return result; },
        })).rejects.toMatchObject({ code: 'mysql_backup_lock_lost' });
    });

    it('settles with the lost-guard reason when the admin client exits during the dump', async () => {
        const boundary = engine(rows);
        await expect(backupOwnServerNativeMysql({ family: 'mysql', database: 'app', imageConfigDigest: digest,
            docker: boundary.docker, containerId: 'container', signal: new AbortController().signal,
            async dump(_argv, producerSettled) { boundary.disconnect(); await producerSettled(); return result; },
        })).rejects.toMatchObject({ code: 'mysql_backup_lock_lost' });
    });
});
