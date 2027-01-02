import { projectActionExecuteFailure, projectActionFailureForAgentV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { describeProviderRefusalV1, readProviderRefusalV1 } from '@happier-dev/protocol/providers/refusalTextV1';

import type { HappierBuiltInToolDispatchResult } from '../../agent/tools/happierTools/types';
import type { CallToolResult } from '../sdk/server';

export function formatHappierMcpToolFailure(result: Extract<HappierBuiltInToolDispatchResult, { ok: false }>,
    voice?: Readonly<{ actionId?: unknown }>): CallToolResult {
    const refusal = projectActionExecuteFailure(result);
    // An older computer still answers with the bare code.
    const provider = readProviderRefusalV1(refusal);
    const { ok: _ok, ...failure } = projectActionFailureForAgentV1(provider ? { ...refusal, error: describeProviderRefusalV1(provider) } : refusal, voice);
    return {
        content: [{ type: 'text', text: JSON.stringify({
            ...failure,
            ...(result.candidates === undefined ? {} : { candidates: result.candidates }),
        }) }],
        isError: true,
    };
}
