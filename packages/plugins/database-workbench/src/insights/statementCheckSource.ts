import { databaseActionLocalIdV1, DATABASE_PLUGIN_ID_V1, DATABASE_STATS_READ_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import type { DatabaseDescriptorV1, DatabaseTargetV1 } from '@happier-dev/plugin-sdk/database';
import type { PluginUiHostApi } from '@happier-dev/plugin-sdk/ui';
import { bindWorkflowReadingV1, projectNativeJsonValueForTransport, type WorkflowReadingDeclarationV1 } from '@happier-dev/plugin-sdk/protocol';

import { isOneTimeConnectionTarget } from '../targetIdentity.js';

export const DATABASE_STATEMENT_MEAN_TIME = { measure: 'database.statement.mean_time', unit: 'ms' } as const;
export const DATABASE_STATEMENT_READING = {
    title: { key: 'plugins.database.insights.statementTime', fallback: 'How long a statement takes' },
    ...DATABASE_STATEMENT_MEAN_TIME, subjectInput: 'statementKey', granularity: 'hour', previousSampleInput: 'previousSample',
    fixedInputs: { operation: 'statement.mean_time' },
} satisfies WorkflowReadingDeclarationV1;

export function canCheckDatabaseStatement(target: DatabaseTargetV1): boolean {
    return target.kind !== 'session_file' && !isOneTimeConnectionTarget(target);
}

/** The chosen statement and its stable database target are the operands of an ordinary check. */
export function createDatabaseStatementCheckSource(
    descriptor: Pick<DatabaseDescriptorV1, 'target' | 'placement'>,
    statementKey: string,
) {
    if (!canCheckDatabaseStatement(descriptor.target)) return undefined;
    const binding = bindWorkflowReadingV1(
        { pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1) },
        DATABASE_STATEMENT_READING, { target: projectNativeJsonValueForTransport(descriptor.target), statementKey },
    );
    if (!binding) return undefined;
    return {
        kind: 'qualified',
        binding,
        machineId: descriptor.placement.machineId,
    } as const;
}

/** The mounted host opens the editor. The person saves the check there. */
export function openDatabaseStatementCheck(
    host: Pick<PluginUiHostApi, 'openResource'>,
    source: NonNullable<ReturnType<typeof createDatabaseStatementCheckSource>>,
    name: string,
): Promise<void> {
    return host.openResource({ kind: 'workflow_reading', binding: source.binding, name });
}
