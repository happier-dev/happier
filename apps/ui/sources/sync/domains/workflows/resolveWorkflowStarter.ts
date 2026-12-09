import type { WorkflowStarterExampleKeyV1, WorkflowStarterExampleV1, WorkflowStarterSessionTarget } from '@happier-dev/protocol/workflows/builtins/examples';
import { WorkflowStarterExampleV1Schema, WorkflowStartersListResultV1Schema, WorkflowStartersResolveResultV1Schema } from '@happier-dev/protocol/workflows/builtins/starterActionsV1';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import { callWorkflowAction, type WorkflowActionExecute } from './callWorkflowAction';

export async function listWorkflowStarters(
    accountLifetime: ServerAccountScopeLifetime | null | undefined,
    signal: AbortSignal,
    options?: Readonly<{ execute?: WorkflowActionExecute }>,
) {
    const examples: WorkflowStarterExampleV1[] = [];
    let cursor: number | undefined;
    for (;;) {
        const page = await callWorkflowAction({
            actionId: 'workflow.starters.list',
            input: {
                includeDefinitions: true,
                ...(cursor === undefined ? {} : { cursor }),
            },
            parseResult: WorkflowStartersListResultV1Schema.parse,
            accountLifetime,
            signal,
            ...(options?.execute === undefined ? {} : { execute: options.execute }),
        });
        for (const entry of page.examples) {
            examples.push(WorkflowStarterExampleV1Schema.parse(entry));
        }
        const currentOffset = cursor ?? 0;
        if (
            !page.hasMore
            || page.nextCursor === undefined
            || page.nextCursor <= currentOffset
            || page.examples.length === 0
        ) {
            return { ...page, examples, hasMore: false, nextCursor: undefined };
        }
        cursor = page.nextCursor;
    }
}

export function resolveWorkflowStarter(params: Readonly<{
    key: WorkflowStarterExampleKeyV1;
    timezone: string | null;
    session?: WorkflowStarterSessionTarget;
    accountLifetime?: ServerAccountScopeLifetime | null;
    signal?: AbortSignal;
}>) {
    const { key, timezone, session, accountLifetime, signal } = params;
    return callWorkflowAction({
        actionId: 'workflow.starters.resolve',
        input: {
            key, timezone,
            ...(session === undefined ? {} : { session: {
                sessionId: session.sessionId, machineId: session.machineId,
                ...(session.serverId === undefined ? {} : { serverId: session.serverId }),
            } }),
        },
        parseResult: WorkflowStartersResolveResultV1Schema.parse,
        accountLifetime,
        signal,
    });
}
