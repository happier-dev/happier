import type { RenderContext } from '@happier-dev/plugin-sdk/ui';
import type { DesignCommentExpressionHost } from './editor/designCollaboration.js';
import { hostControlAnchor } from './hostControlAnchor.js';

/** Studio consumes the App's picker, shortcode search, asset access, and consent decisions. */
export function createDesignExpressionHost(
    { hostApi, signal, postedGifAvailability }: Pick<RenderContext, 'hostApi' | 'signal'>
        & Pick<DesignCommentExpressionHost, 'postedGifAvailability'>,
): DesignCommentExpressionHost {
    const methods = hostApi.version?.().methods ?? [];
    const pick = methods.includes('openExpressionPicker') ? hostApi.openExpressionPicker?.bind(hostApi) : undefined;
    const quick = methods.includes('quickReactions') ? hostApi.quickReactions?.bind(hostApi) : undefined;
    const suggest = methods.includes('suggestExpressions') ? hostApi.suggestExpressions?.bind(hostApi) : undefined;
    const resolve = methods.includes('resolveExpression') ? hostApi.resolveExpression?.bind(hostApi) : undefined;
    const openResource = methods.includes('openResource') ? hostApi.openResource?.bind(hostApi) : undefined;
    const mutate = methods.includes('mutateDiscussionReaction') ? hostApi.mutateDiscussionReaction?.bind(hostApi) : undefined;

    return {
        postedGifAvailability,
        ...(quick ? {
            readQuickReactions: async requestSignal => await quick({ op: 'read' }, {
                signal: AbortSignal.any([signal, requestSignal]),
            }) ?? undefined,
            recordQuickReaction: async reaction => { await quick({ op: 'record', reaction }, { signal }); },
        } : {}),
        ...(suggest ? { suggestExpressions: (request, requestSignal) => suggest({ ...request, includeItemType: true }, {
            signal: AbortSignal.any([signal, requestSignal]),
        }) } : {}),
        ...(pick ? { openExpressionPicker: (request, mode) => pick({ mode: mode ?? 'compose', signal: AbortSignal.any([signal, request]) }) } : {}),
        ...(mutate ? { mutateDiscussionReaction: (request, options) => mutate(request, {
            signal: options?.signal ? AbortSignal.any([signal, options.signal]) : signal,
        }) } : {}),
        ...(resolve ? {
            async resolvePackAsset(expression, includePackAction) {
                const result = await resolve(openResource && includePackAction ? { expression, includePackAction: true } : { expression }, { signal });
                if (result.kind !== 'pack_asset' && result.kind !== 'unavailable') return null;
                const openPack = openResource && result.canOpenPack ? (control: Element) => {
                    void openResource({ kind: 'expression_pack', packId: expression.packId, version: expression.version },
                        { anchor: hostControlAnchor(control), signal }).catch(() => undefined);
                } : undefined;
                if (result.kind === 'unavailable') return openPack ? { openPack } : null;
                return { dataUrl: `data:${result.mediaType};base64,${result.contentBase64}`, openPack };
            },
            async resolveLinkedGif(expression, options) {
                const result = await resolve({ expression, consent: options.consent }, {
                    signal: AbortSignal.any([signal, options.signal]),
                });
                if (result.kind === 'linked_gif') {
                    return { kind: 'linked', url: result.url, label: result.alt, attribution: result.attribution };
                }
                return { kind: result.kind === 'consent_required' ? result.kind : 'unavailable', label: expression.label };
            },
        } : {}),
    };
}
