import type { PluginUiHostApiRequestEnvelopeV1, PluginUiJsonValueV1 } from '@happier-dev/protocol/plugins/ui';
import { PluginUiExecuteActionRequestV1Schema } from '@happier-dev/protocol/plugins/ui';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { createPluginSurfaceHostApiError, readPluginSurfaceHostApiErrorPayload,
    type PluginSurfaceHostApiMethodHandler, type PluginSurfaceHostApiRequestOptions } from './createPluginSurfaceHostApi';

/** Host-owned first-use Cloud Terms handling for mounted plugin Actions. */
export async function executeWithHostedTermsConsent(
    request: PluginUiHostApiRequestEnvelopeV1,
    options: PluginSurfaceHostApiRequestOptions | undefined,
    execute: PluginSurfaceHostApiMethodHandler,
    requestAcceptance: (signal?: AbortSignal) => Promise<boolean>,
): Promise<PluginUiJsonValueV1> {
    const first = await execute(request, options);
    if ((!options?.activeMountedUi && !options?.activeHostedWebUi)
        || readPluginSurfaceHostApiErrorPayload(first)?.code !== 'terms_acceptance_required'
        || request.method !== 'executeAction') return first;
    const payload = PluginUiExecuteActionRequestV1Schema.safeParse(request.payload);
    if (!payload.success || !payload.data.input || typeof payload.data.input !== 'object'
        || Array.isArray(payload.data.input) || 'termsAcceptance' in payload.data.input) return first;
    if (!await requestAcceptance(options?.signal)) return createPluginSurfaceHostApiError('terms_acceptance_declined');
    if (options?.signal?.aborted) return createPluginSurfaceHostApiError('aborted');
    return execute({ ...request, payload: { ...payload.data,
        input: { ...payload.data.input, termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION } } } }, options);
}
