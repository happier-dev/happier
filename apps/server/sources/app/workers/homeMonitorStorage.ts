import { storageSql } from '@/storage/storageSql';
import { z } from 'zod/mini';
import { HomeMonitorStoredAutomationDefinitionV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import type { HomeMonitorDefinitionV1 } from '@happier-dev/protocol/deployments/healthCheckSourceV1';
import { HEALTH_CHECK_STATUS_VALUES, HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';

const storedMonitorSchema = z.strictObject({
    ...HomeMonitorStoredAutomationDefinitionV1Schema.shape,
    previousStatus: z.optional(z.enum(HEALTH_CHECK_STATUS_VALUES)),
    consecutiveFailures: z.int().check(z.nonnegative()),
    pending: z.optional(z.strictObject({
        dueMs: z.int().check(z.nonnegative()),
        transition: z.enum(['failed', 'recovered']),
        status: z.enum(HEALTH_CHECK_STATUS_VALUES),
    })),
});
export type StoredHomeMonitor = z.infer<typeof storedMonitorSchema>;

export const configuredHomeMonitorWhere = {
    kind: 'pluginEvent', enabled: true, deletedAt: null,
    eventPluginId: HOME_MONITOR_EVENT_REFS_V1.monitor.pluginId, eventLocalId: HOME_MONITOR_EVENT_REFS_V1.monitor.localId,
    watcherMachineId: null,
} as const satisfies Readonly<Record<string, string | boolean | null>>;

/** SQL projection of the same flat storage criteria for grouped Home Monitor reads. */
export function configuredHomeMonitorSqlPredicate() {
    const { sql, identifier, dialect } = storageSql();
    const columns = Object.entries(configuredHomeMonitorWhere);
    const clauses = columns.map(([field, value]) => {
        const column = sql.sql`trigger_row.${identifier(field)}`;
        if (value === null) return sql.sql`${column} IS NULL`;
        if (field === 'kind' && dialect === 'postgres') {
            return sql.sql`${column} = ${value}::"AutomationTriggerKind"`;
        }
        return sql.sql`${column} = ${value}`;
    });
    return sql.join(clauses, ' AND ');
}

export const BUNDLED_HOME_MONITOR_DAEMON_SUBJECT = 'managedServerDaemon';
// Existing unbound network checks can be edited into standalone checks.
export const BUNDLED_HOME_MONITOR_SUBJECT_KINDS = ['managedServerHealth', BUNDLED_HOME_MONITOR_DAEMON_SUBJECT] as const;

/** Network targets carry no authoritative association with a Machine. */
export function isMachineBoundHomeMonitor(definition: HomeMonitorDefinitionV1, machineId: string): boolean {
    return definition.kind === 'daemon_offline' && definition.target.machineId === machineId;
}

export function homeMonitorPresenceMachineWhere(accountId: string, machineId: string) {
    return { id: machineId, accountId, kind: 'persistent', revokedAt: null, replacedByMachineId: null } as const;
}

export function isHomeMonitorTrigger(row: Readonly<{ kind: string; eventPluginId?: string | null; eventLocalId?: string | null }>): boolean {
    return row.kind === 'pluginEvent' && row.eventPluginId === HOME_MONITOR_EVENT_REFS_V1.monitor.pluginId
        && row.eventLocalId === HOME_MONITOR_EVENT_REFS_V1.monitor.localId;
}

export function readStoredHomeMonitor(raw: string | null | undefined): StoredHomeMonitor | null {
    if (raw == null) return null;
    try {
        const parsed = storedMonitorSchema.safeParse(JSON.parse(raw));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}
