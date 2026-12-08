import { DATABASE_FINDING_EVENT_REF } from '@happier-dev/database-protocol';
import type { DatabaseFindingV1 } from '@happier-dev/plugin-sdk/database';
import { projectAutomationDatabaseFindingSubjectV1 } from '@happier-dev/plugin-sdk/events';
import type { OpenAutomationEventRequest } from '@happier-dev/plugin-sdk/ui';

export { DATABASE_FINDING_EVENT_REF, DatabaseFindingEventSourceV1Schema, type DatabaseFindingEventSourceV1 } from '@happier-dev/database-protocol';

export function buildDatabaseFindingWorkflowSeed(finding: DatabaseFindingV1): OpenAutomationEventRequest {
    return {
        eventRef: DATABASE_FINDING_EVENT_REF,
        monitoringMachineId: finding.sourceScope.machineId,
        setupInput: { v: 1, subject: projectAutomationDatabaseFindingSubjectV1(finding.sourceScope.serverId, finding.target), sourceScope: finding.sourceScope },
        initialFilter: { v: 1, all: [{ op: 'eq', field: '/observation/kind', value: finding.kind }] },
    };
}
