import { AUTH_ENTRY_RESPONSE_MAX_UTF8_BYTES_V1, AuthEntryProjectionV1AnswerSchema, AuthEntryRequestV1Schema } from '@happier-dev/protocol/auth/entry';
import type { AuthEntryProjectionV1, AuthEntryRequestV1 } from '@happier-dev/protocol/auth/entry';
import { CredentialRequestRedirectError, fetchWithCredentialRedirectRefusal } from '@happier-dev/cli-common/homeTarget';
import { HomeClientCertificateUnavailableError } from '@/server/homeClientCertificateFiles';
import { fetchWithConfiguredHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';

import { normalizeBaseUrl, withAbortTimeout } from '@/diagnostics/httpClient';
import { decodeBoundedJsonResponseBody } from '@/features/serverFeaturesParse';

type CliHomeAuthEntryProjection = Extract<
  AuthEntryProjectionV1,
  Readonly<{ scope: Readonly<{ kind: 'home' }> }>
>;

function isCliHomeAuthEntryProjection(
  projection: AuthEntryProjectionV1,
): projection is CliHomeAuthEntryProjection {
  switch (projection.scope.kind) {
    case 'home':
      return true;
    case 'team':
    case 'invitation':
      return false;
  }
}

export type CliAuthEntryFetchResult<Projection = CliHomeAuthEntryProjection> =
  | Readonly<{ kind: 'ready'; projection: Projection }>
  | Readonly<{ kind: 'unsupported' }>
  | Readonly<{ kind: 'incompatible' }>
  | Readonly<{ kind: 'unavailable' }>;

function isUnsupportedStatus(status: number): boolean {
  return status === 404 || status === 405 || status === 501;
}

export async function fetchCliHomeAuthEntry(input: Readonly<{
  serverUrl: string;
  fetchImpl?: typeof fetch;
  purpose?: 'home' | 'account_service';
  redirect?: 'error';
  signal?: AbortSignal;
  timeoutMs?: number;
}>): Promise<CliAuthEntryFetchResult> {
  const entry = await fetchCliAuthEntry({ ...input, scope: { kind: 'home' } });
  if (entry.kind !== 'ready') return entry;
  const { projection } = entry;
  return isCliHomeAuthEntryProjection(projection) ? { kind: 'ready', projection } : { kind: 'incompatible' };
}

/** What the Home offers to the holder of this scope's link; the Home answers a verified email with its own scope. */
export async function fetchCliAuthEntry(input: Readonly<{
  serverUrl: string;
  scope: AuthEntryRequestV1['scope'];
  fetchImpl?: typeof fetch;
  purpose?: 'home' | 'account_service';
  redirect?: 'error';
  signal?: AbortSignal;
  timeoutMs?: number;
}>): Promise<CliAuthEntryFetchResult<AuthEntryProjectionV1>> {
  try {
    const body = AuthEntryRequestV1Schema.parse({
      v: 1,
      scope: input.scope,
      ...(input.purpose && input.purpose !== 'home' ? { purpose: input.purpose } : {}),
    });
    return await withAbortTimeout(input.timeoutMs ?? 6_000, async (signal): Promise<CliAuthEntryFetchResult<AuthEntryProjectionV1>> => {
      const response = await fetchWithCredentialRedirectRefusal(`${normalizeBaseUrl(input.serverUrl)}/v1/auth/entry`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        ...(input.redirect ? { redirect: input.redirect } : {}),
        signal,
      }, input.fetchImpl ?? fetchWithConfiguredHomeTransport);
      if (isUnsupportedStatus(response.status)) return { kind: 'unsupported' };
      if (!response.ok) return { kind: 'unavailable' };
      const raw = await decodeBoundedJsonResponseBody(
        response.body,
        response.headers.get('content-length'),
        AUTH_ENTRY_RESPONSE_MAX_UTF8_BYTES_V1,
      );
      // The reader answers an interrupted body like an unreadable one.
      signal.throwIfAborted();
      if (raw === null) return { kind: 'incompatible' };
      const parsed = AuthEntryProjectionV1AnswerSchema.safeParse(raw);
      return parsed.success
        ? { kind: 'ready', projection: parsed.data }
        : { kind: 'incompatible' };
    }, input.signal);
  } catch (error) {
    if (error instanceof CredentialRequestRedirectError || error instanceof HomeClientCertificateUnavailableError) throw error;
    if (input.signal?.aborted) input.signal.throwIfAborted();
    return { kind: 'unavailable' };
  }
}
