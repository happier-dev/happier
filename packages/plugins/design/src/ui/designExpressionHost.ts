import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import type { DesignCommentExpressionHost } from './editor/designCollaboration.js';

/** Studio consumes the App's picker, asset access, and consent decisions. */
export function createDesignExpressionHost(
    { hostApi, signal }: Pick<RenderContext, 'hostApi' | 'signal'>,
): DesignCommentExpressionHost {
    const methods = hostApi.version?.().methods ?? [];
    const pick = methods.includes('openExpressionPicker') ? hostApi.openExpressionPicker?.bind(hostApi) : undefined;
    const resolve = methods.includes('resolveExpression') ? hostApi.resolveExpression?.bind(hostApi) : undefined;
    const mutate = methods.includes('mutateDiscussionReaction') ? hostApi.mutateDiscussionReaction?.bind(hostApi) : undefined;

    return {
        ...(pick ? { openExpressionPicker: (request, mode) => pick({ mode, signal: AbortSignal.any([signal, request]) }) } : {}),
        ...(mutate ? { mutateDiscussionReaction: (request, options) => mutate(request, {
            signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal,
        }) } : {}),
        ...(resolve ? {
            async resolvePackAsset(expression) {
                const result = await resolve({ expression }, { signal });
                return result.kind === 'pack_asset'
                    ? { mediaType: result.mediaType, dataUrl: `data:${result.mediaType};base64,${result.contentBase64}` }
                    : null;
            },
            async resolveLinkedGif(expression, options) {
                const result = await resolve({ expression, ...(options?.consent === undefined ? {} : { consent: options.consent }) }, { signal });
                if (result.kind === 'linked_gif') return { url: result.url, alt: result.alt, attribution: result.attribution };
                if (result.kind === 'consent_required') return { consentRequired: true };
                return { unavailable: true };
            },
        } : {}),
    };
}
