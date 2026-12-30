import type { BinaryBlobReferenceV1 } from '@happier-dev/protocol/storage/binaryBlobV1';
import { WorkflowRunRecipientCensusResponseV1Schema } from '@happier-dev/protocol/workflows/workflowRunKeyV1';
import { z } from 'zod';

import { createWorkflowRunAccountStorage } from '@/sync/api/automations/apiWorkflowRunStorage';
import { downloadWorkflowRunFile } from '@/sync/api/automations/workflowRunFileTransport';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { HappyError } from '@/utils/errors/errors';

import { captureLazyActionAccountContext } from './actionAccountContext';
import { canBorrowRetainedRunKeys, createWorkflowRunDataKeyOpener } from './workflowRunDataKeyOpener';

/** The Home answers with the whole Run; only its key list is needed here. */
const RetainedRunSchema = z.object({ keyCensus: WorkflowRunRecipientCensusResponseV1Schema });

/** One file a Run kept, opened with that Run's mode and key and checked against the reference its sealed record names. */
export async function readWorkflowRunFile(input: Readonly<{
    scope: ServerAccountScope; runId: string; reference: BinaryBlobReferenceV1; signal: AbortSignal;
}>): Promise<Uint8Array> {
    const { reference, runId, scope, signal } = input;
    const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
    try {
        const storage = createWorkflowRunAccountStorage(account);
        // The census alone names the Account's mode of today; the Run's own mode comes with a read of its kept history.
        const census = canBorrowRetainedRunKeys(account)
            ? RetainedRunSchema.parse(await storage.execute({ operation: 'get', runId, retainedHistory: true }, { signal })).keyCensus
            : WorkflowRunRecipientCensusResponseV1Schema.parse(await storage.execute({ operation: 'run-key.census', runId }, { signal }));
        const readKey = async () => {
            const open = census.callerDataEncryptionKey ? await createWorkflowRunDataKeyOpener(account, signal) : null;
            const runDataKey = await open?.(census.callerDataEncryptionKey!);
            if (runDataKey?.length !== 32) throw new HappyError('Run file key is unavailable', false, { code: 'content_unavailable' });
            return { mode: 'e2ee' as const, runDataKey };
        };
        const { bytes } = await downloadWorkflowRunFile({ request: account.request, assertCurrent: account.assertCurrent, signal, runId, reference,
            source: census.encryptionMode === 'plain' ? { mode: 'plain' } : await readKey() });
        return bytes;
    } finally { account.dispose(); }
}
