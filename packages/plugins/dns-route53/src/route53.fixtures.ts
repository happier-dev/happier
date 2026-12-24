import type { ConnectedAccountsService } from '@happier-dev/plugin-sdk/connected-accounts';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';

/** Route 53 2013-04-01 wire bodies; the error envelopes were captured from route53.amazonaws.com on 2026-12-24. */
const xmlns = 'xmlns="https://route53.amazonaws.com/doc/2013-04-01/"';
const declaration = '<?xml version="1.0"?>\n';
export const keys = { accessKeyId: 'AKIDEXAMPLEWXYZ', secretAccessKey: 'example-secret-value' };
export const account = { service: { pluginId: 'happier.dns.route53', localId: 'aws' }, accountId: 'fixture' };

type Zone = Readonly<{ id: string; name: string; private?: boolean }>;
export const zonesXml = (zones: readonly Zone[], nextMarker?: string, truncated = nextMarker !== undefined) => `${declaration}<ListHostedZonesResponse ${xmlns}><HostedZones>${
  zones.map(zone => `<HostedZone><Id>/hostedzone/${zone.id}</Id><Name>${zone.name}.</Name><CallerReference>ref</CallerReference><Config><Comment>Tom &amp; Co</Comment><PrivateZone>${zone.private ?? false}</PrivateZone></Config><ResourceRecordSetCount>4</ResourceRecordSetCount></HostedZone>`).join('')
}</HostedZones><IsTruncated>${truncated}</IsTruncated>${nextMarker ? `<NextMarker>${nextMarker}</NextMarker>` : ''}<MaxItems>100</MaxItems></ListHostedZonesResponse>`;

export const recordSetXml = (name: string, type: string, values: readonly string[], ttl = 300, extra = '') =>
  `<ResourceRecordSet><Name>${name}</Name><Type>${type}</Type>${extra}<TTL>${ttl}</TTL><ResourceRecords>${
    values.map(value => `<ResourceRecord><Value>${value}</Value></ResourceRecord>`).join('')}</ResourceRecords></ResourceRecordSet>`;
export const aliasXml = (name: string) => `<ResourceRecordSet><Name>${name}</Name><Type>A</Type><AliasTarget><HostedZoneId>Z2FDTNDATAQYW2</HostedZoneId><DNSName>d111111abcdef8.cloudfront.net.</DNSName><EvaluateTargetHealth>false</EvaluateTargetHealth></AliasTarget></ResourceRecordSet>`;
export const recordSetsXml = (...sets: readonly string[]) => `${declaration}<ListResourceRecordSetsResponse ${xmlns}><ResourceRecordSets>${
  sets.join('')}</ResourceRecordSets><IsTruncated>false</IsTruncated><MaxItems>1</MaxItems></ListResourceRecordSetsResponse>`;

const changeInfo = (status: string) => `<ChangeInfo><Id>/change/C2682N5HXP0BZ4</Id><Status>${status}</Status><SubmittedAt>2026-12-24T09:00:00.000Z</SubmittedAt></ChangeInfo>`;
export const changedXml = `${declaration}<ChangeResourceRecordSetsResponse ${xmlns}>${changeInfo('PENDING')}</ChangeResourceRecordSetsResponse>`;
export const changeXml = (status: 'PENDING' | 'INSYNC') => `${declaration}<GetChangeResponse ${xmlns}>${changeInfo(status)}</GetChangeResponse>`;

export const errorXml = (code: string, message: string) => `${declaration}<ErrorResponse ${xmlns}><Error><Type>Sender</Type><Code>${code}</Code><Message>${message}</Message></Error><RequestId>b25f48e8-84fd-11e6-80d9-574e0c4664cb</RequestId></ErrorResponse>`;
/** The older batch refusal envelope, still documented for ChangeResourceRecordSets. */
export const invalidBatchXml = (message: string) => `${declaration}<InvalidChangeBatch ${xmlns}><Messages><Message>${message}</Message></Messages><RequestId>b25f48e8-84fd-11e6-80d9-574e0c4664cb</RequestId></InvalidChangeBatch>`;

export const answer = (body: string, status = 200) => ({ status, headers: { 'content-type': 'text/xml' }, body: new TextEncoder().encode(body) });
export const bodyText = (request: HttpRequest | undefined) => new TextDecoder().decode(request?.body);

function unused(): never { throw new Error('This journey uses only the selected account.'); }
/** The host's connected-account port: the selected account's saved keys, limited to what the Action asked for. */
export const connectedAccounts = {
  async getBinding(purpose: string) {
    return { purpose, service: account.service, account, target: { kind: 'account' as const, displayName: 'AWS key …WXYZ' } };
  },
  async materialize(_purpose: string, request: Readonly<{ kind: string; keys?: readonly string[] }>) {
    if (request.kind !== 'environment') throw new Error('Route 53 keys are read as environment values.');
    const env: Record<string, string> = { AWS_ACCESS_KEY_ID: keys.accessKeyId, AWS_SECRET_ACCESS_KEY: keys.secretAccessKey };
    return { kind: 'environment' as const, env: Object.fromEntries((request.keys ?? []).map(key => [key, env[key]!])) };
  },
  requestSelection: unused, listAccounts: unused, materializeListedAccount: unused, watch: unused,
} as unknown as ConnectedAccountsService;
