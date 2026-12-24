import { computeSha256HexDigest } from '@happier-dev/plugin-sdk';
import { computeHttpHmacSha256 as hmac } from '@happier-dev/plugin-sdk/http';

export type AwsKeys = Readonly<{ accessKeyId: string; secretAccessKey: string }>;

/** RFC 3986 encoding as Signature Version 4 requires it; encodeURIComponent leaves five more characters bare. */
export const awsUriEncode = (value: string) => encodeURIComponent(value)
  .replace(/[!'()*]/gu, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);

/**
 * Signature Version 4 headers for one request. `host` is signed but not returned: the transport sets it, and a browser
 * refuses a caller's. https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_sigv-create-signed-request.html
 */
export function signAwsRequest(input: Readonly<{ method: string; url: string; headers?: Readonly<Record<string, string>>; body?: string;
  keys: AwsKeys; region: string; service: string; at: Date }>): Record<string, string> {
  const url = new URL(input.url);
  const timestamp = input.at.toISOString().replace(/[:-]|\.\d{3}/gu, '');
  const date = timestamp.slice(0, 8);
  const scope = `${date}/${input.region}/${input.service}/aws4_request`;
  const headers: Record<string, string> = { ...input.headers, 'x-amz-date': timestamp };
  const signed = Object.entries({ ...headers, host: url.host }).map(([name, value]) => [name.toLowerCase(), value.trim()] as const)
    .sort(([left], [right]) => left < right ? -1 : 1);
  const signedNames = signed.map(([name]) => name).join(';');
  const canonical = [input.method, url.pathname.split('/').map(awsUriEncode).join('/'),
    url.search.slice(1).split('&').filter(Boolean).sort().join('&'),
    ...signed.map(([name, value]) => `${name}:${value}`), '', signedNames, computeSha256HexDigest(input.body ?? '')].join('\n');
  const key = [input.region, input.service, 'aws4_request'].reduce<Uint8Array>((parent, part) => hmac(parent, part),
    hmac(`AWS4${input.keys.secretAccessKey}`, date));
  const signature = Array.from(hmac(key, ['AWS4-HMAC-SHA256', timestamp, scope, computeSha256HexDigest(canonical)].join('\n')),
    byte => byte.toString(16).padStart(2, '0')).join('');
  return { ...headers,
    authorization: `AWS4-HMAC-SHA256 Credential=${input.keys.accessKeyId}/${scope}, SignedHeaders=${signedNames}, Signature=${signature}` };
}
