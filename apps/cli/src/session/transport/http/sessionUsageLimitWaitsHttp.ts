import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import {
  SESSION_USAGE_LIMIT_WAITS_PATH_V1,
  SessionUsageLimitWaitPageV1Schema,
} from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';

const waitPageAnswer = answerReader(SessionUsageLimitWaitPageV1Schema);

export async function fetchSessionUsageLimitWaits(input: Readonly<{
  token: string; signal: AbortSignal; sessionId?: string; cursor?: string;
}>) {
  const response = await axios.get<unknown>(`${resolveServerHttpBaseUrl()}${SESSION_USAGE_LIMIT_WAITS_PATH_V1}`, {
    headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${input.token}`,
      'X-Happier-Request-Purpose': 'usage-limit:waiting-sessions' },
    timeout: configuration.sessionControlHttpTimeoutMs,
    params: { sessionId: input.sessionId, cursor: input.cursor },
    signal: input.signal,
    validateStatus: status => status === 200 || status === 404,
  });
  return response.status === 404 ? null : waitPageAnswer.parse(response.data);
}
