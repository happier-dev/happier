import { createInterface } from 'node:readline';

import { projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ProjectNativeDockerPort } from '@/plugins/runtime/invocation/services/managedProcessSupervisor';
import { logger } from '@/ui/logger';
import {
    mysqlBackupRefusal, nativeMysqlDumpCommand, nativeMysqlInventorySql,
    nativeMysqlSqlCommand, parseNativeMysqlInventory, type NativeMysqlFamily,
} from './nativeMysqlCommands';

const LOCK = { mysql: 'LOCK INSTANCE FOR BACKUP', mariadb: 'BACKUP STAGE START; BACKUP STAGE BLOCK_DDL' };
const UNLOCK = { mysql: 'UNLOCK INSTANCE', mariadb: 'BACKUP STAGE END' };

/** The guard client borrows the incumbent's existing P42 container-admin
 * credential. Only the object inventory and lock SQL use this session.
 * P30 owns the scoped dump/Restic pipe and calls release before committing EOF.
 */
export async function backupOwnServerNativeMysql<T extends object>(input: Readonly<{
    family: NativeMysqlFamily; database: string; imageConfigDigest: string;
    docker: ProjectNativeDockerPort; containerId: string; signal: AbortSignal;
    dump(argv: readonly string[], producerSettled: () => Promise<void>): Promise<T>;
}>) {
    const { docker, containerId, signal, family, database } = input;
    if (!docker.openStream) return mysqlBackupRefusal('mysql_backup_lock_unavailable');
    const app = await docker.run(['exec', containerId, ...nativeMysqlSqlCommand({ family, identity: 'app', database,
        sql: 'SELECT CURRENT_USER(); SHOW DATABASES;' })], signal, undefined, { allowTruncatedStdout: true });
    const [principal, ...schemas] = app.stdout.trim().split('\n');
    if (app.exitCode !== 0 || app.stdoutTruncated || !principal || !schemas.includes(database)) {
        return mysqlBackupRefusal('mysql_backup_app_scope_unavailable');
    }
    if (schemas.some(schema => schema !== database && schema !== 'information_schema' && schema !== 'performance_schema')) {
        return mysqlBackupRefusal('mysql_backup_app_scope_unavailable');
    }

    const guard = await docker.openStream(
        ['exec', '-i', containerId, ...nativeMysqlSqlCommand({ family, identity: 'root' })], signal,
    ).catch(() => {
        signal.throwIfAborted();
        return mysqlBackupRefusal('mysql_backup_lock_unavailable');
    });
    const reader = createInterface({ input: guard.stream, crlfDelay: Infinity });
    const lines = reader[Symbol.asyncIterator]();
    const write = async (sql: string, code: string) => {
        try {
            // A closed child settles this write with an error. It cannot emit drain.
            await new Promise<void>((resolve, reject) => guard.stream.write(sql, error => {
                if (error) reject(error);
                else resolve();
            }));
        } catch {
            signal.throwIfAborted();
            return mysqlBackupRefusal(code);
        }
    };
    const read = async (code: string): Promise<string> => {
        try {
            const row = await lines.next();
            if (!row.done) return row.value;
        } catch { signal.throwIfAborted(); }
        signal.throwIfAborted();
        return mysqlBackupRefusal(code);
    };
    let releaseFailure: unknown;
    try {
        await write(LOCK[family] + "; SELECT 'happier_locked';\n" + nativeMysqlInventorySql(family, database) +
            "\nSELECT 'happier_inventory';\n", 'mysql_backup_lock_unavailable');
        if (await read('mysql_backup_lock_unavailable') !== 'happier_locked') {
            return mysqlBackupRefusal('mysql_backup_lock_unavailable');
        }
        const rows: string[] = [];
        for (;;) {
            const row = await read('mysql_backup_inventory_unavailable');
            if (row === 'happier_inventory') break;
            rows.push(row);
        }
        const inventory = parseNativeMysqlInventory(rows.join('\n'), family, principal);
        const dump = await input.dump(nativeMysqlDumpCommand(family, database), async () => {
            try {
                await write(UNLOCK[family] + "; SELECT 'happier_released';\n", 'mysql_backup_lock_lost');
                if (await read('mysql_backup_lock_lost') !== 'happier_released') {
                    return mysqlBackupRefusal('mysql_backup_lock_lost');
                }
                guard.stream.end();
            } catch (error) {
                releaseFailure = error;
                throw error;
            }
        });
        if (releaseFailure) throw releaseFailure;
        return { ...dump, mysql: { family, imageConfigDigest: input.imageConfigDigest, ...inventory } };
    } finally {
        reader.close();
        try { await guard.close(); }
        catch (error) {
            logger.warnLocalFile('[MySQL backup] Native guard cleanup did not settle', {
                failureCause: projectActionFailureCauseV1(error, 'backup.mysql.guard.cleanup'),
            });
        }
    }
}
