import { EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID, EXTERNAL_SESSION_TAKEOVER_START_ACTION_ID, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import {
    ExternalSessionMaterializeActionResultV1Schema,
    ExternalSessionOperationActionResultV1Schema,
    type ExternalSessionMaterializeStartInputV1,
    type ExternalSessionOperationReferenceV1,
    type ExternalSessionTakeoverActionInputV1,
} from '@happier-dev/protocol/sessions/external/operationActionSchemasV1';
import type { ExternalSessionOperationProgressV1 } from '@happier-dev/protocol/sessions/external/operationV1';

import type { ExternalSessionBrowseActionOptions } from './externalSessionBrowseAction';
import { requireActionSuccess } from './actionResult';

export async function startConfirmedUiExternalSessionTakeover(
    input: ExternalSessionTakeoverActionInputV1,
    intent: NonNullable<ExternalSessionBrowseActionOptions['takeoverIntent']>,
    options: Readonly<{ serverId: string | null; signal?: AbortSignal }>,
) {
    const { createFrontDoorActionExecute } = await import('./frontDoorRuntimeActionExecutor');
    const dispatch = createFrontDoorActionExecute(undefined, { externalSessionTakeoverIntent: intent });
    const result = await dispatch.confirmed(EXTERNAL_SESSION_TAKEOVER_START_ACTION_ID, input, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: options.serverId ?? intent.accountLifetime?.scope.serverId,
        expectedAccountId: intent.accountLifetime?.scope.accountId,
        signal: options.signal,
    });
    requireActionSuccess(result);
    return ExternalSessionOperationActionResultV1Schema.parse(result.result);
}

export type ExternalSessionOperationControlActionId = Extract<ActionId,
    `sessions.external.operation.${'resume' | 'retry' | 'cancel' | 'discard'}`>;

export async function executeUiExternalSessionOperationControl(
    actionId: ExternalSessionOperationControlActionId,
    reference: ExternalSessionOperationReferenceV1,
    options: Readonly<{ serverId: string | null; signal: AbortSignal; confirmed?: true }>,
) {
    const { createFrontDoorActionExecute } = await import('./frontDoorRuntimeActionExecutor');
    const execute = createFrontDoorActionExecute();
    const result = await (options.confirmed ? execute.confirmed : execute)(actionId, reference, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: options.serverId ?? undefined, signal: options.signal,
    });
    requireActionSuccess(result);
    return ExternalSessionOperationActionResultV1Schema.parse(result.result);
}

export async function startUiExternalSessionMaterialization(params: Readonly<{
    serverId: string | null;
    signal: AbortSignal;
    sessionId: string;
    idempotencyKey: string;
    expectedAccountId?: string;
    captureProgress?: (progress: ExternalSessionOperationProgressV1) => void;
    targetAgent?: ExternalSessionMaterializeStartInputV1['request']['targetAgent'];
}>) {
    const { createFrontDoorActionExecute } = await import('./frontDoorRuntimeActionExecutor');
    const dispatch = params.captureProgress ? createFrontDoorActionExecute(undefined, {
        captureExternalSessionMaterializeProgress: params.captureProgress,
    }) : createFrontDoorActionExecute();
    const result = await dispatch(EXTERNAL_SESSION_MATERIALIZE_START_ACTION_ID, {
        request: {
            v: 1,
            idempotencyKey: params.idempotencyKey,
            sessionId: params.sessionId,
            plan: 'materialize',
            targetStorageMode: 'external-linked',
            targetRuntimeMode: null,
            ...(params.targetAgent ? { targetAgent: params.targetAgent } : {}),
        },
    }, {
        surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
        serverId: params.serverId ?? undefined, expectedAccountId: params.expectedAccountId, signal: params.signal,
    });
    requireActionSuccess(result);
    return ExternalSessionMaterializeActionResultV1Schema.parse(result.result);
}
