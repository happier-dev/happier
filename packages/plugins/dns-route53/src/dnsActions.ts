import { DeploymentDomainDnsRecordInputV1ProtocolSchema as recordInput, DeploymentDomainDnsRecordResultV1ProtocolSchema as recordResult,
  PluginError, projectDeploymentTargetHttpFailureV1, type DeploymentDomainDnsRecordInputV1, type DeploymentDomainDnsRecordResultV1, type JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import { isPluginError, projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import { PluginContributionIdentityV1Schema } from '@happier-dev/plugin-sdk/manifest';
import { defineProtocolArray as array, defineProtocolLiteral as literal, defineProtocolObject as object,
  defineProtocolString as string } from '@happier-dev/plugin-sdk/protocol';
import { ROUTE53_ENVIRONMENT_KEYS } from './account.js';
import { callRoute53, readRoute53Refusal, type Route53Call, type Route53Refusal, type Route53Reply } from './route53Api.js';
import { decode, elements, encode, text } from './route53Xml.js';

type Phase = 'observe' | 'send';
const xmlns = 'https://route53.amazonaws.com/doc/2013-04-01/';
const changePermission = 'route53:ChangeResourceRecordSets';
const refusalCodes: Readonly<Record<Route53Refusal['kind'], string>> = { denied: 'deployment_access_denied',
  missing: 'deployment_unavailable', busy: 'provider_request_failed', refused: 'provider_request_failed' };

async function open(context: PluginAccountActionContext): Promise<Route53Call> {
  const material = await context.services.connectedAccounts.materialize('deploy.manage',
    { kind: 'environment', keys: [...ROUTE53_ENVIRONMENT_KEYS] }, { signal: context.signal });
  context.signal.throwIfAborted();
  const env = material.kind === 'environment' ? material.env : {};
  if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) throw new PluginError({ code: 'credential_unavailable' });
  return { http: context.services.http, signal: context.signal, keys: { accessKeyId: env.AWS_ACCESS_KEY_ID, secretAccessKey: env.AWS_SECRET_ACCESS_KEY } };
}

function refuse(reply: Route53Reply, refusal: Route53Refusal, phase: Phase): never {
  throw new PluginError({ code: refusalCodes[refusal.kind], retryable: refusal.kind === 'busy', details: { phase, remedy: refusal.remedy },
    ...(phase === 'send' ? { effectAttempted: true } : {}),
    failureCause: { phase: `deployment.provider.${phase}`, errorClass: 'Error', errorCode: null, httpStatus: reply.status,
      ...(refusal.nativeCode ? { nativeErrorCode: refusal.nativeCode } : {}) } });
}

/** One read: an answer that isn't the expected document is a failed read, never an empty one. */
async function read(call: Route53Call, path: string, query: Readonly<Record<string, string>>, root: string, permission: string): Promise<string> {
  let reply;
  try { reply = await callRoute53(call, path, { query }); }
  catch (error) {
    call.signal.throwIfAborted();
    if (isPluginError(error)) throw error;
    throw new PluginError({ code: 'provider_request_failed', retryable: true,
      details: { phase: 'observe', remedy: 'AWS could not be reached. Check this device’s connection, then try again.' },
      failureCause: projectActionFailureCauseV1(error, 'deployment.provider.observe') });
  }
  const refusal = readRoute53Refusal(reply, permission);
  if (refusal) refuse(reply, refusal, 'observe');
  const document = elements(reply.xml, root)[0];
  if (document === undefined) throw new PluginError({ code: 'provider_response_invalid', details: { phase: 'observe' } });
  return document;
}

async function readZones(call: Route53Call) {
  const zones: { zoneId: string; name: string }[] = [];
  for (let marker: string | undefined; ;) {
    const page = await read(call, 'hostedzone', { maxitems: '100', ...(marker ? { marker } : {}) }, 'ListHostedZonesResponse', 'route53:ListHostedZones');
    for (const zone of elements(page, 'HostedZone')) {
      const zoneId = text(zone, 'Id')?.replace(/^\/hostedzone\//u, '');
      const name = text(zone, 'Name')?.replace(/\.$/u, '');
      if (!zoneId || !name) throw new PluginError({ code: 'provider_response_invalid', details: { phase: 'observe' } });
      // A private zone answers only inside its VPCs, so it can't point a public hostname anywhere.
      if (text(zone, 'PrivateZone') !== 'true') zones.push({ zoneId, name: plainName(name) });
    }
    if (text(page, 'IsTruncated') !== 'true') return zones;
    marker = text(page, 'NextMarker');
    // More zones exist but AWS doesn't say where they start: an incomplete list never passes as complete.
    if (!marker) throw new PluginError({ code: 'provider_response_invalid', details: { phase: 'observe' } });
  }
}

/** Route 53 returns characters outside a-z, 0-9, "-" and "_" as octal, such as `\052` for a wildcard. */
const plainName = (name: string) => name.replace(/\\(\d{3})/gu, (_whole, octal: string) => String.fromCharCode(parseInt(octal, 8))).toLowerCase();

/** Route 53 stores TXT as quoted strings of at most 255 bytes, with `"` and `\` escaped and other bytes in octal. */
function wireValue(type: string, value: string): string {
  if (type !== 'TXT') return value;
  const bytes = new TextEncoder().encode(value);
  const strings: string[] = [];
  for (let start = 0; start < bytes.length; start += 255) {
    strings.push(`"${Array.from(bytes.subarray(start, start + 255), byte => byte === 0x22 || byte === 0x5c ? `\\${String.fromCharCode(byte)}`
      : byte < 0x20 || byte > 0x7e ? `\\${byte.toString(8).padStart(3, '0')}` : String.fromCharCode(byte)).join('')}"`);
  }
  return strings.join(' ');
}

/** One comparable form for a value a provider asked for and the same value as Route 53 returns it. */
function comparable(type: string, wire: string): string {
  if (type !== 'TXT') return wire.trim().replace(/\.$/u, '').toLowerCase();
  const bytes = [...wire.matchAll(/"((?:[^"\\]|\\.)*)"/gsu)].flatMap(([, part]) =>
    [...part!.matchAll(/\\(\d{3})|\\?([\s\S])/gu)].flatMap(([, octal, character]) => octal ? [parseInt(octal, 8)] : [...new TextEncoder().encode(character)]));
  return new TextDecoder().decode(Uint8Array.from(bytes));
}

type RecordSet = Readonly<{ ttl: string; values: readonly string[]; simple: boolean }>;
/** The one set at this exact name and type. Route 53 lists from a name onward, so the next set may answer instead. */
async function readRecordSet(call: Route53Call, input: DeploymentDomainDnsRecordInputV1): Promise<RecordSet | null> {
  const page = await read(call, `hostedzone/${encodeURIComponent(input.zoneId)}/rrset`, { name: input.name, type: input.type, maxitems: '1' },
    'ListResourceRecordSetsResponse', 'route53:ListResourceRecordSets');
  const set = elements(page, 'ResourceRecordSet')[0];
  if (set === undefined || plainName(text(set, 'Name') ?? '').replace(/\.$/u, '') !== input.name.toLowerCase().replace(/\.$/u, '') || text(set, 'Type') !== input.type) return null;
  // Aliases and weighted, latency or failover records are the person's own routing: never matched, never changed.
  const simple = elements(set, 'AliasTarget').length === 0 && elements(set, 'SetIdentifier').length === 0;
  return { ttl: text(set, 'TTL') ?? '', values: elements(set, 'Value').map(decode), simple };
}

/** Waits unless the call is cancelled first. */
function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
    signal.addEventListener('abort', stop, { once: true });
  });
}

/**
 * AWS runs one change per zone at a time and refuses any that arrives earlier, also from someone else, without applying
 * it. Its SDKs send that refused change three times in all, waiting up to 1 and then 2 seconds:
 * https://docs.aws.amazon.com/sdkref/latest/guide/feature-retry-behavior.html (checked 2026-12-24).
 * Null when the answer was lost, so the change may have run.
 */
async function sendChange(call: Route53Call, zoneId: string, body: string): Promise<Route53Reply | null> {
  for (let attempt = 1; ; attempt += 1) {
    let reply;
    try { reply = await callRoute53(call, `hostedzone/${encodeURIComponent(zoneId)}/rrset/`, { body }); }
    catch (error) {
      // The host's own refusal happened before or instead of the send; anything else may have reached AWS.
      const settled = projectDeploymentTargetHttpFailureV1(error, 'write', 'send');
      if (isPluginError(settled)) throw settled;
      return null;
    }
    if (attempt === 3 || readRoute53Refusal(reply, changePermission)?.nativeCode !== 'PriorRequestNotComplete') return reply;
    await wait(Math.random() * 1000 * 2 ** (attempt - 1), call.signal);
  }
}

const missingValues = (input: DeploymentDomainDnsRecordInputV1, set: RecordSet | null) => {
  const present = new Set(set?.simple ? set.values.map(value => comparable(input.type, value)) : []);
  return input.values.map(value => wireValue(input.type, value)).filter(value => !present.has(comparable(input.type, value)));
};

const changeStatus = (document: string): DeploymentDomainDnsRecordResultV1 | null => {
  const [changeId, status] = [text(document, 'Id'), text(document, 'Status')];
  return !changeId ? null : status === 'PENDING' ? { kind: 'pending', changeId } : status === 'INSYNC' ? { kind: 'configured' } : null;
};

async function verifyRecords(input: DeploymentDomainDnsRecordInputV1, call: Route53Call): Promise<DeploymentDomainDnsRecordResultV1> {
  if (missingValues(input, await readRecordSet(call, input)).length > 0) return { kind: 'pending' };
  if (input.changeId === undefined) return { kind: 'configured' };
  const change = changeStatus(await read(call, `change/${encodeURIComponent(input.changeId.replace(/^\/change\//u, ''))}`, {}, 'GetChangeResponse', 'route53:GetChange'));
  if (!change) throw new PluginError({ code: 'provider_response_invalid', details: { phase: 'observe' } });
  return change;
}

/**
 * Adds what is missing and never replaces a person's DNS. Route 53 keeps one set per name and type, so a verification
 * TXT joins the texts already there through one atomic change; any other occupied name is refused with the reason.
 */
async function createRecords(input: DeploymentDomainDnsRecordInputV1, call: Route53Call): Promise<DeploymentDomainDnsRecordResultV1> {
  const existing = await readRecordSet(call, input);
  const missing = missingValues(input, existing);
  if (missing.length === 0) return { kind: 'configured' };
  if (existing && !(existing.simple && input.type === 'TXT')) {
    throw new PluginError({ code: 'provider_request_failed', retryable: false, details: { phase: 'observe',
      remedy: `Route 53 already has a different ${input.type} record for ${input.name.replace(/\.$/u, '')}. Happier doesn’t replace existing records: change or remove it in Route 53, then try again.` } });
  }
  const change = (action: 'CREATE' | 'DELETE', ttl: string | number, values: readonly string[]) => `<Change><Action>${action}</Action><ResourceRecordSet><Name>${
    encode(input.name)}</Name><Type>${encode(input.type)}</Type><TTL>${ttl}</TTL><ResourceRecords>${values.map(value =>
    `<ResourceRecord><Value>${encode(value)}</Value></ResourceRecord>`).join('')}</ResourceRecords></ResourceRecordSet></Change>`;
  // Deleting the exact set just read makes the change fail if someone edited it meanwhile, instead of losing their edit.
  const changes = existing ? change('DELETE', existing.ttl, existing.values) + change('CREATE', existing.ttl, [...existing.values, ...missing])
    : change('CREATE', input.ttl, missing);
  call.signal.throwIfAborted();
  const reply = await sendChange(call, input.zoneId, '<?xml version="1.0" encoding="UTF-8"?>'
    + `<ChangeResourceRecordSetsRequest xmlns="${xmlns}"><ChangeBatch><Changes>${changes}</Changes></ChangeBatch></ChangeResourceRecordSetsRequest>`);
  if (!reply) return { kind: 'unknown', code: 'outcome_unknown' };
  const refusal = readRoute53Refusal(reply, changePermission);
  // A server error without AWS's own reason can't say whether the change ran.
  if (refusal && (reply.status < 500 || refusal.nativeCode)) refuse(reply, refusal, 'send');
  return (refusal ? null : changeStatus(elements(reply.xml, 'ChangeResourceRecordSetsResponse')[0] ?? '')) ?? { kind: 'unknown', code: 'outcome_unknown' };
}

const common = { execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
  scopes: ['global'], surfaces: ['cli', 'plugin', 'ui', 'agent', 'mcp'], placementBindings: [], hostAccess: ['route53-api', 'deploy.manage'],
  connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'deploy.manage' }] } as const;
const required = string({ minLength: 1 });
const closed = { policy: 'closed' } as const;
const zonesInput = object({ credentialRef: QualifiedConnectedAccountRefSchema, hostname: required }, closed);
const zonesResult = object({ kind: literal('ready'), zones: array(object({ zoneId: required, name: required }, closed)),
  dnsRecordAction: PluginContributionIdentityV1Schema }, closed);

export const dnsActions = {
  'zones-read': { ...common, readsAccountContent: true, title: { key: 'plugins.dnsRoute53.text.readHostedZones', fallback: 'Read Route 53 hosted zones' },
    description: 'List the public hosted zones the selected AWS access key can see.',
    dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
    inputSchema: zonesInput, resultSchema: zonesResult,
    async run(_input: unknown, context: PluginAccountActionContext) {
      return { kind: 'ready' as const, zones: await readZones(await open(context)), dnsRecordAction: { pluginId: context.plugin.id, localId: 'records-create' } };
    } },
  'records-create': { ...common, title: { key: 'plugins.dnsRoute53.text.createReviewedRecords', fallback: 'Create reviewed Route 53 DNS records' },
    description: 'Create the reviewed records in the selected Route 53 hosted zone.',
    dangerLevel: 'writesRemote', readOnly: false, changesAccount: true,
    confirmation: { title: { key: 'plugins.dnsRoute53.text.createTheseRecordsQuestion', fallback: 'Create these Route 53 DNS records?' } },
    inputSchema: recordInput.jsonSchema, resultSchema: recordResult.jsonSchema,
    async run(input: JsonValue, context: PluginAccountActionContext) {
      return createRecords(input as unknown as DeploymentDomainDnsRecordInputV1, await open(context));
    } },
  'records-verify': { ...common, title: { key: 'plugins.dnsRoute53.text.checkRecords', fallback: 'Check Route 53 DNS records' },
    description: 'Compare the selected Route 53 hosted zone with the reviewed domain requirements.',
    dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
    inputSchema: recordInput.jsonSchema, resultSchema: recordResult.jsonSchema,
    async run(input: JsonValue, context: PluginAccountActionContext) {
      return verifyRecords(input as unknown as DeploymentDomainDnsRecordInputV1, await open(context));
    } },
} as const;
