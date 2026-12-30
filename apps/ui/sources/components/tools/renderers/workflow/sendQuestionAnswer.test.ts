import { normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import { RPC_ERROR_CODES, RpcError } from '@happier-dev/protocol/rpcErrors';
import { expect, it } from 'vitest';

import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { t } from '@/text';
import { describeQuestionResponseFailure } from './sendQuestionAnswer';

it.each([
    ['a request the browser could not send', new TypeError('Failed to fetch')],
    ['a closed socket', new RpcError('Socket not connected', RPC_ERROR_CODES.TRANSPORT_UNAVAILABLE)],
])('says the same about an answer that could not reach the Home: %s', (_case, rejection) => {
    let refused: unknown;
    try {
        requireActionSuccess({ ok: false, ...normalizeActionExecutorThrownError(rejection) });
    } catch (error) {
        refused = error;
    }
    expect(describeQuestionResponseFailure(refused)).toBe(t('tools.askUserQuestion.offlineRetry'));
});
