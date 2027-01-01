import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import {
  SESSION_MANAGER_NOTICE_HTTP_PATH_V1,
  SessionManagerNoticeAcknowledgementV1Schema,
  SessionManagerPendingNoticesPageV1Schema,
  sessionManagerNoticeAcknowledgementPathV1,
} from '@happier-dev/protocol/sessions/follow/sessionManagerV1';

import axios from '@/api/client/credentialAxios';
import { buildCurrentAccountStoredContentCompatibilityHttpHeaders } from '@/api/clientCompatibility/cliClientCompatibility';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';

const noticePageAnswer = answerReader(SessionManagerPendingNoticesPageV1Schema);

function noticeRequestOptions(token: string, signal: AbortSignal) {
  return {
    headers: { ...buildCurrentAccountStoredContentCompatibilityHttpHeaders(), Authorization: `Bearer ${token}`,
      'X-Happier-Request-Purpose': 'session-manager:pending-notices' },
    timeout: configuration.sessionControlHttpTimeoutMs,
    signal,
  };
}

export async function fetchPendingManagerNotices(input: Readonly<{
  token: string; signal: AbortSignal; sessionId?: string; cursor?: string;
}>) {
  const response = await axios.get<unknown>(`${resolveServerHttpBaseUrl()}${SESSION_MANAGER_NOTICE_HTTP_PATH_V1}`, {
    ...noticeRequestOptions(input.token, input.signal),
    params: { sessionId: input.sessionId, cursor: input.cursor },
    validateStatus: status => status === 200 || status === 404,
  });
  return response.status === 404 ? null : noticePageAnswer.parse(response.data);
}

export async function acknowledgePendingManagerNotice(input: Readonly<{
  token: string; sessionId: string; revision: number; signal: AbortSignal;
}>): Promise<void> {
  const path = sessionManagerNoticeAcknowledgementPathV1(input.sessionId);
  const body = SessionManagerNoticeAcknowledgementV1Schema.parse({ revision: input.revision });
  // A deleted Session has no work to retain. A newer relation revision stays
  // pending on Home for its own exact hint or the next continuity recovery.
  await axios.post(`${resolveServerHttpBaseUrl()}${path}`, body, {
    ...noticeRequestOptions(input.token, input.signal),
    validateStatus: status => status === 204 || status === 404 || status === 409,
  });
}
