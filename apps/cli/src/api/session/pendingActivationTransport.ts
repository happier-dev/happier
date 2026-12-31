import axios from '@/api/client/credentialAxios';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import { PendingActivationFailureDetailsV1Schema, PendingActivationFailureRequestV1Schema, PendingActivationFailureResponseV1Schema, type PendingActivationFailureDetailsV1 } from '@happier-dev/protocol/sessions/pending/pendingActivationAuthorizationV1';
import type { PendingActivationFailureCodeV1 } from '@happier-dev/protocol';

import { configuration } from '@/configuration';
import { resolveServerHttpBaseUrl } from '@/session/transport/http/serverHttpBaseUrl';

export async function reportPendingSessionActivationFailure(params: Readonly<{
  token: string;
  /** The proof of another person's Session running on this Machine. */
  authorizationHeaders?: Readonly<Record<string, string>>;
  sessionId: string;
  requestId: string;
  requestedAt: number;
  failureCode: PendingActivationFailureCodeV1;
  failureDetails?: PendingActivationFailureDetailsV1;
}>): Promise<Readonly<{ didFail: boolean }>> {
  const body = PendingActivationFailureRequestV1Schema.parse({
    requestId: params.requestId,
    requestedAt: params.requestedAt,
    failureCode: params.failureCode,
  });
  const response = await axios.post(
    `${resolveServerHttpBaseUrl()}/v2/sessions/${encodeURIComponent(params.sessionId)}/pending/activation/fail`,
    body,
    {
      headers: { Authorization: `Bearer ${params.token}`, ...params.authorizationHeaders, 'Content-Type': 'application/json' },
      timeout: configuration.sessionControlHttpTimeoutMs,
      ...(params.failureDetails ? { params: { failureDetails: JSON.stringify(PendingActivationFailureDetailsV1Schema.parse(params.failureDetails)) } } : {}),
    },
  );
  const parsed = answerReader(PendingActivationFailureResponseV1Schema).parse(response.data);
  return { didFail: parsed.didFail };
}
