import { sign } from 'node:crypto';

export async function mintReleaseAppToken(repository, env, contents, { actions = 'write', workflows } = {}) {
  const id = env.RELEASE_BOT_APP_ID;
  const key = env.RELEASE_BOT_PRIVATE_KEY;
  if (!id || !key) throw new Error('[release] the release-bot App ID and private key are required');
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const claims = `${encode({ alg: 'RS256', typ: 'JWT' })}.${encode({ iat: now - 60, exp: now + 540, iss: id })}`;
  const jwt = `${claims}.${sign('RSA-SHA256', Buffer.from(claims), key).toString('base64url')}`;
  const request = async (endpoint, body) => {
    const response = await fetch(`https://api.github.com${endpoint}`, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${jwt}`, Accept: 'application/vnd.github+json' },
      ...(body && { body: JSON.stringify(body), headers: {
        Authorization: `Bearer ${jwt}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json',
      } }),
    });
    if (!response.ok) throw new Error(`[release] release-bot authentication failed (HTTP ${response.status})`);
    return response.json();
  };
  const installation = await request(`/repos/${repository}/installation`);
  const { token, expires_at } = await request(`/app/installations/${installation.id}/access_tokens`, {
    repositories: [repository.split('/')[1]], permissions: { contents, ...(actions && { actions }), ...(workflows && { workflows }) },
  });
  const expiresAt = Date.parse(expires_at);
  if (!token || !Number.isFinite(expiresAt)) throw new Error('[release] release-bot token or expiry was not returned');
  return { token, expiresAt };
}

export function createReleaseAppTokenProvider(repository, credentials, mode) {
  let current;
  let minting;
  return async () => {
    // A watch poll can run every 30 seconds. Refresh within a minute of the API expiry.
    if (!current || current.expiresAt - Date.now() <= 60_000) {
      // Local publishers create tags and refs. GitHub refuses one on a source whose workflow files
      // no branch still has, unless the token can also write workflows.
      minting ??= (mode === 'hosted'
        ? mintReleaseAppToken(repository, credentials(), 'read')
        : mintReleaseAppToken(repository, credentials(), 'write', { workflows: 'write' }))
        .then((result) => { current = result; })
        .finally(() => { minting = undefined; });
      await minting;
    }
    return current.token;
  };
}
