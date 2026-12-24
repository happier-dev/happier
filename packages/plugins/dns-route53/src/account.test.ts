import { expect, it } from 'vitest';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { route53Account } from './account.js';
import { answer, errorXml, zonesXml } from './route53.fixtures.js';

const saved = { accessKeyId: 'AKIAEXAMPLEEXAMPWXYZ', secretAccessKey: 'example-secret-value' };

/** Credential storage and AWS's network answer are the two boundaries here. */
function connection(reply: ReturnType<typeof answer> | Error, stored: Partial<typeof saved> = {}) {
  const requests: HttpRequest[] = [];
  const store = new Map<string, string>(Object.entries(stored));
  const credentials = { get: async (key: string) => store.get(key) ?? null, set: async (key: string, value: string) => { store.set(key, value); } };
  const context = { signal: new AbortController().signal, credentials, attemptCredentials: credentials,
    attempt: { kind: 'connect' }, configuration: { target: { modeId: 'keys' }, values: {} },
    services: { http: { async request(request: HttpRequest) { requests.push(request); if (reply instanceof Error) throw reply; return reply; } } } };
  const mode = route53Account.authentication.modes.keys;
  if (mode?.kind !== 'manual') throw new Error('Expected the access key connection');
  return { requests, store, context: context as never,
    connect: (fields: Record<string, string> = saved) => mode.complete({ fields } as never, context as never) };
}

it('checks the keys against Route 53 before it saves them', async () => {
  const aws = connection(answer(zonesXml([{ id: 'Z1', name: 'example.test' }])));
  await expect(aws.connect({ accessKeyId: ` ${saved.accessKeyId} `, secretAccessKey: `${saved.secretAccessKey}\n` }))
    .resolves.toEqual({ status: 'connected', displayName: 'AWS key …WXYZ', scopes: [] });
  expect(Object.fromEntries(aws.store)).toEqual(saved);
  expect(aws.requests).toHaveLength(1);
  expect(aws.requests[0]).toMatchObject({ method: 'GET', redirect: 'error', url: 'https://route53.amazonaws.com/2013-04-01/hostedzone?maxitems=1' });
  expect(JSON.stringify(aws.requests)).not.toContain(saved.secretAccessKey);
});

it.each([
  ['unknown key', answer(errorXml('InvalidClientTokenId', 'The security token included in the request is invalid.'), 403), 'rejected', /access key/u],
  ['wrong secret', answer(errorXml('SignatureDoesNotMatch', 'The Canonical String should have been secret-canonical'), 403), 'rejected', /secret access key/u],
  ['missing permission', answer(errorXml('AccessDenied', 'User: arn:aws:iam::123456789012:user/dns is not authorized'), 403), 'rejected', /route53:ListHostedZones/u],
  ['throttled', answer(errorXml('Throttling', 'Rate exceeded'), 400), 'unavailable', /too many requests/iu],
  ['offline', new Error('getaddrinfo ENOTFOUND example-secret-value'), 'unavailable', /could not be reached/u],
  ['not AWS', answer('<html>Sign in to this network</html>'), 'unavailable', /unexpected answer/u],
] as const)('does not save keys when the check ends as: %s', async (_name, reply, status, message) => {
  const aws = connection(reply);
  const result = await aws.connect();
  expect(result).toMatchObject({ status, diagnostic: { message: expect.stringMatching(message) } });
  expect(aws.store.size).toBe(0);
  expect(JSON.stringify(result)).not.toMatch(/example-secret-value|secret-canonical|123456789012/u);
});

it('explains that temporary AWS keys cannot be saved, without asking AWS', async () => {
  const aws = connection(answer(''));
  await expect(aws.connect({ ...saved, accessKeyId: 'ASIAEXAMPLEEXAMPWXYZ' })).resolves.toMatchObject({ status: 'rejected',
    diagnostic: { message: expect.stringMatching(/temporary/u) } });
  await expect(aws.connect({ accessKeyId: saved.accessKeyId, secretAccessKey: ' ' })).resolves.toMatchObject({ status: 'rejected' });
  expect(aws.requests).toHaveLength(0);
});

it('tests a saved connection on request', async () => {
  const denied = answer(errorXml('InvalidClientTokenId', 'The security token included in the request is invalid.'), 403);
  const ok = connection(answer(zonesXml([])), saved);
  await expect(route53Account.testConnection!(ok.context)).resolves.toEqual({ status: 'ok' });
  await expect(route53Account.status(ok.context)).resolves.toMatchObject({ status: 'connected', displayName: 'AWS key …WXYZ' });
  const refused = connection(denied, saved);
  await expect(route53Account.testConnection!(refused.context)).resolves.toMatchObject({ status: 'needsReauth', code: 'route53_InvalidClientTokenId' });
  await expect(route53Account.status(refused.context)).resolves.toMatchObject({ status: 'reconnectRequired' });
  const offline = connection(new Error('offline'), saved);
  await expect(route53Account.testConnection!(offline.context)).resolves.toMatchObject({ status: 'networkUnavailable' });
});

it('hands out only the two key values a Route 53 Action asks for', async () => {
  const aws = connection(answer(''), saved);
  await expect(route53Account.materialize!({ kind: 'environment', keys: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] } as never, aws.context))
    .resolves.toEqual({ kind: 'environment', env: { AWS_ACCESS_KEY_ID: saved.accessKeyId, AWS_SECRET_ACCESS_KEY: saved.secretAccessKey } });
  await expect(route53Account.materialize!({ kind: 'environment', keys: ['HOME'] } as never, aws.context)).rejects.toMatchObject({ code: 'credential_unavailable' });
  await expect(route53Account.materialize!({ kind: 'httpHeaders', origin: 'https://route53.amazonaws.com', headerNames: ['authorization'] } as never, aws.context))
    .rejects.toMatchObject({ code: 'credential_unavailable' });
  await expect(route53Account.materialize!({ kind: 'environment', keys: ['AWS_ACCESS_KEY_ID'] } as never, connection(answer('')).context))
    .rejects.toMatchObject({ code: 'credential_unavailable' });
});
