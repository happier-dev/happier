import * as React from 'react';

import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { CANCELLED_CLIPBOARD_WRITE, isClipboardWriteCopied, writeWebClipboardStringFromUi, type ClipboardStringInput } from '@/utils/ui/clipboard';

/** WebKit requires the platform write in the click stack; web has no native Action approval. */
export function useClipboardWriteResult(
    _scope?: ServerAccountScope | string | null,
    _options?: Readonly<{ enabled?: boolean }>,
) {
    return React.useCallback(async (value: string | ClipboardStringInput, options?: Readonly<{ signal?: AbortSignal }>): Promise<ActionExecuteResult> => {
        if (options?.signal?.aborted) return CANCELLED_CLIPBOARD_WRITE;
        return writeWebClipboardStringFromUi(value);
    }, []);
}

export function useClipboardWrite(...args: Parameters<typeof useClipboardWriteResult>) {
    const write = useClipboardWriteResult(...args);
    return React.useCallback((...input: Parameters<typeof write>) => write(...input).then(isClipboardWriteCopied), [write]);
}
