import { API_TOKEN_PRESENT_USER_REFUSAL } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { projectExternalActionHttpFailureV1, ExternalActionHttpErrorSchema, ExternalActionRequestEnvelopeV1Schema, parseExternalActionResponseEnvelopeV1, type ExternalActionTargetV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { loadActionSpecAsync } from '@happier-dev/protocol/actions/actionSpecsAsync';
import type { ActionSpec } from '@happier-dev/protocol/actions/specs/definition';
import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { actionInputValidationFailure } from '@happier-dev/protocol/actions/executor/actionInputValidation';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { ActionIdSchema, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ServerFetch } from '@/sync/http/client';
import { safeParse, type core } from 'zod/mini';
export type ApiTokenActionTransport = Readonly<{
    request: ServerFetch;
    target?: ExternalActionTargetV1;
    onActionAcknowledged?: (actionId: ActionId, result: unknown) => void;
}>;
type PublicApiActionSpec = ActionSpec & Readonly<{ outputSchema: NonNullable<ActionSpec['outputSchema']> }>;
async function loadPublicApiActionSpec(actionId: ActionId): Promise<PublicApiActionSpec | undefined> {
    let spec = await loadActionSpecAsync(actionId);
    if (!spec && ActionIdSchema.safeParse(actionId).success) {
        const { findActionSpec } = await import('@happier-dev/protocol/actions/actionSpecs');
        spec = findActionSpec(actionId);
    }
    return spec !== undefined && spec.surfaces.api === true && spec.outputSchema !== undefined
        ? spec as PublicApiActionSpec
        : undefined;
}
function readPublicApiInputSchema(spec: PublicApiActionSpec): core.$ZodType<unknown> {
    const apiBinding = spec.surfaceBindings?.api;
    return (apiBinding && 'inputSchema' in apiBinding && apiBinding.inputSchema
        ? apiBinding.inputSchema
        : spec.inputSchema) as unknown as core.$ZodType<unknown>;
}
function readPublicApiOutputSchema(spec: PublicApiActionSpec): core.$ZodType<unknown> {
    const apiBinding = spec.surfaceBindings?.api;
    return (apiBinding && 'outputSchema' in apiBinding && apiBinding.outputSchema
        ? apiBinding.outputSchema
        : spec.outputSchema) as unknown as core.$ZodType<unknown>;
}
export async function executeApiTokenAction(transport: ApiTokenActionTransport, actionId: ActionId, input: unknown, context?: ActionExecutorContext): Promise<ActionExecuteResult> {
    const refused = (code: string): ActionExecuteFailure => ({ ok: false, errorCode: code, error: code });
    const spec = await loadPublicApiActionSpec(actionId);
    if (!spec) return refused('unsupported_action');
    let body: unknown;
    try {
        const projection = actionId === 'session.spawn_new'
            ? (await import('@happier-dev/protocol/actions/specs/session/lifecycle')).projectSessionSpawnNewApiRequest(input)
            : { input, target: transport.target };
        const inputSchema = readPublicApiInputSchema(spec);
        const parsedInput = safeParse(inputSchema, projection.input);
        if (!parsedInput.success) return actionInputValidationFailure(parsedInput.error);
        const validatedInput = parsedInput.data;
        body = ExternalActionRequestEnvelopeV1Schema.parse({ v: 1, input: validatedInput, ...(projection.target ? { target: projection.target } : {}) });
    } catch { return refused('invalid_parameters'); }
    context?.signal?.throwIfAborted();
    const response = await transport.request(`/v1/actions/${encodeURIComponent(actionId)}`, {
        method: 'POST', signal: context?.signal,
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
    }, { retry: 'none' });
    let raw: unknown;
    try { raw = await response.json(); } catch { return refused('invalid_action_output'); }
    if (!response.ok) {
        const failure = ExternalActionHttpErrorSchema.safeParse(raw);
        // This V1 transport issues no request id; do not adopt a correlated error
        // for an invocation it did not send.
        if (!failure.success || ('requestId' in failure.data && failure.data.requestId !== undefined)) {
            return refused('invalid_action_output');
        }
        const projected = projectExternalActionHttpFailureV1(failure.data);
        return projected.errorCode === 'present_user_required'
            ? { ...projected, error: API_TOKEN_PRESENT_USER_REFUSAL } : projected;
    }
    const parsed = parseExternalActionResponseEnvelopeV1(raw);
    if (!parsed || parsed.actionId !== actionId || parsed.requestId !== undefined) return refused('invalid_action_output');
    if (!parsed.execution.ok) return parsed.execution;
    // This generic transport returns unknown; each Action's schema still validates its payload.
    const outputSchema = readPublicApiOutputSchema(spec);
    const output = safeParse(outputSchema, parsed.execution.result);
    context?.signal?.throwIfAborted();
    if (output.success) transport.onActionAcknowledged?.(actionId, output.data);
    return output.success ? { ...parsed.execution, result: output.data } : refused('invalid_action_output');
}
