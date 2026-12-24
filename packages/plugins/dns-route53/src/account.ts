import { PluginError } from '@happier-dev/plugin-sdk';
import { projectActionFailureCauseV1 } from '@happier-dev/plugin-sdk/errors';
import type { ConnectedAccountPortableReadContext, ConnectedAccountPortableRuntime, ConnectedAccountRuntime } from '@happier-dev/plugin-sdk/connected-accounts';
import type { AwsKeys } from './awsSigV4.js';
import { callRoute53, readRoute53Refusal, type Route53Call } from './route53Api.js';
import { elements } from './route53Xml.js';

export const ROUTE53_ACCOUNT_ID = 'aws';
export const ROUTE53_ENVIRONMENT_KEYS = ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] as const;

const diagnostic = (code: string, message: string) => ({ code: `route53_${code}`, severity: 'error' as const, message });
const combined = (context: Readonly<{ signal: AbortSignal }>, signal?: AbortSignal) => signal ? AbortSignal.any([context.signal, signal]) : context.signal;
const incomplete = () => ({ status: 'rejected' as const,
  diagnostic: diagnostic('keys_missing', 'Enter both the access key ID and the secret access key, each on one line.') });

/** Free, read-only and the first permission every later step needs, so it is both the sign-in check and the connection test. */
async function checkKeys(call: Route53Call) {
  let reply;
  try { reply = await callRoute53(call, 'hostedzone', { query: { maxitems: '1' } }); }
  catch (error) {
    call.signal.throwIfAborted();
    return { status: 'unavailable' as const, diagnostic: { ...diagnostic('unreachable', 'AWS could not be reached. Check this device’s connection, then try again.'),
      details: { failureCause: projectActionFailureCauseV1(error, 'connected.account.probe') } } };
  }
  const refusal = readRoute53Refusal(reply, 'route53:ListHostedZones');
  if (refusal) {
    const refused = { diagnostic: { ...diagnostic(refusal.nativeCode ?? 'refused', refusal.remedy), details: { httpStatus: reply.status } } };
    return refusal.kind === 'busy' ? { status: 'unavailable' as const, ...refused } : { status: 'rejected' as const, ...refused };
  }
  if (elements(reply.xml, 'ListHostedZonesResponse').length === 0) return { status: 'unavailable' as const,
    diagnostic: diagnostic('invalid_response', 'Route 53 gave an unexpected answer. Check that this network doesn’t intercept AWS, then try again.') };
  // The key ID's last characters tell two keys apart, as the AWS console does; the ID itself stays with the secret.
  return { status: 'connected' as const, displayName: `AWS key …${call.keys.accessKeyId.slice(-4)}`, scopes: [] };
}

async function savedKeys(context: Pick<ConnectedAccountPortableReadContext, 'credentials'>, signal: AbortSignal): Promise<AwsKeys | null> {
  const [accessKeyId, secretAccessKey] = await Promise.all([
    context.credentials.get('accessKeyId', { signal }), context.credentials.get('secretAccessKey', { signal })]);
  signal.throwIfAborted();
  return accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : null;
}

async function health(context: Pick<ConnectedAccountPortableReadContext, 'credentials' | 'signal' | 'services'>, options?: Readonly<{ signal?: AbortSignal }>) {
  const signal = combined(context, options?.signal);
  const keys = await savedKeys(context, signal);
  const result = keys ? await checkKeys({ http: context.services.http, signal, keys }) : incomplete();
  return result.status === 'rejected' ? { ...result, status: 'reconnectRequired' as const } : result;
}

export const route53Account: ConnectedAccountRuntime & ConnectedAccountPortableRuntime = {
  authentication: { modes: { keys: { kind: 'manual', async complete(input, context, options) {
    const accessKeyId = input.fields.accessKeyId?.trim() ?? '';
    const secretAccessKey = input.fields.secretAccessKey?.trim() ?? '';
    if (!accessKeyId || !secretAccessKey || /\s/u.test(accessKeyId + secretAccessKey)) return incomplete();
    if (accessKeyId.startsWith('ASIA')) return { status: 'rejected', diagnostic: diagnostic('temporary_key',
      'This is a temporary AWS key that stops working within hours. Create an access key for an IAM user; its ID starts with AKIA.') };
    const signal = combined(context, options?.signal);
    const result = await checkKeys({ http: context.services.http, signal, keys: { accessKeyId, secretAccessKey } });
    if (result.status !== 'connected') return result;
    signal.throwIfAborted();
    await Promise.all([context.attemptCredentials.set('accessKeyId', accessKeyId, { signal }),
      context.attemptCredentials.set('secretAccessKey', secretAccessKey, { signal })]);
    return result;
  } } } },
  status: health,
  refresh: health,
  async testConnection(context, options) {
    const result = await health(context, options);
    return result.status === 'connected' ? { status: 'ok' }
      : { status: result.status === 'reconnectRequired' ? 'needsReauth' : 'networkUnavailable', code: result.diagnostic.code, reason: result.diagnostic.message };
  },
  async revoke() {
    return { status: 'remoteUnsupported', diagnostic: diagnostic('manual_revoke_required',
      'Happier no longer uses this access key. To turn it off everywhere, deactivate or delete it in AWS IAM.') };
  },
  async materialize(request, context, options) {
    if (request.kind !== 'environment' || request.keys.some(key => !ROUTE53_ENVIRONMENT_KEYS.some(allowed => allowed === key))) {
      throw new PluginError({ code: 'credential_unavailable' });
    }
    const keys = await savedKeys(context, combined(context, options?.signal));
    if (!keys) throw new PluginError({ code: 'credential_unavailable' });
    const env: Record<string, string> = { AWS_ACCESS_KEY_ID: keys.accessKeyId, AWS_SECRET_ACCESS_KEY: keys.secretAccessKey };
    return { kind: 'environment', env: Object.fromEntries(request.keys.map(key => [key, env[key]!])) };
  },
};
