import { createHash } from 'node:crypto';
import { join } from 'node:path';

import { ReviewRunKeyV1Schema, type ReviewRunKeyV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';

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

/** One private file per request, so two reviewers starting together never share one. */
function reviewRunKeyPath(credentialPath: string, sessionId: string, requestId: string): string {
  return join(requesterSessionReviewKeyDirectory(credentialPath, sessionId),
    `${createHash('sha256').update(requestId, 'utf8').digest('hex')}.json`);
}

/**
 * Leaves an opened Review key where only this guest's Session process reads it, for as long as `run` takes.
 * It never travels in the Session call itself.
 */
export async function withReviewRunKeyForSession<T>(input: Readonly<{
  serverId: string; sessionId: string; requesterAccountId: string; requestId: string; reviewRunKey: ReviewRunKeyV1;
}>, run: () => Promise<T>): Promise<T> {
  const credentialPath = requesterSessionCredentialPath({ happyHomeDir: configuration.happyHomeDir, sessionId: input.sessionId,
    attribution: { serverId: input.serverId } });
  const stored = await readRequesterCredentialCustodyRecord(credentialPath, configuration.happyHomeDir).catch(() => null);
  if (stored?.v !== 1 || stored.scope || stored.sessionId !== input.sessionId || stored.attribution.accountId !== input.requesterAccountId) {
    throw createActionExecuteFailureError({ ok: false, errorCode: 'requester_account_material_unavailable',
      error: 'requester_account_material_unavailable' });
  }
  const path = reviewRunKeyPath(credentialPath, input.sessionId, input.requestId);
  try {
    await replacePrivateBearerFile({ path, contents: JSON.stringify(input.reviewRunKey) });
    return await run();
  } finally {
    // What the Session answered stands; a key left behind goes with the Session's sign-in.
    await removePrivateBearerFile(path).catch(error => logger.warn('[REQUESTER CUSTODY] Review key file was not removed', { sessionId: input.sessionId, error }));
  }
}

/** In the Session process: the key its daemon left for exactly this request, or null. */
export async function readReviewRunKeyForSession(requestId: string | undefined): Promise<HeldReviewRunKey | null> {
  const environment = sessionProcessEnvironment();
  const credentialPath = environment[REQUESTER_SESSION_CREDENTIAL_FILE_ENV];
  const sessionId = environment[REQUESTER_SESSION_ID_ENV];
  if (!requestId || !credentialPath || !sessionId) return null;
  const contents = await readPrivateOwnerFile(reviewRunKeyPath(credentialPath, sessionId, requestId)).catch(() => null);
  if (contents === null) return null;
  const credentials = await readRequesterSessionCredentialsForChild(credentialPath);
  const scope = credentials?.requesterSessionCredentialScope;
  const machineId = scope?.requesterSession?.attribution.machineId;
  if (!credentials || !scope || !machineId) return null;
  return { credentials, serverHttpBaseUrl: scope.serverHttpBaseUrl, machineId,
    reviewRunKey: ReviewRunKeyV1Schema.parse(JSON.parse(contents)) };
}
