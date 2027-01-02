import { readDeploymentPlatformKeyRefusalV1 } from '@happier-dev/plugin-sdk';
import { vercelRoleSchema, type VercelRoleInput } from './selection.js';
import { withActionFailureDiagnostic, isPluginError } from '@happier-dev/plugin-sdk/errors';
import { DeploymentTargetRoleInputProtocolSchemasV1 as inputs, DeploymentTargetDomainResultV1ProtocolSchema as output,
  PluginError, settleDeploymentTargetDomainRemovalV1,
  type DeploymentTargetDomainInputV1, type DeploymentTargetDomainResultV1 as Result,
  type JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext, PluginActionDeclaration, PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { vercelEndpoint, vercelRequest } from './operations.js';

const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
const fail = (code: string): never => {
  const error = new PluginError({ code });
  throw code === 'deployment_unavailable' ? withActionFailureDiagnostic(error, { phase: 'deployment.vercel.domain', causeKind: 'not_found' }) : error;
};
/** Project Domains v10 add/v9 get+remove and domain config v6, official API inspected 2026-11-10.
 * Read and Verify observe the exact project Domain and its DNS configuration with GETs.
 * A lost configuration write remains unknown and the next explicit Action can recover it.
 */
async function run(input: Input, ctx: PluginAccountActionContext, operation: 'add' | 'read' | 'remove'): Promise<Result> {
  if (!ctx.services.http) return fail('client_required');
  const environment = input.providerEnvironment.selection;
  const gitBranch = environment.kind === 'preview' ? environment.gitBranch : undefined;
  // Vercel exposes Preview domains by branch. Omitting it selects Production.
  if (environment.kind === 'preview' && !gitBranch) throw new PluginError({ code: 'unsupported_action', retryable: false,
    message: 'Choose a Preview branch to manage its Vercel Domains.',
    details: { phase: 'domain', reason: 'preview_domain_requires_branch' } });
  const hostname = input.domain.hostname;
  const project = input.providerIdentity.providerResourceId;
  const account = input.providerIdentity.providerAccountId;
  const io = { http: ctx.services.http, signal: ctx.signal, now: () => Date.now() };
  const endpoint = vercelEndpoint(`/v9/projects/${encodeURIComponent(project)}/domains/${encodeURIComponent(hostname)}`, account);
  async function request(url: string, requestOperation: readonly ['read', 'GET'] | readonly ['write', 'POST' | 'DELETE'], body?: unknown) {
    try { return await vercelRequest(io, url, requestOperation, body === undefined ? undefined
      : { headers: { 'content-type': 'application/json' }, body: new TextEncoder().encode(JSON.stringify(body)) }); }
    catch (error) {
      ctx.signal.throwIfAborted();
      if (isPluginError(error)) throw error;
      return fail(requestOperation[0] === 'read' ? 'provider_request_failed' : 'outcome_unknown');
    }
  }
  function check(response: Awaited<ReturnType<typeof request>>) {
    if (response.status < 200 || response.status >= 300) return fail(readDeploymentPlatformKeyRefusalV1(response.status) ?? (response.status === 404 ? 'deployment_unavailable' : response.status === 409
        ? 'deployment_conflict' : 'provider_request_failed'));
    try { return JSON.parse(new TextDecoder().decode(response.body)) as unknown; } catch { return fail('provider_response_invalid'); }
  }
  function selected(domain: unknown): asserts domain is Record<string, unknown> {
    if (!record(domain) || domain.name !== hostname || domain.projectId !== project
      || (domain.gitBranch ?? undefined) !== gitBranch
      || (domain.customEnvironmentId ?? undefined) !== (environment.kind === 'custom' ? environment.id : undefined)
      || typeof domain.verified !== 'boolean') return fail('target_mismatch');
  }
  const configUrl = new URL(vercelEndpoint(`/v6/domains/${encodeURIComponent(hostname)}/config`, account));
  configUrl.searchParams.set('projectIdOrName', project);
  const readConfig = () => request(configUrl.href, ['read', 'GET']);
  let response;
  let configRead: PromiseSettledResult<Awaited<ReturnType<typeof readConfig>>> | undefined;
  if (operation === 'add') {
    const added = await request(vercelEndpoint(`/v10/projects/${encodeURIComponent(project)}/domains`, account), ['write', 'POST'], {
      name: hostname, ...(gitBranch ? { gitBranch } : {}),
      ...(environment.kind === 'custom' ? { customEnvironmentId: environment.id } : {}) }).catch((error: unknown) => {
      if (!isPluginError(error) || error.data.failureCause?.httpStatus !== 409
        || error.data.failureCause.errorCode !== 'domain_already_in_use') throw error;
      return { conflict: error };
    });
    if ('conflict' in added) {
      // Vercel can reject a repeated Add that already created this exact project Domain.
      response = await request(endpoint, ['read', 'GET']).catch((error: unknown) => {
        if (isPluginError(error) && error.code === 'deployment_unavailable') throw added.conflict;
        throw error;
      });
      if (response.status === 404) throw added.conflict;
    } else {
      // Retain the read-back for a bare bad-request response.
      response = added.status === 400 ? await request(endpoint, ['read', 'GET']) : added;
    }
  } else if (operation === 'remove') {
    const readCurrent = async () => {
      try {
        const current = await request(endpoint, ['read', 'GET']);
        if (current.status === 404) return null;
        const domain = check(current);
        selected(domain);
        return domain;
      } catch (error) {
        if (isPluginError(error) && error.code === 'deployment_unavailable') return null;
        throw error;
      }
    };
    if (await readCurrent() === null) return { v: 1, hostname, state: 'removed', dns: [] };
    await settleDeploymentTargetDomainRemovalV1({
      remove: async () => {
        const removed = await request(endpoint, ['write', 'DELETE']);
        if (removed.status !== 404 && (removed.status < 200 || removed.status >= 300)) check(removed);
      },
      observeAbsent: async () => await readCurrent() === null,
    });
    return { v: 1, hostname, state: 'removed', dns: [] };
  } else {
    const [domainRead, configResult] = await Promise.allSettled([request(endpoint, ['read', 'GET']), readConfig()]);
    if (domainRead.status === 'rejected') throw domainRead.reason;
    response = domainRead.value;
    configRead = configResult;
  }
  const domain = check(response);
  selected(domain);
  const dns: Result['dns'] = [];
  for (const value of Array.isArray(domain.verification) ? domain.verification : []) {
    if (record(value) && typeof value.type === 'string' && typeof value.domain === 'string' && typeof value.value === 'string')
      dns.push({ type: value.type, name: value.domain, value: value.value });
  }
  // Exact Domain selection remains the primary result when both reads fail.
  if (configRead?.status === 'rejected') throw configRead.reason;
  const config = check(configRead?.value ?? await readConfig());
  if (!record(config) || typeof config.misconfigured !== 'boolean') return fail('provider_response_invalid');
  if (config.misconfigured) {
    // Vercel ranks alternatives; A and CNAME cannot coexist on the same name.
    // Follow its apex A / subdomain CNAME guidance using the preferred rank.
    const cname = (Array.isArray(config.recommendedCNAME) ? config.recommendedCNAME : [])
      .find(row => record(row) && row.rank === 1);
    const ipv4 = (Array.isArray(config.recommendedIPv4) ? config.recommendedIPv4 : [])
      .find(row => record(row) && row.rank === 1);
    const cnames: Result['dns'] = record(cname) && typeof cname.value === 'string'
      ? [{ type: 'CNAME', name: hostname, value: cname.value }] : [];
    const addresses: Result['dns'] = record(ipv4) && Array.isArray(ipv4.value)
      ? ipv4.value.filter((value): value is string => typeof value === 'string')
        .map(value => ({ type: 'A', name: hostname, value })) : [];
    const isApex = domain.apexName === hostname;
    const preferred = isApex ? addresses : cnames;
    dns.push(...(preferred.length ? preferred : isApex ? cnames : addresses));
  }
  return { v: 1, hostname, state: !domain.verified || config.misconfigured ? 'pending' : 'active', dns };
}
const common = { execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
  scopes: ['global'], surfaces: ['cli', 'plugin'], placementBindings: [], hostAccess: ['vercel-api', 'deploy.manage'],
  connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'deploy.manage' }], resultSchema: output.jsonSchema } as const;
type Input = VercelRoleInput<DeploymentTargetDomainInputV1>;
type DomainAction = PluginActionDefinition<Extract<PluginActionDeclaration, { execution: { target: 'account' } }>>;
export const domainActions: Readonly<Record<`domains-${'add' | 'read' | 'verify' | 'remove'}`, DomainAction>> = {
  'domains-add': { ...common, title: { key: 'plugins.deployVercel.text.addTheReviewedVercelDomain', fallback: 'Add the reviewed Vercel Domain' }, dangerLevel: 'writesRemote', changesAccount: true, readOnly: false,
    confirmation: { title: { key: 'plugins.deployVercel.text.addThisDomainToVercelQuestion', fallback: 'Add this Domain to Vercel?' } }, inputSchema: vercelRoleSchema(inputs['domains.add'].jsonSchema),
    run: (input: JsonValue, ctx: PluginAccountActionContext) => run(input as unknown as Input, ctx, 'add') },
  'domains-read': { ...common, title: { key: 'plugins.deployVercel.text.readTheSelectedVercelDomain', fallback: 'Read the selected Vercel Domain' }, dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
    inputSchema: vercelRoleSchema(inputs['domains.read'].jsonSchema), run: (input: JsonValue, ctx: PluginAccountActionContext) => run(input as unknown as Input, ctx, 'read') },
  'domains-verify': { ...common, title: { key: 'plugins.deployVercel.text.verifyTheSelectedVercelDomain', fallback: 'Verify the selected Vercel Domain' }, dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
    inputSchema: vercelRoleSchema(inputs['domains.verify'].jsonSchema), run: (input: JsonValue, ctx: PluginAccountActionContext) => run(input as unknown as Input, ctx, 'read') },
  'domains-remove': { ...common, title: { key: 'plugins.deployVercel.text.removeTheSelectedVercelDomain', fallback: 'Remove the selected Vercel Domain' }, dangerLevel: 'writesRemote', readOnly: false, changesAccount: true,
    confirmation: { title: { key: 'plugins.deployVercel.text.removeThisDomainFromVercelQuestion', fallback: 'Remove this Domain from Vercel?' } }, inputSchema: vercelRoleSchema(inputs['domains.remove'].jsonSchema),
    run: (input: JsonValue, ctx: PluginAccountActionContext) => run(input as unknown as Input, ctx, 'remove') },
} as const;
