import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { DeploymentRestoreNativeRequestV1, DeploymentRestoreNativeResultV1, ResticRequestV1 } from '@happier-dev/deployments';
import type { DeploymentMysqlBackupMetadataV1 } from '@happier-dev/protocol/deployments/deploymentBackupActionsV1';
import { admitServiceCommandInputForHost, admitServiceCommandStreamForHost, executeAdmittedServiceCommand,
    type AdmittedServiceExecContextV1 } from '@/daemon/local/services/launch/serviceCommand';
import { recordFailureCause } from '@/diagnostics/recordFailureCause';
import { createBufferTransferPayloadSource } from '@/machines/transfer/transferPayloadSource';
import type { OwnServerNativeRestoreInput } from './nativeRestore';
import { nativeMysqlInventorySql, nativeMysqlSqlCommand, parseNativeMysqlInventory } from './nativeMysqlCommands';
export { ownServerMysqlRestoreIdentity } from '@/daemon/local/services/launch/nativeComposeLifecycle';

type MysqlObjects = DeploymentMysqlBackupMetadataV1['objects'];

const integrityFailure = (reason: string): never => {
    throw new PluginError({ code: 'backup_integrity_failed', message: 'The fresh MySQL-family database could not be verified', details: { reason } });
};

function identifier(name: string): string {
    return `\`${name.replaceAll('`', '``')}\``;
}

function hexText(encoded: string | undefined): string {
    if (!encoded || !/^(?:[\da-f]{2})+$/iu.test(encoded)) return integrityFailure('native_mysql_restore_invalid_verification_row');
    try { return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.from(encoded, 'hex')); }
    catch { return integrityFailure('native_mysql_restore_invalid_verification_row'); }
}

/** CHECK TABLE's native column joins schema and object names. Batch mode's
 * escaping preserves names that contain a tab, newline, or backslash. */
function checkTableName(database: string, name: string): string {
    return `${database}.${name}`.replaceAll('\\', '\\\\').replaceAll('\n', '\\n').replaceAll('\t', '\\t');
}

const foreignKeyInventorySql = `SELECT HEX(TABLE_NAME),HEX(CONSTRAINT_NAME),HEX(COLUMN_NAME),HEX(REFERENCED_TABLE_SCHEMA),
    HEX(REFERENCED_TABLE_NAME),HEX(REFERENCED_COLUMN_NAME) FROM information_schema.KEY_COLUMN_USAGE
    WHERE TABLE_SCHEMA=DATABASE() AND REFERENCED_TABLE_NAME IS NOT NULL ORDER BY TABLE_NAME,CONSTRAINT_NAME,ORDINAL_POSITION;`;

function foreignKeyChecks(database: string, inventory: string): readonly string[] {
    const constraints = new Map<string, { child: string; parent: string; columns: [string, string][] }>();
    for (const row of inventory.split('\n').filter(Boolean)) {
        const fields = row.split('\t');
        if (fields.length !== 6) return integrityFailure('native_mysql_restore_invalid_foreign_key');
        const [table, constraint, column, referencedDatabase, referencedTable, referencedColumn] = fields.map(hexText) as [string, string, string, string, string, string];
        if (referencedDatabase !== database) return integrityFailure('native_mysql_restore_cross_schema_foreign_key');
        const key = JSON.stringify([table, constraint]);
        const definition = constraints.get(key) ?? { child: table, parent: referencedTable, columns: [] };
        if (definition.parent !== referencedTable) return integrityFailure('native_mysql_restore_invalid_foreign_key');
        definition.columns.push([column, referencedColumn]);
        constraints.set(key, definition);
    }
    const schema = identifier(database);
    return Array.from(constraints.values(), ({ child, parent, columns }) => {
        const nonNull = columns.map(([column]) => `c.${identifier(column)} IS NOT NULL`).join(' AND ');
        const match = columns.map(([column, referenced]) => `p.${identifier(referenced)} = c.${identifier(column)}`).join(' AND ');
        return `SELECT EXISTS(SELECT 1 FROM ${schema}.${identifier(child)} c WHERE ${nonNull}
            AND NOT EXISTS(SELECT 1 FROM ${schema}.${identifier(parent)} p WHERE ${match}));`;
    });
}

/** All queries run through the fresh database's scoped application identity. */
export async function verifyNativeMysqlRestore(input: Readonly<{
    database: string;
    metadata: Readonly<{ version: string; objects: MysqlObjects }>;
    query(sql: string, options?: Readonly<{ rawOutput: false }>): Promise<string>;
    readInventory(principal: string): Promise<Readonly<{ version: string; objects: MysqlObjects }>>;
}>): Promise<void> {
    const { database, metadata, query } = input;
    const [version, scheduler, currentDatabase, principal, logBin, extra] = (await query(
        'SELECT HEX(VERSION()),@@GLOBAL.event_scheduler,HEX(DATABASE()),HEX(CURRENT_USER()),@@GLOBAL.log_bin;')).trim().split('\t');
    if (extra !== undefined || logBin !== '0' || hexText(version) !== metadata.version
        || scheduler !== 'OFF' || hexText(currentDatabase) !== database) {
        return integrityFailure('native_mysql_restore_app_identity_unverified');
    }
    const observed = await input.readInventory(hexText(principal));
    const keys = Object.keys(metadata.objects) as (keyof MysqlObjects)[];
    if (observed.version !== metadata.version || keys.some(key =>
        JSON.stringify([...observed.objects[key]].sort()) !== JSON.stringify([...metadata.objects[key]].sort()))) {
        return integrityFailure('native_mysql_restore_inventory_mismatch');
    }
    const tableNames = [...metadata.objects.tables, ...metadata.objects.views];
    if (tableNames.length) {
        const qualified = tableNames.map(name => `${identifier(database)}.${identifier(name)}`).join(', ');
        const checks = (await query(`CHECK TABLE ${qualified};`, { rawOutput: false })).trimEnd().split('\n');
        const pending = new Set(tableNames.map(name => checkTableName(database, name)));
        for (const line of checks) {
            const [name, operation, status, message, extra] = line.split('\t');
            if (name === undefined || operation !== 'check' || status !== 'status' || message !== 'OK'
                || extra !== undefined || !pending.delete(name)) return integrityFailure('native_mysql_restore_check_table_failed');
        }
        if (pending.size) return integrityFailure('native_mysql_restore_check_table_missing_result');
    }
    const checks = foreignKeyChecks(database, await query(foreignKeyInventorySql));
    if (checks.length) {
        const statuses = (await query(checks.join('\n'))).trim().split('\n');
        if (statuses.length !== checks.length || statuses.some(status => status !== '0')) {
            return integrityFailure('native_mysql_restore_foreign_key_failed');
        }
    }
}

export async function restoreOwnServerNativeMysql(
    input: Pick<OwnServerNativeRestoreInput, 'project' | 'render' | 'context'>,
    request: Extract<DeploymentRestoreNativeRequestV1, { kind: 'mysqlFresh' }>,
    admitRestic: (request: ResticRequestV1) => Promise<AdmittedServiceExecContextV1>,
): Promise<DeploymentRestoreNativeResultV1> {
    const { destination, operationId, metadata, expectedPayload } = request;
    const { service: sourceService, database, targetName, volumeName } = destination;
    const { family, imageConfigDigest } = metadata;
    const producer = await admitRestic(request.producer);
    const target = await input.project.openMysqlRestoreTarget({ render: input.render, context: input.context,
        sourceService, database, targetName, volumeName, operationId, family, imageConfigDigest });
    const command = { family, database, identity: 'app' as const };
    try {
        const consumer = target.admit(nativeMysqlSqlCommand(command));
        const imported = await executeAdmittedServiceCommand(admitServiceCommandStreamForHost({ producer, consumer }));
        if (imported.kind !== 'completed') return imported;
        if (imported.producer?.exitCode !== 0 || imported.producer.checksumSha256 !== expectedPayload.checksumSha256
            || imported.producer.bytes !== expectedPayload.bytes) return integrityFailure('native_mysql_restore_payload_mismatch');
        if (imported.exitCode !== 0) throw new PluginError({ code: 'restore_failed', message: 'The scoped database import failed' });

        const query = async (sql: string, options?: Readonly<{ rawOutput: false }>) => {
            const result = await executeAdmittedServiceCommand(admitServiceCommandInputForHost({
                command: target.admit(nativeMysqlSqlCommand({ ...command, ...options })),
                source: createBufferTransferPayloadSource(Buffer.from(`${sql}\n`)),
            }));
            if (result.kind !== 'completed' || result.exitCode !== 0 || result.stdoutTruncated) {
                return integrityFailure('native_mysql_restore_verification_query_failed');
            }
            return result.stdout;
        };
        await verifyNativeMysqlRestore({ database, metadata, query,
            async readInventory(principal) {
                return parseNativeMysqlInventory(await query(nativeMysqlInventorySql(family, database)), family, principal);
            },
        });
        return { kind: 'completed', exitCode: 0, stdout: '', stdoutTruncated: false,
            producer: { exitCode: 0, checksumSha256: imported.producer.checksumSha256, bytes: imported.producer.bytes } };
    } finally {
        try { await target.dispose(); }
        catch (error) { recordFailureCause(error, 'deployment.native.mysql_restore.release'); }
    }
}
