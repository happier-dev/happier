import { MAX_CONVERSATION_RETRY_AFTER_MS, type ConversationPollResultV1 } from '@happier-dev/channels-protocol/v1';
import { readTriageResponseHeaderV1 } from '@happier-dev/triage-protocol/v1';
import type { ForgeCiRunV1 } from '@happier-dev/triage-protocol/ci/v1';
import { readGithubRetryAfterMs, type GithubApiClientV1 } from './githubApiClient.js';
import { beginGithubConditionalRead, hadGithubConditionalRunningRead, requestGithubConditionalRead, retainGithubConditionalRunningRead, type GithubReadDemand } from './githubConditionalRead.js';

function integerHeader(headers: Readonly<Record<string, string>>, name: string): number | null {
  const raw = readTriageResponseHeaderV1(headers, name)?.trim();
  if (!raw || !/^\d+$/u.test(raw)) return null;
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : null;
}

type ForgeRunState = Pick<ForgeCiRunV1, 'state'>;
const isLiveRun = ({ state }: ForgeRunState): boolean => state.phase === 'queued' || state.phase === 'running';
type ConditionalReadResult = Readonly<{ validator?: string } & (
  { kind: 'notModified' } | { kind: 'value'; value: ForgeRunState | Readonly<{ rows: readonly ForgeRunState[] }> }
)>;

/** Each consumer schedules its live demand. HTTP admission owns rate parking and cancellation. */
export async function withGithubReadCadence<T>(
  client: GithubApiClientV1,
  nowMs: number,
  demand: GithubReadDemand | undefined,
  read: (client: GithubApiClientV1, refreshAfterMs: (result?: ConditionalReadResult) => number | undefined) => Promise<T>,
): Promise<T> {
  let firstRequest: Parameters<GithubApiClientV1['request']>[0] | undefined;
  let acquired = false;
  let providerDelayMs: number | null = null;
  const cadenceClient: GithubApiClientV1 = {
    ...client,
    async request(request) {
      firstRequest ??= request;
      const response = await requestGithubConditionalRead(client, request, cadenceClient);
      acquired = true;
      const interval = integerHeader(response.headers, 'x-poll-interval');
      const retryAfter = readTriageResponseHeaderV1(response.headers, 'retry-after');
      const retry = retryAfter === null ? null : readGithubRetryAfterMs({ 'retry-after': retryAfter }, nowMs);
      if (interval !== null || retry !== null) {
        providerDelayMs = Math.max(providerDelayMs ?? 0, (interval ?? 0) * 1_000, retry ?? 0);
      }
      return response;
    },
  };
  // Some reads can share the timing policy without a conditional representation.
  const complete = demand === undefined ? undefined : beginGithubConditionalRead(client, cadenceClient, demand);
  const result = await read(cadenceClient, (readResult) => {
    if (!acquired) return undefined;
    if (readResult !== undefined && firstRequest !== undefined) {
      const running = readResult.kind === 'notModified'
        ? hadGithubConditionalRunningRead(cadenceClient, firstRequest)
        : 'rows' in readResult.value
          ? readResult.value.rows.some(isLiveRun)
          : isLiveRun(readResult.value);
      const validator = readResult.validator ?? (readResult.kind === 'notModified'
        ? readTriageResponseHeaderV1(firstRequest.headers ?? {}, 'if-none-match') : null);
      // A 304 proves the exact representation is unchanged. Carry only the
      // parsed phase witness and let the current response supply any backoff.
      const phase = running && validator ? { url: firstRequest.url, validator } : undefined;
      retainGithubConditionalRunningRead(cadenceClient, phase);
      if (phase) return Math.max(3_000, providerDelayMs ?? 0);
    }
    return providerDelayMs ?? 60_000;
  });
  complete?.();
  return result;
}

export async function pollWithGithubChannelCadence(
  client: GithubApiClientV1,
  nowMs: number,
  poll: (client: GithubApiClientV1) => Promise<ConversationPollResultV1>,
): Promise<ConversationPollResultV1> {
  return withGithubReadCadence(client, nowMs, 'channelPoll', async (admitted, refreshAfterMs) => {
    const result = await poll(admitted);
    if (result.kind !== 'batch' && result.kind !== 'checkpointOnly') return result;
    const delay = refreshAfterMs();
    return delay === undefined ? result : {
      ...result,
      retryHint: { retryAfterMs: Math.min(delay, MAX_CONVERSATION_RETRY_AFTER_MS) },
    };
  });
}
