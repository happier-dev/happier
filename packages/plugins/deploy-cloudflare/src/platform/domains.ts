import { projectActionFailureCauseV1, withActionFailureDiagnostic } from '@happier-dev/plugin-sdk/errors';
import { DeploymentTargetRoleInputProtocolSchemasV1 as inputs, DeploymentTargetDomainResultV1ProtocolSchema as output,
  PluginError, isPluginError, settleDeploymentTargetDomainRemovalV1,
  type DeploymentTargetDomainInputV1, type DeploymentTargetDomainResultV1, type JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext, PluginActionDeclaration, PluginActionDefinition } from '@happier-dev/plugin-sdk/actions';
import { isObject } from '../connectedAccounts/probe.js';
import { request } from './deploymentHttp.js';
import { pagesCommon, pagesIo } from './pagesPrepare.js';
import { cloudflareRoleSchema, type CloudflareRoleInput } from './targetSelection.js';

type Operation = 'read' | 'add' | 'verify' | 'remove';
type DomainAction = PluginActionDefinition<Extract<PluginActionDeclaration, { execution: { target: 'account' } }>>;
function refuse(code: string): never {
  const error = new PluginError({ code, ...(code === 'deployment_unavailable'
    ? { failureCause: projectActionFailureCauseV1({ code }, 'deployment.cloudflare.domain') } : {}) });
  throw code === 'deployment_unavailable' ? withActionFailureDiagnostic(error, { phase: 'deployment.cloudflare.domain', causeKind: 'not_found' }) : error;
}
async function native(context: PluginAccountActionContext, input: CloudflareRoleInput<DeploymentTargetDomainInputV1>,
  path: string, operation: NonNullable<Parameters<typeof request>[4]> = ['read', 'GET'], body?: unknown) {
  const reply = await request(pagesIo(context), input.providerIdentity.providerAccountId, path,
    operation[0] === 'read' ? 'observe' : 'send', operation, body);
  if ('code' in reply) throw withActionFailureDiagnostic(new PluginError({ code: reply.code, retryable: reply.retryable, details: { phase: reply.phase },
    failureCause: projectActionFailureCauseV1(reply, `deployment.cloudflare.${reply.phase}`) }),
    { phase: `deployment.cloudflare.${reply.phase}`, causeKind: 'native_failure', error: reply });
  return reply.value;
}
function removed(input: CloudflareRoleInput<DeploymentTargetDomainInputV1>): DeploymentTargetDomainResultV1 {
  return { v: 1, hostname: input.domain.hostname, state: 'removed', dns: [] };
}
function isAbsent(error: unknown): boolean { return isPluginError(error) && error.code === 'deployment_unavailable'; }

/** Project-wide Pages domains are production only. Verification reads provider DNS/certificate status.
 * https://developers.cloudflare.com/api/resources/pages/subresources/projects/subresources/domains/
 * https://developers.cloudflare.com/api/resources/workers/subresources/domains/ (checked 2026-11-10).
 */
async function pages(input: CloudflareRoleInput<DeploymentTargetDomainInputV1>, context: PluginAccountActionContext, operation: Operation): Promise<DeploymentTargetDomainResultV1> {
  if (input.providerEnvironment.selection.kind !== 'production') refuse('unsupported_action');
  const projectName = input.preparedNative?.projectName;
  if (!projectName) refuse('deployment_content_unavailable');
  const root = `/pages/projects/${encodeURIComponent(projectName)}`;
  const path = `${root}/domains/${encodeURIComponent(input.domain.hostname)}`;
  let project: unknown;
  let value: unknown;
  let valueResult: PromiseSettledResult<unknown> | undefined;
  if (operation === 'read' || operation === 'verify') {
    let projectResult: PromiseSettledResult<unknown>;
    [projectResult, valueResult] = await Promise.allSettled([native(context, input, root), native(context, input, path)]);
    if (projectResult.status === 'rejected') throw projectResult.reason;
    project = projectResult.value;
  } else {
    project = await native(context, input, root);
  }
  if (!isObject(project) || project.id !== input.providerIdentity.providerResourceId || project.name !== projectName
    || typeof project.subdomain !== 'string' || !project.subdomain) refuse('provider_response_invalid');
  if (valueResult) {
    if (valueResult.status === 'rejected') throw valueResult.reason;
    value = valueResult.value;
  }
  if (operation === 'remove') {
    await settleDeploymentTargetDomainRemovalV1({
      remove: () => native(context, input, path, ['write', 'DELETE']),
      observeAbsent: async () => {
        try { await native(context, input, path); return false; }
        catch (error) { if (isAbsent(error)) return true; throw error; }
      },
    });
    return removed(input);
  }
  if (operation === 'add') {
    value = await native(context, input, `${root}/domains`, ['write', 'POST'], { name: input.domain.hostname });
  }
  if (!isObject(value) || value.name !== input.domain.hostname || typeof value.status !== 'string') refuse('provider_response_invalid');
  const dns: DeploymentTargetDomainResultV1['dns'] = [{ type: 'CNAME', name: input.domain.hostname, value: project.subdomain }];
  if (isObject(value.validation_data) && value.validation_data.method === 'txt'
    && typeof value.validation_data.txt_name === 'string' && typeof value.validation_data.txt_value === 'string') {
    dns.push({ type: 'TXT', name: value.validation_data.txt_name, value: value.validation_data.txt_value });
  }
  let state: DeploymentTargetDomainResultV1['state'];
  switch (value.status) {
    case 'active': state = 'active'; break;
    case 'initializing': case 'pending': state = 'pending'; break;
    case 'deactivated': case 'blocked': case 'error': state = 'failed'; break;
    default: return refuse('provider_response_invalid');
  }
  return { v: 1, hostname: input.domain.hostname, state, dns };
}

async function workers(input: CloudflareRoleInput<DeploymentTargetDomainInputV1>, context: PluginAccountActionContext, operation: Operation): Promise<DeploymentTargetDomainResultV1> {
  const environment = input.providerEnvironment.selection;
  if (environment.kind !== 'script') refuse('unsupported_action');
  const zone = input.domain.zone;
  if (!zone) refuse('deployment_invalid');
  const root = '/workers/domains';
  const parseRow = (row: unknown): { id: string; enabled: boolean } => {
    if (!isObject(row) || row.hostname !== input.domain.hostname || typeof row.id !== 'string' || !row.id
      || row.service !== environment.scriptName || row.zone_id !== zone.zoneId || row.zone_name !== zone.name
      || typeof row.enabled !== 'boolean') refuse('deployment_conflict');
    return { id: row.id, enabled: row.enabled };
  };
  const read = async () => {
    const rows = await native(context, input, `${root}?${new URLSearchParams({ hostname: input.domain.hostname })}`);
    if (!Array.isArray(rows) || rows.some(row => !isObject(row) || row.hostname !== input.domain.hostname)) refuse('provider_response_invalid');
    if (rows.length > 1) refuse('provider_response_invalid');
    const row: unknown = rows[0];
    if (row === undefined) return null;
    return parseRow(row);
  };
  let row = await read();
  if (operation === 'add' && row === null) {
    row = parseRow(await native(context, input, root, ['write', 'PUT'], { hostname: input.domain.hostname, service: environment.scriptName,
      enabled: true, zone_id: zone.zoneId, zone_name: zone.name }));
  }
  if (operation === 'remove') {
    if (row === null) return removed(input);
    const id = row.id;
    await settleDeploymentTargetDomainRemovalV1({
      remove: () => native(context, input, `${root}/${encodeURIComponent(id)}`, ['write', 'DELETE']),
      observeAbsent: async () => await read() === null,
    });
    return removed(input);
  }
  if (row === null) refuse('deployment_unavailable');
  return { v: 1, hostname: input.domain.hostname, state: row.enabled ? 'active' : 'pending', dns: [] };
}

function action(product: 'pages' | 'workers', operation: Operation): DomainAction {
  const write = operation === 'add' || operation === 'remove';
  return { ...pagesCommon, hostAccess: [`cloudflare-${product}`, 'deploy.manage'],
    title: { key: `bundledPlugins.deployCloudflare.domains.${product}.${operation}`, fallback: `${operation} Cloudflare ${product} Domain` }, dangerLevel: write ? 'writesRemote' as const : 'safe' as const,
    readOnly: !write, ...(write ? { changesAccount: true as const, confirmation: { title: { key: `bundledPlugins.deployCloudflare.domains.confirm.${operation}`, fallback: `${operation} this Cloudflare Domain?` } } } : { returnsContent: 'none' as const }),
    inputSchema: cloudflareRoleSchema(inputs[`domains.${operation}`].jsonSchema, product), resultSchema: output.jsonSchema,
    async run(raw: JsonValue, context: PluginAccountActionContext): Promise<JsonValue> {
      const input = raw as unknown as CloudflareRoleInput<DeploymentTargetDomainInputV1>;
      return product === 'pages' ? pages(input, context, operation) : workers(input, context, operation);
    } };
}
export const domainActions: Readonly<Record<`${'pages' | 'workers'}-domains-${Operation}`, DomainAction>> = {
  'pages-domains-read': action('pages', 'read'), 'pages-domains-add': action('pages', 'add'),
  'pages-domains-verify': action('pages', 'verify'), 'pages-domains-remove': action('pages', 'remove'),
  'workers-domains-read': action('workers', 'read'), 'workers-domains-add': action('workers', 'add'),
  'workers-domains-verify': action('workers', 'verify'), 'workers-domains-remove': action('workers', 'remove'),
} as const;
