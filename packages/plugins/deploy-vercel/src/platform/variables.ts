import { readDeploymentPlatformKeyRefusalV1 } from '@happier-dev/plugin-sdk';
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
import { readVercelPreviewVariableOwner, requireVercelManagedPreviewBranch, vercelAccountIo as io, vercelEndpoint,
  vercelPreviewVariableComment, vercelRequest,
  type VercelAccountIo, type VercelPlatformContext } from './operations.js';
import { createDeploymentTargetVariableSyncV1, projectDeploymentTargetVariablesV1,
  type DeploymentTargetObservedVariableV1 } from '@happier-dev/deployment-protocol/v1';

type Read = VercelRoleInput<DeploymentTargetVariablesReadInputV1>;
type Sync = VercelRoleInput<DeploymentTargetVariablesSyncInputV1>;
type VariableSelection = Pick<Read, 'providerIdentity' | 'providerEnvironment'>;
type VariablesContext = VercelAccountIo & Readonly<{
  services: Readonly<{ secrets?: Pick<PluginAccountActionContext['services']['secrets'], 'readSavedSecret'> }>;
}>;
type FailureCode = DeploymentTargetVariablesSyncResultV1['failures'][number]['code'];
function readFailureCode(status: number) {
  return readDeploymentPlatformKeyRefusalV1(status) ?? (status === 404 ? 'deployment_unavailable' : 'provider_request_failed');
}
function writeFailureCode(error: unknown): FailureCode {
  if (!isPluginError(error) || error.code === 'outcome_unknown') return 'outcome_unknown';
  // A received refusal carries its native HTTP status.
  const status = error.data.failureCause?.httpStatus;
  return readDeploymentPlatformKeyRefusalV1(status) ?? (typeof status === 'number' ? 'provider_request_failed' : 'outcome_unknown');
}
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
function parsed(response: HttpResponse): unknown {
  try { return JSON.parse(new TextDecoder().decode(response.body)); } catch { return null; }
}
function scope(input: VariableSelection) {
  return input.providerEnvironment.selection;
}
function selected(row: Record<string, unknown>, input: VariableSelection): boolean {
  const environment = scope(input);
  if (environment.kind === 'custom') return Array.isArray(row.customEnvironmentIds) && row.customEnvironmentIds.includes(environment.id);
  const targets = typeof row.target === 'string' ? [row.target] : row.target;
  return Array.isArray(targets) && targets.includes(environment.kind)
    && (environment.kind !== 'preview' || (row.gitBranch ?? undefined) === environment.gitBranch);
}
/** Vercel GET may contain value/legacyValue fields; only masked metadata enters the Action result. */
function metadata(row: unknown, input: VariableSelection): DeploymentTargetObservedVariableV1 | null {
  if (!record(row) || !selected(row, input) || typeof row.key !== 'string' || typeof row.id !== 'string') return null;
  const providerRevision = typeof row.updatedAt === 'number' || typeof row.updatedAt === 'string' ? String(row.updatedAt) : undefined;
  return { key: row.key, providerId: row.id,
    secret: row.visibility === 'secret' || row.visibility === undefined && row.type !== 'plain',
    ...(providerRevision === undefined ? {} : { providerRevision }) };
}
function variableMembership(row: Record<string, unknown>) {
  // Retain scope coordinates only; discard GET value fields before returning.
  const target = typeof row.target === 'string' ? [row.target] : Array.isArray(row.target) ? row.target : [];
  const customEnvironmentIds = Array.isArray(row.customEnvironmentIds) ? row.customEnvironmentIds : [];
  return {
    target: target.filter((value): value is string => typeof value === 'string'),
    customEnvironmentIds: customEnvironmentIds.filter((value): value is string => typeof value === 'string'),
  };
}

function isPreviewOnly(membership: ReturnType<typeof variableMembership> | undefined): boolean {
  return membership?.target.length === 1 && membership.target[0] === 'preview' && membership.customEnvironmentIds.length === 0;
}

function writtenVariable(row: unknown, input: VariableSelection, ownerId: string | undefined) {
  const value = metadata(row, input);
  if (ownerId === undefined || (record(row) && isPreviewOnly(variableMembership(row))
    && readVercelPreviewVariableOwner(row.comment) === ownerId)) return value;
  return null;
}

async function readSnapshot(input: VariableSelection, ctx: VercelPlatformContext) {
  const url = new URL(vercelEndpoint(`/v10/projects/${encodeURIComponent(input.providerIdentity.providerResourceId)}/env`,
    input.providerIdentity.providerAccountId));
  const environment = scope(input);
  if (environment.kind === 'preview' && environment.gitBranch !== undefined) url.searchParams.set('gitBranch', environment.gitBranch);
  const response = await vercelRequest(ctx, url.href, ['read', 'GET']);
  if (response.status < 200 || response.status >= 300) {
    throw new PluginError({
      code: readFailureCode(response.status),
      failureCause: { phase: 'deployment.vercel.variables.read', errorClass: 'Error', errorCode: null, httpStatus: response.status },
    });
  }
  const body = parsed(response);
  const rows = record(body) && Array.isArray(body.envs) ? body.envs : Array.isArray(body) ? body : null;
  if (!rows) throw new PluginError({ code: 'provider_response_invalid' });
  const variables: DeploymentTargetObservedVariableV1[] = [];
  const scopes = new Map<string, ReturnType<typeof variableMembership>>();
  const previewOwners = new Map<string, string>();
  for (const row of rows) {
    if (!record(row)) continue;
    const value = metadata(row, input);
    if (!value) continue;
    variables.push(value);
    const membership = variableMembership(row);
    scopes.set(value.providerId, membership);
    const owner = isPreviewOnly(membership) ? readVercelPreviewVariableOwner(row.comment) : undefined;
    if (owner) previewOwners.set(value.providerId, owner);
  }
  return { variables, scopes, previewOwners };
}

function projectPreviewVariables(variables: readonly DeploymentTargetObservedVariableV1[], owners: ReadonlyMap<string, string>,
  ownerId: string): DeploymentTargetVariablesReadResultV1['variables'] {
  return variables.map(row => ({ ...row, present: true, owned: owners.get(row.providerId) === ownerId, drift: 'unknown' }));
}

async function read(input: Read, ctx: VercelAccountIo): Promise<DeploymentTargetVariablesReadResultV1> {
  const ownerId = input.managedPreviewEnvironmentId;
  if (ownerId !== undefined) requireVercelManagedPreviewBranch(input, ownerId);
  const observed = await readSnapshot(input, io(ctx));
  return { v: 1, variables: ownerId === undefined
    ? projectDeploymentTargetVariablesV1(observed.variables, input.owned, { distinctRows: true })
    : projectPreviewVariables(observed.variables, observed.previewOwners, ownerId) };
}

function variableEndpoint(input: VariableSelection, id: string): string {
  return vercelEndpoint(`/v9/projects/${encodeURIComponent(input.providerIdentity.providerResourceId)}/env/${encodeURIComponent(id)}`,
    input.providerIdentity.providerAccountId);
}

async function deletePreviewVariable(input: VariableSelection, id: string, context: VercelPlatformContext): Promise<void> {
  const url = variableEndpoint(input, id);
  try {
    const response = await vercelRequest(context, url, ['write', 'DELETE']);
    if (response.status !== 404 && (response.status < 200 || response.status >= 300)) {
      throw new PluginError({ code: readFailureCode(response.status),
        failureCause: { phase: 'deployment.vercel.variables.remove', errorClass: 'Error', errorCode: null, httpStatus: response.status } });
    }
  } catch (error) {
    if (isPluginError(error) && error.data.failureCause?.httpStatus === 404) return;
    throw error;
  }
}

/** Teardown reads ownership from the exact branch, including rows whose write reply was lost. */
export async function settleVercelPreviewVariables(input: VariableSelection, ownerId: string, context: VercelPlatformContext,
  observeOnly: boolean): Promise<boolean> {
  const snapshot = await readSnapshot(input, context);
  const rows = snapshot.variables.filter(row => snapshot.previewOwners.get(row.providerId) === ownerId);
  if (observeOnly) return rows.length === 0;
  for (const { providerId } of rows) await deletePreviewVariable(input, providerId, context);
  return true;
}

/** https://vercel.com/docs/rest-api/projects/create-one-or-more-environment-variables */
async function sync(input: Sync, ctx: VariablesContext): Promise<DeploymentTargetVariablesSyncResultV1> {
  const ownerId = input.managedPreviewEnvironmentId;
  const managed = ownerId !== undefined;
  if (managed) requireVercelManagedPreviewBranch(input, ownerId);
  const preview = managed ? await readSnapshot(input, io(ctx)) : undefined;
  const desiredKeys = new Set(input.set.map(binding => binding.name));
  const unchangedKeys = new Set(input.managedPreviewUnchangedKeys);
  const conflicts = new Set<string>();
  const currentByKey = new Map<string, string>();
  if (preview) {
    for (const row of preview.variables) {
      const rowOwner = preview.previewOwners.get(row.providerId);
      if (rowOwner === undefined) conflicts.add(row.key);
      else if (rowOwner === ownerId) {
        if (currentByKey.has(row.key)) conflicts.add(row.key);
        currentByKey.set(row.key, row.providerId);
      }
    }
  }
  const planInput = preview ? { ...input, owned: [], remove: [], useOurs: [],
    set: input.set.filter(binding => !conflicts.has(binding.name)
      && !(unchangedKeys.has(binding.name) && currentByKey.has(binding.name))) } : input;
  const planned = await createDeploymentTargetVariableSyncV1(planInput, ctx, async () => {
    const snapshot = preview ?? await readSnapshot(input, io(ctx));
    // The preview adapter has already classified marked rows and exact-scope conflicts.
    return { snapshot, variables: preview ? [] : snapshot.variables };
  });
  if (planned.kind === 'custody_refused') return planned.result;
  const observed = planned.snapshot;
  const environment = scope(input);
  const latest = new Map(observed.variables.map(row => [row.providerId, row]));
  const observeWrite = (row: DeploymentTargetObservedVariableV1) => {
    if (ownerId !== undefined) {
      latest.set(row.providerId, row);
      observed.previewOwners.set(row.providerId, ownerId);
    } else planned.acknowledgeSet(row);
  };
  const failedRemovals = new Set<string>();
  if (preview) {
    const keepTheirs = new Set(input.keepTheirs);
    for (const key of desiredKeys) {
      if (conflicts.has(key) && !keepTheirs.has(key)) planned.fail(key, 'deployment_conflict');
    }
    for (const { key, providerId } of preview.variables) {
      const rowOwner = preview.previewOwners.get(providerId);
      if (rowOwner === undefined || (rowOwner === ownerId && desiredKeys.has(key))) continue;
      // Give a replacement a new row ID: an older close may already have listed this ID.
      try {
        await deletePreviewVariable(input, providerId, io(ctx));
        latest.delete(providerId);
      } catch (error) {
        failedRemovals.add(key);
        planned.fail(key, writeFailureCode(error));
      }
    }
  }
  const batch = planned.set.map(({ key, value, secret }) => ({
    key, value, type: secret ? 'sensitive' : 'plain',
    ...(ownerId === undefined ? {} : { comment: vercelPreviewVariableComment(ownerId) }),
    ...(environment.kind === 'custom' ? { customEnvironmentIds: [environment.id] } : { target: [environment.kind],
      ...(environment.kind === 'preview' && environment.gitBranch !== undefined ? { gitBranch: environment.gitBranch } : {}) }),
  }));
  const create = [];
  for (const variable of batch) {
    if (failedRemovals.has(variable.key)) continue;
    const id = currentByKey.get(variable.key);
    if (id !== undefined) {
      try {
        const response = await vercelRequest(io(ctx), variableEndpoint(input, id), ['write', 'PATCH'], {
          headers: { 'content-type': 'application/json' },
          body: new TextEncoder().encode(JSON.stringify(variable)),
        });
        if (response.status < 200 || response.status >= 300) {
          planned.fail(variable.key, readDeploymentPlatformKeyRefusalV1(response.status) ?? 'provider_request_failed');
          continue;
        }
        const updated = writtenVariable(parsed(response), input, ownerId);
        if (updated?.providerId === id && updated.key === variable.key) observeWrite(updated);
        else planned.fail(variable.key, 'outcome_unknown');
      } catch (error) {
        planned.fail(variable.key, writeFailureCode(error));
      }
    } else create.push(variable);
  }
  if (create.length > 0) {
    try {
      const url = new URL(vercelEndpoint(`/v10/projects/${encodeURIComponent(input.providerIdentity.providerResourceId)}/env`, input.providerIdentity.providerAccountId));
      if (!managed) url.searchParams.set('upsert', 'true');
      const response = await vercelRequest(io(ctx), url.href, ['write', 'POST'], { headers: { 'content-type': 'application/json' },
        body: new TextEncoder().encode(JSON.stringify(create.length === 1 ? create[0] : create)) });
      if (response.status < 200 || response.status >= 300) {
        const code = readDeploymentPlatformKeyRefusalV1(response.status) ?? 'provider_request_failed';
        for (const { key } of create) planned.fail(key, code);
      } else {
        const body = parsed(response);
        const created = record(body) ? body.created : undefined;
        const acknowledged = new Map<string, DeploymentTargetObservedVariableV1 | null>();
        for (const row of Array.isArray(created) ? created : [created]) {
          const value = writtenVariable(row, input, ownerId);
          if (value) acknowledged.set(value.key, acknowledged.has(value.key) ? null : value);
        }
        const refused = new Set<string>();
        for (const row of record(body) && Array.isArray(body.failed) ? body.failed : []) {
          if (!record(row) || !record(row.error)) continue;
          const key = row.error.envVarKey ?? row.error.key;
          if (typeof key === 'string') refused.add(key);
        }
        for (const { key } of create) {
          const value = acknowledged.get(key);
          if (value && !refused.has(key)) observeWrite(value);
          else planned.fail(key, refused.has(key) && !acknowledged.has(key) ? 'provider_request_failed' : 'outcome_unknown');
        }
      }
    } catch (error) {
      for (const { key } of create) planned.fail(key, writeFailureCode(error));
    }
  }
  if (planned.remove.length > 0) {
    const removeOutcomes = await Promise.allSettled(planned.remove.map(async ({ key, providerId }) => {
      const capturedScope = observed.scopes.get(providerId);
      if (!capturedScope) return { ok: false as const, key, code: 'provider_response_invalid' as const };
      ctx.signal.throwIfAborted();
      const url = variableEndpoint(input, providerId);
      const target = capturedScope.target.filter(value => environment.kind === 'custom' || value !== environment.kind);
      const customEnvironmentIds = capturedScope.customEnvironmentIds.filter(value => environment.kind !== 'custom' || value !== environment.id);
      // PATCH's optional value keeps other environments' existing secret material.
      // Only a row belonging solely to this selected scope can be deleted whole.
      const response = target.length || customEnvironmentIds.length
        ? await vercelRequest(io(ctx), url, ['write', 'PATCH'], { headers: { 'content-type': 'application/json' },
            body: new TextEncoder().encode(JSON.stringify({ target, customEnvironmentIds })) })
        : await vercelRequest(io(ctx), url, ['write', 'DELETE']);
      if (response.status < 200 || response.status >= 300) return {
        ok: false as const, key, code: readDeploymentPlatformKeyRefusalV1(response.status) ?? 'provider_request_failed' as const,
      };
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
  const result = planned.result();
  return ownerId === undefined ? result
    : { ...result, owned: [], variables: projectPreviewVariables([...latest.values()], observed.previewOwners, ownerId) };
}

const common = { execution: { target: 'account', account: { artifactId: 'account-runtime', exportName: 'activateAccount' } },
  scopes: ['global'], surfaces: ['cli', 'plugin'], placementBindings: [], hostAccess: ['vercel-api', 'deploy.manage'],
  connectedAccountPurposeBindings: [{ path: 'credentialRef', purpose: 'deploy.manage' }] } as const;
export const variableActions = {
  'variables-read': { ...common, title: { key: 'plugins.deployVercel.text.readVercelVariableMetadata', fallback: 'Read Vercel variable metadata' }, dangerLevel: 'safe', readOnly: true, returnsContent: 'none',
    inputSchema: vercelRoleSchema(inputs['variables.read'].jsonSchema), resultSchema: readOutput.jsonSchema,
    run: (input: JsonValue, ctx: VercelAccountIo) => read(input as unknown as Read, ctx) },
  'variables-sync': { ...common, title: { key: 'plugins.deployVercel.text.synchronizeTheReviewedVercelVariables', fallback: 'Synchronize the reviewed Vercel variables' }, dangerLevel: 'writesRemote', changesAccount: true, readOnly: false,
    confirmation: { title: { key: 'plugins.deployVercel.text.saveTheseVariablesToVercelQuestion', fallback: 'Save these variables to Vercel?' } },
    inputSchema: vercelRoleSchema(inputs['variables.sync'].jsonSchema), resultSchema: syncOutput.jsonSchema,
    run: (input: JsonValue, ctx: VariablesContext) => sync(input as unknown as Sync, ctx) },
} as const;
