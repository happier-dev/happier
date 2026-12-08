import { SessionHandoffPrepareTargetRequestSchema } from '@happier-dev/protocol/sessions/control/handoff/handoffSchemas';

import { invalidRequest } from './prepareTargetState';
import {
  resolvePrepareTargetBootstrap,
  resolvePrepareTargetResponseAfterBootstrap,
  type ResolvePrepareTargetBootstrapInput,
} from './prepareTargetBootstrap';
import {
  type SessionHandoffPrepareTargetResponse,
} from './prepareTargetResponse';

export type ResolvePrepareTargetResponseFromRawInput = Omit<ResolvePrepareTargetBootstrapInput, 'request'> & Readonly<{
  raw: unknown;
}>;

export async function resolvePrepareTargetResponseFromRaw(
  input: ResolvePrepareTargetResponseFromRawInput,
): Promise<
  | SessionHandoffPrepareTargetResponse
  | Readonly<{ ok: false; errorCode: string; error?: string }>
> {
  const parsed = SessionHandoffPrepareTargetRequestSchema.safeParse(input.raw);
  if (!parsed.success) return invalidRequest();

  const bootstrap = await resolvePrepareTargetBootstrap({
    ...input,
    request: parsed.data,
  });

  return resolvePrepareTargetResponseAfterBootstrap({
    handoffId: parsed.data.handoffId,
    bootstrap,
    prepareJobStore: input.prepareJobStore,
  });
}
