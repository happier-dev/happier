import { PluginUiProposeAnswerRequestV1Schema, type PluginUiProposeAnswerRequestV1 } from '@happier-dev/protocol/plugins/ui';

import type { CallerHostedHtmlHostApiRequestHandler } from '@/components/plugins/hostApi/hostedWebAdapter';
import { createPluginSurfaceHostApiError } from '@/components/plugins/surfaces/createPluginSurfaceHostApi';

export function createQuestionPageRequestController(onProposal: (proposal: PluginUiProposeAnswerRequestV1) => boolean): {
    handleRequest: CallerHostedHtmlHostApiRequestHandler;
    dispose(): void;
} {
    return {
        handleRequest(request) {
            // The framed bridge owns context and only dispatches proposeAnswer to this controller.
            const proposal = PluginUiProposeAnswerRequestV1Schema.safeParse(request.payload);
            if (!proposal.success) return createPluginSurfaceHostApiError('invalid_payload');
            return onProposal(proposal.data) ? null : createPluginSurfaceHostApiError('denied', ['question_proposal_refused']);
        },
        dispose() {},
    };
}
