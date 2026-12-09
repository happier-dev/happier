import { vercelRoleSchema, type VercelRoleInput } from './selection.js';
import { DeploymentTargetRoleInputProtocolSchemasV1 as inputs,
  DeploymentTargetVariablesReadResultV1ProtocolSchema as readOutput,
  DeploymentTargetVariablesSyncResultV1ProtocolSchema as syncOutput, PluginError,
  type DeploymentTargetVariablesReadInputV1,
  type DeploymentTargetVariablesReadResultV1,
  type JsonValue } from '@happier-dev/plugin-sdk';
import type { DeploymentTargetVariablesSyncInputV1, DeploymentTargetVariablesSyncResultV1 }
  from '@happier-dev/plugin-sdk/deployment-targets';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';
import type { HttpResponse } from '@happier-dev/plugin-sdk/http';
import { vercelAccountIo as io, vercelEndpoint, vercelRequest, type VercelAccountIo } from './operations.js';
import { createDeploymentTargetVariableSyncV1, projectDeploymentTargetVariablesV1,
  type DeploymentTargetObservedVariableV1 } from '@happier-dev/deployment-protocol/v1';

type Read = VercelRoleInput<DeploymentTargetVariablesReadInputV1>;
type Sync = VercelRoleInput<DeploymentTargetVariablesSyncInputV1>;
type VariablesContext = VercelAccountIo & Readonly<{
  services: Readonly<{ secrets?: Pick<PluginAccountActionContext['services']['secrets'], 'readSavedSecret'> }>;
}>;
type FailureCode = DeploymentTargetVariablesSyncResultV1['failures'][number]['code'];
function readFailureCode(status: number): 'deployment_access_denied' | 'deployment_unavailable' | 'provider_request_failed' {
  if (status === 401 || status === 403) return 'deployment_access_denied';
  if (status === 404) return 'deployment_unavailable';
  return 'provider_request_failed';
}
function writeFailureCode(error: unknown): FailureCode {
  if (!isPluginError(error) || error.code === 'outcome_unknown') return 'outcome_unknown';
  // A received refusal carries its native HTTP status.
  return typeof error.data.failureCause?.httpStatus === 'number' ? 'provider_request_failed' : 'outcome_unknown';
}
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
function parsed(response: HttpResponse): unknown {
  try { return JSON.parse(new TextDecoder().decode(response.body)); } catch { return null; }
}
function scope(input: Read) {
  return input.providerEnvironment.selection;
}
function selected(row: Record<string, unknown>, input: Read): boolean {
  const environment = scope(input);
  if (environment.kind === 'custom') return Array.isArray(row.customEnvironmentIds) && row.customEnvironmentIds.includes(environment.id);
  const targets = typeof row.target === 'string' ? [row.target] : row.target;
  return Array.isArray(targets) && targets.includes(environment.kind)
    && (environment.kind !== 'preview' || (row.gitBranch ?? undefined) === environment.gitBranch);
}
/** Vercel GET may contain value/legacyValue fields; only masked metadata enters the Action result. */
function metadata(row: unknown, input: Read): DeploymentTargetObservedVariableV1 | null {
  if (!record(row) || !selected(row, input) || typeof row.key !== 'string' || typeof row.id !== 'string') return null;
  const providerRevision = typeof row.updatedAt === 'number' || typeof row.updatedAt === 'string' ? String(row.updatedAt) : undefined;
  return { key: row.key, providerId: row.id,
    secret: row.visibility === 'secret' || row.visibility === undefined && row.type !== 'plain',
    ...(providerRevision === undefined ? {} : { providerRevision }) };
}
async function readSnapshot(input: Read, ctx: VercelAccountIo) {
  const url = vercelEndpoint(`/v10/projects/${encodeURIComponent(input.providerIdentity.providerResourceId)}/env`, input.providerIdentity.providerAccountId);
  const response = await vercelRequest(io(ctx), url, ['read', 'GET']);
  if (response.status < 200 || response.status >= 300) {
    throw new PluginError({
      code: readFailureCode(response.status),
      failureCause: { phase: 'deployment.vercel.variables.read', errorClass: 'Error', errorCode: null, httpStatus: response.status },
    });
  }
  const body = parsed(response);
  const rows = record(body) && Array.isArray(body.envs) ? body.envs : Array.isArray(body) ? body : null;
  if (!rows) throw new PluginError({ code: 'provider_response_invalid' });
  const variables = rows.flatMap(row => { const value = metadata(row, input); return value ? [value] : []; });
  // Retain scope coordinates only; discard GET value fields before returning.
  const scopes = new Map(rows.flatMap(row => record(row) && typeof row.id === 'string'
    ? [[row.id, { target: (typeof row.target === 'string' ? [row.target] : Array.isArray(row.target) ? row.target : [])
        .filter((value): value is string => typeof value === 'string'),
      customEnvironmentIds: (Array.isArray(row.customEnvironmentIds) ? row.customEnvironmentIds : [])
        .filter((value): value is string => typeof value === 'string') }] as const] : []));
  return { variables, scopes };
}
async function read(input: Read, ctx: VercelAccountIo): Promise<DeploymentTargetVariablesReadResultV1> {
  const observed = await readSnapshot(input, ctx);
  return { v: 1, variables: projectDeploymentTargetVariablesV1(observed.variables, input.owned, { distinctRows: true }) };
}

/** https://vercel.com/docs/rest-api/projects/create-one-or-more-environment-variables */
async function sync(input: Sync, ctx: VariablesContext): Promise<DeploymentTargetVariablesSyncResultV1> {
  const observed = await readSnapshot(input, ctx);
  const planned = createDeploymentTargetVariableSyncV1(input, observed.variables);
  const environment = scope(input);
  const failures = planned.result().failures;
  const materializeFailureStart = failures.length;
  const materialized = await Promise.all(planned.set.map(binding => planned.materialize(binding, ctx)));
  if (failures.length - materializeFailureStart > 1) {
    const setOrder = new Map(planned.set.map((binding, index) => [binding.name, index]));
    const sorted = failures.slice(materializeFailureStart)
      .sort((left, right) => (setOrder.get(left.key) ?? 0) - (setOrder.get(right.key) ?? 0));
    failures.splice(materializeFailureStart, sorted.length, ...sorted);
  }
  const batch = [];
  for (let i = 0; i < planned.set.length; i++) {
    const binding = planned.set[i]!;
    const entry = materialized[i];
    if (!entry) continue;
    batch.push({ key: binding.name, value: entry.value, type: entry.secret ? 'sensitive' : 'plain',
      ...(environment.kind === 'custom' ? { customEnvironmentIds: [environment.id] } : { target: [environment.kind],
        ...(environment.kind === 'preview' && environment.gitBranch !== undefined ? { gitBranch: environment.gitBranch } : {}) }) });
  }
  if (batch.length > 0) {
    try {
      const url = new URL(vercelEndpoint(`/v10/projects/${encodeURIComponent(input.providerIdentity.providerResourceId)}/env`, input.providerIdentity.providerAccountId));
      url.searchParams.set('upsert', 'true');
      const response = await vercelRequest(io(ctx), url.href, ['write', 'POST'], { headers: { 'content-type': 'application/json' },
        body: new TextEncoder().encode(JSON.stringify(batch.length === 1 ? batch[0] : batch)) });
      if (response.status < 200 || response.status >= 300) {
        for (const { key } of batch) planned.fail(key, 'provider_request_failed');
      } else {
        const body = parsed(response);
        const created = record(body) ? body.created : undefined;
        const acknowledged = new Map<string, DeploymentTargetObservedVariableV1 | null>();
        for (const row of Array.isArray(created) ? created : [created]) {
          const value = metadata(row, input);
          if (value) acknowledged.set(value.key, acknowledged.has(value.key) ? null : value);
        }
        const refused = new Set<string>();
        for (const row of record(body) && Array.isArray(body.failed) ? body.failed : []) {
          if (!record(row) || !record(row.error)) continue;
          const key = row.error.envVarKey ?? row.error.key;
          if (typeof key === 'string') refused.add(key);
        }
        for (const { key } of batch) {
          const value = acknowledged.get(key);
          if (value && !refused.has(key)) planned.acknowledgeSet(value);
          else planned.fail(key, refused.has(key) && !acknowledged.has(key) ? 'provider_request_failed' : 'outcome_unknown');
        }
      }
    } catch (error) {
      for (const { key } of batch) planned.fail(key, writeFailureCode(error));
    }
  }
  if (planned.remove.length > 0) {
    const removeOutcomes = await Promise.allSettled(planned.remove.map(async ({ key, providerId }) => {
      const capturedScope = observed.scopes.get(providerId);
      if (!capturedScope) return { ok: false as const, key, code: 'provider_response_invalid' as const };
      ctx.signal.throwIfAborted();
      const url = new URL(vercelEndpoint(`/v9/projects/${encodeURIComponent(input.providerIdentity.providerResourceId)}/env/${encodeURIComponent(providerId)}`, input.providerIdentity.providerAccountId));
      const target = capturedScope.target.filter(value => environment.kind === 'custom' || value !== environment.kind);
      const customEnvironmentIds = capturedScope.customEnvironmentIds.filter(value => environment.kind !== 'custom' || value !== environment.id);
      // PATCH's optional value keeps other environments' existing secret material.
      // Only a row belonging solely to this selected scope can be deleted whole.
      const response = target.length || customEnvironmentIds.length
        ? await vercelRequest(io(ctx), url.href, ['write', 'PATCH'], { headers: { 'content-type': 'application/json' },
            body: new TextEncoder().encode(JSON.stringify({ target, customEnvironmentIds })) })
        : await vercelRequest(io(ctx), url.href, ['write', 'DELETE']);
      if (response.status < 200 || response.status >= 300) return { ok: false as const, key, code: 'provider_request_failed' as const };
      return { ok: true as const, key };
    }));
    for (let i = 0; i < planned.remove.length; i++) {
      const { key } = planned.remove[i]!;
      const outcome = removeOutcomes[i]!;
      if (outcome.status === 'fulfilled') {
        if (outcome.value.ok) planned.acknowledgeRemove(key);
        else planned.fail(key, outcome.value.code);
      } else {
        planned.fail(key, writeFailureCode(outcome.reason));
      }
    }
  }
  return planned.result();
}

const common = { execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
  scopes: ['global'], surfaces: ['cli', 'plugin'], placementBindings: [], hostAccess: ['vercel-api', 'deploy.manage'],
  connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'deploy.manage' }] } as const;
export const variableActions = {
  'variables-read': { ...common, title: 'Read Vercel variable metadata', dangerLevel: 'safe', readOnly: true,
    inputSchema: vercelRoleSchema(inputs['variables.read'].jsonSchema), resultSchema: readOutput.jsonSchema,
    run: (input: JsonValue, ctx: VercelAccountIo) => read(input as unknown as Read, ctx) },
  'variables-sync': { ...common, title: 'Synchronize the reviewed Vercel variables', dangerLevel: 'writesRemote', readOnly: false,
    confirmation: { title: 'Save these variables to Vercel?' },
    inputSchema: vercelRoleSchema(inputs['variables.sync'].jsonSchema), resultSchema: syncOutput.jsonSchema,
    run: (input: JsonValue, ctx: VariablesContext) => sync(input as unknown as Sync, ctx) },
} as const;
