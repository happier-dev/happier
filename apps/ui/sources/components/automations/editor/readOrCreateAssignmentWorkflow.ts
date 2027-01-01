import { ASSIGNMENT_FIX_STARTER_KEY_V1, WORKFLOW_STARTER_EXAMPLES_V1 } from '@happier-dev/protocol/workflows/builtins/examples';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import {
    allocateWorkflowDefinitionId, createWorkflowDefinition, isWorkflowDefinitionConflictError, listWorkflowDefinitions,
} from '@/sync/domains/workflows/workflowDefinitionActions';
import { createWorkflowDefinitionRoute } from '@/sync/domains/workflows/workflowRunRoute';

export async function readOrCreateAssignmentWorkflow(options: Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    title: string;
    create?: boolean;
    signal?: AbortSignal;
}>): Promise<Readonly<{ workflow: string; workflowRoute: `/workflows/${string}` }> | null> {
    const { accountLifetime, signal } = options;
    const { accountId, serverId } = accountLifetime.scope;
    const source = JSON.stringify(['workflow-starter', accountId, ASSIGNMENT_FIX_STARTER_KEY_V1]);
    const definitionId = await allocateWorkflowDefinitionId(accountLifetime, undefined, signal, source);
    const locate = async () => {
        const { definitions } = await listWorkflowDefinitions({ definitionId, accountLifetime, signal });
        return definitions.some(definition => definition.definitionId === definitionId);
    };
    const saved = { workflow: definitionId, workflowRoute: createWorkflowDefinitionRoute(definitionId, serverId) };
    if (await locate()) return saved;
    if (!options.create) return null;

    const starter = WORKFLOW_STARTER_EXAMPLES_V1.find(example => example.key === ASSIGNMENT_FIX_STARTER_KEY_V1);
    if (!starter) throw new Error('workflow_starter_unavailable');
    try {
        await createWorkflowDefinition({
            definitionId, definition: starter.definition, metadata: { title: options.title }, accountLifetime, signal,
        });
    } catch (error) {
        if (!isWorkflowDefinitionConflictError(error) || !await locate()) throw error;
    }
    return saved;
}
