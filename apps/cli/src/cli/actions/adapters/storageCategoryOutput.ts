import type { ActionExecuteFailure, ActionExecuteResult } from '@happier-dev/protocol';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import {
  collectStorageCategoryPages,
  MachineStorageCategoryListInputV1Schema,
  MachineStorageCategoryListResultV1Schema,
  type MachineStorageCategoryListInputV1,
} from '@happier-dev/protocol/storage/storageV1';

import { unwrapCliActionSuccessPayload } from '@/cli/commands/session/shared/normalizeActionExecuteResult';

export async function collectCliStorageCategoryOutput(
  input: unknown,
  first: ActionExecuteResult,
  execute: (input: MachineStorageCategoryListInputV1) => Promise<ActionExecuteResult>,
): Promise<ActionExecuteResult> {
  if (!first.ok) return first;
  const request = MachineStorageCategoryListInputV1Schema.safeParse(input);
  if (!request.success || request.data.cursor !== undefined) return first;
  const head = MachineStorageCategoryListResultV1Schema.safeParse(unwrapCliActionSuccessPayload(first.result));
  // The successful response can also be an approval request or an older, single-page result.
  if (!head.success || !head.data.nextCursor) return first;

  const invalidResponse: ActionExecuteFailure = { ok: false, errorCode: 'invalid_response', error: 'Invalid storage category response.' };
  const collected = await collectStorageCategoryPages(request.data.categoryId, async (cursor) => {
    if (!cursor) return { ok: true, value: head.data };
    const next = await execute({ ...request.data, cursor });
    if (!next.ok) return next;
    const failure = readActionFailureEnvelope(next.result);
    if (failure) return failure;
    const page = MachineStorageCategoryListResultV1Schema.safeParse(unwrapCliActionSuccessPayload(next.result));
    return page.success ? { ok: true, value: page.data } : invalidResponse;
  }, invalidResponse);
  return collected.ok ? { ...first, result: collected.value } : collected;
}
