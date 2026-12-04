type SlackInstallationOAuthClient = Readonly<{
  clientId: string;
  redirectUri: string;
}>;

export function createSlackInstallationAuthorizeUrl(input: SlackInstallationOAuthClient & Readonly<{
  state: string;
  scope: string;
}>): string {
  const url = new URL('https://slack.com/oauth/v2/authorize');
  url.search = new URLSearchParams({
    client_id: input.clientId,
    redirect_uri: input.redirectUri,
    scope: input.scope,
    state: input.state,
  }).toString();
  return url.href;
}

export async function exchangeSlackInstallationCode(input: SlackInstallationOAuthClient & Readonly<{
  clientSecret: string;
  code: string;
  request(url: string, init?: RequestInit): Promise<Response>;
}>): Promise<Readonly<{ appId: string; teamId: string; botToken: string; installerUserId?: string }> | null> {
  const response = await input.request('https://slack.com/api/oauth.v2.access', {
    method: 'POST',
    body: new URLSearchParams({
      client_id: input.clientId,
      client_secret: input.clientSecret,
      code: input.code,
      redirect_uri: input.redirectUri,
    }).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    redirect: 'error',
  });
  if (!response.ok) return null;
  const payload: unknown = await response.json();
  if (typeof payload !== 'object' || payload === null || !('ok' in payload) || payload.ok !== true
    || !('app_id' in payload) || typeof payload.app_id !== 'string'
    || !('team' in payload) || typeof payload.team !== 'object' || payload.team === null
    || !('id' in payload.team) || typeof payload.team.id !== 'string'
    || !('token_type' in payload) || payload.token_type !== 'bot'
    || !('access_token' in payload) || typeof payload.access_token !== 'string' || !/^xoxb-\S+$/.test(payload.access_token)) return null;
  const user = 'authed_user' in payload ? payload.authed_user : undefined;
  const installerUserId = typeof user === 'object' && user !== null && 'id' in user && typeof user.id === 'string'
    ? user.id : undefined;
  return { appId: payload.app_id, teamId: payload.team.id, botToken: payload.access_token,
    ...(installerUserId ? { installerUserId } : {}) };
}
