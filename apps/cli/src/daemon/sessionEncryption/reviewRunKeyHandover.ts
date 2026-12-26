import { createHash } from 'node:crypto';
import { unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

import { ReviewRunKeyV1Schema, type ReviewRunKeyV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { RunStartEnvironmentV1Schema } from '@happier-dev/protocol/workflows/workflowRunSignInsV1';

import { sessionProcessEnvironment } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { configuration } from '@/configuration';
import type { StoredCredentials } from '@/persistence';
import { logger } from '@/utils/logger';
import { readPrivateOwnerFile, removePrivateBearerFile, replacePrivateBearerFile } from '../privateBearerFile';
import {
  readRequesterCredentialCustodyRecord, readRequesterSessionCredentialsForChild,
  REQUESTER_SESSION_CREDENTIAL_FILE_ENV, REQUESTER_SESSION_ID_ENV, requesterSessionCredentialPath,
  requesterSessionReviewKeyDirectory,
} from './requesterSessionCustody';

/** The Session's sign-in and the key of the one Discussion its Review request may write to. */
export type HeldReviewRunKey = Readonly<{
  credentials: StoredCredentials;
  serverHttpBaseUrl: string;
  machineId: string;
  reviewRunKey: ReviewRunKeyV1;
}>;

const RunStartHandoverSchema = z.strictObject({
  reviewRunKey: z.optional(ReviewRunKeyV1Schema),
  startEnvironment: z.optional(RunStartEnvironmentV1Schema),
});
type RunStartHandover = z.infer<typeof RunStartHandoverSchema>;

/** One private file per request inside the guest’s Session custody. */
function runStartHandoverPath(credentialPath: string, sessionId: string, requestId: string): string {
  return join(requesterSessionReviewKeyDirectory(credentialPath, sessionId),
    `${createHash('sha256').update(requestId, 'utf8').digest('hex')}.json`);
}

/**
 * Leaves what this Run request brought for the guest’s Session process to consume.
 * It never travels in the Session call itself.
 */
export async function withRunStartHandoverForSession<T>(input: Readonly<{
  serverId: string; sessionId: string; requesterAccountId: string; requestId: string;
}> & RunStartHandover, run: () => Promise<T>): Promise<T> {
  const credentialPath = requesterSessionCredentialPath({ happyHomeDir: configuration.happyHomeDir, sessionId: input.sessionId,
    attribution: { serverId: input.serverId } });
  const stored = await readRequesterCredentialCustodyRecord(credentialPath, configuration.happyHomeDir).catch(() => null);
  if (stored?.v !== 1 || stored.scope || stored.sessionId !== input.sessionId || stored.attribution.accountId !== input.requesterAccountId) {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'requester_account_material_unavailable',
      error: 'requester_account_material_unavailable' });
  }
  const path = runStartHandoverPath(credentialPath, input.sessionId, input.requestId);
  try {
    await replacePrivateBearerFile({ path, contents: JSON.stringify({
      reviewRunKey: input.reviewRunKey, startEnvironment: input.startEnvironment,
    }) });
    return await run();
  } finally {
    // What the Session answered stands; a key left behind goes with the Session's sign-in.
    await removePrivateBearerFile(path).catch(error => logger.warn('[REQUESTER CUSTODY] Run handover file was not removed', { sessionId: input.sessionId, error }));
  }
}

/** In the Session process: consume only the handover for this request. */
export async function takeRunStartHandoverForSession(requestId: string | undefined): Promise<Readonly<{
  startEnvironment?: RunStartHandover['startEnvironment']; review?: HeldReviewRunKey;
}> | null> {
  const environment = sessionProcessEnvironment();
  const credentialPath = environment[REQUESTER_SESSION_CREDENTIAL_FILE_ENV];
  const sessionId = environment[REQUESTER_SESSION_ID_ENV];
  if (!requestId || !credentialPath || !sessionId) return null;
  const path = runStartHandoverPath(credentialPath, sessionId, requestId);
  try {
    const contents = await readPrivateOwnerFile(path);
    await unlink(path);
    const handover = RunStartHandoverSchema.safeParse(JSON.parse(contents)).data;
    if (!handover) return null;
    const credentials = await readRequesterSessionCredentialsForChild(credentialPath);
    const scope = credentials?.requesterSessionCredentialScope;
    const session = scope?.requesterSession;
    if (!credentials || !scope || !session || session.sessionId !== sessionId || !session.attribution.machineId) return null;
    return { startEnvironment: handover.startEnvironment,
      ...(handover.reviewRunKey ? { review: { credentials, serverHttpBaseUrl: scope.serverHttpBaseUrl,
        machineId: session.attribution.machineId, reviewRunKey: handover.reviewRunKey } } : {}) };
  } catch {
    return null;
  }
}
