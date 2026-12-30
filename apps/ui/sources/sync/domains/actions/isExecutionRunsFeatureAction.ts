import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import { getActionNewWorkFeatureId } from '@happier-dev/protocol/actions/actionRequiredServerFeature';

export function isExecutionRunsFeatureAction(actionId: ActionId): boolean {
    // Whatever the Home would refuse to start while Subagents are off, and the controls of Runs themselves.
    return getActionNewWorkFeatureId(actionId) === 'execution.runs'
        || actionId.startsWith('execution.run.')
        || actionId.startsWith('subagents.')
        || actionId === 'voice_agent.start';
}
