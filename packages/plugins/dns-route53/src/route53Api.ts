import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { awsUriEncode, signAwsRequest, type AwsKeys } from './awsSigV4.js';
import { elements, text } from './route53Xml.js';

export const ROUTE53_ORIGIN = 'https://route53.amazonaws.com';
export type Route53Call = Readonly<{ http: Pick<HttpService, 'request'>; signal: AbortSignal; keys: AwsKeys }>;
export type Route53Reply = Readonly<{ status: number; xml: string }>;
/** What AWS refused, in words a person can act on. AWS's own message is never carried: it can repeat the signed request. */
export type Route53Refusal = Readonly<{ kind: 'denied' | 'missing' | 'busy' | 'refused'; nativeCode?: string; remedy: string }>;

/** Route 53 API 2013-04-01, checked 2026-12-24. One global endpoint; its signing region is always us-east-1. */
export async function callRoute53(call: Route53Call, path: string, options: Readonly<{ query?: Readonly<Record<string, string>>; body?: string }> = {}): Promise<Route53Reply> {
  const query = Object.entries(options.query ?? {}).sort(([left], [right]) => left < right ? -1 : 1)
    .map(([name, value]) => `${awsUriEncode(name)}=${awsUriEncode(value)}`).join('&');
  const url = `${ROUTE53_ORIGIN}/2013-04-01/${path}${query && `?${query}`}`;
  const method = options.body === undefined ? 'GET' : 'POST';
  const headers = signAwsRequest({ method, url, body: options.body, keys: call.keys, region: 'us-east-1', service: 'route53', at: new Date() });
  const response = await call.http.request({ url, method, redirect: 'error',
    headers: options.body === undefined ? headers : { ...headers, 'content-type': 'text/xml' },
    ...(options.body === undefined ? {} : { body: new TextEncoder().encode(options.body) }) }, { signal: call.signal });
  return { status: response.status, xml: new TextDecoder().decode(response.body) };
}

/** The refusal in a non-2xx answer; `permission` names what the key must allow for this request. */
export function readRoute53Refusal(reply: Route53Reply, permission: string): Route53Refusal | null {
  if (reply.status >= 200 && reply.status < 300) return null;
  const batch = elements(reply.xml, 'InvalidChangeBatch').length > 0;
  const nativeCode = batch ? 'InvalidChangeBatch' : text(reply.xml, 'Code');
  const refusal = (kind: Route53Refusal['kind'], remedy: string): Route53Refusal => ({ kind, remedy, ...(nativeCode ? { nativeCode } : {}) });
  switch (nativeCode) {
    case 'InvalidClientTokenId': case 'UnrecognizedClientException':
      return refusal('denied', 'AWS doesn’t know this access key. It may have been deleted or turned off. Connect AWS again with an active access key.');
    case 'SignatureDoesNotMatch': case 'RequestExpired':
      return refusal('denied', 'AWS refused these keys. Check that the secret access key belongs to this access key and that this device’s clock is right, then connect AWS again.');
    case 'AccessDenied': case 'AccessDeniedException':
      return refusal('denied', `This AWS access key isn’t allowed to do this. In AWS IAM, allow ${permission} for its user, then try again.`);
    case 'NoSuchHostedZone':
      return refusal('missing', 'This hosted zone no longer exists in Route 53. Find zones again and choose another one.');
    case 'Throttling': case 'ThrottlingException':
      return refusal('busy', 'AWS received too many requests for this account. Wait a few seconds, then try again.');
    case 'PriorRequestNotComplete':
      return refusal('busy', 'Route 53 is still applying an earlier change to this zone. Wait a minute, then try again.');
    case 'InvalidInput':
      return refusal('refused', 'AWS found something invalid in this request. Check the record’s name, value and TTL, then try again.');
    case 'InvalidChangeBatch':
      // The word on its own: a hostname such as protected.example.com says nothing about a protection.
      if (/(?<![-.\w])protect(?:ed|ions?)(?![-\w]|\.\w)/iu.test(reply.xml)) return refusal('refused', 'Route 53 protects this record from changes. Remove its record set protection in Route 53, then try again.');
      if (/was not found|do not match the current values/iu.test(reply.xml)) return refusal('refused', 'This record was changed in Route 53 meanwhile, so Happier left this record as it was. Try again to use its current values.');
      if (/already exists/iu.test(reply.xml)) return refusal('refused', 'A record with this name and type already exists in Route 53. Check the domain’s records again; if they still don’t match, change that record in Route 53.');
      if (/conflicts/iu.test(reply.xml)) return refusal('refused', 'This record conflicts with another record of the same name in Route 53. A CNAME can’t share its name with other records. Remove the other record in Route 53, then try again.');
      return refusal('refused', 'Route 53 didn’t accept this record. Check that the hostname belongs to the chosen hosted zone and that the TTL is valid, then try again.');
  }
  if (reply.status === 401 || reply.status === 403) return refusal('denied', `AWS refused this request. Check that the access key allows ${permission}, then try again.`);
  return refusal(reply.status === 429 || reply.status >= 500 ? 'busy' : 'refused', 'Route 53 couldn’t complete this request. Check the AWS service status, then try again.');
}
