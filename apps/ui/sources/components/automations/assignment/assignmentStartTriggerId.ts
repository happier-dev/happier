import { AutomationTriggerIdSchema, automationTriggerSuccessorPrefix } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { v5 as uuidV5 } from 'uuid';

export function assignmentStartTriggerId(workflow: string, sourceId: string) {
    // The setup Action can return a different identity from the PRs & Issues connection.
    // Address the ordinary trigger by the connection so retries and later opens find it again.
    return AutomationTriggerIdSchema.parse(uuidV5(JSON.stringify([workflow, sourceId]), uuidV5.URL));
}

export function matchesAssignmentStartTriggerId(id: string, triggerId: ReturnType<typeof assignmentStartTriggerId>) {
    return id === triggerId || id.startsWith(automationTriggerSuccessorPrefix(triggerId));
}
