import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions';
import { ActionsSettingsV1Schema} from '@happier-dev/protocol/actions/actionSettings';
import { createActionExecutorBoundaryFixture } from '@/dev/testkit';

import { createSessionBoardActionAdapter } from '@/sync/api/session/sessionBoardActions';
import { createSessionBoardActionsPort } from '@/sync/domains/session/board/sessionBoardActionsPort';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { createSessionSystemRecordRepository } from '@/sync/domains/sessionSystemRecords/repository';

/** Real Board owners above the Home HTTP and approval Artifact boundaries. */
export function realBoardActions(
    request: Parameters<typeof createSessionBoardActionAdapter>[0]['request'],
    approvalsCreate?: ActionExecutorDeps['approvalsCreate'],
    session: SessionAddress = { serverId: 'home-a', sessionId: 'session-one' },
    confirmLayout?: ActionExecutorDeps['presentUserActionConfirmation'],
) {
    const scope = { serverId: session.serverId, accountId: 'alice' };
    const adapter = createSessionBoardActionAdapter({ ownsSession: true,
        scope,
        session,
        request,
        repository: createSessionSystemRecordRepository({ scope, request }),
        contentContext: { mode: 'plain' },
        capabilities: { readTranscript: true, editSessionRecords: true },
        boardEnabled: true,
    });
    const settings = ActionsSettingsV1Schema.parse({
        v: 1,
        actions: approvalsCreate ? { 'session.board.item.upsert': { approvalRequiredSurfaces: ['ui'] } }
            : confirmLayout ? { 'session.board.layout.update': { approvalRequiredSurfaces: ['ui'] } } : {},
        // Direct-save fixtures explicitly waive approval; approval fixtures retain it.
        ...(approvalsCreate ? {} : { approvalWaivedSurfaces: {
            'session.board.item.upsert': ['ui'],
            ...(confirmLayout ? {} : { 'session.board.layout.update': ['ui'] }),
            'session.board.item.remove': ['ui'],
        } }),
    });
    const deps: Pick<ActionExecutorDeps, 'sessionBoardAction' | 'readActionsSettings' | 'approvalsCreate' | 'presentUserActionConfirmation'> = {
        sessionBoardAction: adapter,
        readActionsSettings: () => settings,
        ...(approvalsCreate ? { approvalsCreate } : {}),
        ...(confirmLayout ? { presentUserActionConfirmation: confirmLayout } : {}),
    };
    const executor = createActionExecutor(createActionExecutorBoundaryFixture(deps));
    return createSessionBoardActionsPort({
        ...session,
        execute: (actionId, input, context) => executor.execute(actionId, input, {
            // A present person confirms "Ask first" in place; an approval is stored for everyone else.
            ...context, ...(approvalsCreate ? {} : { authority: 'present_user' as const }), runtimeAccountId: 'alice', actionRequestId: 'request-one',
        }),
    });
}
