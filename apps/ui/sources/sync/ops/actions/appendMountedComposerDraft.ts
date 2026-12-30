import type { ComposerSnapshotV1, ComposerTransactionV1 } from '@happier-dev/protocol/plugins/ui/composer';
import type { ComposerRefV1 } from '@happier-dev/protocol/plugins/ui/composerRef';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';

import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';

import { applyMountedComposerTransaction } from './applyMountedComposerTransaction';

/** A request goes on its own line below what the person already wrote. */
export function appendDraftText(snapshot: ComposerSnapshotV1, text: string): ComposerTransactionV1['operations'] {
    return [{
        kind: 'text.insert',
        position: { offset: snapshot.text.length },
        text: snapshot.text.length > 0 && !snapshot.text.endsWith('\n') ? `\n${text}` : text,
    }];
}

/** Append a request without sending or replacing the person's draft; focus only after it lands. */
export async function appendMountedComposerDraft(input: Readonly<{
    scope: ServerAccountScope;
    ref: ComposerRefV1;
    text: string;
    callerContext?: ActionExecutorContext;
}>): Promise<boolean> {
    const result = await applyMountedComposerTransaction({
        scope: input.scope,
        ref: input.ref,
        callerContext: input.callerContext,
        operations: (snapshot) => appendDraftText(snapshot, input.text),
    });
    return result?.status === 'applied';
}
