import { databaseActionLocalIdV1, DATABASE_PLUGIN_ID_V1, DATABASE_STATS_READ_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import type { DatabaseDescriptorV1 } from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport, type WorkflowReadingBindingV1 } from '@happier-dev/plugin-sdk/protocol';

import { isOneTimeConnectionTarget } from '../targetIdentity.js';

export const DATABASE_STATEMENT_MEAN_TIME = { measure: 'database.statement.mean_time', unit: 'ms' } as const;

/** The chosen statement and its stable database target are the operands of an ordinary check. */
export function createDatabaseStatementCheckSource(
    descriptor: Pick<DatabaseDescriptorV1, 'target' | 'placement'>,
    statementKey: string,
) {
    if (descriptor.target.kind === 'session_file' || isOneTimeConnectionTarget(descriptor.target)) return undefined;
    return {
        kind: 'qualified',
        binding: {
            action: { pluginId: DATABASE_PLUGIN_ID_V1, localId: databaseActionLocalIdV1(DATABASE_STATS_READ_ACTION_ID_V1) },
            inputs: { operation: 'statement.mean_time', target: projectNativeJsonValueForTransport(descriptor.target), statementKey },
            ...DATABASE_STATEMENT_MEAN_TIME, subject: statementKey, granularity: 'hour', previousSampleInput: 'previousSample',
        } satisfies WorkflowReadingBindingV1,
        machineId: descriptor.placement.machineId,
    } as const;
}
