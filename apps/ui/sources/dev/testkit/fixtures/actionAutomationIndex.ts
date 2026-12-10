import { ActionAutomationIndexV1Schema, AUTOMATION_ACTION_INDEX_HTTP_PATH_V1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';

/** The Account's Action Automation index with no rows: every Ask admission reads it before it opens an approval. */
export function createEmptyActionAutomationIndexHttpResponse(pathname: string): Response | null {
    return pathname === AUTOMATION_ACTION_INDEX_HTTP_PATH_V1
        ? Response.json(ActionAutomationIndexV1Schema.parse({ v: 1, rows: [] })) : null;
}
