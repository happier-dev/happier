import http from 'node:http';
import https from 'node:https';
import { createRequire, syncBuiltinESMExports } from 'node:module';
import { CLAUDE_OAUTH_PROFILE_URL, CLAUDE_OAUTH_TOKEN_URL } from '@happier-dev/protocol/providers/claude/oauth-profile';

// A connected account's own runtime uses fixed vendor URLs, rather than the legacy
// URL overrides. Home and all internal transports remain real.
function resolveTestUrl(input) {
  const url = typeof input === 'object' && 'url' in input ? input.url : String(input);
  const tokenUrl = process.env.HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_OAUTH_TOKEN_URL;
  const usageUrl = process.env.HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_USAGE_URL;
  if (tokenUrl && url === CLAUDE_OAUTH_PROFILE_URL) return new URL('/api/oauth/profile', tokenUrl).href;
  if (tokenUrl && url === CLAUDE_OAUTH_TOKEN_URL) return tokenUrl;
  if (tokenUrl && url === 'https://api.anthropic.com/v1/models') return new URL('/v1/models', tokenUrl).href;
  if (usageUrl && url.startsWith('https://api.anthropic.com/api/oauth/usage')) return usageUrl;
  return null;
}

const fetch = globalThis.fetch;
globalThis.fetch = (input, init) => {
  const target = resolveTestUrl(input);
  return target ? fetch(new Request(target, new Request(input, init))) : fetch(input, init);
};

// Plugin HTTP requests use the CLI's own client instead of the global one.
const undici = createRequire(new URL('../../../../apps/cli/package.json', import.meta.url))('undici/index.js');
const undiciFetch = undici.fetch;
undici.fetch = (input, init) => undiciFetch(resolveTestUrl(input) ?? input, init);

// The daemon reads an account's model list over Node's own client. A real refusal of the
// made-up token would renew the sign-in and restart the Session.
const httpsRequest = https.request;
https.request = (options, ...rest) => {
  const tokenUrl = process.env.HAPPIER_CONNECTED_SERVICES_CLAUDE_SUBSCRIPTION_OAUTH_TOKEN_URL;
  if (!tokenUrl || options?.hostname !== 'api.anthropic.com') return httpsRequest(options, ...rest);
  const { hostname, port } = new URL(tokenUrl);
  return http.request({ ...options, protocol: 'http:', hostname, port, lookup: undefined }, ...rest);
};
syncBuiltinESMExports();
