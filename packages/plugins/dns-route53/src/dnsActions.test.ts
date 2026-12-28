import { afterEach, expect, it, vi } from 'vitest';
import { createPluginHttpFixture, createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import * as entry from './index.js';
import { account, aliasXml, answer, bodyText, changeXml, changedXml, connectedAccounts, errorXml, invalidBatchXml, keys,
  recordSetXml, recordSetsXml, zonesXml } from './route53.fixtures.js';

type Reply = ReturnType<typeof answer> | Error;
const record = { credentialRef: account, zoneId: 'Z1D633PJN98FT9', name: 'app.example.test.', type: 'CNAME',
  values: ['target.vercel-dns.com'], ttl: 300 };
const txt = { ...record, name: '_vercel.example.test.', type: 'TXT', values: ['vc-domain-verify=app.example.test,abc'] };

/** Only AWS's network answer is replaced: activation, schemas, signing and XML stay real. */
async function withAws<T>(replies: readonly Reply[], use: (invoke: (action: string, input: unknown, signal?: AbortSignal) => Promise<unknown>,
  requests: HttpRequest[]) => Promise<T>): Promise<T> {
  const requests: HttpRequest[] = [];
  const http = createPluginHttpFixture({ async request(request) {
    requests.push(request);
    const reply = replies[requests.length - 1];
    if (!reply) throw new Error(`Unexpected request ${request.method} ${request.url}`);
    if (reply instanceof Error) throw reply;
    return reply;
  } });
  const kit = await createPluginTestkit({ manifest: entry.manifest, module: entry, services: { http, connectedAccounts } });
  try { return await use((action, input, signal) => kit.invokeAction(action, input as never, signal ? { signal } : undefined), requests); } finally { await kit.dispose(); }
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const settle = (promise: Promise<unknown>) => promise.then(value => ({ value }), (error: unknown) => ({ error }));
const refusal = async (promise: Promise<unknown>) => {
  const settled = await settle(promise);
  if (!('error' in settled)) throw new Error(`Expected a refusal, got ${JSON.stringify(settled.value)}`);
  return settled.error as Readonly<{ code: string; data: Readonly<{ retryable?: boolean; effectAttempted?: boolean;
    details?: Readonly<{ remedy?: string }>; failureCause?: Readonly<{ nativeErrorCode?: string; httpStatus?: number }> }> }>;
};

it('lists every public hosted zone across pages and names the records Action', () => withAws([
  answer(zonesXml([{ id: 'Z1', name: 'example.test' }, { id: 'Z2', name: 'internal.test', private: true }], 'Z3')),
  answer(zonesXml([{ id: 'Z3', name: 'other.test' }])),
], async (invoke, requests) => {
  await expect(invoke('zones-read', { credentialRef: account, hostname: 'app.example.test' })).resolves.toEqual({
    kind: 'ready', zones: [{ zoneId: 'Z1', name: 'example.test' }, { zoneId: 'Z3', name: 'other.test' }],
    dnsRecordAction: { pluginId: 'happier.dns.route53', localId: 'records-create' } });
  expect(requests.map(request => request.url)).toEqual([
    'https://route53.amazonaws.com/2013-04-01/hostedzone?maxitems=100',
    'https://route53.amazonaws.com/2013-04-01/hostedzone?marker=Z3&maxitems=100']);
  expect(requests[0]!.redirect).toBe('error');
  expect(requests[0]!.headers?.authorization).toMatch(
    /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLEWXYZ\/\d{8}\/us-east-1\/route53\/aws4_request, SignedHeaders=host;x-amz-date, Signature=[0-9a-f]{64}$/u);
  expect(JSON.stringify(requests)).not.toContain(keys.secretAccessKey);
}));

it('refuses a zone list AWS cut short without saying where it continues', () => withAws([
  answer(zonesXml([{ id: 'Z1', name: 'example.test' }], undefined, true)),
], async invoke => {
  expect((await refusal(invoke('zones-read', { credentialRef: account, hostname: 'app.example.test' }))).code).toBe('provider_response_invalid');
}));

it('says which permission is missing when AWS refuses the zone list', () => withAws([
  answer(errorXml('AccessDenied', 'User: arn:aws:iam::123456789012:user/dns is not authorized to perform: route53:ListHostedZones'), 403),
], async invoke => {
  const error = await refusal(invoke('zones-read', { credentialRef: account, hostname: 'app.example.test' }));
  expect(error).toMatchObject({ code: 'deployment_access_denied', data: { failureCause: { nativeErrorCode: 'AccessDenied', httpStatus: 403 } } });
  expect(error.data.details?.remedy).toContain('route53:ListHostedZones');
  expect(JSON.stringify(error.data)).not.toContain('123456789012');
}));

it('creates a missing record in one change and reports it as propagating', () => withAws([
  answer(recordSetsXml(recordSetXml('zzz.example.test.', 'A', ['192.0.2.1']))), answer(changedXml),
], async (invoke, requests) => {
  await expect(invoke('records-create', record)).resolves.toEqual({ kind: 'pending', changeId: '/change/C2682N5HXP0BZ4' });
  expect(requests.map(request => `${request.method} ${request.url}`)).toEqual([
    'GET https://route53.amazonaws.com/2013-04-01/hostedzone/Z1D633PJN98FT9/rrset?maxitems=1&name=app.example.test.&type=CNAME',
    'POST https://route53.amazonaws.com/2013-04-01/hostedzone/Z1D633PJN98FT9/rrset/']);
  expect(bodyText(requests[1])).toBe('<?xml version="1.0" encoding="UTF-8"?>'
    + '<ChangeResourceRecordSetsRequest xmlns="https://route53.amazonaws.com/doc/2013-04-01/"><ChangeBatch><Changes>'
    + '<Change><Action>CREATE</Action><ResourceRecordSet><Name>app.example.test.</Name><Type>CNAME</Type><TTL>300</TTL>'
    + '<ResourceRecords><ResourceRecord><Value>target.vercel-dns.com</Value></ResourceRecord></ResourceRecords></ResourceRecordSet></Change>'
    + '</Changes></ChangeBatch></ChangeResourceRecordSetsRequest>');
}));

it.each(['app.example.test.', 'APP.example.test'])('recognizes the existing record for %s without writing', name => {
  const existing = answer(recordSetsXml(recordSetXml('app.example.test.', 'CNAME', ['Target.Vercel-DNS.com.'], 60)));
  return withAws([existing, existing], async (invoke, requests) => {
    await expect(invoke('records-verify', { ...record, name })).resolves.toEqual({ kind: 'configured' });
    await expect(invoke('records-create', { ...record, name })).resolves.toEqual({ kind: 'configured' });
    expect(requests.map(request => request.method)).toEqual(['GET', 'GET']);
  });
});

it('adds a verification text beside the ones a person already has, in one atomic change', () => withAws([
  answer(recordSetsXml(recordSetXml('_vercel.example.test.', 'TXT', ['&quot;vc-domain-verify=other.example.test,&quot; &quot;xyz&quot;'], 900))),
  answer(changedXml),
], async (invoke, requests) => {
  await expect(invoke('records-create', txt)).resolves.toMatchObject({ kind: 'pending' });
  const set = (values: string) => `<ResourceRecordSet><Name>_vercel.example.test.</Name><Type>TXT</Type><TTL>900</TTL><ResourceRecords>${values}</ResourceRecords></ResourceRecordSet>`;
  // The kept value returns to AWS exactly as it was read, so the DELETE matches and nothing of the person's changes.
  const kept = '<ResourceRecord><Value>&quot;vc-domain-verify=other.example.test,&quot; &quot;xyz&quot;</Value></ResourceRecord>';
  expect(bodyText(requests[1])).toContain(`<Change><Action>DELETE</Action>${set(kept)}</Change><Change><Action>CREATE</Action>${
    set(`${kept}<ResourceRecord><Value>&quot;vc-domain-verify=app.example.test,abc&quot;</Value></ResourceRecord>`)}</Change>`);
}));

it('writes long and non-ASCII text as AWS quoted strings and recognises it when read back', async () => {
  const value = `${'k'.repeat(254)}é"\\`;
  const wire = `&quot;${'k'.repeat(254)}\\303&quot; &quot;\\251\\&quot;\\\\&quot;`;
  await withAws([answer(recordSetsXml()), answer(changedXml)], async (invoke, requests) => {
    await invoke('records-create', { ...txt, values: [value] });
    expect(bodyText(requests[1])).toContain(`<Value>${wire}</Value>`);
  });
  await withAws([answer(recordSetsXml(recordSetXml('_vercel.example.test.', 'TXT', [wire])))], async invoke => {
    await expect(invoke('records-verify', { ...txt, values: [value] })).resolves.toEqual({ kind: 'configured' });
  });
});

it.each([
  ['another address', recordSetXml('app.example.test.', 'CNAME', ['someone-else.example.net'])],
  ['a weighted record', recordSetXml('app.example.test.', 'CNAME', ['target.vercel-dns.com'], 300, '<SetIdentifier>blue</SetIdentifier><Weight>10</Weight>')],
])('refuses to replace %s and says what to do', (_name, existing) => withAws([answer(recordSetsXml(existing))], async (invoke, requests) => {
  const error = await refusal(invoke('records-create', record));
  expect(error.code).toBe('provider_request_failed');
  expect(error.data.details?.remedy).toMatch(/already has a different CNAME record for app\.example\.test/u);
  expect(requests).toHaveLength(1);
}));

it('refuses to replace an AWS alias', () => withAws([answer(recordSetsXml(aliasXml('app.example.test.')))], async (invoke, requests) => {
  const error = await refusal(invoke('records-create', { ...record, type: 'A', values: ['192.0.2.10'] }));
  expect(error.data.details?.remedy).toMatch(/already has a different A record/u);
  expect(requests).toHaveLength(1);
}));

it.each([
  ['denied', answer(errorXml('AccessDenied', 'User: arn:aws:iam::123456789012:user/dns is not authorized'), 403),
    'deployment_access_denied', 'AccessDenied', false, /route53:ChangeResourceRecordSets/u],
  ['record exists', answer(errorXml('InvalidChangeBatch', '[Tried to create resource record set [name=&apos;app.example.test.&apos;, type=&apos;CNAME&apos;] but it already exists]'), 400),
    'provider_request_failed', 'InvalidChangeBatch', false, /already exists/u],
  ['record exists, batch envelope', answer(invalidBatchXml('Tried to create resource record set but it already exists'), 400),
    'provider_request_failed', 'InvalidChangeBatch', false, /already exists/u],
  ['name conflict', answer(errorXml('InvalidChangeBatch', '[RRSet of type CNAME with DNS name app.example.test. is not permitted as it conflicts with other records with the same DNS name in zone example.test.]'), 400),
    'provider_request_failed', 'InvalidChangeBatch', false, /conflicts/u],
  ['throttled', answer(errorXml('Throttling', 'Rate exceeded'), 400), 'provider_request_failed', 'Throttling', true, /too many requests/iu],
  ['changed meanwhile', answer(errorXml('InvalidChangeBatch', '[Tried to delete resource record set [name=&apos;app.example.test.&apos;, type=&apos;TXT&apos;] but the values provided do not match the current values]'), 400),
    'provider_request_failed', 'InvalidChangeBatch', false, /changed in Route 53 meanwhile/u],
  ['removed meanwhile', answer(errorXml('InvalidChangeBatch', '[Tried to delete resource record set [name=&apos;app.example.test.&apos;, type=&apos;TXT&apos;] but it was not found]'), 400),
    'provider_request_failed', 'InvalidChangeBatch', false, /changed in Route 53 meanwhile/u],
  ['protected', answer(errorXml('InvalidChangeBatch', '[The resource record set app.example.test. CNAME is protected by a resource record set protection]'), 400),
    'provider_request_failed', 'InvalidChangeBatch', false, /protects this record/u],
  ['a hostname that only sounds protected', answer(errorXml('InvalidChangeBatch', '[RRSet with DNS name protected.example.test. is not permitted in zone other.test.]'), 400),
    'provider_request_failed', 'InvalidChangeBatch', false, /belongs to the chosen hosted zone/u],
  ['invalid input', answer(errorXml('InvalidInput', 'Invalid XML ; TTL out of range'), 400),
    'provider_request_failed', 'InvalidInput', false, /value and TTL/u],
  ['zone gone', answer(errorXml('NoSuchHostedZone', 'No hosted zone found with ID: Z1D633PJN98FT9'), 404),
    'deployment_unavailable', 'NoSuchHostedZone', false, /hosted zone/u],
] as const)('gives the person a readable reason when AWS refuses the change: %s', (_name, reply, code, nativeErrorCode, retryable, remedy) =>
  withAws([answer(recordSetsXml()), reply], async (invoke, requests) => {
    const error = await refusal(invoke('records-create', record));
    expect(error).toMatchObject({ code, data: { retryable, effectAttempted: true, failureCause: { nativeErrorCode, httpStatus: reply.status } } });
    expect(error.data.details?.remedy).toMatch(remedy);
    expect(JSON.stringify(error.data)).not.toMatch(/123456789012|example-secret-value/u);
    expect(requests).toHaveLength(2);
  }));

const stillApplying = answer(errorXml('PriorRequestNotComplete', 'The request was rejected because Route 53 was still processing a prior request.'), 400);
const posts = (requests: readonly HttpRequest[]) => requests.filter(request => request.method === 'POST').length;
/** The longest waits AWS's backoff can choose: one second, then two. */
const longestWaits = () => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }); vi.spyOn(Math, 'random').mockReturnValue(1); };

it('waits longer each time while AWS still applies an earlier change to the zone, then writes', () => withAws([
  answer(recordSetsXml()), stillApplying, stillApplying, answer(changedXml),
], async (invoke, requests) => {
  longestWaits();
  const created = settle(invoke('records-create', record));
  await vi.advanceTimersByTimeAsync(999);
  expect(posts(requests)).toBe(1);
  await vi.advanceTimersByTimeAsync(1);
  expect(posts(requests)).toBe(2);
  await vi.advanceTimersByTimeAsync(1999);
  expect(posts(requests)).toBe(2);
  await vi.advanceTimersByTimeAsync(1);
  await expect(created).resolves.toEqual({ value: { kind: 'pending', changeId: '/change/C2682N5HXP0BZ4' } });
}));

it('gives the reason when AWS is still applying the earlier change at the third attempt', () => withAws([
  answer(recordSetsXml()), stillApplying, stillApplying, stillApplying,
], async (invoke, requests) => {
  longestWaits();
  const refused = refusal(invoke('records-create', record));
  await vi.advanceTimersByTimeAsync(3000);
  const error = await refused;
  expect(error).toMatchObject({ code: 'provider_request_failed', data: { retryable: true, failureCause: { nativeErrorCode: 'PriorRequestNotComplete' } } });
  expect(error.data.details?.remedy).toMatch(/still applying/u);
  expect(posts(requests)).toBe(3);
}));

it('stops waiting without another write when the call is cancelled', () => withAws([
  answer(recordSetsXml()), stillApplying,
], async (invoke, requests) => {
  longestWaits();
  const cancel = new AbortController();
  const stopped = settle(invoke('records-create', record, cancel.signal));
  await vi.advanceTimersByTimeAsync(500);
  cancel.abort();
  await expect(stopped).resolves.toHaveProperty('error');
  await vi.advanceTimersByTimeAsync(3000);
  expect(posts(requests)).toBe(1);
}));

it('never repeats the signed request AWS echoes when a signature is refused', () => withAws([
  answer(errorXml('SignatureDoesNotMatch', 'The Canonical String for this request should have been &apos;GET /secret-canonical&apos;'), 403),
], async invoke => {
  const error = await refusal(invoke('records-verify', record));
  expect(error).toMatchObject({ code: 'deployment_access_denied', data: { failureCause: { nativeErrorCode: 'SignatureDoesNotMatch' } } });
  expect(error.data.details?.remedy).toMatch(/secret access key.*clock/u);
  expect(JSON.stringify(error.data)).not.toContain('secret-canonical');
}));

it.each([
  ['a lost answer', new Error('Connection lost after send')],
  ['a server error without a reason', answer('', 503)],
  ['an unreadable acknowledgement', answer('<html></html>')],
] as const)('reports %s to a write as unknown and never repeats it', (_name, reply) =>
  withAws([answer(recordSetsXml()), reply], async (invoke, requests) => {
    await expect(invoke('records-create', record)).resolves.toEqual({ kind: 'unknown', code: 'outcome_unknown' });
    expect(requests.filter(request => request.method === 'POST')).toHaveLength(1);
  }));

it('checks records read-only: missing, still propagating, then in place', async () => {
  const present = answer(recordSetsXml(recordSetXml('app.example.test.', 'CNAME', ['target.vercel-dns.com'])));
  const change = { ...record, changeId: '/change/C2682N5HXP0BZ4' };
  await withAws([answer(recordSetsXml()), present, answer(changeXml('PENDING')), present, answer(changeXml('INSYNC'))], async (invoke, requests) => {
    await expect(invoke('records-verify', record)).resolves.toEqual({ kind: 'pending' });
    await expect(invoke('records-verify', change)).resolves.toEqual({ kind: 'pending', changeId: change.changeId });
    await expect(invoke('records-verify', change)).resolves.toEqual({ kind: 'configured' });
    expect(requests[2]!.url).toBe('https://route53.amazonaws.com/2013-04-01/change/C2682N5HXP0BZ4');
    expect(requests.every(request => request.method === 'GET')).toBe(true);
  });
});

it('matches a wildcard record in the escaped form AWS returns', () => withAws([
  answer(recordSetsXml(recordSetXml('\\052.example.test.', 'CNAME', ['target.vercel-dns.com']))),
], async (invoke, requests) => {
  await expect(invoke('records-verify', { ...record, name: '*.example.test.' })).resolves.toEqual({ kind: 'configured' });
  expect(requests[0]!.url).toContain('name=%2A.example.test.');
}));
