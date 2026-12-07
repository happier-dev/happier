import type { HttpService } from '@happier-dev/plugin-sdk/http';

export class EmailCredentialError extends Error {
  constructor(readonly reason: 'credentialInvalid' | 'invalidConfiguration' | 'network') {
    super(`Email credentials are unavailable (${reason})`);
  }
}

export type MicrosoftAppOnlyTokenGrant = Readonly<{
  accessToken: string;
  expiresInSeconds: number | null;
}>;

function parseExpiresInSeconds(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string' && /^[0-9]+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return null;
}

export async function requestMicrosoftAppOnlyTokenGrant(
  application: Readonly<{ tenantId: string; clientId: string; clientSecret: string }>,
  http: Pick<HttpService, 'request'>,
  signal?: AbortSignal,
): Promise<MicrosoftAppOnlyTokenGrant> {
  signal?.throwIfAborted();
  if (!/^[a-zA-Z0-9][a-zA-Z0-9.-]*$/.test(application.tenantId) || !application.clientId || !application.clientSecret) {
    throw new EmailCredentialError('invalidConfiguration');
  }
  const url = `https://login.microsoftonline.com/${application.tenantId}/oauth2/v2.0/token`;
  const form = new URLSearchParams({ grant_type: 'client_credentials', client_id: application.clientId,
    client_secret: application.clientSecret, scope: 'https://outlook.office365.com/.default' });
  const response = await http.request({ url, method: 'POST', redirect: 'error',
    headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: Buffer.from(form.toString()) }, { signal });
  signal?.throwIfAborted();
  if (response.status !== 200) throw new EmailCredentialError(response.status >= 500 || response.status === 429 ? 'network' : 'credentialInvalid');
  let value: unknown;
  try { value = JSON.parse(Buffer.from(response.body).toString()); }
  catch { throw new EmailCredentialError('credentialInvalid'); }
  if (!value || typeof value !== 'object' || !('access_token' in value)
    || typeof value.access_token !== 'string' || !value.access_token.trim()) throw new EmailCredentialError('credentialInvalid');
  const expiresInSeconds = 'expires_in' in value ? parseExpiresInSeconds(value.expires_in) : null;
  return { accessToken: value.access_token, expiresInSeconds };
}

export async function requestMicrosoftAppOnlyToken(
  application: Readonly<{ tenantId: string; clientId: string; clientSecret: string }>,
  http: Pick<HttpService, 'request'>,
  signal?: AbortSignal,
): Promise<string> {
  return (await requestMicrosoftAppOnlyTokenGrant(application, http, signal)).accessToken;
}
