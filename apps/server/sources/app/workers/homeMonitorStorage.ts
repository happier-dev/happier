import type { Prisma } from '@prisma/client';
import { storageSql } from '@/storage/storageSql';
import { z } from 'zod/mini';
import { HomeMonitorStoredAutomationDefinitionV1Schema } from '@happier-dev/protocol/automations/automationApiV3';
import { HOME_MONITOR_EVENT_REFS_V1 } from '@happier-dev/protocol/deployments/healthCheckV1';

/** Reads past the Machine source that rows written before the check's own source stayed in place still carry. */
const storedMonitorSchema = z.object({
    ...HomeMonitorStoredAutomationDefinitionV1Schema.shape,
    consecutiveFailures: z.int().check(z.nonnegative()),
    openNoticeId: z.optional(z.uuid()),
});
export type StoredHomeMonitor = z.infer<typeof storedMonitorSchema>;

export const managedRepairMonitorSubject = 'managedRepair';

/** The enrollment owns this scheduler backing row, outside Account Automation content. */
export const outsideManagedRepairHomeMonitorWhere = {
    NOT: { triggers: { some: { subjectKind: managedRepairMonitorSubject } } },
} as const satisfies Prisma.AutomationWhereInput;

export const configuredHomeMonitorWhere = {
    kind: 'pluginEvent', enabled: true, deletedAt: null,
    eventPluginId: HOME_MONITOR_EVENT_REFS_V1.monitor.pluginId, eventLocalId: HOME_MONITOR_EVENT_REFS_V1.monitor.localId,
    watcherMachineId: null,
} as const satisfies Readonly<Record<string, string | boolean | null>>;

type ConfiguredHomeMonitorField = keyof typeof configuredHomeMonitorWhere;
const configuredHomeMonitorFields = Object.keys(configuredHomeMonitorWhere) as ConfiguredHomeMonitorField[];

export function isConfiguredHomeMonitor(row: Readonly<Partial<Record<ConfiguredHomeMonitorField, unknown>>>): boolean {
    return configuredHomeMonitorFields.every(field => row[field] === configuredHomeMonitorWhere[field]);
}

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

/** The Environment's saved-check list and withdrawal select the same private Home subject. */
export function homeMonitorEnvironmentWhere(environmentId: string) {
    return {
        kind: 'pluginEvent', deletedAt: null, eventPluginId: configuredHomeMonitorWhere.eventPluginId,
        eventLocalId: configuredHomeMonitorWhere.eventLocalId,
        definitionEnvelope: { contains: JSON.stringify({ environmentId }).slice(1, -1) },
    } as const;
}

export function homeMonitorEnvironmentId(state: StoredHomeMonitor | null): string | null {
    return state?.subject?.kind === 'environment' ? state.subject.environmentId : null;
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
